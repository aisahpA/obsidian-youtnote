import React, { useLayoutEffect, useRef, useEffect, useState, useCallback } from 'react';
import classNames from 'classnames';
import { MarkdownRenderer, Component, Platform, setIcon, Menu } from 'obsidian';
import { ObsidianEditor } from './ObsidianEditor';
import { formatNoteTimestamp, isSafeExternalUrl } from '../utils';
import { ConfirmModal } from './MessageBoxes';
import { NoteListItemProps } from '../types';

// Component for markdown rendering
const MarkdownNoteBody: React.FC<{ app: import('obsidian').App; body: string; sourcePath: string; onDoubleClick: () => void; readOnly: boolean; onOverflowChange?: (overflowing: boolean) => void }> = React.memo(({ app, body, sourcePath, onDoubleClick, readOnly, onOverflowChange }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const componentRef = useRef<Component | null>(null);

    // Whether the rendered note is taller than the lines the collapsed row
    // shows, i.e. whether there is anything left to unfold.
    //
    // scrollHeight cannot answer this: with -webkit-line-clamp the element's
    // scroll height is the height of the clamped box, so a clamped note looked
    // exactly as tall as its content. Measure the content instead.
    useLayoutEffect(() => {
        const el = containerRef.current;
        if (!el || !onOverflowChange) return;

        // Measuring the clamped box cannot work: its children are themselves
        // clamped to the visible line count, so they report exactly the height
        // that fits and every note looked complete.
        //
        // Measure the text instead, by laying out a copy of the same nodes with
        // the clamp lifted. The copy is off-screen, invisible, shares the
        // original's width, and never reaches the DOM tree the user sees.
        const measure = () => {
            const box = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            const visibleHeight = box.height
                - (parseFloat(style.paddingTop) || 0)
                - (parseFloat(style.paddingBottom) || 0);
            if (visibleHeight <= 0) {
                onOverflowChange(false);
                return;
            }
            let contentHeight = 0;
            if (typeof document !== 'undefined' && document.body) {
                const probe = document.createElement('div');
                // Copy every property that can change how the text wraps.
                probe.setAttribute('aria-hidden', 'true');
                probe.style.cssText = [
                    'position: absolute',
                    'top: -10000px',
                    'left: -10000px',
                    'visibility: hidden',
                    'pointer-events: none',
                    'z-index: -1',
                    `width: ${box.width}px`,
                    `box-sizing: ${style.boxSizing}`,
                    `padding-left: ${style.paddingLeft}`,
                    `padding-right: ${style.paddingRight}`,
                    `font: ${style.font}`,
                    `font-size: ${style.fontSize}`,
                    `line-height: ${style.lineHeight}`,
                    `letter-spacing: ${style.letterSpacing}`,
                    `word-spacing: ${style.wordSpacing}`,
                    `text-align: ${style.textAlign}`,
                    'white-space: normal',
                ].join(';');
                for (const child of Array.from(el.children)) {
                    probe.appendChild(child.cloneNode(true));
                }
                document.body.appendChild(probe);
                contentHeight = probe.getBoundingClientRect().height
                    - (parseFloat(window.getComputedStyle(probe).paddingTop) || 0)
                    - (parseFloat(window.getComputedStyle(probe).paddingBottom) || 0);
                probe.remove();
            } else {
                // No DOM to measure against: assume the note may be longer, so
                // the row stays openable instead of silently dead.
                onOverflowChange(true);
                return;
            }
            // 2px: sub-pixel rounding must not turn a fitting note into an
            // expandable one, and must not hide the ellipsis of a real overflow.
            onOverflowChange(contentHeight > visibleHeight + 2);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [body, onOverflowChange]);

    useEffect(() => {
        if (!containerRef.current) return;

        // Create a new component for lifecycle management
        if (!componentRef.current) {
            componentRef.current = new Component();
        }

        // Clear previous content
        containerRef.current.empty();

        // Render markdown
        void MarkdownRenderer.render(app, body, containerRef.current, sourcePath, componentRef.current)
            .then(() => {
                if (!readOnly || !containerRef.current) return;
                containerRef.current.querySelectorAll('input, textarea').forEach(el => {
                    (el as HTMLInputElement | HTMLTextAreaElement).disabled = true;
                });
            });

        return () => {
            componentRef.current?.unload();
            componentRef.current = null;
        };
    }, [app, body, sourcePath, readOnly]);

    return (
        <div 
            ref={containerRef} 
            className="youtnote-plugin__markdown-note-body" 
            onDoubleClick={onDoubleClick}
            onClick={(e) => {
                // Links inside the note win over folding it: they are the one
                // place where a click on the text has a meaning of its own.
                // Folding itself is handled by the card around this element.
                const target = e.target as HTMLElement;
                const anchor = target.closest('a');
                if (anchor && containerRef.current?.contains(anchor)) {
                    e.preventDefault();
                    e.stopPropagation();
                    const href = anchor.getAttribute('href');
                    if (href) {
                        if (anchor.classList.contains('internal-link')) {
                            void app.workspace.openLinkText(href, sourcePath, e.ctrlKey || e.metaKey);
                        } else if (isSafeExternalUrl(href)) {
                            activeWindow.open(href, '_blank', 'noopener,noreferrer');
                        }
                    }
                }
            }}
        />
    );
});


MarkdownNoteBody.displayName = 'MarkdownNoteBody';

/**
 * The note's content column. It owns the "read" gesture and nothing else.
 *
 * The gesture used to live on the whole card, which made every leftover click
 * (a menu item dismissed, a timestamp, an icon) part of the range the editor's
 * scroll-into-view measured. A stable block that wraps exactly the reading
 * area gives the editor a small, predictable box to centre on.
 */
const NoteBodyZone: React.FC<{
    onClick: (e: React.MouseEvent<HTMLDivElement>) => void;
    children: React.ReactNode;
    className?: string;
}> = ({ onClick, children, className }) => (
    <div
        className={classNames('youtnote-plugin__note-body-zone', className)}
        onClick={(e) => {
            // Links inside the note keep their own meaning; the zone only folds.
            if ((e.target as HTMLElement).closest('a')) return;
            onClick(e);
        }}
    >
        {children}
    </div>
);

export const NoteListItem: React.FC<NoteListItemProps> = React.memo(({
    app,
    view,
    note,
    isExpanded,
    isActive,
    isPlaying,
    isEditing,
    editingTimestampId,
    editTimestampValue,
    timestampError,
    editNoteBody,
    maxDuration,
    newLineTrigger,
    isGeneral,
    readOnly,
    onToggleExpand,
    onSeek,
    onMenuOpened,
    onSelect,
    onStartEdit,
    onSaveEdit,
    onCancelEdit,
    onBodyChange,
    onStartTimestampEdit,
    onSaveTimestampEdit,
    onCancelTimestampEdit,
    onTimestampChange,
    onDelete
}) => {
    const isEditingTimestamp = !readOnly && editingTimestampId === note.id;
    const [bodyOverflows, setBodyOverflows] = useState(false);
    // The measurement runs after paint, so the state survives an unchanged card
    // instead of being reset to false on every render.
    const handleBodyOverflowChange = useCallback((overflowing: boolean) => {
        setBodyOverflows((prev) => (prev === overflowing ? prev : overflowing));
    }, []);

    // The card has three hot zones and they must not trigger each other:
    //   timestamp -> play, body -> read, menu button -> actions.
    // Everything below stops propagation at its own zone.

    /** Timestamp block: seek the video. It never folds or highlights the card. */
    const handleTimestampClick = (e: React.MouseEvent) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onSeek(note.id, note.timestampSec);
    };

    /**
     * Body: show the whole note in place. A second click folds it again.
     * Links are filtered in the body zone itself: this handler sits on the zone
     * that wraps the note, so a click anywhere else on the card (or on a link)
     * cannot reach it and fold the card by accident.
     */
    /**
     * A note folds only when there is something to unfold: a note whose text
     * already fits has nothing more to show, and toggling it would just make
     * the row taller for no reason.
     */
    const canExpand = bodyOverflows;

    const handleBodyClick = (e: React.MouseEvent<HTMLElement>) => {
        // An open row always closes on a click: that must never depend on the
        // overflow measurement, or a note that was opened stays open forever.
        // A closed row only opens when there is something hidden.
        if (!isEditing && !isExpanded && !canExpand) return;
        onToggleExpand(e, note.id, note.timestampSec);
    };

    /** A general note has no timestamp to seek: its first cell reads the note instead. */
    const handleGeneralLabelClick = (e: React.MouseEvent<HTMLElement>) => {
        e.stopPropagation();
        if (!isEditing && !isExpanded && !canExpand) return;
        onToggleExpand(e, note.id, note.timestampSec);
    };

    const handleTimestampDoubleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (readOnly) return;
        const formattedValue = formatNoteTimestamp(note.timestampSec);
        onStartTimestampEdit(note.id, formattedValue);
    };

    const handleBodyDoubleClick = () => {
        if (readOnly) return;
        onStartEdit(note.id, note.bodyMarkdown);
    };

    const confirmDeleteNote = () => {
        new ConfirmModal(
            app,
            'Delete note?',
            'Do you really want to delete this note?',
            () => onDelete(note.id),
            'Delete',
            'Cancel'
        ).open();
    };

    const handleDoneClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        onSaveEdit();
    };

    const handleCancelClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        onCancelEdit();
    };

    // The menu is for the reading state only: while editing, the rail beside the
    // editor carries Done and Cancel, so the menu would only duplicate them.
    const canOpenMenu = !readOnly && !isEditingTimestamp && !isEditing;

    /** Builds the note menu and shows it at `pos`. */
    const showNoteMenu = (pos: { x: number; y: number }) => {
        // The menu owns the following click: it must not fold the card too
        onMenuOpened();

        const menu = new Menu();
        
        if (!isEditing) {
            menu.addItem((item) => {
                item
                    .setTitle('Edit note')
                    .setIcon('pencil')
                    .onClick(() => {
                        onStartEdit(note.id, note.bodyMarkdown);
                    });
            });
        }
        
        if (!isGeneral) {
            menu.addItem((item) => {
                item
                    .setTitle('Edit timestamp')
                    .setIcon('clock')
                    .onClick(() => {
                        const formattedValue = formatNoteTimestamp(note.timestampSec);
                        onStartTimestampEdit(note.id, formattedValue);
                    });
            });
        }
        
        menu.addSeparator();
        
        menu.addItem((item) => {
            item
                .setTitle('Delete note')
                .setIcon('trash')
                .setWarning(true)
                .onClick(() => {
                    confirmDeleteNote();
                });
        });
        
        menu.showAtPosition(pos);
    };

    const handleContextMenu = (e: React.MouseEvent) => {
        // Disable context menu on mobile while the note is being edited
        if (!canOpenMenu) return;

        e.preventDefault();
        e.stopPropagation();

        // Opening a menu must not move the video: the user came for the actions,
        // not for a new playhead position.
        showNoteMenu({ x: e.clientX, y: e.clientY });
    };

    const saveEditIconRef = useRef<HTMLButtonElement>(null);
    const cancelEditIconRef = useRef<HTMLButtonElement>(null);
    const timestampEditRef = useRef<HTMLDivElement>(null);
    const hasInitializedTimestampEdit = useRef(false);
    const skipNextSaveOnBlurRef = useRef(false);

    useEffect(() => {
        if (saveEditIconRef.current) {
            saveEditIconRef.current.empty();
            setIcon(saveEditIconRef.current, 'check');
        }
        if (cancelEditIconRef.current) {
            cancelEditIconRef.current.empty();
            setIcon(cancelEditIconRef.current, 'x');
        }
    }, [isEditing]);
    
    // Focus and select text when entering timestamp edit mode
    useEffect(() => {
        if (isEditingTimestamp && timestampEditRef.current && !hasInitializedTimestampEdit.current) {
            // Set the initial text content
            timestampEditRef.current.textContent = editTimestampValue;
            timestampEditRef.current.focus();
            // Select all text in contenteditable
            const range =activeDocument.createRange();
            range.selectNodeContents(timestampEditRef.current);
            const selection = activeWindow.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
            hasInitializedTimestampEdit.current = true;
        } else if (!isEditingTimestamp) {
            // Reset the flag when exiting edit mode
            hasInitializedTimestampEdit.current = false;
        }
    }, [isEditingTimestamp, editTimestampValue]);

    // Three states, three bodies of markup. They share the note's data and the
    // handlers, never a layout: every bug in this list came from one piece of
    // markup trying to be a reading row, a compact row and an editor at once.
    const cardClass = classNames('youtnote-plugin__note-card', {
        expanded: isExpanded,
        'youtnote-plugin__active-note': isActive,
        'youtnote-plugin__playing-note': isPlaying,
        'youtnote-plugin__general-note': isGeneral,
        // Timestamped notes share the rail, connected by the list spine
        'has-timeline': !isGeneral,
    });

    const timestampNode = isGeneral ? (
        <span
            className="youtnote-plugin__general-note-label"
            onClick={handleGeneralLabelClick}
        >
            <span className="youtnote-plugin__general-note-text">General note</span>
        </span>
    ) : isEditingTimestamp ? (
        <div className="youtnote-plugin__timestamp-editor" onClick={(e) => e.stopPropagation()}>
            <span
                ref={timestampEditRef}
                className={classNames('youtnote-plugin__timestamp', 'youtnote-plugin__timestamp-editing', { 'youtnote-plugin__has-error': timestampError })}
                contentEditable
                suppressContentEditableWarning
                onInput={(e) => onTimestampChange(e.currentTarget.textContent || '')}
                onBlur={() => {
                    if (skipNextSaveOnBlurRef.current) {
                        skipNextSaveOnBlurRef.current = false;
                        return;
                    }
                    onSaveTimestampEdit(note.id);
                }}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        e.currentTarget.blur();
                    }
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        skipNextSaveOnBlurRef.current = true;
                        e.currentTarget.blur();
                        onCancelTimestampEdit();
                    }
                }}
            />
            {timestampError && (
                <span className="youtnote-plugin__timestamp-error" aria-label={timestampError}>⚠</span>
            )}
        </div>
    ) : (
        <span
            className="youtnote-plugin__timestamp youtnote-plugin__timestamp--playable"
            role="button"
            tabIndex={0}
            onClick={handleTimestampClick}
            onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                e.stopPropagation();
                onSeek(note.id, note.timestampSec);
            }}
            onDoubleClick={handleTimestampDoubleClick}
            aria-label={readOnly
                ? `Play from ${formatNoteTimestamp(note.timestampSec)}`
                : `Play from ${formatNoteTimestamp(note.timestampSec)} — double click to edit`}
        >
            <span className="youtnote-plugin__timestamp-play-icon" aria-hidden="true" />
            <span className="youtnote-plugin__timestamp-text">{formatNoteTimestamp(note.timestampSec)}</span>
        </span>
    );

    // ---- Editing: its own block, the buttons on the timestamp's line ----
    if (isEditing && !readOnly) {
        return (
            <div className={classNames(cardClass, 'is-editing')} onContextMenu={handleContextMenu}>
                <div className="youtnote-plugin__note-edit-head">
                    {timestampNode}
                    {/* The way out must not scroll away with the text, and it
                        must not sit on top of it either (a check laid over the
                        body let a tap open a note link). */}
                    <div className="youtnote-plugin__edit-actions">
                        <button
                            ref={cancelEditIconRef}
                            type="button"
                            className="youtnote-plugin__edit-action youtnote-plugin__edit-cancel"
                            onClick={handleCancelClick}
                            aria-label="Cancel editing"
                        />
                        <button
                            ref={saveEditIconRef}
                            type="button"
                            className="youtnote-plugin__edit-action youtnote-plugin__edit-done"
                            onClick={handleDoneClick}
                            aria-label="Done editing"
                        />
                    </div>
                </div>
                <NoteBodyZone onClick={handleBodyClick}>
                    <div className="youtnote-plugin__note-editor-container" onClick={(e) => e.stopPropagation()}>
                        {/* The editor reads its text once on mount and saves through a ref,
                            so two edits in one tick would hand the second note the first
                            note's text. Keying it by the note remounts it every time. */}
                        <ObsidianEditor
                            key={note.id}
                            app={app}
                            view={view}
                            value={editNoteBody}
                            onChange={onBodyChange}
                            onSave={onSaveEdit}
                            onBlur={onSaveEdit}
                            newLineTrigger={newLineTrigger}
                        />
                    </div>
                </NoteBodyZone>
            </div>
        );
    }

    // ---- Reading: the timestamp block, then the text ----
    // The card itself decides how the two are placed (grid in the timeline list,
    // flex in the compact one); this markup only says what the parts are.
    return (
        <div className={classNames(cardClass, 'is-reading')} onContextMenu={handleContextMenu}>
            <div className="youtnote-plugin__note-header">
                {timestampNode}
            </div>
            <NoteBodyZone onClick={handleBodyClick}>
                <MarkdownNoteBody
                    app={app}
                    body={note.bodyMarkdown}
                    sourcePath=""
                    onDoubleClick={readOnly ? () => {} : handleBodyDoubleClick}
                    readOnly={readOnly}
                    onOverflowChange={handleBodyOverflowChange}
                />
            </NoteBodyZone>
        </div>
    );
});

NoteListItem.displayName = 'NoteListItem';
