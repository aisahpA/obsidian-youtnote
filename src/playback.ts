import type { YouTubeIframeAdapter } from './PlayerAdapter';
import type { Note, NoteId, PluginSettings } from './types';

/** YouTube player states that mean "sound is coming out": playing and buffering. */
const YT_STATE_PLAYING = 1;
const YT_STATE_BUFFERING = 3;

/**
 * Whether the player is playing right now, read from the adapter's cached state.
 *
 * A missing adapter, an unavailable state or a failed read all answer "no": the
 * click then behaves as it always did instead of losing its seek. The cache is
 * fed by player messages, so a click landing in the same tick as a pause or a
 * play can still read the state from before the change; the worst that costs is
 * one seek the click did not quite ask for.
 */
export async function isPlayerPlaying(
    adapter: Pick<YouTubeIframeAdapter, 'getPlayerState'> | null,
): Promise<boolean> {
    if (!adapter) return false;
    try {
        const state = await adapter.getPlayerState();
        return state === YT_STATE_PLAYING || state === YT_STATE_BUFFERING;
    } catch {
        return false;
    }
}

/**
 * The note the playhead has reached: the last timestamped note at or before
 * `playheadSec`.
 *
 * Callers pass the active video's timestamped notes, which `compareNotes` has
 * already sorted ascending by timestamp (the general note sorts first and is
 * filtered out before this runs), so this binary-searches instead of walking
 * the whole list on every playback tick. Ties resolve to the later note, which
 * is what the linear scan this replaced did.
 */
export function findPlayingNoteId(notes: readonly Note[], playheadSec: number): NoteId | null {
    let lo = 0;
    let hi = notes.length - 1;
    let candidate: Note | null = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (notes[mid].timestampSec <= playheadSec) {
            candidate = notes[mid];
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return candidate?.id ?? null;
}

/**
 * Moves the player to `timestampSec`.
 *
 * `keepPlaying` is for clicks that name a moment while the video is already
 * running: seeking must not turn playback off as a side effect. When it is
 * absent the autoplay setting decides, which is what a seek from a paused
 * player (and every caption click) wants.
 */
export async function seekToSelection(
    adapter: Pick<YouTubeIframeAdapter, 'seek' | 'play' | 'seekAndPause'> | null,
    timestampSec: number,
    selection: 'note' | 'caption',
    settings: Pick<PluginSettings, 'autoplayOnNoteSelect'>,
    keepPlaying = false,
): Promise<void> {
    if (!adapter) return;
    const autoplay = settings.autoplayOnNoteSelect;
    if (keepPlaying || autoplay) {
        await adapter.seek(timestampSec);
        await adapter.play();
    } else {
        await adapter.seekAndPause(timestampSec);
    }
}

export interface PlaybackPositionSource {
    subscribeToTimeUpdates(listener: (currentTimeSec: number) => void): () => void;
    getCurrentTime(): Promise<number>;
    getDuration(): Promise<number>;
    getPlayerState(): Promise<number>;
}

const YT_ENDED_STATE = 0;

interface TrackedVideo {
    ytId: string;
    adapter: PlaybackPositionSource;
    lastTime: number | null;
    lastSeq: number;
    unsubscribe: () => void;
}

export class PlaybackPositionMemory {
    private positions = new Map<string, number>();
    private writeSeqs = new Map<string, number>();
    private tracked: TrackedVideo | null = null;
    private enabled = false;
    private epoch = 0;
    private seq = 0;

    isEnabled(): boolean {
        return this.enabled;
    }

    get version(): number {
        return this.epoch;
    }

    setEnabled(enabled: boolean): void {
        if (enabled) {
            this.enabled = true;
            return;
        }
        this.epoch++;
        this.stopTracking();
        this.positions.clear();
        this.writeSeqs.clear();
        this.enabled = false;
    }

    get(ytId: string): number | undefined {
        return this.positions.get(ytId);
    }

    startTracking(adapter: PlaybackPositionSource, ytId: string): void {
        this.stopTracking();
        if (!this.enabled) return;
        const epoch = this.epoch;
        const entry: TrackedVideo = {
            ytId,
            adapter,
            lastTime: null,
            lastSeq: -1,
            unsubscribe: adapter.subscribeToTimeUpdates((time) => {
                if (Number.isFinite(time) && time >= 0) {
                    entry.lastTime = time;
                    entry.lastSeq = ++this.seq;
                }
            }),
        };
        this.tracked = entry;
        const snapshotSeq = ++this.seq;
        void adapter.getCurrentTime().then((time) => {
            if (this.tracked !== entry) return;
            this.apply(ytId, time, snapshotSeq, epoch);
        }, () => {});
    }

    stopTracking(): void {
        const entry = this.tracked;
        if (!entry) return;
        this.tracked = null;
        entry.unsubscribe();
        if (entry.lastTime !== null) {
            this.apply(entry.ytId, entry.lastTime, entry.lastSeq, this.epoch);
        }
        if (!this.enabled) return;
        const epoch = this.epoch;
        const seq = ++this.seq;
        void Promise.all([
            entry.adapter.getCurrentTime(),
            entry.adapter.getPlayerState(),
            entry.adapter.getDuration(),
        ]).then(([time, state, duration]) => {
            let value = time;
            if (state === YT_ENDED_STATE && duration > 0) {
                value = duration;
            } else if (Number.isFinite(value) && value >= 0 && duration > 0) {
                value = Math.min(value, duration);
            }
            this.apply(entry.ytId, value, seq, epoch);
        }, () => {});
    }

    private apply(ytId: string, time: number, seq: number, epoch: number): void {
        if (!this.enabled || epoch !== this.epoch) return;
        if (!Number.isFinite(time) || time < 0) return;
        if (seq <= (this.writeSeqs.get(ytId) ?? -1)) return;
        this.writeSeqs.set(ytId, seq);
        this.positions.set(ytId, time);
    }
}
