import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Platform } from 'obsidian';
import { Prec } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { getMarkdownEditorClass } from '../markdownEditor';
import {
    ObsidianEditorProps,
    YoutnoteViewContext,
    MarkdownEditorClass,
    MarkdownController
} from '../types';

const noop = () => {};
let cachedPrec: typeof Prec | null = null;
let cachedEditorView: typeof EditorView | null = null;
let cachedKeymap: typeof keymap | null = null;
let cachedLineNumbers: typeof lineNumbers | null = null;

/**
 * Brings the editor into the part of the screen the user can actually see.
 *
 * `scrollIntoView` alone was not enough on a phone: it scrolled against the
 * plugin's own scroll container, so the keyboard (which sits outside that
 * container) still covered the text. This scrolls the editor's ancestors
 * directly, and measures the visible band between the sticky player strip on
 * top and the keyboard at the bottom.
 */
function stickyStrip(scroller: HTMLElement | null): HTMLElement | null {
    const candidates = Array.from(scroller?.querySelectorAll<HTMLElement>('.youtnote-plugin__player-container') ?? []);
    return candidates.find(el => activeWindow.getComputedStyle(el).position === 'sticky') ?? null;
}

function revealEditor(el: HTMLElement, owner?: HTMLElement): void {
    // On mobile the container used to be a scroll box of its own
    // (`.is-mobile .plugin-container { overflow-y: auto }`) with the player
    // strip pinned inside it. It is `overflow: hidden` while editing now, so
    // the frame is normally not a scroll target at all and the editor scrolls
    // itself; the measurement below still works for the layouts that do
    // scroll, and `isScrollFrame` decides which of the two applies.
    const scroller = (owner ?? el).closest<HTMLElement>('.youtnote-plugin__plugin-container');
    const scrollTop = scroller?.scrollTop ?? 0;
    const strip = stickyStrip(scroller);
    // Only what the strip actually covers is out of bounds. The old
    // `min(stripBottom, scrollTop)` became "everything scrolled so far" as soon
    // as the list scrolled, so the band's top wandered from one open to the
    // next.
    const bandTop = strip ? Math.max(0, strip.getBoundingClientRect().bottom) : 0;
    const bandBottom = (activeWindow.visualViewport?.height ?? activeWindow.innerHeight)
        - (strip ? 0 : scrollTop);
    const margin = 12;
    // Leave one more screen line above the caret, so what was just typed stays
    // in view once the line breaks.
    const lead = margin * 3;

    const rect = el.getBoundingClientRect();
    const below = rect.top > bandBottom - margin;
    const above = rect.top < bandTop + margin;
    if (!below && !above) return;

    let delta: number;
    if (above) {
        delta = rect.top - bandTop - margin - lead;
    } else {
        delta = rect.bottom - (bandBottom - margin - lead);
    }
    if (!delta) return;

    const firstScrollable = (from: HTMLElement | null): HTMLElement | null => {
        let node = from;
        while (node && node !== activeDocument.body) {
            const style = activeWindow.getComputedStyle(node);
            if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
            node = node.parentElement;
        }
        return null;
    };

    // `overflow: hidden` still reports a scrollHeight bigger than its
    // clientHeight, so the test has to be on the declared overflow too:
    // scrolling a clipped frame does not reveal anything, it only shifts the
    // note head up under the strip.
    const isScrollFrame = (node: HTMLElement | null): node is HTMLElement =>
        !!node
        && node.scrollHeight > node.clientHeight
        && /(auto|scroll)/.test(activeWindow.getComputedStyle(node).overflowY);

    const target = isScrollFrame(scroller) ? scroller : firstScrollable(el);
    if (target) {
        // Scrolling up is clamped at the content top, so the header stays put.
        target.scrollBy({ top: delta });
    } else {
        activeWindow.scrollBy({ top: delta });
        return;
    }

    // The keyboard animation changes the visual viewport while the first scroll
    // is still being applied: correct once more after layout settles.
    window.setTimeout(() => {
        if (!el.isConnected) return;
        const now = el.getBoundingClientRect();
        const bottom = (activeWindow.visualViewport?.height ?? activeWindow.innerHeight) - margin;
        if (now.top > bottom) {
            target.scrollBy({ top: now.top - bottom + margin + lead });
        }
    }, 250);
}

/**
 * Creates a controller object that Obsidian's MarkdownEditor expects as its "owner".
 */
function getMarkdownController(
    view: YoutnoteViewContext,
    getEditor: () => { focus(): void } | undefined
): MarkdownController {
    return {
        app: view.app,
        showSearch: noop,
        toggleMode: noop,
        onMarkdownScroll: noop,
        getMode: () => 'source',
        scroll: 0,
        editMode: null,
        get editor() {
            return getEditor();
        },
        get file() {
            return view.file;
        },
        get path() {
            return view.file?.path ?? '';
        },
    };
}

export const ObsidianEditor: React.FC<ObsidianEditorProps> = ({ app, view, value, onChange, onSave, onBlur, newLineTrigger }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const editorInstanceRef = useRef<InstanceType<MarkdownEditorClass> | null>(null);
    const isSavingRef = useRef(false);
    const onSaveRef = useRef(onSave);
    const onChangeRef = useRef(onChange);
    const newLineTriggerRef = useRef(newLineTrigger);
    
    // Keep refs up to date
    useEffect(() => {
        onSaveRef.current = onSave;
        onChangeRef.current = onChange;
        newLineTriggerRef.current = newLineTrigger;
    }, [onSave, onChange, newLineTrigger]);

    // Layout effect, not a passive one: the editor is created and its text
    // filled in before the browser paints. As a passive effect the container
    // painted empty for a frame on entry, which read as a flash of missing
    // text between the rendered note and the editor.
    useLayoutEffect(() => {
        if (!containerRef.current) return;
        const container = containerRef.current;
        const plugin = view.plugin;
        if (!plugin.MarkdownEditor) {
            plugin.MarkdownEditor = getMarkdownEditorClass(app);
        }
        const EditorClass = plugin.MarkdownEditor;

        if (!EditorClass) {
            console.error('[Youtnote] MarkdownEditor class not available');
            return;
        }

        class YoutnoteEditor extends EditorClass {
            updateBottomPadding() {}

            onUpdate(update: unknown, changed: boolean) {
                super.onUpdate(update, changed);
                if (changed) {
                    const text = this.get();
                    onChangeRef.current(text);
                }
            }

            buildLocalExtensions(): unknown[] {
                const extensions = super.buildLocalExtensions();
                if (!cachedPrec || !cachedEditorView || !cachedKeymap || !cachedLineNumbers) {
                    cachedPrec = Prec;
                    cachedEditorView = EditorView;
                    cachedKeymap = keymap;
                    cachedLineNumbers = lineNumbers;
                }

                // Line numbers down the left, as on main. The numbers are the
                // document's logical lines: a paragraph soft-wrapped over three
                // rows still counts once.
                extensions.push(cachedLineNumbers());

                extensions.push(
                    cachedPrec.highest(
                        cachedEditorView.domEventHandlers({
                            focus: () => {
                                view.activeEditor = controller;
                                window.setTimeout(() => {
                                    const ws = app.workspace as unknown as { activeEditor: MarkdownController | null };
                                    ws.activeEditor = controller;
                                    if (Platform.isMobile) {
                                        app.mobileToolbar?.update();
                                    }
                                });
                                return true;
                            },
                            blur: () => {
                                if (Platform.isMobile) {
                                    app.mobileToolbar?.update();
                                }
                                return true;
                            },
                        })
                    )
                );

                // On mobile, Enter always inserts a newline (no Shift key available).
                // Save is done via an explicit button instead.
                if (!Platform.isMobile) {
                    const makeEnterHandler = (mod: boolean, shift: boolean) => () => {
                        const trigger = newLineTriggerRef.current;
                        const shouldSave = trigger === 'enter'
                            ? (shift || mod)
                            : !(shift || mod);

                        if (shouldSave) {
                            isSavingRef.current = true;
                            onSaveRef.current();
                            return true;
                        }
                        return false;
                    };

                    extensions.push(
                        cachedPrec.highest(
                            cachedKeymap.of([
                                {
                                    key: 'Enter',
                                    run: makeEnterHandler(false, false),
                                    shift: makeEnterHandler(false, true),
                                },
                                {
                                    key: 'Mod-Enter',
                                    run: makeEnterHandler(true, false),
                                    shift: makeEnterHandler(true, true),
                                },
                            ])
                        )
                    );
                }

                return extensions;
            }
        }

        const controller = getMarkdownController(view, () => editor.editor);
        const editor = plugin.addChild(new YoutnoteEditor(app, container, controller));
        controller.editMode = editor;

        editorInstanceRef.current = editor;
        editor.set(value || '');

        // Keep the caret in the visible band while typing: the editor can grow
        // past the screen, and then nothing else brings the caret back.
        const onSelectionChange = () => {
            if (!Platform.isMobile) return;
            const sel = activeWindow.getSelection();
            const anchor = sel?.anchorNode;
            if (!anchor) return;
            const caretEl = anchor.nodeType === Node.ELEMENT_NODE
                ? (anchor as HTMLElement)
                : (anchor.parentElement ?? container);
            revealEditor(caretEl, container);
        };
        activeDocument.addEventListener('selectionchange', onSelectionChange);

        // Focus the editor with the caret at the end: editing a note is almost
        // always appending to it. editor.editor only forward-declares focus(),
        // so look up the real CodeMirror view through the DOM tile instead.
        window.setTimeout(() => {
            const cmContent = container.querySelector<HTMLElement>('.cm-content');
            const cmView = (cmContent as unknown as { cmTile?: { view?: EditorView } } | null)
                ?.cmTile?.view;
            if (cmView) {
                const end = cmView.state.doc.length;
                cmView.dispatch({ selection: { anchor: end, head: end } });
                cmView.focus();
            } else {
                editor.editor?.focus();
            }
            // Scroll editor into view after a short delay to let layout settle
            if (Platform.isMobile) {
                window.setTimeout(() => revealEditor(container.querySelector<HTMLElement>('.cm-content') ?? container, container), 100);
            }
        }, 50);

        // The keyboard covers the bottom of the screen on mobile: reveal again
        // once it is up, and again whenever the visual viewport shrinks.
        const vv = activeWindow.visualViewport;
        const onViewportResize = () => revealEditor(container);

        // Android opens the keyboard without shrinking the layout viewport, so
        // the frame stays its full `innerHeight` tall and its bottom — the last
        // lines of a long note — sits under the keys with no scroll left to
        // reach it. Reserve exactly the covered height as bottom padding; the
        // page's scroll range then ends at the keyboard's top edge.
        //
        // Only the keyboard moves this. An earlier version re-measured a height
        // for the editor box on every visual-viewport event, which made the box
        // jump while typing and could leave the note scrolled to its first
        // line; a padding that changes only when the keyboard does cannot.
        let inset = -1;
        const reserveKeyboardSpace = () => {
            if (!Platform.isMobile || !container.isConnected) return;
            const root = container.closest<HTMLElement>('.youtnote-plugin__plugin-container');
            if (!root) return;
            const vvNow = activeWindow.visualViewport;
            // Both terms are in layout-viewport coordinates, so the visual
            // viewport's own offset has to be added back in.
            const covered = vvNow
                ? Math.round(activeWindow.innerHeight - (vvNow.height + vvNow.offsetTop))
                : 0;
            const next = covered > 40 ? covered : 0;
            if (next === inset) return;
            inset = next;
            if (next) {
                root.style.setProperty('--youtnote-keyboard-inset', `${next}px`);
            } else {
                root.style.removeProperty('--youtnote-keyboard-inset');
            }
        };

        const onKeyboardShow = () => {
            reserveKeyboardSpace();
            revealEditor(container);
        };

        if (Platform.isMobile) {
            activeWindow.addEventListener('keyboardDidShow', onKeyboardShow);
            activeWindow.addEventListener('keyboardDidHide', onKeyboardShow);
            vv?.addEventListener('resize', onViewportResize);
            vv?.addEventListener('resize', reserveKeyboardSpace);
            window.setTimeout(reserveKeyboardSpace, 0);
        }

        return () => {
            activeDocument.removeEventListener('selectionchange', onSelectionChange);
            // The reserved space belongs to this edit only; left behind it would
            // leave the reading page padded as if a keyboard were still open.
            container.closest<HTMLElement>('.youtnote-plugin__plugin-container')
                ?.style.removeProperty('--youtnote-keyboard-inset');
            if (Platform.isMobile) {
                activeWindow.removeEventListener('keyboardDidShow', onKeyboardShow);
                activeWindow.removeEventListener('keyboardDidHide', onKeyboardShow);
                vv?.removeEventListener('resize', onViewportResize);
                vv?.removeEventListener('resize', reserveKeyboardSpace);

                if (view.activeEditor === controller) {
                    view.activeEditor = null;
                }

                const ws = app.workspace as unknown as { activeEditor: MarkdownController | null };
                if (ws.activeEditor === controller) {
                    ws.activeEditor = null;
                    app.mobileToolbar?.update();
                }
            }
            plugin.removeChild(editor);
            editorInstanceRef.current = null;
        };
    }, [app, view]);

    return (
        <div 
            ref={containerRef} 
            className="youtnote-plugin__obsidian-editor-container"
            onBlur={(e) => {
                // On mobile, don't end editing on blur — the user needs to
                // interact with Obsidian's toolbar (bold, italic, etc.) which
                // steals focus. A dedicated save button is used instead.
                if (Platform.isMobile) return;
                // Only trigger onBlur if we're not currently saving
                // and if the blur is going outside the editor container
                if (!isSavingRef.current && onBlur && !e.currentTarget.contains(e.relatedTarget)) {
                    onBlur();
                }
                isSavingRef.current = false;
            }}
            tabIndex={-1}
        />
    );
};
