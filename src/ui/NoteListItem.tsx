import React, { useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import classNames from 'classnames';
import { MarkdownRenderer, Component, setIcon, Menu, Platform } from 'obsidian';
import { ObsidianEditor } from './ObsidianEditor';
import { extractYouTubeId, formatTimestamp, isSafeExternalUrl } from '../utils';
import { ConfirmModal } from './MessageBoxes';
import { showYoutnoteNotice } from '../notices';
import { NoteListItemProps } from '../types';

/**
 * Whether the reader is holding a live text selection. Both gestures that
 * would otherwise belong to the note — the row's fold on click, the note menu
 * on right click — step aside when words are selected: the click ended a drag
 * that picked text, and the right click wants the browser's Copy, not Edit.
 * `getSelection` is optional because the unit tests stub `window` without it.
 */
const hasLiveSelection = (): boolean => {
    const selection = window.getSelection?.();
    return !!selection && !selection.isCollapsed && selection.toString().trim().length > 0;
};

// Component for markdown rendering
const MarkdownNoteBody: React.FC<{ app: import('obsidian').App; body: string; sourcePath: string; readOnly: boolean }> = React.memo(({ app, body, sourcePath, readOnly }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const componentRef = useRef<Component | null>(null);

    // Layout effect, not passive: on the way out of the editor the reading
    // body replaces the editor in the same commit. A passive effect left an
    // empty container painted for a frame before the markdown arrived — the
    // flash of missing text on exit. Starting the render before paint keeps
    // the reading text in place.
    useLayoutEffect(() => {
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
            // A link opens on the first click; the row's gestures belong to
            // the card (list) or the header (card), never to the text itself.
            onClick={(e) => {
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
 * The note's text area: the words, and the panel they sit on.
 *
 * The layout decides what a single click on the body means — in a list it
 * folds the row, in a card it does nothing — so the zone itself only owns the
 * gestures that read as text: a link opens the link, a double click edits.
 */
const NoteBodyZone: React.FC<{
    children: React.ReactNode;
    className?: string;
    onDoubleClick?: ((e: React.MouseEvent<HTMLDivElement>) => void) | undefined;
}> = ({ children, className, onDoubleClick }) => (
    <div
        className={classNames('youtnote-plugin__note-body-zone', className)}
        onDoubleClick={(e) => {
            if (!(e.target as HTMLElement).closest('a')) onDoubleClick?.(e);
        }}
    >
        {children}
    </div>
);

export const NoteListItem: React.FC<NoteListItemProps> = React.memo(({
    app,
    view,
    note,
    video,
    isExpanded,
    isPlaying,
    isEditing,
    isAddingNote,
    editingTimestampId,
    editTimestampValue,
    timestampError,
    editNoteBody,
    maxDuration,
    newLineTrigger,
    isGeneral,
    readOnly,
    layout,
    onToggleExpand,
    onSeek,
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
    const isCard = layout === 'card';
    // Set on mousedown when a blank header press begins an edit; read on the
    // click that arrives after blur has already cleared `isEditing`.
    const editBlankPressRef = useRef(false);

    // A click's meaning is decided by the layout, not by the target:
    //   card -> the header's blank space folds; the body is inert on click.
    //   list -> the whole row folds, body included.
    // Either way the timestamp plays, the three-dot menu opens the actions,
    // and a double click on the body opens the editor.

    /** Timestamp block: seek the video. Seeking names a moment, never a fold. */
    const handleTimestampClick = (e: React.MouseEvent) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onSeek(note.id, note.timestampSec);
    };

    /**
     * List layout: a click on the row folds it. Card layout has no handler on
     * the card itself — there the header owns folding and the body is inert.
     * A click that ends a text drag carries a selection; that click only
     * finished the selection and must not fold the row under the words.
     */
    const handleCardClick = (e: React.MouseEvent<HTMLElement>) => {
        if (isCard || isEditing) return;
        if ((e.target as HTMLElement).closest('a, button')) return;
        if (hasLiveSelection()) return;
        onToggleExpand(e, note.id);
    };

    /**
     * Card layout: the blank space after the timestamp folds the note. Links,
     * buttons and the timestamp editor keep their own meaning and stop here.
     */
    const handleHeaderClick = (e: React.MouseEvent<HTMLElement>) => {
        if (!isCard) return;
        // A press that started while editing already ended the edit on blur;
        // its click only leaves the card open, it does not fold it. The mark
        // is consumed here so it cannot carry over to a later click.
        if (editBlankPressRef.current) {
            editBlankPressRef.current = false;
            return;
        }
        if (isEditing) return;
        if ((e.target as HTMLElement).closest('a, button, [contenteditable]')) return;
        onToggleExpand(e, note.id);
    };

    /**
     * Remember whether a press on the header's blank space began in the
     * editor. The blur that follows saves and closes the edit, so by the time
     * the click arrives `isEditing` is already false — the ref is the only
     * place that still knows this click was part of leaving the editor. Any
     * press resets the mark first, so an abandoned press cannot leave a stale
     * "don't fold" behind for the next click. Buttons, the timestamp and the
     * timestamp editor keep their own gestures and set no mark.
     */
    const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
        if (!isCard) return;
        editBlankPressRef.current = false;
        if ((e.target as HTMLElement).closest('button, [role="button"], [contenteditable], a')) return;
        editBlankPressRef.current = isEditing;
    };

    /**
     * A general note's label is a caption, not a fold control: clicking it
     * stops the row (or header) from folding underneath. The blank space after
     * it still folds, exactly as on a timestamped note.
     */
    const handleGeneralLabelClick = (e: React.MouseEvent<HTMLElement>) => {
        e.stopPropagation();
    };

    /**
     * Double click on the body edits the note, folded or open alike. The view
     * opens the row on the way in, so the editor's text stays visible when the
     * edit ends. A link keeps its own meaning — opening a note is not an edit.
     */
    const handleBodyDoubleClick = (_e: React.MouseEvent<HTMLDivElement>) => {
        if (readOnly) return;
        // Own the word selection too: a double click selects it, and a caret
        // blinking beside a stray selection reads as a glitch.
        window.getSelection()?.removeAllRanges();
        onStartEdit(note.id, note.bodyMarkdown);
    };

    const handleTimestampDoubleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (readOnly) return;
        const formattedValue = formatTimestamp(note.timestampSec);
        onStartTimestampEdit(note.id, formattedValue);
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

    /**
     * Copies the note as Markdown, prefixed with a link back to the video so a
     * pasted note lands somewhere it can be played from.
     */
    const copyNoteMarkdown = async () => {
        try {
            let text = note.bodyMarkdown;
            if (video) {
                if (isGeneral) {
                    text = `[${video.title || video.url}](${video.url})\n\n${note.bodyMarkdown}`;
                } else {
                    const ytId = extractYouTubeId(video.url);
                    const timestampUrl = ytId
                        ? `https://youtu.be/${ytId}?t=${Math.floor(note.timestampSec)}`
                        : video.url;
                    text = `[${formatTimestamp(note.timestampSec)}](${timestampUrl})\n${note.bodyMarkdown}`;
                }
            }
            await navigator.clipboard.writeText(text);
            showYoutnoteNotice('Note copied to the clipboard!', { duration: 2000 });
        } catch (err) {
            console.error('Failed to copy note:', err);
            showYoutnoteNotice('Failed to copy note!', { severity: 'error' });
        }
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

    // The menu is for the reading state only: while editing, the phone's two
    // buttons carry Done and Cancel, so the menu would only duplicate them.
    const canOpenMenu = !isEditingTimestamp && !isEditing;

    /** Builds the note menu and shows it at `pos`. */
    const showNoteMenu = (pos: { x: number; y: number }) => {
        const menu = new Menu();

        if (!readOnly && !isEditing) {
            menu.addItem((item) => {
                item
                    .setTitle('Edit note')
                    .setIcon('pencil')
                    .onClick(() => {
                        onStartEdit(note.id, note.bodyMarkdown);
                    });
            });
        }

        if (!readOnly && !isGeneral) {
            menu.addItem((item) => {
                item
                    .setTitle('Edit timestamp')
                    .setIcon('clock')
                    .onClick(() => {
                        const formattedValue = formatTimestamp(note.timestampSec);
                        onStartTimestampEdit(note.id, formattedValue);
                    });
            });
        }

        menu.addItem((item) => {
            item
                .setTitle('Copy note as Markdown')
                .setIcon('copy')
                .onClick(() => {
                    void copyNoteMarkdown();
                });
        });

        // The separator belongs to the destructive action: a read-only note
        // has only Copy, and a divider under it divides nothing.
        if (!readOnly) {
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
        }

        menu.showAtPosition(pos);
    };

    const handleContextMenu = (e: React.MouseEvent) => {
        if (!canOpenMenu) return;
        // A right click on words the reader just selected belongs to the
        // browser: its native menu offers Copy. With no selection the click is
        // asking for the note's own actions, so the note menu still opens.
        if (hasLiveSelection()) return;
        e.preventDefault();
        e.stopPropagation();
        showNoteMenu({ x: e.clientX, y: e.clientY });
    };

    /** The card's three-dot menu: same actions as the row's right-click menu. */
    const handleMenuClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        if (!canOpenMenu) return;
        showNoteMenu({ x: e.clientX, y: e.clientY });
    };

    // A ref callback, not an effect: rows re-mount as the list changes, and an
    // effect keyed on a stale value used to leave a button blank after a re-mount.
    const setMenuIcon = useCallback((el: HTMLButtonElement | null) => {
        if (!el) return;
        el.empty();
        setIcon(el, 'ellipsis');
    }, []);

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
            timestampEditRef.current.textContent = editTimestampValue;
            timestampEditRef.current.focus();
            const range = activeDocument.createRange();
            range.selectNodeContents(timestampEditRef.current);
            const selection = activeWindow.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
            hasInitializedTimestampEdit.current = true;
        } else if (!isEditingTimestamp) {
            hasInitializedTimestampEdit.current = false;
        }
    }, [isEditingTimestamp, editTimestampValue]);

    const cardClass = classNames('youtnote-plugin__note-card', {
        expanded: isExpanded,
        'youtnote-plugin__playing-note': isPlaying,
        'youtnote-plugin__general-note': isGeneral,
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
                ? `Play from ${formatTimestamp(note.timestampSec)}`
                : `Play from ${formatTimestamp(note.timestampSec)} — double click to edit`}
        >
            <span className="youtnote-plugin__timestamp-text">{formatTimestamp(note.timestampSec)}</span>
        </span>
    );

    return (
        <div
            className={classNames(cardClass, isEditing ? 'is-editing' : 'is-reading')}
            onClick={handleCardClick}
            onContextMenu={handleContextMenu}
        >
            <div
                className={classNames(
                    'youtnote-plugin__note-header',
                    isEditing && 'youtnote-plugin__note-edit-head',
                )}
                onClick={handleHeaderClick}
                onMouseDown={handleHeaderMouseDown}
            >
                {timestampNode}
                {/* Card layout keeps the note's actions behind a three-dot
                    button in this row. The list layout has no such button:
                    its right-click / long-press menu already carries them. */}
                {isCard && !isEditing && (
                    <button
                        ref={setMenuIcon}
                        type="button"
                        className="youtnote-plugin__note-menu-toggle"
                        onClick={handleMenuClick}
                        aria-label="Note actions"
                    />
                )}
                {/* Phone only. The keyboard hides the note's footer and the
                    menu, so these two are the way out of an edit there. */}
                {isEditing && Platform.isMobile && (
                    <div className="youtnote-plugin__edit-actions">
                        {!isAddingNote && (
                            <button
                                ref={cancelEditIconRef}
                                type="button"
                                className="youtnote-plugin__edit-action youtnote-plugin__edit-cancel"
                                onClick={handleCancelClick}
                                aria-label="Cancel editing"
                            />
                        )}
                        <button
                            ref={saveEditIconRef}
                            type="button"
                            className="youtnote-plugin__edit-action youtnote-plugin__edit-done"
                            onClick={handleDoneClick}
                            aria-label="Done editing"
                        />
                    </div>
                )}
            </div>
            <NoteBodyZone onDoubleClick={isEditing ? undefined : handleBodyDoubleClick}>
                {isEditing && !readOnly ? (
                    <div className="youtnote-plugin__note-editor-container" onClick={(e) => e.stopPropagation()}>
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
                ) : (
                    <MarkdownNoteBody
                        app={app}
                        body={note.bodyMarkdown}
                        sourcePath=""
                        readOnly={readOnly}
                    />
                )}
            </NoteBodyZone>
        </div>
    );
});

NoteListItem.displayName = 'NoteListItem';
