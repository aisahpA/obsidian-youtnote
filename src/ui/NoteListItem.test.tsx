import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { App } from 'obsidian';
import type { Note, NoteListItemProps, Video, YoutnoteViewContext } from '../types';
import { showYoutnoteNotice } from '../notices';

/**
 * The component is rendered by calling its inner function directly, so the
 * hooks have to be stand-ins with stable slots across calls: a ref must keep
 * writing into the same object, or the node the test reads is not the one the
 * effect would have pointed at.
 */
vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    const hooks = { refs: [] as { current: unknown }[], refCursor: 0 };
    return {
        ...actual,
        __youtnoteTestHooks: hooks,
        useState: <T,>(init: T | (() => T)) => [typeof init === 'function' ? (init as () => T)() : init, () => {}] as [T, (v: T) => void],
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

interface RecordedMenuItem {
    title: string;
    icon: string;
    warning: boolean;
    click(): void;
}

interface RecordedMenu {
    items: RecordedMenuItem[];
    separators: number;
    position: { x: number; y: number } | null;
}

const menuInstances = vi.hoisted(() => [] as RecordedMenu[]);

vi.mock('obsidian', () => {
    class FakeMenuItem {
        title = '';
        icon = '';
        warning = false;
        clickHandler: (() => void) | null = null;

        setTitle(title: string) {
            this.title = title;
            return this;
        }
        setIcon(icon: string) {
            this.icon = icon;
            return this;
        }
        setWarning(warning: boolean) {
            this.warning = warning;
            return this;
        }
        onClick(cb: () => void) {
            this.clickHandler = cb;
            return this;
        }
        click() {
            this.clickHandler?.();
        }
    }

    class FakeMenu {
        items: FakeMenuItem[] = [];
        separators = 0;
        position: { x: number; y: number } | null = null;

        constructor() {
            menuInstances.push(this);
        }

        addItem(cb: (item: FakeMenuItem) => void) {
            const item = new FakeMenuItem();
            cb(item);
            this.items.push(item);
            return this;
        }

        addSeparator() {
            this.separators++;
            return this;
        }

        showAtPosition(pos: { x: number; y: number }) {
            this.position = pos;
        }
    }

    return {
        MarkdownRenderer: { render: vi.fn(() => Promise.resolve()) },
        Component: class {},
        App: class {},
        TFile: class {},
        Notice: class {},
        Platform: { isMobile: false, isPhone: false, isTablet: false, isDesktop: true },
        setIcon: vi.fn(),
        Menu: FakeMenu,
    };
});

vi.mock('../notices', () => ({ showYoutnoteNotice: vi.fn() }));
vi.mock('./ObsidianEditor', () => ({ ObsidianEditor: () => null }));
vi.mock('./MessageBoxes', () => ({
    AlertModal: class {
        open() {}
    },
    ConfirmModal: class {
        open() {}
    },
    AIGenerationModal: class {},
    MISSING_AI_API_KEY_MESSAGE: '',
    showAISetupModal: vi.fn(),
}));

const { NoteListItem } = await import('./NoteListItem');
const { __youtnoteTestHooks } = await import('react') as unknown as {
    __youtnoteTestHooks: { refs: { current: unknown }[]; refCursor: number };
};

interface VNodeLike {
    type?: unknown;
    props?: Record<string, unknown> & { children?: unknown };
}

const writeText = vi.fn();
const flushPromises = () => new Promise(resolve => window.setTimeout(resolve, 0));
const YT_ID = 'dQw4w9WgXcQ';

const TEST_VIDEO: Video = {
    id: 'video-1' as Video['id'],
    url: `https://www.youtube.com/watch?v=${YT_ID}`,
    title: 'Test Video',
};

function makeNote(overrides: Partial<Note> = {}): Note {
    return {
        id: 'note-1' as Note['id'],
        videoId: 'video-1' as Note['videoId'],
        timestampSec: 125,
        bodyMarkdown: '# Heading\n\nSome **markdown** body',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        ...overrides,
    };
}

function makeProps(overrides: Partial<NoteListItemProps> = {}): NoteListItemProps {
    return {
        app: {} as App,
        view: { getMutationGuard: () => () => true } as unknown as YoutnoteViewContext,
        note: makeNote(),
        video: TEST_VIDEO,
        isExpanded: true,
        layout: 'card',
        isPlaying: false,
        isEditing: false,
        isAddingNote: false,
        editingTimestampId: null,
        editTimestampValue: '',
        timestampError: null,
        editNoteBody: '',
        maxDuration: 600,
        newLineTrigger: 'enter',
        isGeneral: false,
        readOnly: false,
        onToggleExpand: vi.fn(),
        onSeek: vi.fn(),
        onStartEdit: vi.fn(),
        onSaveEdit: vi.fn(),
        onCancelEdit: vi.fn(),
        onBodyChange: vi.fn(),
        onStartTimestampEdit: vi.fn(),
        onSaveTimestampEdit: vi.fn(),
        onCancelTimestampEdit: vi.fn(),
        onTimestampChange: vi.fn(),
        onDelete: vi.fn(),
        ...overrides,
    };
}

function renderNoteItem(overrides: Partial<NoteListItemProps> = {}) {
    __youtnoteTestHooks.refCursor = 0;
    const props = makeProps(overrides);
    const render = (NoteListItem as unknown as { type: (p: NoteListItemProps) => unknown }).type;
    return { tree: render(props) as VNodeLike, props };
}

function walkVNodes(node: unknown, visit: (vnode: VNodeLike) => void): void {
    if (Array.isArray(node)) {
        node.forEach(child => walkVNodes(child, visit));
        return;
    }
    if (!node || typeof node !== 'object') return;
    const vnode = node as VNodeLike;
    visit(vnode);
    walkVNodes(vnode.props?.children, visit);
}

function vnodeWithClass(tree: VNodeLike, className: string): VNodeLike {
    let found: VNodeLike | undefined;
    walkVNodes(tree, vnode => {
        const value = vnode.props?.className;
        if (typeof value === 'string' && value.split(/\s+/).includes(className)) found = vnode;
    });
    if (!found) throw new Error(`the note header has no ${className}`);
    return found;
}

function invokeClick(vnode: VNodeLike, event: Record<string, unknown> = {}) {
    const onClick = vnode.props?.onClick;
    if (typeof onClick !== 'function') throw new Error('vnode has no onClick handler');
    const stopPropagation = vi.fn();
    (onClick as (e: unknown) => void)({ stopPropagation, ...event });
    return stopPropagation;
}

/** Stubs a live text selection so the selection-aware handlers can be tested. */
function stubSelection(text: string) {
    vi.stubGlobal('window', {
        setTimeout,
        clearTimeout,
        getSelection: () => ({ isCollapsed: text.length === 0, toString: () => text }),
    });
}

/** Opens the note menu the way the reader does: right click or the three-dot button. */
function openMenu(tree: VNodeLike, via: 'context' | 'button' = 'context') {
    const node = via === 'button' ? vnodeWithClass(tree, 'youtnote-plugin__note-menu-toggle') : tree;
    const handler = via === 'button' ? node.props?.onClick : tree.props?.onContextMenu;
    if (typeof handler !== 'function') throw new Error('the note has no menu opener');
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    (handler as (e: unknown) => void)({ preventDefault, stopPropagation, nativeEvent: {}, clientX: 10, clientY: 20 });
    return { preventDefault, stopPropagation };
}

function lastMenu(): RecordedMenu {
    const menu = menuInstances.at(-1);
    if (!menu) throw new Error('no context menu was opened');
    return menu;
}

function copyMenuItem(menu: RecordedMenu): RecordedMenuItem {
    const item = menu.items.find(entry => entry.icon === 'copy');
    if (!item) throw new Error('context menu has no copy item');
    return item;
}

beforeEach(() => {
    writeText.mockReset();
    menuInstances.length = 0;
    vi.mocked(showYoutnoteNotice).mockClear();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('window', { setTimeout, clearTimeout });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('NoteListItem menu actions', () => {
    it('orders menu items as edit, edit timestamp, copy, delete', () => {
        const { tree } = renderNoteItem();
        openMenu(tree);

        const menu = lastMenu();
        expect(menu.position).toEqual({ x: 10, y: 20 });
        expect(menu.items.map(item => item.icon)).toEqual(['pencil', 'clock', 'copy', 'trash']);
        expect(menu.separators).toBe(1);
    });

    it('opens the same menu from the card three-dot button', () => {
        const { tree } = renderNoteItem();
        openMenu(tree, 'button');

        expect(lastMenu().items.map(item => item.icon)).toEqual(['pencil', 'clock', 'copy', 'trash']);
    });

    it('omits edit timestamp for general notes but keeps copy', () => {
        const { tree } = renderNoteItem({ isGeneral: true });
        openMenu(tree);
        expect(lastMenu().items.map(item => item.icon)).toEqual(['pencil', 'copy', 'trash']);
    });

    it('copies a timestamped note with a link to that moment', async () => {
        writeText.mockResolvedValue(undefined);
        const body = '# Heading\n\nSome **markdown** body';
        const { tree } = renderNoteItem({ note: makeNote({ bodyMarkdown: body }) });

        openMenu(tree);
        copyMenuItem(lastMenu()).click();
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith(`[2:05](https://youtu.be/${YT_ID}?t=125)\n${body}`);
        expect(showYoutnoteNotice).toHaveBeenCalledTimes(1);
    });

    it('formats the copied timestamp by the note\'s own position', async () => {
        writeText.mockResolvedValue(undefined);
        const { tree } = renderNoteItem({ note: makeNote({ timestampSec: 3725 }) });

        openMenu(tree);
        copyMenuItem(lastMenu()).click();
        await flushPromises();

        expect(writeText.mock.calls[0]?.[0]).toMatch(new RegExp(`^\\[1:02:05\\]\\(https://youtu\\.be/${YT_ID}\\?t=3725\\)`));
    });

    it('copies a general note with a video title link', async () => {
        writeText.mockResolvedValue(undefined);
        const body = 'General **markdown** note';
        const { tree } = renderNoteItem({ isGeneral: true, note: makeNote({ bodyMarkdown: body, timestampSec: -1 }) });

        openMenu(tree);
        copyMenuItem(lastMenu()).click();
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith(`[Test Video](${TEST_VIDEO.url})\n\n${body}`);
    });

    it('falls back to the raw video url when the video has no title', async () => {
        writeText.mockResolvedValue(undefined);
        const { tree } = renderNoteItem({
            isGeneral: true,
            video: { ...TEST_VIDEO, title: '' },
            note: makeNote({ bodyMarkdown: 'body', timestampSec: -1 }),
        });

        openMenu(tree);
        copyMenuItem(lastMenu()).click();
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith(`[${TEST_VIDEO.url}](${TEST_VIDEO.url})\n\nbody`);
    });

    it('keeps the video url in the timestamp link for a non-YouTube video', async () => {
        writeText.mockResolvedValue(undefined);
        const url = 'https://example.com/watch/abc';
        const { tree } = renderNoteItem({ video: { ...TEST_VIDEO, url }, note: makeNote({ timestampSec: 30 }) });

        openMenu(tree);
        copyMenuItem(lastMenu()).click();
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith(`[0:30](${url})\n# Heading\n\nSome **markdown** body`);
    });

    it('copies only the body when no video is available', async () => {
        writeText.mockResolvedValue(undefined);
        const body = 'Note without video context';
        const { tree } = renderNoteItem({ video: null, note: makeNote({ bodyMarkdown: body }) });

        openMenu(tree);
        copyMenuItem(lastMenu()).click();
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith(body);
    });

    it('shows an error notice when copying fails', async () => {
        writeText.mockRejectedValue(new Error('clipboard denied'));
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { tree } = renderNoteItem();

        openMenu(tree);
        copyMenuItem(lastMenu()).click();
        await flushPromises();

        expect(vi.mocked(showYoutnoteNotice).mock.calls[0]?.[1]).toMatchObject({ severity: 'error' });
        consoleSpy.mockRestore();
    });

    it('offers only the copy item for a read-only note', async () => {
        writeText.mockResolvedValue(undefined);
        const body = 'Read-only menu copy';
        const { tree } = renderNoteItem({ readOnly: true, note: makeNote({ bodyMarkdown: body }) });

        expect(openMenu(tree).preventDefault).toHaveBeenCalled();
        const menu = lastMenu();
        expect(menu.items).toHaveLength(1);
        expect(menu.items[0]?.icon).toBe('copy');
        expect(menu.separators).toBe(0);

        menu.items[0]?.click();
        await flushPromises();

        expect(writeText).toHaveBeenCalledWith(`[2:05](https://youtu.be/${YT_ID}?t=125)\n${body}`);
    });

    it('does not open the menu while editing a timestamp', () => {
        const note = makeNote();
        const { tree } = renderNoteItem({ editingTimestampId: note.id });
        expect(openMenu(tree).preventDefault).not.toHaveBeenCalled();
        expect(menuInstances).toHaveLength(0);
    });

    it('has no three-dot button while editing the body', () => {
        const { tree } = renderNoteItem({ isEditing: true });
        expect(() => vnodeWithClass(tree, 'youtnote-plugin__note-menu-toggle')).toThrow();
    });

    it('leaves a right click with selected text to the browser, so Copy stays available', () => {
        stubSelection('selected words');
        const { tree } = renderNoteItem();
        expect(openMenu(tree).preventDefault).not.toHaveBeenCalled();
        expect(menuInstances).toHaveLength(0);
    });

    it('still opens the note menu when no text is selected', () => {
        stubSelection('');
        const { tree } = renderNoteItem();
        expect(openMenu(tree).preventDefault).toHaveBeenCalled();
        expect(menuInstances).toHaveLength(1);
    });
});

describe('NoteListItem click zones', () => {
    it('card: a click on the card body does not fold', () => {
        const { tree, props } = renderNoteItem({ layout: 'card' });
        (tree.props!.onClick as (e: unknown) => void)({ target: { closest: () => null } });
        expect(props.onToggleExpand).not.toHaveBeenCalled();
    });

    it('card: a click on the header blank space folds', () => {
        const { tree, props } = renderNoteItem({ layout: 'card' });
        const header = vnodeWithClass(tree, 'youtnote-plugin__note-header');
        (header.props!.onClick as (e: unknown) => void)({ target: { closest: () => null } });
        expect(props.onToggleExpand).toHaveBeenCalledWith(expect.anything(), props.note.id);
    });

    it('card: a click on a button in the header does not fold', () => {
        const { tree, props } = renderNoteItem({ layout: 'card' });
        const header = vnodeWithClass(tree, 'youtnote-plugin__note-header');
        (header.props!.onClick as (e: unknown) => void)({ target: { closest: () => ({}) } });
        expect(props.onToggleExpand).not.toHaveBeenCalled();
    });

    it('list: a click on the row folds', () => {
        const { tree, props } = renderNoteItem({ layout: 'list' });
        (tree.props!.onClick as (e: unknown) => void)({ target: { closest: () => null } });
        expect(props.onToggleExpand).toHaveBeenCalledWith(expect.anything(), props.note.id);
    });

    it('list: a click that ends a text drag does not fold', () => {
        stubSelection('selected words');
        const { tree, props } = renderNoteItem({ layout: 'list' });
        (tree.props!.onClick as (e: unknown) => void)({ target: { closest: () => null } });
        expect(props.onToggleExpand).not.toHaveBeenCalled();
    });

    it('list: no three-dot button — the row menu carries the actions', () => {
        const { tree } = renderNoteItem({ layout: 'list' });
        expect(() => vnodeWithClass(tree, 'youtnote-plugin__note-menu-toggle')).toThrow();
    });

    it('a general note label click does not fold', () => {
        const { tree, props } = renderNoteItem({ isGeneral: true, note: makeNote({ timestampSec: -1 }) });
        invokeClick(vnodeWithClass(tree, 'youtnote-plugin__general-note-label'));
        expect(props.onToggleExpand).not.toHaveBeenCalled();
    });
});

describe('NoteListItem editing header press', () => {
    function pressHeader(tree: VNodeLike, closest: () => unknown) {
        const header = vnodeWithClass(tree, 'youtnote-plugin__note-header');
        const onMouseDown = header.props?.onMouseDown;
        if (typeof onMouseDown !== 'function') throw new Error('the header has no mousedown handler');
        (onMouseDown as (e: unknown) => void)({ target: { closest } });
    }

    function clickHeader(tree: VNodeLike, closest: () => unknown = () => null) {
        const header = vnodeWithClass(tree, 'youtnote-plugin__note-header');
        const onClick = header.props?.onClick;
        if (typeof onClick !== 'function') throw new Error('the header has no click handler');
        (onClick as (e: unknown) => void)({ target: { closest }, stopPropagation: vi.fn() });
    }

    // The ref lives in a stable mock slot: rendering the reading state after
    // the edit press reuses it, which is exactly what happens when blur clears
    // `isEditing` between mousedown and click.
    it('a blank press while editing leaves the card open when the click arrives', () => {
        const editing = renderNoteItem({ isEditing: true });
        pressHeader(editing.tree, () => null);
        const reading = renderNoteItem({ isEditing: false });
        clickHeader(reading.tree);
        expect(reading.props.onToggleExpand).not.toHaveBeenCalled();
    });

    it('consumes the mark so the next click folds again', () => {
        const editing = renderNoteItem({ isEditing: true });
        pressHeader(editing.tree, () => null);
        const reading = renderNoteItem({ isEditing: false });
        clickHeader(reading.tree);
        clickHeader(reading.tree);
        expect(reading.props.onToggleExpand).toHaveBeenCalledTimes(1);
    });

    it('buttons and the timestamp set no mark', () => {
        const editing = renderNoteItem({ isEditing: true });
        pressHeader(editing.tree, () => ({}));
        const reading = renderNoteItem({ isEditing: false });
        clickHeader(reading.tree);
        expect(reading.props.onToggleExpand).toHaveBeenCalledTimes(1);
    });

    it('a blank press while reading sets no mark', () => {
        const reading = renderNoteItem({ isEditing: false });
        pressHeader(reading.tree, () => null);
        clickHeader(reading.tree);
        expect(reading.props.onToggleExpand).toHaveBeenCalledTimes(1);
    });

    it('list layout sets no mark', () => {
        const list = renderNoteItem({ isEditing: true, layout: 'list' });
        pressHeader(list.tree, () => null);
        const card = renderNoteItem({ isEditing: false, layout: 'card' });
        clickHeader(card.tree);
        expect(card.props.onToggleExpand).toHaveBeenCalledTimes(1);
    });
});

describe('NoteListItem double click', () => {
    it('opens the editor without folding or seeking the row', () => {
        const removeAllRanges = vi.fn();
        vi.stubGlobal('window', { setTimeout, clearTimeout, getSelection: () => ({ removeAllRanges }) });
        const { tree, props } = renderNoteItem({ isExpanded: false });

        let zone: VNodeLike | undefined;
        walkVNodes(tree, vnode => {
            if (typeof vnode.props?.onDoubleClick === 'function') zone = vnode;
        });
        expect(zone).toBeDefined();
        (zone!.props!.onDoubleClick as (e: unknown) => void)({ target: { closest: () => null } });

        expect(props.onStartEdit).toHaveBeenCalledWith(props.note.id, props.note.bodyMarkdown);
        expect(props.onToggleExpand).not.toHaveBeenCalled();
        expect(removeAllRanges).toHaveBeenCalled();
    });

    it('leaves the body presses alone so text can be dragged and selected', () => {
        const { tree } = renderNoteItem();
        // The body zone is a child component: its class is computed inside
        // that component, so find it by the double-click handler it owns.
        let zone: VNodeLike | undefined;
        walkVNodes(tree, vnode => {
            if (typeof vnode.props?.onDoubleClick === 'function') zone = vnode;
        });
        expect(zone).toBeDefined();
        expect(zone!.props?.onMouseDown).toBeUndefined();
    });
});

describe('NoteListItem phone edit exits', () => {
    /**
     * Adding a note creates the row first, so cancelling would leave an empty
     * row behind — the same thing "done" leaves when nothing was typed. One
     * exit is the honest count there; rewriting an existing note keeps both,
     * because cancel is the only way to leave the old text alone.
     */
    it('offers two exits when rewriting and one when adding', async () => {
        const { Platform } = await import('obsidian') as unknown as { Platform: { isMobile: boolean } };
        const previous = Platform.isMobile;
        Platform.isMobile = true;
        try {
            const exits = (overrides: Partial<NoteListItemProps>) => {
                const { tree } = renderNoteItem({ isEditing: true, ...overrides });
                const labels: unknown[] = [];
                walkVNodes(tree, vnode => {
                    const className = vnode.props?.className;
                    if (typeof className === 'string' && className.split(/\s+/).includes('youtnote-plugin__edit-action')) {
                        labels.push(vnode.props?.['aria-label']);
                    }
                });
                return labels;
            };

            expect(exits({ isAddingNote: false })).toEqual(['Cancel editing', 'Done editing']);
            expect(exits({ isAddingNote: true })).toEqual(['Done editing']);
        } finally {
            Platform.isMobile = previous;
        }
    });
});
