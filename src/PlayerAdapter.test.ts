import { afterEach, describe, expect, it, vi } from 'vitest';
import { YouTubeIframeAdapter } from './PlayerAdapter';
import { DIRECT_VIDEO_LOAD_TIMEOUT_MS, VIDEO_LOAD_TIMEOUT_MS } from './constants';

interface ScheduledTimer {
    id: number;
    at: number;
    cb: () => void;
    interval: number | null;
}

class ManualTimers {
    private seq = 0;
    private now = 0;
    private pending: ScheduledTimer[] = [];

    setTimeout = (cb: () => void, ms = 0): number => this.schedule(cb, ms, null);
    setInterval = (cb: () => void, ms = 0): number => this.schedule(cb, ms, ms);
    clearTimeout = (id: number): void => {
        this.pending = this.pending.filter(t => t.id !== id);
    };
    clearInterval = this.clearTimeout;

    private schedule(cb: () => void, ms: number, interval: number | null): number {
        const id = ++this.seq;
        this.pending.push({ id, at: this.now + ms, cb, interval });
        return id;
    }

    private advance(ms: number): void {
        const target = this.now + ms;
        for (;;) {
            const due = this.pending
                .filter(t => t.at <= target)
                .sort((a, b) => a.at - b.at || a.id - b.id)[0];
            if (!due) break;
            this.now = due.at;
            if (due.interval !== null) {
                due.at += due.interval;
            } else {
                this.pending = this.pending.filter(t => t.id !== due.id);
            }
            due.cb();
        }
        this.now = target;
    }

    async pump(ms: number): Promise<void> {
        let elapsed = 0;
        while (elapsed < ms) {
            const step = Math.min(10, ms - elapsed);
            this.advance(step);
            elapsed += step;
            for (let i = 0; i < 3; i++) {
                await Promise.resolve();
            }
        }
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
            this.advance(0);
        }
    }
}

interface FakeIframe {
    src: string;
    sandbox: string | null;
    contentWindow: { postMessage: ReturnType<typeof vi.fn> };
    ownerDocument: { defaultView: unknown };
    listeners: Record<string, (() => void) | undefined>;
    addEventListener: (event: string, cb: () => void) => void;
    setAttribute: (name: string, value: string) => void;
    removeAttribute: (name: string) => void;
}

interface FakeWindow {
    listeners: Map<string, Set<(event: unknown) => void>>;
    addEventListener(type: string, cb: (event: unknown) => void): void;
    removeEventListener(type: string, cb: (event: unknown) => void): void;
    dispatch(type: string, event: unknown): void;
    setTimeout: ManualTimers['setTimeout'];
    clearTimeout: ManualTimers['clearTimeout'];
    setInterval: ManualTimers['setInterval'];
    clearInterval: ManualTimers['clearInterval'];
}

interface Harness {
    win: FakeWindow;
    timers: ManualTimers;
    iframe: FakeIframe;
    adapter: YouTubeIframeAdapter;
    onReady: ReturnType<typeof vi.fn>;
    onError: ReturnType<typeof vi.fn>;
    onLoadProgress: ReturnType<typeof vi.fn>;
    commands(): { func: string; args: unknown[] }[];
    deliver(data: unknown): void;
    fireIframeLoad(): void;
    deliverState(state: number): void;
    deliverInfo(info: Record<string, unknown>): void;
}

function makeHarness(shellMode = false, proxyShellUrl?: string): Harness {
    const timers = new ManualTimers();
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const win: FakeWindow = {
        listeners,
        addEventListener(type, cb) {
            let set = listeners.get(type);
            if (!set) {
                set = new Set();
                listeners.set(type, set);
            }
            set.add(cb);
        },
        removeEventListener(type, cb) {
            listeners.get(type)?.delete(cb);
        },
        dispatch(type, event) {
            listeners.get(type)?.forEach(cb => cb(event));
        },
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        setInterval: timers.setInterval,
        clearInterval: timers.clearInterval,
    };
    vi.stubGlobal('window', win);
    const contentWindow = { postMessage: vi.fn() };
    const iframe: FakeIframe = {
        src: '',
        sandbox: null,
        contentWindow,
        ownerDocument: { defaultView: win },
        listeners: {},
        addEventListener(event, cb) {
            iframe.listeners[event] = cb;
        },
        setAttribute(name, value) {
            if (name === 'sandbox') iframe.sandbox = value;
        },
        removeAttribute(name) {
            if (name === 'sandbox') iframe.sandbox = null;
        },
    };
    const onReady = vi.fn();
    const onError = vi.fn();
    const onLoadProgress = vi.fn();
    const adapter = new YouTubeIframeAdapter(
        iframe as unknown as HTMLIFrameElement,
        'videoA000000',
        onReady,
        onError,
        {
            shellMode,
            ...(proxyShellUrl === undefined ? {} : { proxyShellUrl }),
            onLoadProgress,
        },
    );
    const commands = () => contentWindow.postMessage.mock.calls
        .map(call => JSON.parse(call[0] as string) as { event: string; func: string; args: unknown[] })
        .filter(msg => msg.event === 'command')
        .map(msg => ({ func: msg.func, args: msg.args }));
    return {
        win,
        timers,
        iframe,
        adapter,
        onReady,
        onError,
        onLoadProgress,
        commands,
        deliver(data) {
            win.dispatch('message', { source: contentWindow, data: JSON.stringify(data) });
        },
        fireIframeLoad() {
            iframe.listeners.load?.();
        },
        deliverState(state) {
            this.deliver({ event: 'onStateChange', info: state });
        },
        deliverInfo(info) {
            this.deliver({ event: 'infoDelivery', info });
        },
    };
}

const STATE = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

async function readyAdapter(): Promise<Harness> {
    const h = makeHarness();
    h.fireIframeLoad();
    h.deliver({ event: 'onReady' });
    expect(h.onReady).toHaveBeenCalledTimes(1);
    await h.timers.pump(0);
    return h;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('YouTubeIframeAdapter command dispatch', () => {
    it('does not post commands after destroy', async () => {
        const h = await readyAdapter();
        h.adapter.destroy();
        const before = h.iframe.contentWindow.postMessage.mock.calls.length;
        await h.adapter.play();
        await h.adapter.pause();
        await h.adapter.seek(10);
        expect(h.iframe.contentWindow.postMessage.mock.calls.length).toBe(before);
    });
});

describe('YouTubeIframeAdapter load cancellation', () => {
    it('loads, pauses autoplay, restores mute and resolves', async () => {
        const h = await readyAdapter();
        const pending = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(0);
        h.deliverState(STATE.PLAYING);
        await h.timers.pump(150);
        await expect(pending).resolves.toBeUndefined();
        const funcs = h.commands().map(c => c.func);
        expect(h.commands()).toContainEqual({ func: 'loadVideoById', args: ['videoB000000'] });
        expect(funcs).toContain('mute');
        expect(funcs).toContain('pauseVideo');
        expect(funcs).toContain('unMute');
    });

    it('a newer load settles the earlier load without stale commands', async () => {
        const h = await readyAdapter();
        const first = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(0);
        const second = h.adapter.loadVideo('videoC000000');
        await expect(first).resolves.toBeUndefined();
        await h.timers.pump(0);
        h.deliverState(STATE.PLAYING);
        await h.timers.pump(150);
        await expect(second).resolves.toBeUndefined();
        const loads = h.commands().filter(c => c.func === 'loadVideoById');
        expect(loads).toContainEqual({ func: 'loadVideoById', args: ['videoB000000'] });
        expect(loads).toContainEqual({ func: 'loadVideoById', args: ['videoC000000'] });
        expect(h.commands().filter(c => c.func === 'pauseVideo')).toHaveLength(1);
    });

    it('destroy settles a pending load and suppresses late pause', async () => {
        const h = await readyAdapter();
        const pending = h.adapter.loadVideo('videoB000000');
        h.adapter.destroy();
        await expect(pending).resolves.toBeUndefined();
        const before = h.iframe.contentWindow.postMessage.mock.calls.length;
        await h.timers.pump(200);
        expect(h.iframe.contentWindow.postMessage.mock.calls.length).toBe(before);
    });
});

describe('YouTubeIframeAdapter event-driven load readiness', () => {
    it('resolves on an infoDelivery PLAYING, pausing and unmuting', async () => {
        const h = await readyAdapter();
        const pending = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(0);
        h.deliverInfo({ playerState: STATE.PLAYING });
        await expect(pending).resolves.toBeUndefined();
        expect(h.commands()).toContainEqual({ func: 'pauseVideo', args: [] });
        expect(h.commands()).toContainEqual({ func: 'unMute', args: [] });
    });

    it('times out direct embeds at the 5s fallback', async () => {
        const h = await readyAdapter();
        let resolved = false;
        const pending = h.adapter.loadVideo('videoB000000').then(() => { resolved = true; });
        await h.timers.pump(0);
        await h.timers.pump(DIRECT_VIDEO_LOAD_TIMEOUT_MS - 1);
        expect(resolved).toBe(false);
        await h.timers.pump(1);
        await pending;
        expect(resolved).toBe(true);
        // Timed out before PLAYING: stay muted so a late autoplay is silent.
        expect(h.commands().map(c => c.func)).not.toContain('unMute');
    });

    it('rejects immediately when YouTube reports an auth error', async () => {
        const h = await readyAdapter();
        const pending = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(0);
        h.deliverInfo({ playerState: STATE.UNSTARTED, videoData: { errorCode: 'auth' } });
        await expect(pending).rejects.toThrow('auth');
    });

    it('forwards an auth error when no load is pending', async () => {
        const h = await readyAdapter();
        h.deliverInfo({ playerState: STATE.UNSTARTED, videoData: { errorCode: 'auth' } });
        expect(h.onError).toHaveBeenCalledWith('auth');
    });

    it('reports ad playback progress once without settling the load', async () => {
        const h = await readyAdapter();
        let resolved = false;
        const pending = h.adapter.loadVideo('videoB000000').then(() => { resolved = true; });
        await h.timers.pump(0);
        h.deliverInfo({ currentTime: 0 });
        expect(h.onLoadProgress).not.toHaveBeenCalled();
        h.deliverInfo({ currentTime: 0.5 });
        expect(h.onLoadProgress).toHaveBeenCalledTimes(1);
        expect(resolved).toBe(false);
        h.deliverInfo({ currentTime: 1.2 });
        expect(h.onLoadProgress).toHaveBeenCalledTimes(1);
        h.deliverInfo({ playerState: STATE.PLAYING });
        await pending;
        expect(resolved).toBe(true);
        h.deliverInfo({ currentTime: 2 });
        expect(h.onLoadProgress).toHaveBeenCalledTimes(1);
    });

    it('pauses and unmutes a timed-out load when PLAYING finally arrives', async () => {
        const h = await readyAdapter();
        const pending = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(0);
        await h.timers.pump(DIRECT_VIDEO_LOAD_TIMEOUT_MS);
        await pending;
        h.deliverInfo({ playerState: STATE.PLAYING });
        const funcs = h.commands().map(c => c.func);
        expect(funcs.slice(-2)).toEqual(['pauseVideo', 'unMute']);
    });

    it('lets an explicit play take over the deferred unmute', async () => {
        const h = await readyAdapter();
        const pending = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(0);
        await h.timers.pump(DIRECT_VIDEO_LOAD_TIMEOUT_MS);
        await pending;
        const before = h.commands().length;
        await h.adapter.play();
        h.deliverState(STATE.PLAYING);
        expect(h.commands().slice(before).map(c => c.func)).toEqual(['unMute', 'playVideo']);
    });
});

describe('YouTubeIframeAdapter seek suppression', () => {
    it('retries the seek when verification shows a stale position', async () => {
        const h = await readyAdapter();
        h.deliverState(STATE.PAUSED);
        const pending = h.adapter.seek(30);
        await h.timers.pump(0);
        expect(h.commands().filter(c => c.func === 'seekTo')).toHaveLength(1);
        h.deliverInfo({ currentTime: 99 });
        await h.timers.pump(250);
        await pending;
        expect(h.commands().filter(c => c.func === 'seekTo')).toHaveLength(2);
    });

    it('suppresses the verification retry after destroy', async () => {
        const h = await readyAdapter();
        h.deliverState(STATE.PAUSED);
        const pending = h.adapter.seek(30);
        await h.timers.pump(0);
        h.deliverInfo({ currentTime: 99 });
        h.adapter.destroy();
        await h.timers.pump(250);
        await pending;
        expect(h.commands().filter(c => c.func === 'seekTo')).toHaveLength(1);
    });

    it('suppresses the verification retry after a newer load', async () => {
        const h = await readyAdapter();
        h.deliverState(STATE.PAUSED);
        const pending = h.adapter.seek(30);
        await h.timers.pump(0);
        h.deliverInfo({ currentTime: 99 });
        const load = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(250);
        await pending;
        expect(h.commands().filter(c => c.func === 'seekTo')).toHaveLength(1);
        h.adapter.destroy();
        await load;
    });

    it('a seek whose guard is invalidated mid-wait issues no commands', async () => {
        const h = await readyAdapter();
        h.deliverState(STATE.BUFFERING);
        let valid = true;
        const pending = h.adapter.seek(30, () => valid);
        await h.timers.pump(50);
        valid = false;
        h.deliverState(STATE.PAUSED);
        await h.timers.pump(1200);
        await pending;
        expect(h.commands().filter(c => c.func === 'seekTo')).toHaveLength(0);
    });

    it('a stale seek started before a load issues no commands', async () => {
        const h = await readyAdapter();
        h.deliverState(STATE.BUFFERING);
        const pending = h.adapter.seek(30);
        const load = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(1200);
        await pending;
        expect(h.commands().filter(c => c.func === 'seekTo')).toHaveLength(0);
        h.adapter.destroy();
        await load;
    });
});

describe('YouTubeIframeAdapter seekAndPause auto-pause', () => {
    async function armedAutoPause(h: Harness, isValid?: () => boolean) {
        h.deliverState(STATE.CUED);
        const pending = h.adapter.seekAndPause(42, isValid);
        await h.timers.pump(250);
        return { pending };
    }

    it('pauses and re-seeks when the player reaches PLAYING', async () => {
        const h = await readyAdapter();
        const { pending } = await armedAutoPause(h);
        h.deliverState(STATE.PLAYING);
        await pending;
        const funcs = h.commands().map(c => c.func);
        expect(funcs.filter(f => f === 'pauseVideo')).toHaveLength(1);
        expect(h.commands()).toContainEqual({ func: 'seekTo', args: [42, true] });
        expect(funcs[funcs.length - 1]).toBe('unMute');
    });

    it('destroy resolves the pending auto-pause and stops commands', async () => {
        const h = await readyAdapter();
        const { pending } = await armedAutoPause(h);
        h.adapter.destroy();
        await expect(pending).resolves.toBeUndefined();
        const before = h.iframe.contentWindow.postMessage.mock.calls.length;
        await h.timers.pump(250);
        expect(h.iframe.contentWindow.postMessage.mock.calls.length).toBe(before);
        const funcs = h.commands().map(c => c.func);
        expect(funcs).toContain('mute');
        expect(funcs).not.toContain('pauseVideo');
    });

    it('a newer load resolves the pending auto-pause and late PLAYING pauses nothing extra', async () => {
        const h = await readyAdapter();
        const { pending } = await armedAutoPause(h);
        const load = h.adapter.loadVideo('videoB000000');
        await expect(pending).resolves.toBeUndefined();
        expect(h.commands().map(c => c.func)).toContain('unMute');
        h.deliverState(STATE.PLAYING);
        await h.timers.pump(150);
        await load;
        expect(h.commands().filter(c => c.func === 'pauseVideo')).toHaveLength(1);
    });

    it('a superseding seekAndPause resolves the earlier pending auto-pause', async () => {
        const h = await readyAdapter();
        h.deliverState(STATE.CUED);
        const first = h.adapter.seekAndPause(10);
        await h.timers.pump(250);
        const second = h.adapter.seekAndPause(20);
        await h.timers.pump(250);
        await expect(first).resolves.toBeUndefined();
        h.deliverState(STATE.PLAYING);
        await second;
        const seeks = h.commands().filter(c => c.func === 'seekTo');
        expect(seeks.filter(c => c.args[0] === 10)).toHaveLength(1);
        expect(h.commands().map(c => c.func).filter(f => f === 'pauseVideo')).toHaveLength(1);
    });

    it('an invalidated guard resolves the pending auto-pause without pause commands', async () => {
        const h = await readyAdapter();
        let valid = true;
        const { pending } = await armedAutoPause(h, () => valid);
        valid = false;
        h.deliverState(STATE.PLAYING);
        await pending;
        expect(h.commands().map(c => c.func)).not.toContain('pauseVideo');
    });
});

describe('YouTubeIframeAdapter self-hosted proxy shell', () => {
    const SHELL = 'https://shell.example.com/youtnote-shell.html?sh=2';

    function shellMessages(
        h: Harness,
    ): { event?: string; v?: string; func?: string; args?: unknown[] }[] {
        return h.iframe.contentWindow.postMessage.mock.calls.map(
            call => JSON.parse(call[0] as string) as {
                event?: string;
                v?: string;
                func?: string;
                args?: unknown[];
            },
        );
    }

    it('points the iframe at the proxy shell without the video id', () => {
        const h = makeHarness(false, SHELL);
        expect(h.iframe.src).toBe(SHELL);
        expect(h.iframe.src).not.toContain('videoA000000');
        expect(h.commands()).toHaveLength(0);
    });

    it('sandboxes the proxy shell', () => {
        const h = makeHarness(false, SHELL);
        expect(h.iframe.sandbox).toBe('allow-scripts allow-same-origin');
    });

    it('removes the sandbox when falling back to the built-in shell', async () => {
        const h = makeHarness(false, SHELL);
        expect(h.iframe.sandbox).toBe('allow-scripts allow-same-origin');
        await h.timers.pump(5000);
        expect(h.iframe.src).toContain('https://releases.obsidian.md/youtube?v=videoA000000');
        expect(h.iframe.sandbox).toBeNull();
    });

    it('leaves direct embeds and the built-in iOS shell unsandboxed', () => {
        expect(makeHarness().iframe.sandbox).toBeNull();
        expect(makeHarness(true).iframe.sandbox).toBeNull();
    });

    it('does not post anything on the outer iframe load', () => {
        const h = makeHarness(false, SHELL);
        h.fireIframeLoad();
        expect(h.iframe.contentWindow.postMessage).not.toHaveBeenCalled();
    });

    it('sends the video id to the shell origin once the shell reports ready', () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        expect(h.iframe.contentWindow.postMessage).toHaveBeenCalledTimes(1);
        const call = h.iframe.contentWindow.postMessage.mock.calls[0];
        expect(call[1]).toBe('https://shell.example.com');
        expect(JSON.parse(call[0] as string)).toEqual({
            event: 'youtnote-shell-load',
            v: 'videoA000000',
        });
    });

    it('does not send the video id twice when the shell reports ready again', () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        h.deliver({ event: 'youtnote-shell-ready' });
        const loads = shellMessages(h).filter(m => m.event === 'youtnote-shell-load');
        expect(loads).toHaveLength(1);
    });

    it('registers listening once the inner player reports ready', () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        h.deliver({ event: 'youtnote-shell-mounted' });
        h.iframe.contentWindow.postMessage.mockClear();
        h.deliver({ event: 'youtnote-shell-player-ready' });
        expect(h.iframe.contentWindow.postMessage).toHaveBeenCalledTimes(1);
        const call = h.iframe.contentWindow.postMessage.mock.calls[0];
        expect(call[1]).toBe('https://shell.example.com');
        expect(JSON.parse(call[0] as string)).toMatchObject({ event: 'listening' });
    });

    it('falls back when the shell never reports ready', async () => {
        const h = makeHarness(false, SHELL);
        await h.timers.pump(5000);
        expect(h.iframe.src).toContain('https://releases.obsidian.md/youtube?v=videoA000000');
        await h.timers.pump(0);
        expect(h.onReady).toHaveBeenCalledTimes(1);
    });

    it('falls back when the shell reports ready but never mounts the player', async () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        await h.timers.pump(5000);
        expect(h.iframe.src).toContain('https://releases.obsidian.md/youtube?v=videoA000000');
        await h.timers.pump(0);
        expect(h.onReady).toHaveBeenCalledTimes(1);
    });

    it('keeps the proxy shell when the player confirms mounting in time', async () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        h.deliver({ event: 'youtnote-shell-mounted' });
        await h.timers.pump(5000);
        expect(h.iframe.src).toBe(SHELL);
        expect(h.onReady).not.toHaveBeenCalled();
    });

    it('does not fall back after destroy', async () => {
        const h = makeHarness(false, SHELL);
        h.adapter.destroy();
        await h.timers.pump(5000);
        expect(h.iframe.src).toBe(SHELL);
    });

    it('does not fall back after destroy while waiting for the player to mount', async () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        h.adapter.destroy();
        await h.timers.pump(5000);
        expect(h.iframe.src).toBe(SHELL);
    });

    it('switches videos over the bridge without reloading the shell', async () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        h.deliver({ event: 'youtnote-shell-mounted' });
        h.deliver({ event: 'youtnote-shell-player-ready' });
        h.deliver({ event: 'onReady' });
        const pending = h.adapter.loadVideo('videoB000000');
        await h.timers.pump(0);
        expect(h.iframe.src).toBe(SHELL);
        expect(h.commands()).toContainEqual({ func: 'loadVideoById', args: ['videoB000000'] });
        h.deliverState(STATE.PLAYING);
        await h.timers.pump(150);
        await pending;
    });

    it('seeks over the bridge instead of reloading the iframe', async () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        h.deliver({ event: 'youtnote-shell-mounted' });
        h.deliver({ event: 'onReady' });
        const srcBefore = h.iframe.src;
        const pending = h.adapter.seek(42);
        await h.timers.pump(0);
        expect(h.iframe.src).toBe(srcBefore);
        expect(h.commands().some(command => command.func === 'seekTo')).toBe(true);
        h.deliverInfo({ currentTime: 42 });
        await h.timers.pump(250);
        await pending;
    });

    it('keeps the longer shell load timeout over the direct-embed fallback', async () => {
        const h = makeHarness(false, SHELL);
        h.deliver({ event: 'youtnote-shell-ready' });
        h.deliver({ event: 'youtnote-shell-mounted' });
        h.deliver({ event: 'youtnote-shell-player-ready' });
        h.deliver({ event: 'onReady' });
        let resolved = false;
        const pending = h.adapter.loadVideo('videoB000000').then(() => { resolved = true; });
        await h.timers.pump(0);
        await h.timers.pump(DIRECT_VIDEO_LOAD_TIMEOUT_MS);
        expect(resolved).toBe(false);
        await h.timers.pump(VIDEO_LOAD_TIMEOUT_MS - DIRECT_VIDEO_LOAD_TIMEOUT_MS);
        await pending;
        expect(resolved).toBe(true);
    });
});

describe('YouTubeIframeAdapter iOS shell mode', () => {
    it('points the iframe at the Obsidian shell and reports ready without any message', async () => {
        const h = makeHarness(true);
        expect(h.iframe.src).toBe(
            'https://releases.obsidian.md/youtube?v=videoA000000&playsinline=1&rel=0',
        );
        await h.timers.pump(0);
        expect(h.onReady).toHaveBeenCalledTimes(1);
        expect(h.commands()).toHaveLength(0);
    });

    it('seeks by reloading the shell with a start position instead of posting', async () => {
        const h = makeHarness(true);
        await h.timers.pump(0);
        await h.adapter.seek(125);
        expect(h.iframe.src).toContain('start=125');
        expect(h.iframe.src).toContain('autoplay=1');
        expect(h.commands()).toHaveLength(0);
        await expect(h.adapter.getCurrentTime()).resolves.toBe(125);
    });

    it('seekAndPause reloads without autoplay, leaving the play decision to the setting', async () => {
        const h = makeHarness(true);
        await h.timers.pump(0);
        await h.adapter.seekAndPause(42);
        expect(h.iframe.src).toContain('start=42');
        expect(h.iframe.src).not.toContain('autoplay');
    });

    it('play after an autoplay reload does not reload a second time', async () => {
        const h = makeHarness(true);
        await h.timers.pump(0);
        await h.adapter.seek(42);
        const afterSeek = h.iframe.src;
        await h.adapter.play();
        expect(h.iframe.src).toBe(afterSeek);
    });

    it('loadVideo reuses the shell for the same id and reloads for a new one', async () => {
        const h = makeHarness(true);
        await h.timers.pump(0);
        const before = h.iframe.src;
        await h.adapter.loadVideo('videoA000000');
        expect(h.iframe.src).toBe(before);
        await h.adapter.loadVideo('videoB111111');
        expect(h.iframe.src).toContain('v=videoB111111');
    });

    it('reports no duration because the shell has no back channel', async () => {
        const h = makeHarness(true);
        await expect(h.adapter.getDuration()).resolves.toBe(0);
    });
});
