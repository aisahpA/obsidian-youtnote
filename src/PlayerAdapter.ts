import { PlayerAdapter } from "./types";
import { DIRECT_VIDEO_LOAD_TIMEOUT_MS, IOS_SHELL_SANDBOX, VIDEO_LOAD_TIMEOUT_MS } from "./constants";

const YT_STATE = {
    UNSTARTED: -1,
    ENDED: 0,
    PLAYING: 1,
    PAUSED: 2,
    BUFFERING: 3,
    CUED: 5,
} as const;

const NOCOOKIE_ORIGIN = 'https://www.youtube-nocookie.com';
const YT_URL_PARAMETERS = '?enablejsapi=1&playsinline=1&rel=0&cc_load_policy=0';

// The WKWebView page on iOS has origin capacitor://localhost, and WebKit does
// not attach a Referer to subresources of a non-http(s) parent document
// (bugs.webkit.org #169846), so YouTube rejects the embed with error 153.
// Obsidian's own core embed points the iframe at its https shell page, which
// builds the real player under a real origin; this constant reuses that
// endpoint. The catch: the shell forwards no postMessage, so the IFrame API is
// unavailable on iOS -- seeking reloads the iframe with a start parameter and
// the playhead is only what we recorded ourselves.
const IOS_SHELL_URL = 'https://releases.obsidian.md/youtube';

/**
 * How long the self-hosted shell may load without reporting before the address
 * counts as unusable (unreachable, blocked, or not actually our shell) and
 * playback falls back to the built-in read-only shell. The page reports as soon
 * as it loads, so this only has to cover the HTML itself, not the inner player.
 */
const SHELL_PROBE_TIMEOUT_MS = 5000;

/**
 * How long the shell may take, after reporting ready, to mount the inner
 * YouTube iframe. The shell reports again as soon as it has created the
 * iframe, so this only covers that local step and the player's first load.
 */
const SHELL_MOUNT_TIMEOUT_MS = 5000;

interface YTMessageEvent {
    event?: string;
    info?: number | YTInfoPayload;
}

interface YTInfoPayload {
    currentTime?: number;
    duration?: number;
    playerState?: number;
    muted?: boolean;
    videoData?: {
        errorCode?: string | number | null;
    };
}

type TimeUpdateListener = (currentTimeSec: number) => void;

export class YouTubeIframeAdapter implements PlayerAdapter {
    private iframeElement: HTMLIFrameElement;
    private videoId: string;
    private onReadyCallback: () => void;
    private onErrorCallback: ((errorCode: number | string) => void) | undefined;
    private onLoadProgressCallback: (() => void) | undefined;
    private destroyed: boolean = false;
    private ready: boolean = false;
    private ownerWindow: Window;
    /** iOS shell mode: the iframe points at Obsidian's https shell, no postMessage channel. */
    private shellMode: boolean = false;

    /**
     * Whether the last reload carried `autoplay` in shell mode. With autoplay the
     * shell builds the player right away, so calling `play()` again would reload
     * the same video a second time -- a visible flicker and a wasted request --
     * and `play()` skips it on that basis.
     */
    private lastReloadAutoplay: boolean = false;

    // Cached state updated via infoDelivery / onStateChange messages
    private cachedCurrentTime: number = 0;
    private cachedDuration: number = 0;
    private cachedPlayerState: number = YT_STATE.UNSTARTED;
    private cachedMuted: boolean = false;

    private boundMessageHandler: (event: MessageEvent) => void;
    private timeUpdateListeners = new Set<TimeUpdateListener>();
    private operationGeneration = 0;
    private pendingLoadCancel: (() => void) | null = null;
    private pendingLoadErrorHandler: ((errorCode: number | string) => void) | null = null;
    /** Resolves the in-flight load when the player reports PLAYING / PAUSED / ENDED. */
    private pendingLoadStateHandler: ((state: number) => void) | null = null;
    /** Whether the current pending load has already reported playback progress (e.g. an ad). */
    private loadProgressNotified: boolean = false;
    /**
     * Set when a load timed out before the player reported PLAYING: we sent mute
     * and have not restored it yet. A later PLAYING (the load's delayed
     * autoplay) must pause and unmute; an explicit play/seek takes over first.
     */
    private unmuteAfterLoadTimeout: boolean = false;
    /**
     * Origin of the self-hosted shell. When set, messages go to it and it relays
     * them to YouTube, instead of going straight to youtube-nocookie.com.
     */
    private proxyShellOrigin: string | null = null;
    /**
     * Health probe for the self-hosted shell. Non-null means the address is not
     * confirmed working yet: the shell clears it by reporting, and a timeout
     * falls back to the built-in read-only shell.
     */
    private shellProbeTimer: number | null = null;
    /**
     * Whether the shell has already been asked to build the inner player. A
     * repeated ready must not recreate the player and restart playback.
     */
    private shellLoadSent: boolean = false;
    /**
     * Second health check: the shell reported ready but never mounted the inner
     * iframe. Non-null means the mount is still unconfirmed.
     */
    private shellMountTimer: number | null = null;
    private pendingAutoPause: {
        timestamp: number;
        resolve: () => void;
        timeoutId: number;
        restoreMute: boolean;
        isValid: (() => boolean) | undefined;
    } | null = null;

    constructor(
        iframeElement: HTMLIFrameElement,
        videoId: string,
        onReady: () => void,
        onError?: (errorCode: number | string) => void,
        options?: { shellMode?: boolean; proxyShellUrl?: string; onLoadProgress?: () => void },
    ) {
        this.iframeElement = iframeElement;
        this.videoId = videoId;
        this.onReadyCallback = onReady;
        this.onErrorCallback = onError;
        this.onLoadProgressCallback = options?.onLoadProgress;
        this.shellMode = options?.shellMode === true;
        this.ownerWindow = iframeElement.ownerDocument.defaultView ?? window;

        this.boundMessageHandler = this.handleMessage.bind(this);
        this.ownerWindow.addEventListener('message', this.boundMessageHandler);

        // Controllable shell: a self-hosted https page that enables enablejsapi
        // and relays postMessage both ways. Unlike the read-only shell the full
        // IFrame API works here -- seeking does not reload the iframe, and pause,
        // real playback position and state callbacks all work again.
        const proxyShellUrl = options?.proxyShellUrl?.trim();
        if (proxyShellUrl) {
            try {
                this.proxyShellOrigin = new URL(proxyShellUrl).origin;
            } catch {
                this.proxyShellOrigin = null;
            }
            if (this.proxyShellOrigin) {
                // The video id is not part of the URL: the shell reports ready
                // first and only then receives the id over postMessage.
                // Sandbox is read at navigation time, so set it before src. It
                // applies only to the proxy shell; direct and built-in embeds
                // stay unsandboxed.
                iframeElement.setAttribute('sandbox', IOS_SHELL_SANDBOX);
                iframeElement.src = proxyShellUrl;
                this.startShellProbe();
                return;
            }
        }

        if (this.shellMode) {
            // The shell does not implement the IFrame API: no onReady message,
            // no control channel. The playhead only lives in our own record, so
            // mark the player operable right away.
            this.ready = true;
            iframeElement.src = this.buildShellSrc(videoId);
            this.ownerWindow.setTimeout(() => {
                if (!this.destroyed) this.onReadyCallback();
            }, 0);
            return;
        }

        // Set the src so the iframe actually loads the video
        // Using youtube-nocookie.com prevents doubleclick ad tracking scripts from trying to load and failing in Obsidian
        iframeElement.src = `${NOCOOKIE_ORIGIN}/embed/${videoId}${YT_URL_PARAMETERS}`;

        // The YouTube iframe player requires the parent to register via a
        // "listening" event before it begins dispatching onReady / onStateChange
        // / infoDelivery messages back.  Send it once the iframe document loads.
        iframeElement.addEventListener('load', this.onIframeLoad, { once: true });
    }

    /**
     * Shell page URL: everything except `v` is forwarded verbatim to the inner
     * embed. The shell has no JS bridge, so a start position can only be
     * expressed through `start`.
     */
    private buildShellSrc(videoId: string, startSec?: number, autoplay?: boolean): string {
        const params = new URLSearchParams();
        params.set('v', videoId);
        params.set('playsinline', '1');
        params.set('rel', '0');
        if (startSec !== undefined && startSec > 0) {
            params.set('start', String(Math.floor(startSec)));
        }
        if (autoplay) params.set('autoplay', '1');
        return `${IOS_SHELL_URL}?${params.toString()}`;
    }

    /** Where messages go: straight to YouTube, or through the self-hosted shell. */
    private messageTargetOrigin(): string {
        return this.proxyShellOrigin ?? NOCOOKIE_ORIGIN;
    }

    private onIframeLoad = (): void => {
        if (this.destroyed || this.shellMode) return;
        this.sendListening();
    };

    private startShellProbe(): void {
        this.clearShellProbe();
        this.shellProbeTimer = this.ownerWindow.setTimeout(() => {
            this.shellProbeTimer = null;
            this.degradeToBuiltinShell();
        }, SHELL_PROBE_TIMEOUT_MS);
    }

    private clearShellProbe(): void {
        if (this.shellProbeTimer === null) return;
        this.ownerWindow.clearTimeout(this.shellProbeTimer);
        this.shellProbeTimer = null;
    }

    /** Ask the shell to build the inner player for the current video. */
    private sendShellLoad(): void {
        const win = this.iframeElement.contentWindow;
        if (this.destroyed || this.shellMode || !this.proxyShellOrigin) return;
        if (!win) return;
        this.shellLoadSent = true;
        win.postMessage(
            JSON.stringify({ event: 'youtnote-shell-load', v: this.videoId }),
            this.proxyShellOrigin,
        );
        this.startMountProbe();
    }

    private startMountProbe(): void {
        this.clearMountProbe();
        this.shellMountTimer = this.ownerWindow.setTimeout(() => {
            this.shellMountTimer = null;
            this.degradeToBuiltinShell();
        }, SHELL_MOUNT_TIMEOUT_MS);
    }

    private clearMountProbe(): void {
        if (this.shellMountTimer === null) return;
        this.ownerWindow.clearTimeout(this.shellMountTimer);
        this.shellMountTimer = null;
    }

    /**
     * Fall back to the built-in read-only shell when the self-hosted one never
     * reports. This is a safety net: playback works, but everything degrades to
     * the old behaviour -- seeking reloads the iframe, there is no pause, and the
     * real playhead is unreadable.
     */
    private degradeToBuiltinShell(): void {
        if (this.destroyed || this.shellMode) return;
        this.clearShellProbe();
        this.clearMountProbe();
        console.warn(
            '[PlayerAdapter] Self-hosted shell is not responding, falling back to the built-in shell',
        );
        this.shellMode = true;
        this.proxyShellOrigin = null;
        this.ready = true;
        // The built-in shell is not designed for the sandbox flags; drop them
        // before navigating so the fallback behaves as it did before.
        this.iframeElement.removeAttribute('sandbox');
        this.iframeElement.src = this.buildShellSrc(
            this.videoId,
            this.cachedCurrentTime > 0 ? this.cachedCurrentTime : undefined,
        );
        this.ownerWindow.setTimeout(() => {
            if (!this.destroyed) this.onReadyCallback();
        }, 0);
    }

    /**
     * YouTube's iframe only starts pushing onReady / state / infoDelivery after
     * the parent page has sent `listening`. When embedding directly, the iframe's
     * load event is enough; with the shell, that load only means the shell page
     * finished loading and the inner player is not up yet, so the shell reports
     * again once its own iframe is ready (see the shell-ready branch of
     * handleMessage).
     */
    private sendListening(): void {
        const win = this.iframeElement.contentWindow;
        if (!win) return;
        win.postMessage(JSON.stringify({ event: 'listening', id: 1 }), this.messageTargetOrigin());
    }

    private sendCommand(func: string, args: unknown[] = []): void {
        if (this.destroyed || this.shellMode) return;
        const win = this.iframeElement.contentWindow;
        if (!win) return;
        win.postMessage(JSON.stringify({ event: 'command', func, args }), this.messageTargetOrigin());
    }

    private handleMessage(event: MessageEvent): void {
        // event.source may be null for cross-origin iframes in some Electron
        // contexts; fall back to origin check when source is unavailable.
        const sourceOk = event.source != null
            ? event.source === this.iframeElement.contentWindow
            : event.origin === NOCOOKIE_ORIGIN || event.origin === this.proxyShellOrigin;
        if (!sourceOk) return;
        if (this.destroyed) return;

        let data: YTMessageEvent;
        try {
            data = typeof event.data === 'string'
                ? (JSON.parse(event.data) as YTMessageEvent)
                : (event.data as YTMessageEvent);
        } catch {
            return;
        }

        // The self-hosted shell's inner player is ready: now it is our turn to register for listening.
        if (data.event === 'youtnote-shell-ready') {
            if (this.shellMode || !this.proxyShellOrigin) return;
            // The shell is alive, so the address works; no need to fall back.
            this.clearShellProbe();
            if (!this.shellLoadSent) this.sendShellLoad();
            return;
        }

        if (data.event === 'youtnote-shell-mounted') {
            this.clearMountProbe();
            return;
        }

        if (data.event === 'youtnote-shell-player-ready') {
            if (this.shellMode || !this.proxyShellOrigin) return;
            this.sendListening();
            return;
        }

        switch (data.event) {
            case 'onReady':
                console.debug('[PlayerAdapter] Player ready for video:', this.videoId);
                this.ready = true;
                this.onReadyCallback();
                break;

            case 'onStateChange': {
                const state = data.info as number;
                this.cachedPlayerState = state;
                this.handleStateChange(state);
                this.handleLoadPlayerState(state);
                break;
            }

            case 'infoDelivery':
            case 'initialDelivery': {
                const info = data.info as YTInfoPayload | undefined;
                if (info && typeof info === 'object') {
                    if (info.videoData?.errorCode === 'auth') {
                        console.warn('[PlayerAdapter] YouTube requires sign-in for video:', this.videoId);
                        if (this.pendingLoadErrorHandler) {
                            const handler = this.pendingLoadErrorHandler;
                            this.pendingLoadErrorHandler = null;
                            handler('auth');
                            return;
                        }
                        this.onErrorCallback?.('auth');
                        return;
                    }
                    if (typeof info.currentTime === 'number') {
                        this.cachedCurrentTime = info.currentTime;
                        this.notifyTimeUpdate();
                    }
                    if (typeof info.duration === 'number' && info.duration > 0) this.cachedDuration = info.duration;
                    if (typeof info.playerState === 'number') {
                        this.cachedPlayerState = info.playerState;
                        this.handleLoadPlayerState(info.playerState);
                    }
                    if (typeof info.muted === 'boolean') this.cachedMuted = info.muted;
                    if (
                        this.pendingLoadStateHandler !== null
                        && !this.loadProgressNotified
                        && typeof info.currentTime === 'number'
                        && info.currentTime > 0
                        && info.playerState !== YT_STATE.PLAYING
                    ) {
                        this.loadProgressNotified = true;
                        this.onLoadProgressCallback?.();
                    }
                }
                break;
            }

            case 'onError': {
                const errorCode = typeof data.info === 'number' ? data.info : -1;
                console.error('[PlayerAdapter] Player error for video:', this.videoId, 'Error code:', errorCode);

                if (this.pendingLoadErrorHandler) {
                    const handler = this.pendingLoadErrorHandler;
                    this.pendingLoadErrorHandler = null;
                    handler(errorCode);
                    return;
                }

                // Error codes: 2 = invalid ID, 5 = HTML5 player error, 100 = video not found, 101/150 = embedding not allowed
                if (this.onErrorCallback) {
                    this.onErrorCallback(errorCode);
                }
                break;
            }
        }
    }

    isReady(): boolean {
        return this.ready;
    }

    private async waitForReady(timeoutMs: number = 5000): Promise<boolean> {
        if (this.isReady()) return true;

        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            if (this.destroyed) {
                return false;
            }
            if (this.isReady()) {
                return true;
            }
            await new Promise(r => window.setTimeout(r, 50));
        }

        return this.isReady();
    }

    async loadVideo(videoId: string): Promise<void> {
        if (this.shellMode) {
            // The constructor already pointed src at this video, so a repeated call needs no reload.
            if (this.destroyed || videoId === this.videoId) return;
            this.operationGeneration++;
            this.videoId = videoId;
            this.cachedCurrentTime = 0;
            this.cachedDuration = 0;
            this.notifyTimeUpdate();
            this.iframeElement.src = this.buildShellSrc(videoId);
            return;
        }

        const generation = ++this.operationGeneration;
        this.pendingLoadCancel?.();
        this.pendingLoadCancel = null;
        this.pendingLoadStateHandler = null;
        this.loadProgressNotified = false;
        this.clearPendingAutoPause(true);

        const isReady = await this.waitForReady();
        if (!isReady) {
            console.warn('[PlayerAdapter] Cannot load video - player not ready after waiting');
            return;
        }
        if (generation !== this.operationGeneration || this.destroyed) return;

        console.debug('[PlayerAdapter] Loading new video:', videoId);
        this.videoId = videoId;
        this.ready = false;
        // Reset to a state not matched by the poll below so we don't finish
        // on a stale value from the previous video.
        this.cachedPlayerState = YT_STATE.CUED;
        this.cachedDuration = 0;
        this.cachedCurrentTime = 0;
        this.notifyTimeUpdate();

        return new Promise((resolve, reject) => {
            let settled = false;
            const wasMuted = this.cachedMuted && !this.unmuteAfterLoadTimeout;
            this.unmuteAfterLoadTimeout = false;
            let loadMuteSent = false;
            let loadTimeout: number | null = null;
            let loadStateHandler: ((state: number) => void) | null = null;
            const isCurrent = () =>
                !settled && generation === this.operationGeneration && !this.destroyed;

            const stopTimeout = () => {
                if (loadTimeout !== null) {
                    window.clearTimeout(loadTimeout);
                    loadTimeout = null;
                }
            };
            const clearStateHandler = () => {
                if (loadStateHandler !== null && this.pendingLoadStateHandler === loadStateHandler) {
                    this.pendingLoadStateHandler = null;
                }
                loadStateHandler = null;
            };

            const cancel = () => {
                if (settled) return;
                settled = true;
                this.loadProgressNotified = false;
                stopTimeout();
                clearStateHandler();
                this.pendingLoadErrorHandler = null;
                this.pendingLoadCancel = null;
                if (loadMuteSent) this.sendCommand('unMute');
                if (!this.destroyed) this.ready = true;
                resolve();
            };
            this.pendingLoadCancel = cancel;

            const finish = (unmute: boolean) => {
                if (settled) return;
                settled = true;
                this.loadProgressNotified = false;
                stopTimeout();
                clearStateHandler();
                this.pendingLoadErrorHandler = null;
                this.pendingLoadCancel = null;
                if (unmute && !wasMuted) this.sendCommand('unMute');
                this.ready = true;
                resolve();
            };

            const fail = (errorCode: number | string) => {
                if (settled) return;
                settled = true;
                this.loadProgressNotified = false;
                stopTimeout();
                clearStateHandler();
                this.pendingLoadErrorHandler = null;
                this.pendingLoadCancel = null;
                if (!wasMuted) this.sendCommand('unMute');
                this.ready = true;
                reject(new Error(String(errorCode)));
            };

            this.pendingLoadErrorHandler = (errorCode: number | string) => {
                fail(errorCode);
            };

            loadStateHandler = (state: number) => {
                if (!isCurrent()) return;
                if (state === YT_STATE.PLAYING) {
                    // Video started — not blocked. Pause immediately and finish.
                    this.sendCommand('pauseVideo');
                    console.debug('[PlayerAdapter] Video loaded and ready:', videoId);
                    finish(true);
                } else if (state === YT_STATE.PAUSED || state === YT_STATE.ENDED) {
                    console.debug('[PlayerAdapter] Video loaded and ready:', videoId);
                    finish(true);
                }
            };
            this.pendingLoadStateHandler = loadStateHandler;

            // Mute before starting playback to avoid audio flash.
            if (!wasMuted) {
                this.sendCommand('mute');
                loadMuteSent = true;
            }

            // loadVideoById starts playback, which triggers onError (101/150) for
            // embedding-blocked videos via postMessage. cueVideoById does NOT fire
            // that error, so we must use loadVideoById for reliable detection.
            this.sendCommand('loadVideoById', [videoId]);

            // Last resort: mark ready but keep the player muted. The muting is
            // restored only when PLAYING confirms autoplay (handled by
            // handleLoadPlayerState) or when the user explicitly plays/seeks.
            const loadTimeoutMs = this.proxyShellOrigin
                ? VIDEO_LOAD_TIMEOUT_MS
                : DIRECT_VIDEO_LOAD_TIMEOUT_MS;
            loadTimeout = window.setTimeout(() => {
                if (!isCurrent()) return;
                console.warn('[PlayerAdapter] Video load timeout, marking as ready anyway');
                if (loadMuteSent) this.unmuteAfterLoadTimeout = true;
                finish(false);
            }, loadTimeoutMs);
        });
    }

    destroy(): void {
        this.destroyed = true;
        this.operationGeneration++;
        this.pendingLoadCancel?.();
        this.pendingLoadCancel = null;
        this.pendingLoadStateHandler = null;
        this.unmuteAfterLoadTimeout = false;
        this.clearPendingAutoPause(true);
        this.clearShellProbe();
        this.clearMountProbe();
        this.pendingLoadErrorHandler = null;
        this.timeUpdateListeners.clear();
        this.ownerWindow.removeEventListener('message', this.boundMessageHandler);
        this.ready = false;
        console.debug('[PlayerAdapter] Destroyed player for video:', this.videoId);
    }

    async seek(timestampSec: number, isValid?: () => boolean): Promise<void> {
        if (this.shellMode) {
            if (this.destroyed || (isValid !== undefined && !isValid())) return;
            this.shellReload(timestampSec, true);
            return;
        }

        const generation = this.operationGeneration;
        const isCurrent = () =>
            !this.destroyed
            && generation === this.operationGeneration
            && (isValid === undefined || isValid());

        // Wait for player to be ready and in a valid state (not buffering)
        let attempts = 0;
        const maxAttempts = 10;

        while (attempts < maxAttempts) {
            if (!isCurrent()) return;
            if (this.isReady()) {
                const state = await this.getPlayerState();
                // Valid states: -1 (unstarted), 0 (ended), 1 (playing), 2 (paused), 5 (cued)
                // Avoid seeking when buffering (3)
                if (state !== YT_STATE.BUFFERING) {
                    break;
                }
            }
            attempts++;
            await new Promise(r => window.setTimeout(r, 100));
        }

        if (!isCurrent() || !this.isReady()) {
            console.warn('[PlayerAdapter] Player not ready for seek after waiting');
            return;
        }

        try {
            console.debug('[PlayerAdapter] Seeking to:', timestampSec);
            this.sendCommand('seekTo', [timestampSec, true]);
            this.cachedCurrentTime = timestampSec;
            this.notifyTimeUpdate();

            // Verify seek worked by checking current time after a short delay
            await new Promise(r => window.setTimeout(r, 200));
            if (!isCurrent()) return;
            const currentTime = await this.getCurrentTime();
            if (!isCurrent()) return;
            const seekDiff = Math.abs(currentTime - timestampSec);

            if (seekDiff > 2) {
                console.warn('[PlayerAdapter] Seek verification failed. Expected:', timestampSec, 'Got:', currentTime, 'Retrying...');
                this.sendCommand('seekTo', [timestampSec, true]);
                this.cachedCurrentTime = timestampSec;
                this.notifyTimeUpdate();
            }
        } catch (err) {
            console.error('[PlayerAdapter] Error seeking to timestamp:', err);
        }
    }

    subscribeToTimeUpdates(listener: TimeUpdateListener): () => void {
        this.timeUpdateListeners.add(listener);
        return () => {
            this.timeUpdateListeners.delete(listener);
        };
    }

    private notifyTimeUpdate(): void {
        for (const listener of this.timeUpdateListeners) {
            listener(this.cachedCurrentTime);
        }
    }

    getCurrentTime(): Promise<number> {
        return Promise.resolve(this.cachedCurrentTime);
    }

    getDuration(): Promise<number> {
        return Promise.resolve(this.cachedDuration);
    }

    /**
     * In shell mode the only "control" is reloading the iframe: `start` jumps to
     * a second, and `autoplay` starts playing from there. There is no other
     * channel.
     */
    private shellReload(timestampSec: number, autoplay: boolean): void {
        if (this.destroyed) return;
        this.cachedCurrentTime = timestampSec;
        this.notifyTimeUpdate();
        this.lastReloadAutoplay = autoplay;
        this.iframeElement.src = this.buildShellSrc(this.videoId, timestampSec, autoplay);
    }

    /** Shell mode has no real control channel; the UI uses this to hide buttons. */
    isShellMode(): boolean {
        return this.shellMode;
    }

    play(): Promise<void> {
        if (this.shellMode) {
            // The last reload carried autoplay, so the player starts on its own; do not reload again.
            if (this.lastReloadAutoplay) return Promise.resolve();
            this.shellReload(this.cachedCurrentTime, true);
            return Promise.resolve();
        }
        try {
            this.restoreDeferredLoadUnmute();
            this.sendCommand('playVideo');
        } catch (err) {
            console.error('Error playing video:', err);
        }
        return Promise.resolve();
    }

    pause(): Promise<void> {
        // Shell mode cannot pause (no postMessage channel) and must not reload --
        // a reload would drag the picture back to the last seek position. Pausing
        // is left to YouTube's own controls.
        if (this.shellMode) return Promise.resolve();
        try {
            this.sendCommand('pauseVideo');
        } catch (err) {
            console.error('Error pausing video:', err);
        }
        return Promise.resolve();
    }

    /**
     * In shell mode this sends no autoplay: whether playback starts after the
     * jump is the reader's "click a timestamp to play" switch decision, not the
     * player's. The cost must be stated plainly: the shell has no pause channel,
     * so "jump to that frame and hold" is impossible -- a reload without autoplay
     * can only stop on the cover image. That is a hard limit of the shell
     * approach, not something this method can work around.
     */
    async seekAndPause(timestampSec: number, isValid?: () => boolean): Promise<void> {
        if (this.shellMode) {
            if (this.destroyed || (isValid !== undefined && !isValid())) return;
            this.shellReload(timestampSec, false);
            return;
        }

        const generation = this.operationGeneration;
        const isCurrent = () =>
            !this.destroyed
            && generation === this.operationGeneration
            && (isValid === undefined || isValid());

        await this.seek(timestampSec, isValid);
        if (!isCurrent() || !this.isReady()) return;

        const state = this.cachedPlayerState;

        // If video is already playing/buffering, pause immediately.
        if (state === YT_STATE.PLAYING || state === YT_STATE.BUFFERING) {
            this.sendCommand('pauseVideo');
            return;
        }

        // State ended or paused are safe to pause directly as well.
        if (state === YT_STATE.PAUSED || state === YT_STATE.ENDED) {
            this.sendCommand('pauseVideo');
            return;
        }

        // Unstarted / cued: wait for the player to actually start playing before pausing,
        // so we never call pauseVideo() while the iframe is still initializing (which
        // breaks controls on mobile WebViews).
        if (state === YT_STATE.UNSTARTED || state === YT_STATE.CUED) {
            await this.waitForAutoPause(timestampSec, isValid);
            return;
        }

        // Fallback
        this.sendCommand('pauseVideo');
    }

    getPlayerState(): Promise<number> {
        return Promise.resolve(this.cachedPlayerState);
    }

    private clearPendingAutoPause(resolve: boolean): void {
        if (!this.pendingAutoPause) return;
        const pending = this.pendingAutoPause;
        this.pendingAutoPause = null;
        window.clearTimeout(pending.timeoutId);
        if (pending.restoreMute) {
            this.sendCommand('unMute');
        }
        if (resolve) {
            pending.resolve();
        }
    }

    private async waitForAutoPause(timestampSec: number, isValid?: () => boolean): Promise<void> {
        return new Promise<void>((resolve) => {
            this.clearPendingAutoPause(true);

            let restoreMute = false;
            if (!this.cachedMuted) {
                this.sendCommand('mute');
                restoreMute = true;
            }

            const timeoutId = window.setTimeout(() => {
                // If the player never transitioned to PLAYING, just clean up and resolve.
                if (this.pendingAutoPause?.timeoutId === timeoutId) {
                    this.clearPendingAutoPause(true);
                }
            }, 2000);

            this.pendingAutoPause = {
                timestamp: timestampSec,
                resolve,
                timeoutId,
                restoreMute,
                isValid,
            };
        });
    }

    private handleStateChange(state: number): void {
        if (!this.pendingAutoPause) return;
        if (this.pendingAutoPause.isValid && !this.pendingAutoPause.isValid()) {
            this.clearPendingAutoPause(true);
            return;
        }

        const isPlayingState = state === YT_STATE.PLAYING;
        const isPausedState = state === YT_STATE.PAUSED || state === YT_STATE.ENDED;

        if (isPlayingState) {
            const target = this.pendingAutoPause;
            this.sendCommand('pauseVideo');
            // Ensure we stay exactly on the requested timestamp.
            this.sendCommand('seekTo', [target.timestamp, true]);
            this.clearPendingAutoPause(true);
        } else if (isPausedState) {
            this.clearPendingAutoPause(true);
        }
    }

    private handleLoadPlayerState(state: number): void {
        this.pendingLoadStateHandler?.(state);
        if (this.unmuteAfterLoadTimeout && state === YT_STATE.PLAYING) {
            // A timed-out load's delayed autoplay has started: do not let it
            // keep playing, and restore the mute we applied for loading.
            this.sendCommand('pauseVideo');
            this.sendCommand('unMute');
            this.unmuteAfterLoadTimeout = false;
        }
    }

    private restoreDeferredLoadUnmute(): void {
        if (!this.unmuteAfterLoadTimeout) return;
        this.unmuteAfterLoadTimeout = false;
        this.sendCommand('unMute');
    }
}
