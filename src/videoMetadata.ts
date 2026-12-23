import { requestUrl } from 'obsidian';
import { extractYouTubeId } from './utils';

export interface FetchedVideoMetadata {
    title: string;
    thumbnail: string;
    /** Known when read from the watch page; 0 when only oEmbed answered (player fills it later). */
    durationSec: number;
    /** YouTube disables embedding for some public videos; oEmbed answers 401 for them. */
    embedDisabled: boolean;
}

const METADATA_TIMEOUT_MS = 10000;
const PLAYER_RESPONSE_MARKER = 'var ytInitialPlayerResponse = ';

interface WatchPlayerResponse {
    videoDetails?: {
        videoId?: string | undefined;
        title?: string | undefined;
        lengthSeconds?: string | undefined;
    };
    playabilityStatus?: {
        status?: string | undefined;
        playableInEmbed?: boolean | undefined;
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/**
 * Parse the balanced JSON object assigned to `var ytInitialPlayerResponse` in
 * a YouTube watch page. Scanning braces is more resilient than a regex over a
 * response that contains nested objects and strings with braces.
 */
export function parseYtInitialPlayerResponse(html: string): WatchPlayerResponse | null {
    const markerIndex = html.indexOf(PLAYER_RESPONSE_MARKER);
    if (markerIndex === -1) return null;
    const open = html.indexOf('{', markerIndex + PLAYER_RESPONSE_MARKER.length);
    if (open === -1) return null;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = open; i < html.length; i++) {
        const ch = html[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
        } else if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                let parsed: unknown;
                try {
                    parsed = JSON.parse(html.slice(open, i + 1));
                } catch {
                    return null;
                }
                if (!isRecord(parsed)) return null;
                const videoDetails = isRecord(parsed.videoDetails) ? parsed.videoDetails : undefined;
                const playabilityStatus = isRecord(parsed.playabilityStatus) ? parsed.playabilityStatus : undefined;
                return {
                    videoDetails: {
                        videoId: typeof videoDetails?.videoId === 'string' ? videoDetails.videoId : undefined,
                        title: typeof videoDetails?.title === 'string' ? videoDetails.title : undefined,
                        lengthSeconds: typeof videoDetails?.lengthSeconds === 'string' ? videoDetails.lengthSeconds : undefined,
                    },
                    playabilityStatus: {
                        status: typeof playabilityStatus?.status === 'string' ? playabilityStatus.status : undefined,
                        playableInEmbed: typeof playabilityStatus?.playableInEmbed === 'boolean' ? playabilityStatus.playableInEmbed : undefined,
                    },
                };
            }
        }
    }
    return null;
}

function readEmbeddingBlockedMetadata(html: string, ytId: string): FetchedVideoMetadata | null {
    let response: WatchPlayerResponse | null;
    try {
        response = parseYtInitialPlayerResponse(html);
    } catch {
        return null;
    }
    if (!response) return null;

    // Only a public video whose owner disabled embedding is allowed through.
    // Private, deleted, age-gated or region-blocked videos keep failing.
    const playability = response.playabilityStatus;
    const details = response.videoDetails;
    if (playability?.status !== 'OK' || playability.playableInEmbed !== false) return null;
    if (details?.videoId !== ytId || !details.title) return null;

    const length = Number(details.lengthSeconds);
    return {
        title: details.title,
        thumbnail: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
        durationSec: Number.isFinite(length) && length > 0 ? Math.floor(length) : 0,
        embedDisabled: true,
    };
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: number | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = window.setTimeout(
                    () => reject(new Error('Video metadata request timed out')),
                    METADATA_TIMEOUT_MS,
                );
            }),
        ]);
    } finally {
        if (timer !== undefined) window.clearTimeout(timer);
    }
}

/** Fetch title/thumbnail/duration and detect embedding-blocked public videos. */
export async function fetchVideoMetadata(normalizedUrl: string): Promise<FetchedVideoMetadata> {
    const ytId = extractYouTubeId(normalizedUrl);
    if (!ytId) {
        throw new Error('Video not found or unavailable');
    }

    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(normalizedUrl)}&format=json`;
    // requestUrl throws on 400+ by default; 401 is an expected signal for
    // embedding-disabled videos, so keep it as a response and fall back below.
    const oembed = await withTimeout(requestUrl({ url: oembedUrl, throw: false }));
    if (oembed.status === 200) {
        const data: unknown = oembed.json;
        const title = isRecord(data) && typeof data.title === 'string' && data.title
            ? data.title
            : `YouTube Video (${ytId})`;
        const thumbnail = isRecord(data) && typeof data.thumbnail_url === 'string' && data.thumbnail_url
            ? data.thumbnail_url
            : `https://img.youtube.com/vi/${ytId}/default.jpg`;
        return { title, thumbnail, durationSec: 0, embedDisabled: false };
    }

    // oEmbed returns 401 when embedding is disabled. Confirm on the watch page
    // that the video is still public and playable there before accepting it.
    const watch = await withTimeout(requestUrl({ url: `https://www.youtube.com/watch?v=${ytId}`, throw: false }));
    if (watch.status !== 200 || typeof watch.text !== 'string') {
        throw new Error('Video not found or unavailable');
    }
    const fallback = readEmbeddingBlockedMetadata(watch.text, ytId);
    if (!fallback) {
        throw new Error('Video not found or unavailable');
    }
    return fallback;
}
