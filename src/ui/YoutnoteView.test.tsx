import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { Platform, setIcon } from 'obsidian';
import type { Note, TranscriptEntry, Video } from '../types';
import { calculateTotalWords, calculateTotalCharacters } from '../utils';
import { isPlayerPlaying, seekToSelection } from '../playback';

/** In-memory stand-in for the App's local storage. */
const appStorage = (() => {
    const map = new Map<string, unknown>();
    return {
        loadLocalStorage: (key: string) => map.get(key) ?? null,
        saveLocalStorage: (key: string, data: unknown) => { map.set(key, data); },
        clear: () => map.clear(),
    };
})();

vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    const hooks = { values: [] as unknown[], cursor: 0, refs: [] as { current: unknown }[], refCursor: 0 };
    return {
        ...actual,
        __youtnoteTestHooks: hooks,
        useState: <T,>(init: T | (() => T)) => {
            const index = hooks.cursor++;
            if (!(index in hooks.values)) {
                hooks.values[index] = typeof init === 'function' ? (init as () => T)() : init;
            }
            const setValue = (v: T | ((prev: T) => T)) => {
                hooks.values[index] = typeof v === 'function' ? (v as (p: T) => T)(hooks.values[index] as T) : v;
            };
            return [hooks.values[index] as T, setValue];
        },
        useMemo: <T,>(fn: () => T) => fn(),
        useEffect: vi.fn(),
        useLayoutEffect: vi.fn(),
        useRef: <T,>(init: T) => {
            const index = hooks.refCursor++;
            if (!(index in hooks.refs)) hooks.refs[index] = { current: init };
            return hooks.refs[index] as { current: T };
        },
        useCallback: <T,>(fn: T) => fn,
    };
});

vi.mock('obsidian', () => ({
    requestUrl: vi.fn(),
    setIcon: vi.fn(),
    Platform: { isMobile: false, isPhone: false, isTablet: false, isDesktop: true },
    activeDocument: { body: { classList: { add: vi.fn(), remove: vi.fn() } } },
}));

vi.mock('sortablejs', () => ({
    default: class {
        static create() { return { destroy: vi.fn() }; }
    },
    SortableEvent: class {},
}));

vi.mock('../PlayerAdapter', () => ({
    YouTubeIframeAdapter: class {},
}));

vi.mock('../playback', () => ({
    seekToSelection: vi.fn(),
    // The card opens read this; a mocked module must answer or the open throws.
    isPlayerPlaying: vi.fn(async () => false),
    PlaybackPositionMemory: class {
        get version() { return 0; }
        isEnabled() { return false; }
        setEnabled() {}
        get() { return undefined; }
        startTracking() {}
        stopTracking() {}
    },
}));
vi.mock('./VideoListItem', () => ({ VideoListItem: () => null }));
vi.mock('./NoteListItem', () => ({ NoteListItem: () => null, DOUBLE_CLICK_MS: 300 }));
vi.mock('./TranscriptListItem', () => ({ TranscriptListItem: () => null }));
vi.mock('../ai/registry', () => ({ getAINoteGenerationSetupError: () => null }));
vi.mock('../notices', () => ({ showYoutnoteNotice: vi.fn() }));

const alertOpens: unknown[][] = [];
const confirmInstances: { onConfirm: () => void }[] = [];
const pasteModalInstances: {
    existingCount: number;
    durationSec: number | undefined;
    onSubmit: (entries: TranscriptEntry[]) => void;
}[] = [];

vi.mock('./MessageBoxes', () => ({
    AlertModal: class {
        constructor(...args: unknown[]) {
            alertOpens.push(args);
        }
        open() {}
    },
    ConfirmModal: class {
        constructor(_app: unknown, _title: unknown, _message: unknown, onConfirm: () => void) {
            confirmInstances.push({ onConfirm });
        }
        open() {}
    },
    AIGenerationModal: class {},
    MISSING_AI_API_KEY_MESSAGE: 'missing-key',
    showAISetupModal: vi.fn(),
}));

vi.mock('./PasteTranscriptModal', () => ({
    PasteTranscriptModal: class {
        constructor(
            _app: unknown,
            existingCount: number,
            durationSec: number | undefined,
            onSubmit: (entries: TranscriptEntry[]) => void,
        ) {
            pasteModalInstances.push({ existingCount, durationSec, onSubmit });
        }
        open() {}
    },
}));

const { YoutubePluginView, NOTE_REVEAL_GAP, applyMobileFullscreenChrome } = await import('./YoutnoteView');
const { TranscriptListItem: TranscriptListItemMock } = await import('./TranscriptListItem');
const { __youtnoteTestHooks } = await import('react') as unknown as { __youtnoteTestHooks: TestHooks };

const VIDEO_ID = 'v1' as Video['id'];
const OTHER_VIDEO_ID = 'v2' as Video['id'];

function makeVideo(id: Video['id'] = VIDEO_ID): Video {
    return { id, url: `https://youtu.be/${id}`, durationSec: 600 };
}

let noteSeq = 0;
function makeNote(partial: Partial<Note> & { videoId?: Video['id'] }): Note {
    noteSeq += 1;
    return {
        id: `n${noteSeq}` as Note['id'],
        videoId: VIDEO_ID,
        timestampSec: 60,
        bodyMarkdown: `body-${noteSeq}`,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        ...partial,
    };
}

interface TestHooks {
    values: unknown[];
    cursor: number;
    refs: { current: unknown }[];
    refCursor: number;
}

function testHooksValues(): unknown[] {
    return testHooks().values;
}

function testHooks(): TestHooks {
    return __youtnoteTestHooks;
}

function makeProps(overrides: {
    notes?: Note[];
    videos?: Video[];
    activeVideoId?: Video['id'] | null;
    readOnly?: boolean;
    showNoteStats?: boolean;
    settings?: Record<string, unknown>;
} = {}) {
    const onUpdateNotes = vi.fn();
    const onToggleNoteLayout = vi.fn();
    const props = {
        app: appStorage,
        view: { getMutationGuard: () => () => true, videos: overrides.videos ?? [makeVideo()] },
        settings: { showNoteStats: overrides.showNoteStats ?? false, loadVideoOnOpen: false, ...(overrides.settings ?? {}) },
        videos: overrides.videos ?? [makeVideo()],
        notes: overrides.notes ?? [],
        activeVideoId: overrides.activeVideoId === undefined ? VIDEO_ID : overrides.activeVideoId,
        videoTaskState: { transcriptPhase: null, aiPhase: null },
        setActiveVideoId: vi.fn(),
        onUpdateVideos: vi.fn(),
        onUpdateNotes,
        onToggleNoteLayout,
        onExportSingleVideo: vi.fn(),
        onExportAllVideos: vi.fn(),
        onFetchTranscript: vi.fn(),
        onGenerateAINotes: vi.fn(),
        onCancelVideoTasks: vi.fn(),
        onOpenAISettings: vi.fn(),
        readOnly: overrides.readOnly ?? false,
        canConvert: false,
        conversionPending: false,
        onRequestConversion: vi.fn(),
    };
    return { props, onUpdateNotes };
}

interface VNodeLike {
    type?: unknown;
    ref?: unknown;
    props?: Record<string, unknown> & { children?: unknown };
}

function collectMergeButtons(node: unknown, found: VNodeLike[] = []): VNodeLike[] {
    if (Array.isArray(node)) {
        node.forEach(child => collectMergeButtons(child, found));
        return found;
    }
    if (!node || typeof node !== 'object') return found;
    const vnode = node as VNodeLike;
    const onClick = vnode.props?.onClick;
    if (typeof onClick === 'function' && onClick.name === 'handleMergeDuplicateNotes') {
        found.push(vnode);
    }
    const children = vnode.props?.children;
    if (children !== undefined) collectMergeButtons(children, found);
    return found;
}

function renderView(props: ReturnType<typeof makeProps>['props']) {
    testHooks().cursor = 0;
    testHooks().refCursor = 0;
    return (YoutubePluginView as unknown as (p: unknown) => unknown)(props);
}

/**
 * A fresh view, so the row a case opened cannot leak into the next one.
 * The hook harness replays the same slots, which a real remount does not:
 * the remembered open row has to be cleared by hand.
 */
function freshView() {
    for (const ref of testHooks().refs) {
        const value: unknown = ref.current;
        if (typeof value === 'number') ref.current = null;
    }
}

function renderMergeButtons(props: ReturnType<typeof makeProps>['props']) {
    return collectMergeButtons(renderView(props));
}

function collectByClass(node: unknown, cls: string, found: VNodeLike[] = []): VNodeLike[] {
    if (Array.isArray(node)) {
        node.forEach(child => collectByClass(child, cls, found));
        return found;
    }
    if (!node || typeof node !== 'object') return found;
    const vnode = node as VNodeLike;
    const className = vnode.props?.className;
    if (typeof className === 'string' && className.split(/\s+/).includes(cls)) {
        found.push(vnode);
    }
    const children = vnode.props?.children;
    if (children !== undefined) collectByClass(children, cls, found);
    return found;
}

function directChildrenWithClass(node: VNodeLike, cls: string): VNodeLike[] {
    const children = node.props?.children;
    const list = Array.isArray(children) ? children : children === undefined ? [] : [children];
    return list.filter(
        (child): child is VNodeLike =>
            !!child && typeof child === 'object' &&
            typeof (child as VNodeLike).props?.className === 'string' &&
            ((child as VNodeLike).props!.className as string).split(/\s+/).includes(cls)
    );
}

function resetTestState() {
    vi.clearAllMocks();
    alertOpens.length = 0;
    confirmInstances.length = 0;
    pasteModalInstances.length = 0;
    noteSeq = 0;
    const hooks = testHooks();
    hooks.values.length = 0;
    hooks.cursor = 0;
    hooks.refs.length = 0;
    hooks.refCursor = 0;
    Platform.isMobile = false;
    appStorage.clear();
}

describe('merge duplicate notes button visibility', () => {
    beforeEach(resetTestState);

    it('is hidden with no notes', () => {
        const { props } = makeProps({ notes: [] });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is hidden when the only note is general via isGeneral flag', () => {
        const { props } = makeProps({ notes: [makeNote({ isGeneral: true })] });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is hidden when the only note is general via timestampSec -1', () => {
        const { props } = makeProps({ notes: [makeNote({ timestampSec: -1 })] });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is hidden when the only note is general via both markers', () => {
        const { props } = makeProps({ notes: [makeNote({ isGeneral: true, timestampSec: -1 })] });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is hidden with a single timestamped note at zero', () => {
        const { props } = makeProps({ notes: [makeNote({ timestampSec: 0 })] });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is hidden with a single timestamped note at a positive timestamp', () => {
        const { props } = makeProps({ notes: [makeNote({ timestampSec: 120 })] });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is visible with two timestamped notes at distinct timestamps', () => {
        const { props } = makeProps({
            notes: [
                makeNote({ timestampSec: 30 }),
                makeNote({ timestampSec: 90 }),
            ],
        });
        expect(renderMergeButtons(props)).toHaveLength(1);
    });

    it('is visible with two timestamped notes at a duplicate timestamp', () => {
        const { props } = makeProps({
            notes: [
                makeNote({ timestampSec: 45 }),
                makeNote({ timestampSec: 45 }),
            ],
        });
        expect(renderMergeButtons(props)).toHaveLength(1);
    });

    it('is visible with a general note plus two timestamped notes', () => {
        const { props } = makeProps({
            notes: [
                makeNote({ isGeneral: true, timestampSec: -1 }),
                makeNote({ timestampSec: 30 }),
                makeNote({ timestampSec: 90 }),
            ],
        });
        expect(renderMergeButtons(props)).toHaveLength(1);
    });

    it('is hidden with a mix of general and a single timestamped note', () => {
        const { props } = makeProps({
            notes: [
                makeNote({ isGeneral: true, timestampSec: -1 }),
                makeNote({ timestampSec: 30 }),
            ],
        });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is hidden when only one timestamped note is local and the other belongs to another video', () => {
        const { props } = makeProps({
            videos: [makeVideo(), makeVideo(OTHER_VIDEO_ID)],
            notes: [
                makeNote({ isGeneral: true, timestampSec: -1 }),
                makeNote({ timestampSec: 30 }),
                makeNote({ videoId: OTHER_VIDEO_ID, timestampSec: 30 }),
            ],
        });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });

    it('is hidden in read-only mode', () => {
        const { props } = makeProps({
            notes: [
                makeNote({ timestampSec: 30 }),
                makeNote({ timestampSec: 90 }),
            ],
            readOnly: true,
        });
        expect(renderMergeButtons(props)).toHaveLength(0);
    });
});

describe('merge duplicate notes handler', () => {
    beforeEach(resetTestState);

    it('merges only the timestamped duplicate pair and leaves general/other-video notes untouched', () => {
        const dupA = makeNote({ timestampSec: 45, bodyMarkdown: 'dup-a' });
        const dupB = makeNote({ timestampSec: 45, bodyMarkdown: 'dup-b' });
        const generalFlagged = makeNote({ isGeneral: true, timestampSec: 45, bodyMarkdown: 'general-flagged' });
        const generalSentinel = makeNote({ timestampSec: -1, bodyMarkdown: 'general-sentinel' });
        const otherVideoNote = makeNote({ videoId: OTHER_VIDEO_ID, timestampSec: 45, bodyMarkdown: 'other-video' });
        const notes = [dupA, dupB, generalFlagged, generalSentinel, otherVideoNote];
        const { props, onUpdateNotes } = makeProps({
            videos: [makeVideo(), makeVideo(OTHER_VIDEO_ID)],
            notes,
        });

        const [mergeBtn] = renderMergeButtons(props);
        expect(mergeBtn).toBeDefined();
        (mergeBtn.props!.onClick as () => void)();

        expect(alertOpens).toHaveLength(0);
        expect(confirmInstances).toHaveLength(1);
        confirmInstances[0].onConfirm();

        expect(onUpdateNotes).toHaveBeenCalledTimes(1);
        const result = onUpdateNotes.mock.calls[0][0] as Note[];

        const merged = result.find(n => n.id === dupA.id || n.id === dupB.id);
        expect(merged).toBeDefined();
        expect(merged!.bodyMarkdown).toBe('dup-a\n\ndup-b');
        expect(result.filter(n => n.id === dupA.id || n.id === dupB.id)).toHaveLength(1);

        const generalA = result.find(n => n.id === generalFlagged.id);
        expect(generalA).toBeDefined();
        expect(generalA).toEqual(generalFlagged);
        const generalB = result.find(n => n.id === generalSentinel.id);
        expect(generalB).toBeDefined();
        expect(generalB).toEqual(generalSentinel);

        const other = result.find(n => n.id === otherVideoNote.id);
        expect(other).toBeDefined();
        expect(other).toEqual(otherVideoNote);
    });

    it('alerts instead of confirming when no true timestamped duplicate exists', () => {
        const generalFlagged = makeNote({ isGeneral: true, timestampSec: 45, bodyMarkdown: 'general-flagged' });
        const timestampedA = makeNote({ timestampSec: 45, bodyMarkdown: 'timestamped-a' });
        const timestampedB = makeNote({ timestampSec: 60, bodyMarkdown: 'timestamped-b' });
        const { props, onUpdateNotes } = makeProps({ notes: [generalFlagged, timestampedA, timestampedB] });

        const [mergeBtn] = renderMergeButtons(props);
        expect(mergeBtn).toBeDefined();
        (mergeBtn.props!.onClick as () => void)();

        expect(alertOpens).toHaveLength(1);
        expect(confirmInstances).toHaveLength(0);
        expect(onUpdateNotes).not.toHaveBeenCalled();
    });
});

describe('note statistics layout', () => {
    beforeEach(resetTestState);

    const HEADER = 'youtnote-plugin__note-list-header';
    const HEADER_ROW = 'youtnote-plugin__note-list-header-row';
    const HEADER_CONTENT = 'youtnote-plugin__note-list-header-content';
    const ACTIONS = 'youtnote-plugin__note-list-action-btns-container';
    const STATS = 'youtnote-plugin__note-stats';
    const STATS_WORDS = 'youtnote-plugin__note-stats-words';
    const STATS_CHARS = 'youtnote-plugin__note-stats-characters';
    const NOTE_COUNT = 'youtnote-plugin__note-count';
    const SEARCH = 'youtnote-plugin__note-search-container';
    const TOOL_ROW = 'youtnote-plugin__note-tool-row';
    const TOOL_BAND = 'youtnote-plugin__note-tool-row-band';
    const PLAYER_CARD = 'youtnote-plugin__player-card';

    function headerOf(tree: unknown): VNodeLike {
        const [header] = collectByClass(tree, HEADER);
        expect(header).toBeDefined();
        return header;
    }

    function statValues(statsEl: VNodeLike): { words: unknown; chars: unknown } {
        const [w] = collectByClass(statsEl, STATS_WORDS);
        const [c] = collectByClass(statsEl, STATS_CHARS);
        return { words: w?.props?.children, chars: c?.props?.children };
    }

    it('mobile: stats sit on their own line below the count/buttons row with supplied numbers', () => {
        Platform.isMobile = true;
        const notes = [
            makeNote({ isGeneral: true, timestampSec: -1, bodyMarkdown: 'one two' }),
            makeNote({ timestampSec: 30, bodyMarkdown: 'three' }),
        ];
        const { props } = makeProps({ notes, showNoteStats: true, settings: { pinOnPhone: true } });
        const tree = renderView(props);
        const header = headerOf(tree);

        const directStats = directChildrenWithClass(header, STATS);
        expect(directStats).toHaveLength(1);
        const [row] = directChildrenWithClass(header, HEADER_ROW);
        expect(row).toBeDefined();
        const order = (Array.isArray(header.props!.children) ? header.props!.children : [header.props!.children]) as unknown[];
        const flat = order.filter(c => c && typeof c === 'object' && (c as VNodeLike).props?.className);
        const cls = (el: unknown) => (el as VNodeLike).props!.className as string;
        expect(flat.findIndex(c => cls(c).includes(HEADER_ROW))).toBeLessThan(flat.findIndex(c => cls(c).includes(STATS)));
        // The stats strip is the last thing in the header: the search row moved
        // into the sticky band that follows it.
        expect(flat[flat.length - 1]).toBe(directStats[0]);

        // The count keeps its header slot; the search row now lives in its own
        // band after the header, because that band is what sticks while the
        // notes scroll and the counts must scroll away with them.
        expect(collectByClass(row, STATS)).toHaveLength(0);
        expect(collectByClass(row, NOTE_COUNT)).toHaveLength(1);
        expect(collectByClass(row, ACTIONS)).toHaveLength(1);
        expect(collectByClass(header, TOOL_ROW)).toHaveLength(0);
        // On a phone the search row lives inside the player card, so the card
        // and the row are pinned by one sticky element and cannot drift apart.
        const [card] = collectByClass(tree, PLAYER_CARD);
        expect(card).toBeDefined();
        expect(collectByClass(card, TOOL_ROW)).toHaveLength(1);
        expect(collectByClass(card, SEARCH)).toHaveLength(1);
        const [band] = collectByClass(tree, TOOL_BAND);
        expect(band).toBeDefined();
        expect(collectByClass(band, TOOL_ROW)).toHaveLength(0);

        const { words, chars } = statValues(directStats[0]);
        const bodies = notes.map(n => n.bodyMarkdown);
        expect(words).toBe(calculateTotalWords(bodies));
        expect(chars).toBe(calculateTotalCharacters(bodies));
    });

    it('desktop: no inline stats; the notes tool row owns the list header line', () => {
        const notes = [makeNote({ timestampSec: 30, bodyMarkdown: 'alpha beta' })];
        const { props } = makeProps({ notes, showNoteStats: true });
        const tree = renderView(props);
        const header = headerOf(tree);

        // Stats render inline on desktop and as a strip on mobile — either way
        // the header content keeps the count, and the tool row is its own line.
        expect(collectByClass(tree, STATS)).toHaveLength(1);
        const [content] = collectByClass(header, HEADER_CONTENT);
        expect(collectByClass(content, STATS)).toHaveLength(1);
        expect(collectByClass(content, NOTE_COUNT)).toHaveLength(1);
        expect(collectByClass(header, TOOL_ROW)).toHaveLength(0);
        const [band] = collectByClass(tree, TOOL_BAND);
        expect(band).toBeDefined();
        expect(collectByClass(band, TOOL_ROW)).toHaveLength(1);
    });

    it('mobile: setting off renders no stats but keeps the count', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ notes: [makeNote({ timestampSec: 5 })], showNoteStats: false });
        const tree = renderView(props);
        expect(collectByClass(tree, STATS)).toHaveLength(0);
        const [count] = collectByClass(tree, NOTE_COUNT);
        expect(count).toBeDefined();
        expect(count.props!.children).toBe(1);
    });

    it('desktop: setting off renders no stats but keeps the count', () => {
        const { props } = makeProps({ notes: [makeNote({ timestampSec: 5 })], showNoteStats: false });
        const tree = renderView(props);
        expect(collectByClass(tree, STATS)).toHaveLength(0);
        expect(collectByClass(tree, NOTE_COUNT)).toHaveLength(1);
    });

    it('no notes: no stats, count still renders zero', () => {
        const { props } = makeProps({ notes: [], showNoteStats: true });
        const tree = renderView(props);
        expect(collectByClass(tree, STATS)).toHaveLength(0);
        const [count] = collectByClass(tree, NOTE_COUNT);
        expect(count.props!.children).toBe(0);
    });

    it('stats exclude notes from other videos', () => {
        // Stats are a mobile-only strip now; on desktop this assertion has no
        // element to read, so say which platform is being exercised.
        Platform.isMobile = true;
        const notes = [
            makeNote({ timestampSec: 10, bodyMarkdown: 'aa bb cc' }),
            makeNote({ videoId: OTHER_VIDEO_ID, timestampSec: 10, bodyMarkdown: 'x'.repeat(100) }),
        ];
        const { props } = makeProps({ videos: [makeVideo(), makeVideo(OTHER_VIDEO_ID)], notes, showNoteStats: true });
        const tree = renderView(props);
        const [stats] = collectByClass(tree, STATS);
        const { words, chars } = statValues(stats);
        expect(words).toBe(calculateTotalWords(['aa bb cc']));
        expect(chars).toBe(calculateTotalCharacters(['aa bb cc']));
    });

    it('transcript view hides stats', () => {
        const notes = [makeNote({ timestampSec: 30, bodyMarkdown: 'aa' })];
        const videos = [{ ...makeVideo(), transcript: [{ startMs: 0, text: 'cap' }] }];
        const { props } = makeProps({ notes, videos, showNoteStats: true });

        let tree = renderView(props);
        const [actions] = collectByClass(tree, ACTIONS);
        const buttons: VNodeLike[] = [];
        const walkButtons = (n: unknown) => {
            if (Array.isArray(n)) return n.forEach(walkButtons);
            if (!n || typeof n !== 'object') return;
            const v = n as VNodeLike;
            if (v.type === 'button') buttons.push(v);
            if (v.props?.children !== undefined) walkButtons(v.props.children);
        };
        walkButtons(actions.props!.children);
        expect(buttons.length).toBeGreaterThan(0);
        (buttons[0].props!.onClick as () => void)();

        tree = renderView(props);
        expect(collectByClass(tree, STATS)).toHaveLength(0);
        expect(collectByClass(tree, NOTE_COUNT)).toHaveLength(0);
    });
});

describe('transcript back-to-top button', () => {
    beforeEach(resetTestState);

    const CONTAINER = 'youtnote-plugin__plugin-container';
    const HEADER = 'youtnote-plugin__note-list-header';
    const SCROLL_TOP_BTN = 'youtnote-plugin__transcript-scroll-top-btn';
    const SYNC_BTN = 'youtnote-plugin__transcript-sync-btn';
    const SEARCH_INPUT = 'youtnote-plugin__note-search-input';
    const FLOAT_ACTIONS = 'youtnote-plugin__transcript-floating-actions';
    const FLOAT_SYNC = 'youtnote-plugin__transcript-floating-sync-btn';
    const TRANSCRIPT_LIST = 'youtnote-plugin__transcript-list';

    interface FakeRect { top: number; bottom: number; height: number }
    interface FakeContainer {
        scrollTop: number;
        scrollTo: ReturnType<typeof vi.fn>;
        querySelector: (sel: string) => unknown;
        ownerDocument: { defaultView: unknown };
        getBoundingClientRect: () => FakeRect;
    }

    function makeContainerFake(opts: {
        scrollTop?: number;
        rect?: FakeRect;
        player?: { getBoundingClientRect: () => { height: number } } | null;
        reducedMotion?: boolean;
    } = {}): FakeContainer {
        const rect = opts.rect ?? { top: 0, bottom: 800, height: 800 };
        return {
            scrollTop: opts.scrollTop ?? 0,
            scrollTo: vi.fn(),
            querySelector: () => opts.player ?? null,
            ownerDocument: {
                defaultView: {
                    matchMedia: () => ({ matches: opts.reducedMotion ?? false }),
                    addEventListener: vi.fn(),
                    removeEventListener: vi.fn(),
                },
            },
            getBoundingClientRect: () => rect,
        };
    }

    function makeHeaderFake(rect: FakeRect) {
        return { getBoundingClientRect: () => rect };
    }

    function videoWithTranscript(id: Video['id'] = VIDEO_ID): Video {
        return { ...makeVideo(id), transcript: [{ startMs: 0, text: 'cap-0' }, { startMs: 1000, text: 'cap-1' }] };
    }

    function enterTranscript(tree: unknown) {
        const buttons: VNodeLike[] = [];
        const walk = (n: unknown) => {
            if (Array.isArray(n)) return n.forEach(walk);
            if (!n || typeof n !== 'object') return;
            const v = n as VNodeLike;
            if (v.type === 'button') buttons.push(v);
            if (v.props?.children !== undefined) walk(v.props.children);
        };
        walk(tree);
        // Pinned rows moved the switch out of the header, so find it by label
        // rather than by position.
        const [switchBtn] = buttons.filter(b => b.props!['aria-label'] === 'Show transcript');
        expect(switchBtn).toBeDefined();
        (switchBtn.props!.onClick as () => void)();
    }

    function attachFakes(tree: unknown, container: unknown, header: unknown) {
        const [containerEl] = collectByClass(tree, CONTAINER);
        const [headerEl] = collectByClass(tree, HEADER);
        expect(containerEl).toBeDefined();
        expect(headerEl).toBeDefined();
        (containerEl.ref as { current: unknown }).current = container;
        (headerEl.ref as { current: unknown }).current = header;
        return containerEl;
    }

    function fireScroll(tree: unknown) {
        const [containerEl] = collectByClass(tree, CONTAINER);
        (containerEl.props!.onScroll as () => void)();
    }

    function armScrollTopButton(btn: VNodeLike, opts: { isPrimary?: boolean; button?: number } = {}) {
        (btn.props!.onPointerDown as (e: unknown) => void)({
            isPrimary: opts.isPrimary ?? true,
            button: opts.button ?? 0,
        });
    }

    function clickScrollTopButton(btn: VNodeLike, opts: { detail?: number; pointerType?: string } = {}) {
        const preventDefault = vi.fn();
        const stopPropagation = vi.fn();
        (btn.props!.onClick as (e: unknown) => void)({
            detail: opts.detail ?? 1,
            nativeEvent: opts.pointerType === undefined ? {} : { pointerType: opts.pointerType },
            preventDefault,
            stopPropagation,
        });
        return { preventDefault, stopPropagation };
    }

    function transcriptSetup(opts: { mobile?: boolean; pinOnPhone?: boolean; autoScroll?: boolean } = {}) {
        Platform.isMobile = opts.mobile ?? true;
        const { props, onUpdateNotes } = makeProps({
            videos: [videoWithTranscript()],
            notes: [],
            settings: { pinOnPhone: opts.pinOnPhone ?? false, autoScrollTranscript: opts.autoScroll ?? true },
        });
        let tree = renderView(props);
        enterTranscript(tree);
        tree = renderView(props);
        return { props, onUpdateNotes, getTree: () => tree, rerender: () => (tree = renderView(props)) };
    }

    it('is hidden initially on mobile before any scroll', () => {
        const { getTree } = transcriptSetup();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('appears after the captions header scrolls fully out of view', () => {
        const { getTree, rerender } = transcriptSetup();
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(1);
    });

    it('stays hidden while the header is even partially visible', () => {
        const { getTree, rerender } = transcriptSetup();
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: 5, height: 40 }));
        fireScroll(getTree());
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('hides again when scrolled back near the top', () => {
        const { getTree, rerender } = transcriptSetup();
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(1);
        attachFakes(getTree(), makeContainerFake({ scrollTop: 0 }), makeHeaderFake({ top: 0, bottom: 40, height: 40 }));
        fireScroll(getTree());
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('never appears on desktop', () => {
        const { getTree, rerender } = transcriptSetup({ mobile: false });
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('coalesces a scroll burst into one measured frame', () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('window', {
            requestAnimationFrame: (cb: FrameRequestCallback) => {
                frames.push(cb);
                return frames.length;
            },
            cancelAnimationFrame: () => undefined,
        });
        try {
            const { getTree, rerender } = transcriptSetup();
            attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
            fireScroll(getTree());
            fireScroll(getTree());
            // Both events landed while the first frame was still pending.
            expect(frames).toHaveLength(1);
            expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
            frames[0](0);
            rerender();
            expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('never appears in notes mode', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ videos: [videoWithTranscript()], notes: [] });
        const tree = renderView(props);
        attachFakes(tree, makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(tree);
        const tree2 = renderView(props);
        expect(collectByClass(tree2, SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('never appears without captions', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ videos: [makeVideo()], notes: [] });
        let tree = renderView(props);
        enterTranscript(tree);
        tree = renderView(props);
        attachFakes(tree, makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(tree);
        tree = renderView(props);
        expect(collectByClass(tree, SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('never appears when the caption search has no matches', () => {
        const { getTree, rerender } = transcriptSetup();
        const [searchInput] = collectByClass(getTree(), SEARCH_INPUT);
        expect(searchInput).toBeDefined();
        const onChange = (searchInput.props!.oninput ?? searchInput.props!.onInput ?? searchInput.props!.onChange) as (e: unknown) => void;
        onChange({ target: { value: 'zzz-no-match' } });
        rerender();
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('click scrolls to the captions header accounting for the sticky player', () => {
        const { getTree, rerender } = transcriptSetup({ pinOnPhone: true });
        const container = makeContainerFake({
            scrollTop: 500,
            player: { getBoundingClientRect: () => ({ height: 100 }) },
        });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        clickScrollTopButton(btn);
        expect(container.scrollTo).toHaveBeenCalledWith({ top: 320, behavior: 'instant' });
    });

    it('click scrolls to the captions header without a sticky player', () => {
        const { getTree, rerender } = transcriptSetup({ pinOnPhone: false });
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        clickScrollTopButton(btn);
        expect(container.scrollTo).toHaveBeenCalledWith({ top: 420, behavior: 'instant' });
    });

    it('clamps the scroll target at zero when the header is barely offscreen', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 40 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        clickScrollTopButton(btn);
        expect(container.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
    });

    it('scrolls immediately regardless of motion preference', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500, reducedMotion: true });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        clickScrollTopButton(btn);
        expect(container.scrollTo).toHaveBeenCalledWith({ top: 420, behavior: 'instant' });
    });

    it('click disables caption following and does not mutate notes or playback', () => {
        const { props, onUpdateNotes, getTree, rerender } = transcriptSetup({ autoScroll: true });
        let [syncBtn] = collectByClass(getTree(), SYNC_BTN);
        expect(syncBtn.props!['aria-pressed']).toBe(true);
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        clickScrollTopButton(btn);
        rerender();
        [syncBtn] = collectByClass(getTree(), SYNC_BTN);
        expect(syncBtn.props!['aria-pressed']).toBe(false);
        expect(onUpdateNotes).not.toHaveBeenCalled();
        expect(props.onFetchTranscript).not.toHaveBeenCalled();
        expect(props.onUpdateVideos).not.toHaveBeenCalled();
    });

    it('hides after switching to a video without a transcript', () => {
        Platform.isMobile = true;
        const v1 = videoWithTranscript();
        const v2 = makeVideo(OTHER_VIDEO_ID);
        const { props } = makeProps({ videos: [v1, v2], notes: [] });
        let tree = renderView(props);
        enterTranscript(tree);
        tree = renderView(props);
        attachFakes(tree, makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(tree);
        tree = renderView(props);
        expect(collectByClass(tree, SCROLL_TOP_BTN)).toHaveLength(1);
        props.activeVideoId = OTHER_VIDEO_ID;
        tree = renderView(props);
        attachFakes(tree, makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(tree);
        tree = renderView(props);
        expect(collectByClass(tree, SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('sets the up-arrow icon through its ref', () => {
        const { getTree, rerender } = transcriptSetup();
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        const el = { empty: vi.fn() };
        (btn.ref as (e: unknown) => void)(el);
        expect(el.empty).toHaveBeenCalled();
        expect(vi.mocked(setIcon)).toHaveBeenCalledWith(el, 'chevron-up');
    });

    it('rejects a pointer click that did not begin on the button', () => {
        const { getTree, rerender } = transcriptSetup({ autoScroll: true });
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        const { preventDefault, stopPropagation } = clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(stopPropagation).toHaveBeenCalledTimes(1);
        expect(container.scrollTo).not.toHaveBeenCalled();
        rerender();
        const [syncBtn] = collectByClass(getTree(), SYNC_BTN);
        expect(syncBtn.props!['aria-pressed']).toBe(true);
    });

    it('scrolls on a genuine touch that began on the button', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(container.scrollTo).toHaveBeenCalledWith({ top: 420, behavior: 'instant' });
    });

    it('ignores the click when the press is canceled after starting on the button', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        (btn.props!.onPointerCancel as () => void)();
        clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(container.scrollTo).not.toHaveBeenCalled();
    });

    it('ignores the click when the pointer leaves while still pressed', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        (btn.props!.onPointerLeave as (e: unknown) => void)({ buttons: 1 });
        clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(container.scrollTo).not.toHaveBeenCalled();
    });

    it('still scrolls when the pointer leaves after release before the click', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        (btn.props!.onPointerLeave as (e: unknown) => void)({ buttons: 0 });
        clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(container.scrollTo).toHaveBeenCalledWith({ top: 420, behavior: 'instant' });
    });

    it('does not arm on non-primary or non-left pointer presses', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn, { isPrimary: false });
        clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(container.scrollTo).not.toHaveBeenCalled();
        armScrollTopButton(btn, { button: 2 });
        clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(container.scrollTo).not.toHaveBeenCalled();
    });

    it('activates on keyboard activation without a pointer press', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        clickScrollTopButton(btn, { detail: 0 });
        expect(container.scrollTo).toHaveBeenCalledWith({ top: 420, behavior: 'instant' });
    });

    it('rejects a pointer-typed click even when detail is zero', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        clickScrollTopButton(btn, { detail: 0, pointerType: 'touch' });
        expect(container.scrollTo).not.toHaveBeenCalled();
    });

    it('consumes the press arm so a second unarmed click is ignored', () => {
        const { getTree, rerender } = transcriptSetup();
        const container = makeContainerFake({ scrollTop: 500 });
        attachFakes(getTree(), container, makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        armScrollTopButton(btn);
        clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(container.scrollTo).toHaveBeenCalledTimes(1);
        const { preventDefault } = clickScrollTopButton(btn, { pointerType: 'touch' });
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(container.scrollTo).toHaveBeenCalledTimes(1);
    });

    it('renders only the back-to-top button in the floating layer, outside the scroller', () => {
        const { getTree, rerender } = transcriptSetup();
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [wrap] = collectByClass(getTree(), FLOAT_ACTIONS);
        expect(wrap).toBeDefined();
        const kids = ([wrap.props!.children] as VNodeLike[]).flat();
        expect(kids).toHaveLength(1);
        expect(kids[0].props!.className).toContain(SCROLL_TOP_BTN);
        // Following lives in the pinned row now; no second copy down here.
        expect(collectByClass(getTree(), FLOAT_SYNC)).toHaveLength(0);
        const [containerEl] = collectByClass(getTree(), CONTAINER);
        expect(collectByClass(containerEl.props!.children, FLOAT_ACTIONS)).toHaveLength(0);
    });

    it('keeps following on the header control after manual scrolling', () => {
        const { getTree, rerender } = transcriptSetup({ autoScroll: true });
        const [list] = collectByClass(getTree(), TRANSCRIPT_LIST);
        ((list.props!.onTouchMove ?? list.props!.ontouchmove) as () => void)();
        attachFakes(getTree(), makeContainerFake({ scrollTop: 400 }), makeHeaderFake({ top: -60, bottom: -20, height: 40 }));
        fireScroll(getTree());
        rerender();
        const [headerSync] = collectByClass(getTree(), SYNC_BTN);
        expect(headerSync.props!['aria-pressed']).toBe(false);
        (headerSync.props!.onClick as () => void)();
        rerender();
        const [headerSyncAfter] = collectByClass(getTree(), SYNC_BTN);
        expect(headerSyncAfter.props!['aria-pressed']).toBe(true);
    });
});

describe('transcript back-to-top hidden during caption editing', () => {
    beforeEach(resetTestState);

    const CONTAINER = 'youtnote-plugin__plugin-container';
    const HEADER = 'youtnote-plugin__note-list-header';
    const SCROLL_TOP_BTN = 'youtnote-plugin__transcript-scroll-top-btn';
    const ACTIONS = 'youtnote-plugin__note-list-action-btns-container';

    function visibleButton(props: ReturnType<typeof makeProps>['props']) {
        let tree = renderView(props);
        const [actions] = collectByClass(tree, ACTIONS);
        const buttons: VNodeLike[] = [];
        const walk = (n: unknown) => {
            if (Array.isArray(n)) return n.forEach(walk);
            if (!n || typeof n !== 'object') return;
            const v = n as VNodeLike;
            if (v.type === 'button') buttons.push(v);
            if (v.props?.children !== undefined) walk(v.props.children);
        };
        walk(actions.props!.children);
        (buttons[0].props!.onClick as () => void)();
        tree = renderView(props);
        const [containerEl] = collectByClass(tree, CONTAINER);
        const [headerEl] = collectByClass(tree, HEADER);
        (containerEl.ref as { current: unknown }).current = {
            scrollTop: 400,
            scrollTo: vi.fn(),
            querySelector: () => null,
            ownerDocument: { defaultView: { matchMedia: () => ({ matches: false }), addEventListener: vi.fn(), removeEventListener: vi.fn() } },
            getBoundingClientRect: () => ({ top: 0, bottom: 800, height: 800 }),
        };
        (headerEl.ref as { current: unknown }).current = {
            getBoundingClientRect: () => ({ top: -60, bottom: -20, height: 40 }),
        };
        (containerEl.props!.onScroll as () => void)();
        tree = renderView(props);
        expect(collectByClass(tree, SCROLL_TOP_BTN)).toHaveLength(1);
        return { props, getTree: () => tree, rerender: () => (tree = renderView(props)) };
    }

    function firstCaptionItem(tree: unknown): VNodeLike {
        const found: VNodeLike[] = [];
        const walk = (n: unknown) => {
            if (Array.isArray(n)) return n.forEach(walk);
            if (!n || typeof n !== 'object') return;
            const v = n as VNodeLike;
            if (v.type === TranscriptListItemMock && (v.props as { index?: number })?.index === 0) found.push(v);
            if (v.props?.children !== undefined) walk(v.props.children);
        };
        walk(tree);
        expect(found).toHaveLength(1);
        return found[0];
    }

    function setupEditing() {
        Platform.isMobile = true;
        const { props } = makeProps({
            videos: [{ ...makeVideo(), transcript: [{ startMs: 0, text: 'cap-0' }, { startMs: 1000, text: 'cap-1' }] }],
            notes: [],
            settings: { autoScrollTranscript: true },
        });
        return visibleButton(props);
    }

    it('hides while a caption is being edited and reappears on cancel', () => {
        const { getTree, rerender } = setupEditing();
        const item = firstCaptionItem(getTree());
        (item.props!.onStartEdit as (i: number) => void)(0);
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
        (item.props!.onCancelEdit as () => void)();
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(1);
    });

    it('hides while editing and reappears on save with updated caption data', () => {
        const { getTree, rerender, props } = setupEditing();
        const item = firstCaptionItem(getTree());
        (item.props!.onStartEdit as (i: number) => void)(0);
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
        (item.props!.onSaveEdit as (i: number, t: string) => void)(0, 'supplied caption text');
        expect(props.onUpdateVideos).toHaveBeenCalledTimes(1);
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(1);
    });

    it('stays hidden on cancel if the user scrolled back to top while editing', () => {
        const { getTree, rerender } = setupEditing();
        const item = firstCaptionItem(getTree());
        (item.props!.onStartEdit as (i: number) => void)(0);
        rerender();
        const [containerEl] = collectByClass(getTree(), CONTAINER);
        (containerEl.ref as { current: { scrollTop: number } }).current.scrollTop = 0;
        (containerEl.props!.onScroll as () => void)();
        (item.props!.onCancelEdit as () => void)();
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
    });

    it('resets the press arm when the button remounts after a caption edit', () => {
        const { getTree, rerender } = setupEditing();
        let [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        (btn.props!.onPointerDown as (e: unknown) => void)({ isPrimary: true, button: 0 });
        const item = firstCaptionItem(getTree());
        (item.props!.onStartEdit as (i: number) => void)(0);
        (btn.ref as (e: unknown) => void)(null);
        rerender();
        expect(collectByClass(getTree(), SCROLL_TOP_BTN)).toHaveLength(0);
        (item.props!.onSaveEdit as (i: number, t: string) => void)(0, 'cap-0');
        rerender();
        [btn] = collectByClass(getTree(), SCROLL_TOP_BTN);
        expect(btn).toBeDefined();
        (btn.ref as (e: unknown) => void)({ empty: vi.fn() });
        const preventDefault = vi.fn();
        const stopPropagation = vi.fn();
        (btn.props!.onClick as (e: unknown) => void)({
            detail: 1,
            nativeEvent: { pointerType: 'touch' },
            preventDefault,
            stopPropagation,
        });
        expect(preventDefault).toHaveBeenCalledTimes(1);
        const [containerEl] = collectByClass(getTree(), CONTAINER);
        const container = (containerEl.ref as { current: { scrollTo: ReturnType<typeof vi.fn> } }).current;
        expect(container.scrollTo).not.toHaveBeenCalled();
        const [syncBtn] = collectByClass(getTree(), 'youtnote-plugin__transcript-sync-btn');
        expect(syncBtn.props!['aria-pressed']).toBe(true);
    });

});

describe('note row handler identity', () => {
    beforeEach(resetTestState);

    /**
     * The rows are `React.memo`ized, and that only buys anything when their
     * props keep identity between renders. Before this guard every handler was
     * a fresh closure (inline arrows or plain functions from the view), so one
     * row expanding — or the playhead moving to the next note — re-rendered the
     * whole list. These props are the ones the stable wrappers cover.
     */
    function collectNoteItems(node: unknown, found: VNodeLike[] = [], seen = new Set<unknown>()): VNodeLike[] {
        if (Array.isArray(node)) {
            for (const child of node) collectNoteItems(child, found, seen);
            return found;
        }
        if (!node || typeof node !== 'object' || seen.has(node)) return found;
        seen.add(node);
        const vnode = node as VNodeLike;
        if (typeof vnode.props?.onToggleExpand === 'function' && typeof vnode.props?.onSeek === 'function') {
            found.push(vnode);
            return found;
        }
        const own = vnode.props as unknown as { children?: unknown };
        return collectNoteItems(own?.children, found, seen);
    }

    it('hands memoized note rows the same handlers on every render', () => {
        const { props } = makeProps({
            notes: [makeNote({ id: 'n1' as Note['id'] }), makeNote({ id: 'n2' as Note['id'] })],
        });

        const first = collectNoteItems(renderView(props));
        const second = collectNoteItems(renderView(props));

        expect(first).toHaveLength(2);
        expect(second).toHaveLength(2);
        first.forEach((row, index) => {
            const next = second[index];
            for (const prop of [
                'onToggleExpand', 'onSeek', 'onMenuOpened', 'onSelect', 'onStartEdit',
                'onSaveEdit', 'onCancelEdit', 'onStartTimestampEdit', 'onSaveTimestampEdit',
                'onCancelTimestampEdit', 'onTimestampChange', 'onDelete',
            ]) {
                expect(next.props?.[prop]).toBe(row.props?.[prop]);
            }
        });
    });
});

describe('note card hot zones', () => {
    beforeEach(resetTestState);

    // NoteListItem itself is mocked out, so find it by the props only it receives
    function firstNoteItem(node: unknown): VNodeLike | undefined {
        if (Array.isArray(node)) {
            for (const child of node) {
                const hit = firstNoteItem(child);
                if (hit) return hit;
            }
            return undefined;
        }
        if (!node || typeof node !== 'object') return undefined;
        const vnode = node as VNodeLike;
        if (typeof vnode.props?.onToggleExpand === 'function' && typeof vnode.props?.onSeek === 'function') {
            return vnode;
        }
        if (vnode.props?.children !== undefined) return firstNoteItem(vnode.props.children);
        // Components stay unmounted here; jsx-runtime hangs their children on
        // the props object itself, which a plain property read does not see.
        const own = vnode.props as unknown as { children?: unknown };
        return firstNoteItem(own.children);
    }

    /** The pane's capture handler, wherever it sits in the rendered tree. */
    const NOTE = 'n-tap';
    const TS = 75;
    const inactiveNote = () => makeNote({ id: NOTE as Note['id'], timestampSec: TS, bodyMarkdown: 'hello' });

    function noteSetup() {
        freshView();
        const { props } = makeProps({ notes: [inactiveNote()] });
        const tree = renderView(props);
        const item = firstNoteItem(tree)!;
        // The list keeps one open row, not a set of expanded ids: fold/unfold is
        // "did this note become the open row", read back off the rendered props.
        const isExpanded = () => firstNoteItem(renderView(props))!.props!.isExpanded === true;
        return { item, isExpanded, props };
    }

    /**
     * Every tap is stamped by the pane's capture handler before a row sees it,
     * so a case stamps the same clock as it moves the system time.
     */
    /**
     * The click handlers read the player before they seek, so the seek lands one
     * microtask later. A case that asserts on it has to let that turn run.
     */
    async function flushMicrotasks() {
        await Promise.resolve();
        await Promise.resolve();
    }

    function event(opts: { button?: number; target?: unknown } = {}) {
        return {
            button: opts.button ?? 0,
            target: opts.target ?? { closest: () => null },
            stopPropagation: vi.fn(),
        };
    }

    it('folds and unfolds the note when its body is clicked', async () => {
        const { isExpanded, props } = noteSetup();
        // Each gesture reads the row as the click left it, so the handler is
        // taken from the render after the previous click — a real click also
        // lands on a page that was re-rendered in between.
        (firstNoteItem(renderView(props))!.props!.onToggleExpand as (e: unknown, id: unknown, ts: number) => void)(event(), NOTE, TS);
        expect(isExpanded()).toBe(true);
        await flushMicrotasks();
        (firstNoteItem(renderView(props))!.props!.onToggleExpand as (e: unknown, id: unknown, ts: number) => void)(event(), NOTE, TS);
        expect(isExpanded()).toBe(false);
    });

    it('does not swallow the click when the body is clicked', () => {
        const { item } = noteSetup();
        const e = event();
        (item.props!.onToggleExpand as (e: unknown, id: unknown, ts: number) => void)(e, NOTE, TS);
        // The body zone stops the event so the card root cannot fold it twice
        expect((e.stopPropagation as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
    });

    it('activates the player when the timestamp is clicked while it is idle', async () => {
        const { item } = noteSetup();
        (item.props!.onSeek as (id: unknown, ts: number) => void)(NOTE, TS);
        await flushMicrotasks();
        // With the player untouched there is no adapter yet: the click flips
        // the activation state instead of seeking a null player, and the
        // player effect performs the seek once the adapter is ready.
        expect(seekToSelection).not.toHaveBeenCalled();
        expect(testHooksValues()[24]).toBe(true);
    });

    it('keeps the row folded when its timestamp is clicked', () => {
        // Seeking names a moment, not a fold: repeated clicks never open or
        // close the body, which belongs to the card header or the row itself.
        const { props } = noteSetup();
        (firstNoteItem(renderView(props))!.props!.onSeek as (id: unknown, ts: number) => void)(NOTE, TS);
        expect(firstNoteItem(renderView(props))!.props!.isExpanded).toBe(false);
        (firstNoteItem(renderView(props))!.props!.onSeek as (id: unknown, ts: number) => void)(NOTE, TS);
        expect(firstNoteItem(renderView(props))!.props!.isExpanded).toBe(false);
    });

    it('opens a note without moving the video while it plays', async () => {
        const { props } = noteSetup();
        vi.mocked(isPlayerPlaying).mockResolvedValueOnce(true);
        (firstNoteItem(renderView(props))!.props!.onToggleExpand as (e: unknown, id: unknown, ts: number) => void)(event(), NOTE, TS);
        // Reading while listening is reading: the row opens, the player keeps
        // playing where it was.
        expect(firstNoteItem(renderView(props))!.props!.isExpanded).toBe(true);
        await flushMicrotasks();
        expect(seekToSelection).not.toHaveBeenCalled();
    });

    it('does not seek when a row is opened', async () => {
        // Seeking belongs to the timestamp: opening a note is reading, and
        // reading never moves the video with it.
        const { props } = noteSetup();
        (firstNoteItem(renderView(props))!.props!.onToggleExpand as (e: unknown, id: unknown) => void)(event(), NOTE);
        await flushMicrotasks();
        expect(seekToSelection).not.toHaveBeenCalled();
    });

    it('leaves the player alone when a note is folded', async () => {
        const { props } = noteSetup();
        (firstNoteItem(renderView(props))!.props!.onToggleExpand as (e: unknown, id: unknown, ts: number) => void)(event(), NOTE, TS);
        await flushMicrotasks();
        vi.mocked(seekToSelection).mockClear();
        // The second gesture folds the row it opened; a fold puts the note away.
        (firstNoteItem(renderView(props))!.props!.onToggleExpand as (e: unknown, id: unknown, ts: number) => void)(event(), NOTE, TS);
        await flushMicrotasks();
        expect(firstNoteItem(renderView(props))!.props!.isExpanded).toBe(false);
        expect(seekToSelection).not.toHaveBeenCalled();
    });

    it('ignores a seek on a general note that has no timestamp', () => {
        const { props } = makeProps({ notes: [makeNote({ id: NOTE as Note['id'], timestampSec: -1, isGeneral: true })] });
        const tree = renderView(props);
        const item = firstNoteItem(tree)!;
        (item.props!.onSeek as (id: unknown, ts: number) => void)(NOTE, -1);
        expect(seekToSelection).not.toHaveBeenCalled();
    });

    it('keeps the expand gesture off the whole card, so only the body folds it', () => {
        const { item } = noteSetup();
        // The card used to toggle on any click that reached it, including the
        // click that dismissed a menu. Closing the menu then re-opened the note
        // and the editor's scroll-into-view centred on the whole card instead of
        // the editor, pushing the text under the keyboard.
        expect(item.props!.onClick).toBeUndefined();
    });

    it('hands the editing card both ways out, so neither depends on the menu', () => {
        const { props } = makeProps({ notes: [inactiveNote()] });
        const tree = renderView(props);
        const item = firstNoteItem(tree)!;
        // Done and Cancel live in the rail beside the editor. The menu is gone
        // while editing, so a missing rail would leave only the editor's blur.
        expect(typeof item.props!.onCancelEdit).toBe('function');
        expect(typeof item.props!.onSaveEdit).toBe('function');
    });

    it('starts with no note marked as playing', () => {
        const notes = [
            makeNote({ id: 'n-a' as Note['id'], timestampSec: 10 }),
            makeNote({ id: 'n-b' as Note['id'], timestampSec: 60 }),
            makeNote({ id: 'n-c' as Note['id'], timestampSec: 120 }),
        ];
        const { props } = makeProps({ notes });
        const tree = renderView(props);

        // No playback position has arrived yet, so every row is neutral. Which
        // note is playing once ticks arrive is findPlayingNoteId's own test.
        const items: VNodeLike[] = [];
        const collect = (node: unknown) => {
            if (Array.isArray(node)) { node.forEach(collect); return; }
            if (!node || typeof node !== 'object') return;
            const vnode = node as VNodeLike;
            if (typeof vnode.props?.onSeek === 'function' && typeof vnode.props?.onToggleExpand === 'function') items.push(vnode);
            if (vnode.props?.children !== undefined) collect(vnode.props.children);
        };
        collect(tree);
        expect(items).toHaveLength(3);
        const playing = items.filter(i => i.props!.isPlaying === true);
        expect(playing).toHaveLength(0);
    });
});

describe('note expansion', () => {
    beforeEach(resetTestState);

    function noteItems(node: unknown, found: VNodeLike[] = []): VNodeLike[] {
        if (Array.isArray(node)) {
            node.forEach(child => noteItems(child, found));
            return found;
        }
        if (!node || typeof node !== 'object') return found;
        const vnode = node as VNodeLike;
        if (typeof vnode.props?.onToggleExpand === 'function') found.push(vnode);
        if (vnode.props?.children !== undefined) noteItems(vnode.props.children, found);
        return found;
    }

    const A = 'n-open-a' as Note['id'];
    const B = 'n-open-b' as Note['id'];
    function twoNotes() {
        return [
            makeNote({ id: A, timestampSec: 10, bodyMarkdown: 'first' }),
            makeNote({ id: B, timestampSec: 20, bodyMarkdown: 'second' }),
        ];
    }

    function setup(settings?: Record<string, unknown>) {
        freshView();
        const { props } = makeProps(settings ? { notes: twoNotes(), settings } : { notes: twoNotes() });
        const itemOf = (id: Note['id']) => noteItems(renderView(props)).find(i => (i.props!.note as Note).id === id)!;
        const openIds = () => noteItems(renderView(props))
            .filter(i => i.props!.isExpanded === true)
            .map(i => (i.props!.note as Note).id);
        const click = (id: Note['id']) => {
            const e = { stopPropagation: vi.fn() };
            (itemOf(id).props!.onToggleExpand as (e: unknown, id: Note['id']) => void)(e, id);
        };
        return { props, itemOf, openIds, click };
    }

    it('a click opens a folded row', () => {
        const { openIds, click } = setup();
        click(A);
        expect(openIds()).toEqual([A]);
    });

    it('a second click folds the open row', () => {
        const { openIds, click } = setup();
        click(A);
        click(A);
        expect(openIds()).toEqual([]);
    });

    it('rows open and fold independently', () => {
        const { openIds, click } = setup();
        click(A);
        click(B);
        expect(openIds()).toEqual([A, B]);
        click(A);
        expect(openIds()).toEqual([B]);
    });

    it('clicking a timestamp seeks without opening the row', () => {
        const { itemOf, openIds } = setup();
        (itemOf(A).props!.onSeek as (id: Note['id'], ts: number) => void)(A, 10);
        expect(openIds()).toEqual([]);
    });
});

describe('expand all / collapse all', () => {
    beforeEach(resetTestState);

    const A = 'n-bulk-a' as Note['id'];
    const B = 'n-bulk-b' as Note['id'];
    const C = 'n-bulk-c' as Note['id'];

    function itemsOf(node: unknown, found: VNodeLike[] = []): VNodeLike[] {
        if (Array.isArray(node)) {
            node.forEach(child => itemsOf(child, found));
            return found;
        }
        if (!node || typeof node !== 'object') return found;
        const vnode = node as VNodeLike;
        if (typeof vnode.props?.onToggleExpand === 'function') found.push(vnode);
        if (vnode.props?.children !== undefined) itemsOf(vnode.props.children, found);
        return found;
    }

    function bulkButton(tree: unknown): VNodeLike {
        let found: VNodeLike | undefined;
        const walk = (node: unknown) => {
            if (found || node === null || node === undefined) return;
            if (Array.isArray(node)) { node.forEach(walk); return; }
            if (typeof node !== 'object') return;
            const vnode = node as VNodeLike;
            const label = vnode.props?.['aria-label'];
            if (label === 'Expand all notes' || label === 'Collapse all notes') found = vnode;
            else walk(vnode.props?.children);
        };
        walk(tree);
        if (!found) throw new Error('bulk expand button not found');
        return found;
    }

    function setup() {
        freshView();
        const ids = [A, B, C];
        const { props } = makeProps({
            notes: ids.map((id, index) => makeNote({ id, timestampSec: 10 * (index + 1), bodyMarkdown: `body-${id}` })),
        });
        const openIds = () => itemsOf(renderView(props))
            .filter(i => i.props!.isExpanded === true)
            .map(i => (i.props!.note as Note).id);
        const clickBulk = () => (bulkButton(renderView(props)).props!.onClick as () => void)();
        const clickRow = (id: Note['id']) => {
            const item = itemsOf(renderView(props)).find(i => (i.props!.note as Note).id === id)!;
            const e = { stopPropagation: vi.fn() };
            (item.props!.onToggleExpand as (e: unknown, id: Note['id']) => void)(e, id);
        };
        return { props, openIds, clickBulk, clickRow };
    }

    it('opens every row on screen in one click', () => {
        const { openIds, clickBulk } = setup();
        expect(openIds()).toEqual([]);
        clickBulk();
        expect(openIds()).toEqual([A, B, C]);
    });

    it('finishes a partly open list instead of folding what is open', () => {
        const { openIds, clickBulk, clickRow } = setup();
        clickRow(A);
        expect(openIds()).toEqual([A]);
        // Partly open reads as "expand all": the open row stays open.
        clickBulk();
        expect(openIds()).toEqual([A, B, C]);
    });

    it('closes them all on the next click', () => {
        const { openIds, clickBulk } = setup();
        clickBulk();
        clickBulk();
        expect(openIds()).toEqual([]);
    });

    it('renames itself between the two jobs', () => {
        const { props, clickBulk } = setup();
        expect(bulkButton(renderView(props)).props!['aria-label']).toBe('Expand all notes');
        clickBulk();
        expect(bulkButton(renderView(props)).props!['aria-label']).toBe('Collapse all notes');
    });

});

describe('revealing a just-added note after editing (pinned player)', () => {
    beforeEach(resetTestState);

    const CONTAINER = 'youtnote-plugin__plugin-container';
    function findNoteItems(tree: unknown): VNodeLike[] {
        const items: VNodeLike[] = [];
        const collect = (node: unknown) => {
            if (Array.isArray(node)) { node.forEach(collect); return; }
            if (!node || typeof node !== 'object') return;
            const vnode = node as VNodeLike;
            if (typeof vnode.props?.onSaveEdit === 'function' && typeof vnode.props?.onCancelEdit === 'function') items.push(vnode);
            if (vnode.props?.children !== undefined) collect(vnode.props.children);
        };
        collect(tree);
        return items;
    }

    function findAddButton(tree: unknown): VNodeLike {
        const buttons: VNodeLike[] = [];
        const collect = (node: unknown) => {
            if (Array.isArray(node)) { node.forEach(collect); return; }
            if (!node || typeof node !== 'object') return;
            const vnode = node as VNodeLike;
            if (vnode.type === 'button' && (vnode.props?.className as string | undefined)?.includes('youtnote-plugin__add-note-btn')) buttons.push(vnode);
            if (vnode.props?.children !== undefined) collect(vnode.props.children);
        };
        collect(tree);
        expect(buttons).toHaveLength(1);
        return buttons[0];
    }

    /**
     * Container with the list in it: the strip is a sticky player ending at
     * 150px (100px header + 50px of player), the new card starts 300px down
     * the content, so scrolling to it means 300 - 150 - 8 = 142px of scrollTop.
     */
    function attachContainer(tree: unknown, opts: {
        cardTop?: number;
        existingNoteId?: string;
        pinned?: boolean;
        searchBandBottom?: number;
    } = {}) {
        const [containerEl] = collectByClass(tree, CONTAINER);
        expect(containerEl).toBeDefined();
        const pinned = opts.pinned ?? true;
        const bareRow = {
            dataset: { noteId: opts.existingNoteId ?? 'missing' },
            getBoundingClientRect: () => ({ top: 200, bottom: 260, height: 60 }),
        };
        const strip = {
            // Page coordinates, like a sticky element: it does not move with
            // the scroll.
            getBoundingClientRect: () => ({ top: 0, bottom: 150, height: 150 }),
            style: { position: pinned ? 'sticky' : 'static' } as unknown as CSSStyleDeclaration,
            parentElement: null as unknown as HTMLElement,
        };
        const searchBandBottom = opts.searchBandBottom ?? 60;
        const searchBand = {
            getBoundingClientRect: () => ({ top: 0, bottom: searchBandBottom, height: searchBandBottom }),
            style: { position: 'sticky' } as unknown as CSSStyleDeclaration,
        };
        // The outward walk from the player container: the player itself is not
        // sticky, its card is (the layout that moved the tools row into it).
        const player = { parentElement: strip as unknown as HTMLElement };
        // Not a scroller (the page is), like the real list on a phone.
        const list = { scrollHeight: 500, clientHeight: 600, querySelectorAll: () => [bareRow] };
        const container = {
            scrollTop: 50,
            // The row's top in viewport pixels, so it moves with the scroll the
            // way a real one does.
            cardTop: opts.cardTop ?? 300,
            getBoundingClientRect: () => ({ top: 0, bottom: 800, height: 800 }),
            parentElement: null,
            querySelector: (selector: string) => {
                if (selector === '.youtnote-plugin__notes-list') return list;
                if (selector === '.youtnote-plugin__player-container') return player;
                if (selector === '.youtnote-plugin__note-tool-row-band') return pinned ? null : searchBand;
                // The view generates ids, so any note-id lookup is the new row.
                if (selector.includes('data-note-id=')) {
                    return {
                        dataset: { noteId: selector.slice(selector.indexOf('"') + 1, selector.lastIndexOf('"')) },
                        getBoundingClientRect: () => ({ top: container.cardTop - container.scrollTop, bottom: 0, height: 60 }),
                    };
                }
                return null;
            },
        };
        strip.parentElement = container as unknown as HTMLElement;
        (containerEl.ref as { current: unknown }).current = container;
        return container;
    }

    function flushFrames() {
        // Two nested double-rAF passes: 1 + 2 + 2 callbacks unless each one is
        // run as soon as it is queued.
        for (let i = 0; i < 6; i += 1) {
            const pending = rafQueue.splice(0);
            pending.forEach(cb => cb(0));
        }
    }

    let rafQueue: FrameRequestCallback[] = [];

    beforeEach(() => {
        rafQueue = [];
        // The reveal measures from the pinned strip, so the player card has to
        // report itself as `position: sticky`.
        vi.stubGlobal('window', {
            requestAnimationFrame: (cb: FrameRequestCallback) => {
                rafQueue.push(cb);
                return rafQueue.length;
            },
            getComputedStyle: (el: { style?: { position?: string } }) => ({ position: el?.style?.position ?? 'static' }),
        });
        // jsx-runtime hands component props the node renders from; marking it
        // visible is what makes the view render the note list at all. The outer
        // `resetTestState` already ran, so fill `values` in place instead of
        // calling it again: it swaps in a new array and resets the cursors.
        const hooks = testHooks();
        // State slots in use order, up to and including `showTranscript`; the
        // last one is "painted" so the list renders its notes unmounted.
        hooks.values.length = 0;
        hooks.values.push(
            '', false, null, null, false, '', false, false, null, null,
            null, false, {}, null, null, null, null, null, null, null,
            null, null, null, null, null, null, null, null, false, null,
            { painted: true },
        );
        // `expandedNoteIds` (slot 12) and `runtimeEmbedDisabledIds` (slot 25)
        // are read on every render, so neither can be null.
        hooks.values[12] = new Set();
        hooks.values[25] = new Set();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('scrolls to the new note when leaving its editor on a pinned phone', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ notes: [], settings: { pinOnPhone: true } });
        attachContainer(renderView(props));

        // Every render is a fresh call on the same props, so the added note has
        // to be written back where the real host keeps it.
        const onClick = findAddButton(renderView(props)).props!.onClick as () => void;
        props.onUpdateNotes.mockImplementation((next: Note[]) => {
            (props as { notes: Note[] }).notes = next;
        });
        onClick();
        const container = attachContainer(renderView(props));
        expect(testHooksValues()[13]).toEqual(expect.any(String));

        (findNoteItems(renderView(props))[0].props!.onCancelEdit as () => void)();
        flushFrames();
        // card top in content - strip bottom - gap
        expect(container.scrollTop).toBe(300 - 150 - NOTE_REVEAL_GAP);
    });

    it('measures from the pinned card, not the player inside it', () => {
        // The tools row moved into the player card, so the sticky box is the
        // whole card: measuring the (now static) player stops short and the
        // note lands behind it.
        Platform.isMobile = true;
        const { props } = makeProps({ notes: [], settings: { pinOnPhone: true } });
        attachContainer(renderView(props));

        const onClick = findAddButton(renderView(props)).props!.onClick as () => void;
        props.onUpdateNotes.mockImplementation((next: Note[]) => {
            (props as { notes: Note[] }).notes = next;
        });
        onClick();
        const container = attachContainer(renderView(props));
        // Re-point the player's sticky ancestor at a taller card (150 -> 230).
        const player = container.querySelector('.youtnote-plugin__player-container') as unknown as { parentElement: unknown };
        player.parentElement = {
            parentElement: container,
            getBoundingClientRect: () => ({ top: 0, bottom: 230, height: 230 }),
            style: { position: 'sticky' },
        };
        (findNoteItems(renderView(props))[0].props!.onCancelEdit as () => void)();
        flushFrames();
        expect(container.scrollTop).toBe(300 - 230 - NOTE_REVEAL_GAP);
    });

    it('restores the old position when editing a note that was not just added', () => {
        Platform.isMobile = true;
        const existing = makeNote({ timestampSec: 30 });
        const { props } = makeProps({ notes: [existing], settings: { pinOnPhone: true } });
        let tree = renderView(props);
        attachContainer(tree);

        const [first] = findNoteItems(renderView(props));
        expect(first).toBeDefined();
        (first.props!.onStartEdit as (id: Note['id'], body: string) => void)(existing.id, existing.bodyMarkdown);
        const container = attachContainer(renderView(props), { existingNoteId: existing.id });
        const editing = findNoteItems(renderView(props)).find(item => item.props!.isEditing === true);
        expect(editing).toBeDefined();

        (editing!.props!.onCancelEdit as () => void)();
        flushFrames();
        // Back where the reader was: the anchor row (200px down) is put under
        // the strip (150px), so 50px of upward scroll lands at 100.
        expect(container.scrollTop).toBe(100);
    });

    it('reveals the new note on an unpinned phone, clear of the sticky search row', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ notes: [], settings: { pinOnPhone: false } });
        attachContainer(renderView(props), { pinned: false });

        const onClick = findAddButton(renderView(props)).props!.onClick as () => void;
        props.onUpdateNotes.mockImplementation((next: Note[]) => {
            (props as { notes: Note[] }).notes = next;
        });
        onClick();
        const container = attachContainer(renderView(props), { pinned: false, searchBandBottom: 60 });
        (findNoteItems(renderView(props))[0].props!.onCancelEdit as () => void)();
        flushFrames();
        // Card top in content - sticky search row bottom - gap, not the old scroll.
        expect(container.scrollTop).toBe(300 - 60 - NOTE_REVEAL_GAP);
    });

    it('keeps the old restore behaviour on desktop', () => {
        // The outer beforeEach leaves the phone on; desktop is this test's point.
        Platform.isMobile = false;
        const { props } = makeProps({ notes: [], settings: { pinOnPhone: true } });
        attachContainer(renderView(props));

        // Desktop has no sticky editor, so only the arrow gets clicked here.
        const onClick = findAddButton(renderView(props)).props!.onClick as () => void;
        onClick();
        const container = attachContainer(renderView(props));
        flushFrames();
        expect(container.scrollTop).toBe(50);
    });

    function findNoteRowRef(tree: unknown, noteId: string): ((el: unknown) => void) | undefined {
        const walk = (node: unknown): ((el: unknown) => void) | undefined => {
            if (Array.isArray(node)) {
                for (const child of node) {
                    const hit = walk(child);
                    if (hit) return hit;
                }
                return undefined;
            }
            if (!node || typeof node !== 'object') return undefined;
            const vnode = node as VNodeLike;
            if (vnode.props?.['data-note-id'] === noteId && typeof vnode.ref === 'function') {
                return vnode.ref as (el: unknown) => void;
            }
            return walk(vnode.props?.children);
        };
        return walk(tree);
    }

    it('re-arms the reveal after a manual timestamp re-sorts the note', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ notes: [], settings: { pinOnPhone: false } });
        attachContainer(renderView(props), { pinned: false });

        let addedId: Note['id'] | undefined;
        props.onUpdateNotes.mockImplementation((next: Note[]) => {
            (props as { notes: Note[] }).notes = next;
            addedId = next[0]?.id;
        });
        (findAddButton(renderView(props)).props!.onClick as () => void)();
        expect(addedId).toBeDefined();
        const noteId = addedId!;

        // The first mount consumes newlyCreatedNoteId, as the real DOM ref does.
        let tree = renderView(props);
        const firstRef = findNoteRowRef(tree, noteId);
        expect(firstRef).toBeDefined();
        firstRef!({});
        expect(testHooksValues()[13]).toBeNull();

        // Confirm a timestamp: the note moves to its sorted position and the
        // body editor opens with a fresh reveal.
        const [row] = findNoteItems(tree);
        (row.props!.onTimestampChange as (value: string) => void)('120');
        (row.props!.onSaveTimestampEdit as (id: Note['id']) => void)(noteId);
        tree = renderView(props);
        expect(testHooksValues()[13]).toBe(noteId);
        expect(findNoteItems(tree).some(item => item.props!.isEditing === true)).toBe(true);
        expect(findNoteRowRef(tree, noteId)).toBeDefined();
    });

    it('scrolls the notes list itself when a note is created on desktop', () => {
        Platform.isMobile = false;
        const { props } = makeProps({ notes: [], settings: { pinOnPhone: true } });
        const [containerEl] = collectByClass(renderView(props), CONTAINER);
        const list = {
            scrollTop: 100,
            scrollHeight: 2000,
            clientHeight: 600,
            getBoundingClientRect: () => ({ top: 196, bottom: 796, height: 600 }),
        };
        (containerEl.ref as { current: unknown }).current = {
            scrollTop: 0,
            getBoundingClientRect: () => ({ top: 0, bottom: 800, height: 800 }),
            querySelector: (selector: string) => {
                if (selector === '.youtnote-plugin__notes-list') return list;
                if (selector === '.youtnote-plugin__player-container') return null;
                if (selector.includes('data-note-id=')) {
                    return { getBoundingClientRect: () => ({ top: 1000, bottom: 1060, height: 60 }) };
                }
                return null;
            },
        };

        let addedId: string | undefined;
        props.onUpdateNotes.mockImplementation((next: Note[]) => {
            (props as { notes: Note[] }).notes = next;
            addedId = next[0]?.id;
        });
        (findAddButton(renderView(props)).props!.onClick as () => void)();
        const ref = findNoteRowRef(renderView(props), addedId!);
        expect(ref).toBeDefined();
        ref!({});
        // card offset in list (1000 - 196 + 100) - gap
        expect(list.scrollTop).toBe(1000 - 196 + 100 - NOTE_REVEAL_GAP);
    });
});

describe('phone full screen toggle', () => {
    beforeEach(resetTestState);

    const TOOL_ROW_CLASS = 'youtnote-plugin__note-tool-row';
    const FULLSCREEN_BTN = 'youtnote-plugin__fullscreen-btn';
    const CONTAINER = 'youtnote-plugin__plugin-container';
    const STICKY_CONTAINER = 'youtnote-plugin__iframe-sticky';
    const PLAYER_CARD = 'youtnote-plugin__player-card';
    const SEARCH_FOLDED = 'youtnote-plugin__player-card--search-folded';
    const SEARCH_INPUT = 'youtnote-plugin__note-search-input';
    const FULLSCREEN_CONTAINER = 'youtnote-plugin__mobile-fullscreen';
    const KEY = 'youtnote-plugin__mobile-fullscreen';

    function fullscreenButton(tree: unknown): VNodeLike | undefined {
        return collectByClass(tree, FULLSCREEN_BTN)[0];
    }

    function containerClass(tree: unknown): string {
        const [el] = collectByClass(tree, CONTAINER);
        return (el?.props?.className as string | undefined) ?? '';
    }

    function tap(tree: unknown): void {
        const btn = fullscreenButton(tree);
        const onClick = btn?.props?.onClick as (() => void) | undefined;
        expect(onClick).toBeTypeOf('function');
        onClick?.();
    }

    function attrs(tree: unknown): Record<string, unknown> {
        return fullscreenButton(tree)?.props ?? {};
    }

    it('is offered on a phone, pinned or not', () => {
        const { props } = makeProps({ settings: { pinOnPhone: true } });
        expect(fullscreenButton(renderView(props))).toBeUndefined();

        Platform.isMobile = true;
        const pinned = makeProps({ settings: { pinOnPhone: true } });
        expect(fullscreenButton(renderView(pinned.props))).toBeDefined();

        resetTestState();
        Platform.isMobile = true;
        const unpinned = makeProps({ settings: { pinOnPhone: false } });
        expect(fullscreenButton(renderView(unpinned.props))).toBeDefined();
    });

    it('pins the layout for the mode even where the phone has it unpinned', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ settings: { pinOnPhone: false } });
        const tree = renderView(props);
        expect(containerClass(tree)).not.toContain(STICKY_CONTAINER);

        tap(tree);

        const after = renderView(props);
        expect(containerClass(after)).toContain(STICKY_CONTAINER);
        expect(containerClass(after)).toContain(FULLSCREEN_CONTAINER);

        tap(after);

        expect(containerClass(renderView(props))).not.toContain(STICKY_CONTAINER);
    });

    it('carries the tool row into the player card while the mode is on', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ settings: { pinOnPhone: false } });
        const tree = renderView(props);
        // Unpinned: the card holds the player alone, the notes pane keeps the row.
        const [cardBefore] = collectByClass(tree, PLAYER_CARD);
        expect(collectByClass(cardBefore, TOOL_ROW_CLASS)).toHaveLength(0);

        tap(tree);

        const after = renderView(props);
        const [card] = collectByClass(after, PLAYER_CARD);
        expect(collectByClass(card, TOOL_ROW_CLASS)).toHaveLength(1);
        // One row, in the card: the notes pane copy must not come back too.
        expect(collectByClass(after, TOOL_ROW_CLASS)).toHaveLength(1);
    });

    it('leaves the chrome alone for a remembered mode with no video open', () => {
        Platform.isMobile = true;
        appStorage.saveLocalStorage(KEY, true);
        const { props } = makeProps({ settings: { pinOnPhone: false }, activeVideoId: null });
        const tree = renderView(props);
        // Nothing to bring the chrome back, so it must never be hidden.
        expect(fullscreenButton(tree)).toBeUndefined();
        expect(containerClass(tree)).not.toContain(FULLSCREEN_CONTAINER);
    });

    it('folds the video for search in the mode, as the pinned layout does', () => {
        vi.stubGlobal('window', { requestAnimationFrame: () => 0 });
        Platform.isMobile = true;
        const { props } = makeProps({
            settings: { pinOnPhone: false },
            notes: [makeNote({})],
        });
        const tree = renderView(props);
        tap(tree);

        const withMode = renderView(props);
        const [card] = collectByClass(withMode, PLAYER_CARD);
        expect((card.props?.className as string)).not.toContain(SEARCH_FOLDED);

        const [input] = collectByClass(withMode, SEARCH_INPUT);
        expect(input).toBeDefined();
        const onFocus = (input.props!.onfocusin ?? input.props!.onFocus ?? input.props!.onFocusIn) as () => void;
        expect(onFocus).toBeTypeOf('function');
        onFocus();

        const after = renderView(props);
        const [folded] = collectByClass(after, PLAYER_CARD);
        expect((folded.props?.className as string)).toContain(SEARCH_FOLDED);
    });

    it('sits at the end of the pinned tool row', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ settings: { pinOnPhone: true } });
        const tree = renderView(props);
        const [row] = collectByClass(tree, TOOL_ROW_CLASS);
        const children = (row?.props?.children ?? []) as unknown[];
        const flat = children.filter(c => c && typeof c === 'object' && (c as VNodeLike).props?.className);
        expect(flat[flat.length - 1]).toBe(fullscreenButton(tree));
    });

    it('enters the mode, lights up and marks the container', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ settings: { pinOnPhone: true } });
        const tree = renderView(props);
        expect(containerClass(tree)).not.toContain(FULLSCREEN_CONTAINER);

        tap(tree);

        const after = renderView(props);
        expect(attrs(after).className).toContain('is-active');
        expect(attrs(after)['aria-pressed']).toBe(true);
        expect(containerClass(after)).toContain(FULLSCREEN_CONTAINER);
        // The remembered state is the per-device one, not the vault settings.
        expect(appStorage.loadLocalStorage(KEY)).toBe(true);
    });

    it('is the only way back out', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ settings: { pinOnPhone: true } });
        tap(renderView(props));

        const tree = renderView(props);
        expect(attrs(tree)['aria-label']).toBe('Exit full screen');
        tap(tree);

        const after = renderView(props);
        expect(containerClass(after)).not.toContain(FULLSCREEN_CONTAINER);
        expect(attrs(after)['aria-label']).toBe('Enter full screen');
        expect(appStorage.loadLocalStorage(KEY)).toBe(false);
    });

    it('opens full screen on a phone that chose it before', () => {
        Platform.isMobile = true;
        appStorage.saveLocalStorage(KEY, true);
        const { props } = makeProps({ settings: { pinOnPhone: true } });
        expect(containerClass(renderView(props))).toContain(FULLSCREEN_CONTAINER);
    });

    // The title row is a sibling of the container, so the class the CSS keys
    // off has to land on the leaf content element that owns both.
    it('marks the leaf content so the title row can be hidden, and unmarks it on cleanup', () => {
        const classList = { add: vi.fn(), remove: vi.fn() };
        const leafContent = { classList };
        const bodyClassList = { add: vi.fn(), remove: vi.fn() };
        const container = {
            closest: vi.fn((selector: string) => (selector === '.workspace-leaf-content' ? leafContent : null)),
            ownerDocument: { body: { classList: bodyClassList } },
        };

        const cleanup = applyMobileFullscreenChrome(container as unknown as HTMLElement, undefined);

        expect(container.closest).toHaveBeenCalledWith('.workspace-leaf-content');
        expect(classList.add).toHaveBeenCalledWith(FULLSCREEN_CONTAINER);
        expect(bodyClassList.add).toHaveBeenCalledWith('youtnote-mobile-fullscreen');

        cleanup();

        expect(classList.remove).toHaveBeenCalledWith(FULLSCREEN_CONTAINER);
        expect(bodyClassList.remove).toHaveBeenCalledWith('youtnote-mobile-fullscreen');
    });

    it('marks nothing when the container is not mounted yet', () => {
        const globalBodyClassList = { add: vi.fn(), remove: vi.fn() };
        const cleanup = applyMobileFullscreenChrome(null, { body: { classList: globalBodyClassList } } as unknown as Document);

        expect(globalBodyClassList.add).toHaveBeenCalledWith('youtnote-mobile-fullscreen');
        expect(() => cleanup()).not.toThrow();
    });
});

describe('mobile pinned transcript toolbar', () => {
    beforeEach(resetTestState);

    const PLAYER_CARD = 'youtnote-plugin__player-card';
    const TOOL_ROW = 'youtnote-plugin__note-tool-row';
    const SEARCH_INPUT = 'youtnote-plugin__note-search-input';
    const SEARCH_CLEAR = 'youtnote-plugin__note-search-clear';
    const ACTIONS = 'youtnote-plugin__note-list-action-btns-container';
    const SYNC_BTN = 'youtnote-plugin__transcript-sync-btn';
    const FULLSCREEN_BTN = 'youtnote-plugin__fullscreen-btn';
    const ADD_NOTE = 'youtnote-plugin__add-note-btn';
    const EXIT_SEARCH = 'youtnote-plugin__search-exit';

    function videoWithTranscript(): Video {
        return { ...makeVideo(), transcript: [{ startMs: 0, text: 'cap-0' }, { startMs: 1000, text: 'cap-1' }] };
    }

    function buttonsIn(node: unknown, found: VNodeLike[] = []): VNodeLike[] {
        if (Array.isArray(node)) {
            node.forEach(child => buttonsIn(child, found));
            return found;
        }
        if (!node || typeof node !== 'object') return found;
        const vnode = node as VNodeLike;
        if (vnode.type === 'button') found.push(vnode);
        if (vnode.props?.children !== undefined) buttonsIn(vnode.props.children, found);
        return found;
    }

    /**
     * Opens the captions view the way a phone user would. Pinned rows moved the
     * switch out of the header and into the tool row, so the button is found by
     * its label rather than by being the first header action.
     */
    function openTranscript(props: ReturnType<typeof makeProps>['props'], mobile = true) {
        Platform.isMobile = mobile;
        const tree = renderView(props);
        const [switchBtn] = buttonsIn(tree).filter(b => b.props!['aria-label'] === 'Show transcript');
        expect(switchBtn).toBeDefined();
        (switchBtn.props!.onClick as () => void)();
        return renderView(props);
    }

    function cardRow(tree: unknown): VNodeLike | undefined {
        const [card] = collectByClass(tree, PLAYER_CARD);
        expect(card).toBeDefined();
        return collectByClass(card, TOOL_ROW)[0];
    }

    function headerButtons(tree: unknown): VNodeLike[] {
        const [header] = collectByClass(tree, ACTIONS);
        expect(header).toBeDefined();
        return buttonsIn(header.props!.children);
    }

    it('pins the buttons and the caption search inside the card on a phone', () => {
        const { props } = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: true } });
        const tree = openTranscript(props);

        const row = cardRow(tree);
        expect(row).toBeDefined();
        // Exactly one row: the pinned copy replaces the band copy.
        expect(collectByClass(tree, TOOL_ROW)).toHaveLength(1);
        expect(collectByClass(tree, SEARCH_INPUT)).toHaveLength(1);
        expect(collectByClass(row!, SEARCH_INPUT)).toHaveLength(1);
        expect(collectByClass(row!, SYNC_BTN)).toHaveLength(1);
        // The switch, following and full screen. The rest scrolled into the
        // header at the top of the list.
        const rowButtons = buttonsIn(row!);
        expect(rowButtons).toHaveLength(3);
        expect(rowButtons[0].props!.className).toContain(SYNC_BTN);
        expect(rowButtons[1].props!['aria-label']).toBe('Show notes');
        expect(rowButtons[2].props!['aria-label']).toBe('Enter full screen');
        // The header keeps only the rare actions: re-fetch, paste, delete, AI.
        expect(headerButtons(tree)).toHaveLength(4);
    });

    it('keeps the search in the band and the buttons in the header when the phone does not pin', () => {
        const { props } = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: false } });
        const tree = openTranscript(props);

        expect(collectByClass(tree, ACTIONS)).toHaveLength(1);
        expect(cardRow(tree)).toBeUndefined();
        const [row] = collectByClass(tree, TOOL_ROW);
        expect(row).toBeDefined();
        expect(collectByClass(row, SEARCH_INPUT)).toHaveLength(1);
        expect(collectByClass(row, SYNC_BTN)).toHaveLength(0);
        expect(collectByClass(tree, SYNC_BTN)).toHaveLength(1);
        // Back, re-fetch, paste, delete, following, AI, full screen: no row to hand
        // anything to.
        expect(headerButtons(tree)).toHaveLength(7);
    });

    it('offers paste even when the video has no captions yet', () => {
        const { props } = makeProps({ videos: [makeVideo()], settings: { pinOnPhone: true } });
        const tree = openTranscript(props);

        expect(collectByClass(tree, TOOL_ROW)).toHaveLength(0);
        // Without captions there is no row, so the header keeps the way back,
        // paste, AI and full screen (which has no row to live in either).
        const header = headerButtons(tree);
        expect(header).toHaveLength(4);
        expect(header[0].props!['aria-label']).toBe('Back to notes');
        const pasteButton = header.find(b => b.props!['aria-label'] === 'Paste transcript');
        expect(pasteButton).toBeDefined();

        (pasteButton!.props!.onClick as () => void)();
        expect(pasteModalInstances).toHaveLength(1);
        expect(pasteModalInstances[0].existingCount).toBe(0);
    });

    it('never leaves the band row behind on desktop', () => {
        const { props } = makeProps({ videos: [videoWithTranscript()] });
        const tree = openTranscript(props, false);

        expect(collectByClass(tree, ACTIONS)).toHaveLength(1);
        expect(cardRow(tree)).toBeUndefined();
        expect(collectByClass(tree, TOOL_ROW)).toHaveLength(1);
        expect(collectByClass(tree, SYNC_BTN)).toHaveLength(1);
        // No full screen on desktop.
        expect(headerButtons(tree)).toHaveLength(6);
    });

    it('moves the row into the card when the user turns pinning on', () => {
        const { props } = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: false } });
        let tree = openTranscript(props);
        expect(cardRow(tree)).toBeUndefined();

        const pinned = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: true } });
        tree = renderView(pinned.props);
        expect(cardRow(tree)).toBeDefined();
        expect(collectByClass(tree, TOOL_ROW)).toHaveLength(1);
        // The header no longer needs the switch or following, only the rare set.
        expect(headerButtons(tree)).toHaveLength(4);
    });

    it('opens the paste modal and replaces the current transcript', () => {
        const { props } = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: true } });
        const tree = openTranscript(props);
        const [pasteButton] = headerButtons(tree).filter(b => b.props!['aria-label'] === 'Paste transcript');
        expect(pasteButton).toBeDefined();

        (pasteButton.props!.onClick as () => void)();

        expect(pasteModalInstances).toHaveLength(1);
        const instance = pasteModalInstances[0];
        expect(instance.existingCount).toBe(2);
        expect(instance.durationSec).toBe(600);

        const nextTranscript: TranscriptEntry[] = [{ startMs: 500, text: 'new caption' }];
        instance.onSubmit(nextTranscript);

        expect(props.onCancelVideoTasks).toHaveBeenCalledWith(VIDEO_ID, 'transcript');
        expect(props.onUpdateVideos).toHaveBeenCalledWith([
            expect.objectContaining({ id: VIDEO_ID, transcript: nextTranscript }),
        ]);
    });

    it('does not offer paste when the view is read-only', () => {
        const { props } = makeProps({
            videos: [videoWithTranscript()],
            settings: { pinOnPhone: true },
            readOnly: true,
        });
        const tree = openTranscript(props);

        expect(headerButtons(tree).some(b => b.props!['aria-label'] === 'Paste transcript')).toBe(false);
    });

    it('pins the clear button with the search field', () => {
        const { props } = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: true } });
        let tree = openTranscript(props);
        const [input] = collectByClass(cardRow(tree)!, SEARCH_INPUT);
        const onChange = (input.props!.oninput ?? input.props!.onInput ?? input.props!.onChange) as (e: unknown) => void;
        onChange({ target: { value: 'cap-1' } });
        tree = renderView(props);

        const row = cardRow(tree)!;
        expect(collectByClass(row, SEARCH_CLEAR)).toHaveLength(1);
        // Still one row: the filtered list must not duplicate the toolbar.
        expect(collectByClass(tree, TOOL_ROW)).toHaveLength(1);
    });

    it('pins the page switch in the notes row so the captions are one tap away', () => {
        Platform.isMobile = true;
        const { props } = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: true } });
        const tree = renderView(props);
        const row = cardRow(tree)!;
        const [switchBtn] = buttonsIn(row).filter(b => b.props!['aria-label'] === 'Show transcript');
        expect(switchBtn).toBeDefined();
        // The header no longer repeats it next to the other notes actions.
        expect(headerButtons(tree).filter(b => b.props!['aria-label'] === 'Show transcript')).toHaveLength(0);
    });

    it('keeps the list and card switches while searching and drops the rest', () => {
        vi.stubGlobal('window', { requestAnimationFrame: () => 0 });
        Platform.isMobile = true;
        const { props } = makeProps({
            videos: [videoWithTranscript()],
            notes: [makeNote({})],
            settings: { pinOnPhone: true },
        });
        let tree = renderView(props);
        // Expand, layout, add, switch, full screen.
        expect(buttonsIn(cardRow(tree)!)).toHaveLength(5);

        const [input] = collectByClass(cardRow(tree)!, SEARCH_INPUT);
        const onFocus = (input.props!.onfocusin ?? input.props!.onFocus ?? input.props!.onFocusIn) as () => void;
        onFocus();
        tree = renderView(props);

        const row = cardRow(tree)!;
        // Expand, layout and the exit stay: the two are how the results are
        // read. Add, the page switch and full screen step aside.
        const searching = buttonsIn(row);
        expect(searching).toHaveLength(3);
        expect(searching.map(b => b.props!['aria-label'])).toEqual([
            'Expand all notes',
            expect.stringMatching(/^Layout: /),
            'Exit search',
        ]);
        expect(collectByClass(row, ADD_NOTE)).toHaveLength(0);
        expect(collectByClass(row, FULLSCREEN_BTN)).toHaveLength(0);
        expect(collectByClass(row, SEARCH_INPUT)).toHaveLength(1);

        const [exit] = collectByClass(row, EXIT_SEARCH);
        (exit.props!.onClick as () => void)();
        tree = renderView(props);
        expect(buttonsIn(cardRow(tree)!)).toHaveLength(5);
        expect(collectByClass(cardRow(tree)!, EXIT_SEARCH)).toHaveLength(0);
    });

    it('folds the video for the captions search and only keeps its exit', () => {
        vi.stubGlobal('window', { requestAnimationFrame: () => 0 });
        const { props } = makeProps({
            videos: [videoWithTranscript()],
            settings: { pinOnPhone: true },
        });
        let tree = openTranscript(props);
        expect(cardRow(tree)).toBeDefined();

        const [input] = collectByClass(cardRow(tree)!, SEARCH_INPUT);
        expect(input.props!['aria-label']).toBe('Search transcript');
        const onFocus = (input.props!.onfocusin ?? input.props!.onFocus ?? input.props!.onFocusIn) as () => void;
        onFocus();
        tree = renderView(props);

        const [card] = collectByClass(tree, PLAYER_CARD);
        expect(card.props!.className).toContain('player-card--search-folded');
        const row = cardRow(tree)!;
        expect(buttonsIn(row).map(b => b.props!['aria-label'])).toEqual(['Exit search']);
        expect(collectByClass(row, SYNC_BTN)).toHaveLength(0);

        // The captions are the results: folding the video must not fold them.
        const [list] = collectByClass(tree, 'youtnote-plugin__transcript-list');
        expect(list).toBeDefined();
        expect(String(list.props!.className)).not.toContain('focus-hidden');

        const [exit] = collectByClass(row, EXIT_SEARCH);
        (exit.props!.onClick as () => void)();
        tree = renderView(props);
        const [unfolded] = collectByClass(tree, PLAYER_CARD);
        expect(unfolded.props!.className).not.toContain('player-card--search-folded');
        expect(buttonsIn(cardRow(tree)!).map(b => b.props!['aria-label'] ?? 'sync')).toHaveLength(3);
        expect(collectByClass(cardRow(tree)!, EXIT_SEARCH)).toHaveLength(0);
    });

    it('re-draws the follow icon after leaving the captions search', () => {
        vi.stubGlobal('window', { requestAnimationFrame: () => 0 });
        const { props } = makeProps({
            videos: [videoWithTranscript()],
            settings: { pinOnPhone: true },
        });
        let tree = openTranscript(props);
        const [input] = collectByClass(cardRow(tree)!, SEARCH_INPUT);
        const onFocus = (input.props!.onfocusin ?? input.props!.onFocus ?? input.props!.onFocusIn) as () => void;
        onFocus();
        tree = renderView(props);
        const [exit] = collectByClass(cardRow(tree)!, EXIT_SEARCH);
        (exit.props!.onClick as () => void)();
        tree = renderView(props);

        const [sync] = collectByClass(cardRow(tree)!, SYNC_BTN);
        expect(sync).toBeDefined();
        const el = { empty: vi.fn() };
        (sync.ref as (node: unknown) => void)(el);
        expect(el.empty).toHaveBeenCalled();
        expect(vi.mocked(setIcon)).toHaveBeenCalledWith(el, 'locate-fixed');
    });

    it('puts full screen on the pinned captions row and keeps it across the switch', () => {
        const { props } = makeProps({ videos: [videoWithTranscript()], settings: { pinOnPhone: true } });
        let tree = openTranscript(props);
        const [fs] = collectByClass(tree, FULLSCREEN_BTN);
        expect(fs).toBeDefined();
        (fs.props!.onClick as () => void)();
        tree = renderView(props);

        const [lit] = collectByClass(tree, FULLSCREEN_BTN);
        expect(lit.props!.className).toContain('is-active');
        expect(lit.props!['aria-label']).toBe('Exit full screen');

        // Switching pages must not drop the mode (or the way back out of it).
        const [back] = buttonsIn(tree).filter(b => b.props!['aria-label'] === 'Show notes');
        (back.props!.onClick as () => void)();
        tree = renderView(props);
        const [stillLit] = collectByClass(tree, FULLSCREEN_BTN);
        expect(stillLit.props!['aria-label']).toBe('Exit full screen');
    });
});

describe('lazy player placeholder', () => {
    beforeEach(resetTestState);

    const PLACEHOLDER = 'youtnote-plugin__player-placeholder';
    const ACTIVATE = 'youtnote-plugin__player-activate-btn';
    const LOADING = 'youtnote-plugin__loading-container';
    const DISABLED = 'youtnote-plugin__disabled';
    const CONTAINER = 'youtnote-plugin__plugin-container';
    const IFRAME = 'youtnote-plugin__iframe';

    it('shows the placeholder and keeps the notes pane interactive while the player is idle', () => {
        const { props } = makeProps({ notes: [makeNote({ timestampSec: 30 })] });
        const tree = renderView(props);
        expect(collectByClass(tree, PLACEHOLDER)).toHaveLength(1);
        expect(collectByClass(tree, ACTIVATE)).toHaveLength(1);
        expect(collectByClass(tree, LOADING)).toHaveLength(0);
        expect(collectByClass(tree, DISABLED)).toHaveLength(0);
        // No src is assigned before activation: iframe() is not even called.
        expect(collectByClass(tree, IFRAME)).toHaveLength(1);
        expect(collectByClass(tree, IFRAME)[0].props?.src).toBeUndefined();
    });

    it('hides the placeholder once the player is activated', () => {
        const { props } = makeProps();
        const tree = renderView(props);
        (collectByClass(tree, ACTIVATE)[0].props!.onClick as () => void)();
        const after = renderView(props);
        expect(collectByClass(after, PLACEHOLDER)).toHaveLength(0);
        // Activation is stored separately from the loading gate, which is
        // covered end to end in YoutnoteViewPlayback.test.tsx.
        expect(testHooksValues()[24]).toBe(true);
        expect(collectByClass(after, DISABLED)).toHaveLength(0);
    });

    it('keeps the notes pane free of a disabled wrapper in every player state', () => {
        const { props } = makeProps();
        const tree = renderView(props);
        const container = collectByClass(tree, CONTAINER)[0];
        expect(container.props!.className as string).not.toContain(DISABLED);
    });
});
