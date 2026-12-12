import React, { useRef, useEffect } from 'react';
import classNames from 'classnames';
import { MarkdownRenderer, Component, setIcon, Menu, Platform } from 'obsidian';
import { ObsidianEditor } from './ObsidianEditor';
import { extractYouTubeId, formatNoteTimestamp, isSafeExternalUrl } from '../utils';
import { ConfirmModal } from './MessageBoxes';
import { showYoutnoteNotice } from '../notices';
import { NoteListItemProps } from '../types';

// Component for markdown rendering
const MarkdownNoteBody: React.FC<{ app: import('obsidian').App; body: string; sourcePath: string; readOnly: boolean }> = React.memo(({ app, body, sourcePath, readOnly }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const componentRef = useRef<Component | null>(null);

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
            // No double-click handler here: a link opens on the first click,
            // and the row itself never edits on a double click.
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
 * The click reach stops at the zone rather than the card: the timestamp block
 * beside it is a separate hot zone, and a click meant for the play control
 * must never fold the row. The zone itself is stretched over the whole row, so
 * a row without text is still a row you can click.
 */
/**
 * The note's whole text area: the words, and the panel they sit on.
 *
 * A tap here folds and unfolds the note like a tap anywhere else on the card —
 * in a list the row is the target, and its text is most of the row. The tap is
 * handed up as a normal event, so it is the card's one click handler that
 * decides. What this zone does own is the gestures that belong to reading and
 * typing: a click on a link opens the link, and a double click (the first
 * click of which has already folded or unfolded) opens the editor instead of
 * selecting the word.
 */
const NoteBodyZone: React.FC<{
    children: React.ReactNode;
    className?: string;
    /** Double click opens the note for editing; absent where it must not. */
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
    isActive,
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
    // Two hot zones, and each one owns exactly one meaning:
    //   timestamp -> click plays, double click edits the timestamp.
    //   the rest of the row -> click opens or folds it.
    // The row itself has no double click: editing is reached from the row's
    // own edit action, so a fast tap can only ever open or fold.

    /** Timestamp block: seek the video. Seeking names a moment, never a fold. */
    const handleTimestampClick = (e: React.MouseEvent) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onSeek(note.id, note.timestampSec);
    };

    /**
     * The card opens and folds the note and lights it: one click shows the
     * whole body, a second folds it, and the row stays lit either way. Only
     * the card's own area answers — its padding, its frame and the header
     * beside the timestamp. The whole body zone, text and panel alike, stops
     * its own clicks, so reading never folds a note by accident. Elements with
     * a meaning of their own stop their clicks too (the timestamp plays, the
     * action row edits).
     */
    const handleCardClick = (e: React.MouseEvent<HTMLElement>) => {
        if (isEditing) return;
        // A link keeps its own meaning and a button its own action; everything
        // else on the card, the text included, folds and unfolds the note.
        if ((e.target as HTMLElement).closest('a, button')) return;
        onToggleExpand(e, note.id);
    };

    /** A general note has no timestamp to seek: its first cell reads the note instead. */
    const handleGeneralLabelClick = (e: React.MouseEvent<HTMLElement>) => {
        e.stopPropagation();
        if (isEditing) return;
        onToggleExpand(e, note.id);
    };

    /**
     * Double click on the body edits the note, folded or open alike.
     *
     * Reading stays a single click that does nothing here; typing is the second
     * one, and it does not ask for the note to be open first. A link keeps its
     * own meaning — opening a note is not an edit — so a double click that
     * lands on one is left alone.
     */
    const handleBodyDoubleClick = (_e: React.MouseEvent<HTMLDivElement>) => {
        if (readOnly) return;
        // Own the word selection too: a double click selects it, and a caret
        // blinking beside a stray selection reads as a glitch.
        window.getSelection()?.removeAllRanges();
        // Selection lights the row; it does not open or fold it. The editor
        // replaces the body in place, so a folded row edits without first being
        // expanded. Selection never seeks, so editing drags no video with it.
        onSelect(note.id, note.timestampSec);
        onStartEdit(note.id, note.bodyMarkdown);
    };

    const handleTimestampDoubleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (readOnly) return;
        // Editing a timestamp is still working on a row: say which row it is,
        // or the highlight can sit on a different note than the one changing.
        onSelect(note.id, note.timestampSec);
        const formattedValue = formatNoteTimestamp(note.timestampSec);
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
     *
     * General notes link to the video itself; timestamped ones link to the
     * moment. The timestamp is formatted by the note's own position, not the
     * video length — the same rule the card uses, so the copied line reads the
     * same as the row it came from.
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
                    text = `[${formatNoteTimestamp(note.timestampSec)}](${timestampUrl})\n${note.bodyMarkdown}`;
                }
            }
            await navigator.clipboard.writeText(text);
            showYoutnoteNotice('Note copied to the clipboard!', { duration: 2000 });
        } catch (err) {
            console.error('Failed to copy note:', err);
            showYoutnoteNotice('Failed to copy note!', { severity: 'error' });
        }
    };

    const handleCopyClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        void copyNoteMarkdown();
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
    // Copy is the exception: reading a note out of a read-only file is exactly
    // when copying is wanted, so that mode keeps the menu open for it.
    const canOpenMenu = !isEditingTimestamp && !isEditing;

    /** Builds the note menu and shows it at `pos`. */
    const showNoteMenu = (pos: { x: number; y: number }) => {
        // The menu owns the following click: it must not fold the card too
        onMenuOpened();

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
                        const formattedValue = formatNoteTimestamp(note.timestampSec);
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
        // Disable context menu on mobile while the note is being edited
        if (!canOpenMenu) return;

        e.preventDefault();
        e.stopPropagation();

        // The menu is about this row: light it before the menu opens, so the
        // row the actions apply to is the row the list is on. It still must not
        // move the video — the user came for the actions, not for a playhead.
        onSelect(note.id, note.timestampSec);
        showNoteMenu({ x: e.clientX, y: e.clientY });
    };

    /** Edit from the open card's action row. Local, so the card does not fold. */
    const handleEditClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        onStartEdit(note.id, note.bodyMarkdown);
    };

    /** Delete from the open card's action row. */
    const handleDelete = (e: React.MouseEvent) => {
        e.stopPropagation();
        confirmDeleteNote();
    };

    const editIconRef = useRef<HTMLButtonElement>(null);
    const copyIconRef = useRef<HTMLButtonElement>(null);
    const deleteIconRef = useRef<HTMLButtonElement>(null);
    const saveEditIconRef = useRef<HTMLButtonElement>(null);
    const cancelEditIconRef = useRef<HTMLButtonElement>(null);
    const timestampEditRef = useRef<HTMLDivElement>(null);
    const hasInitializedTimestampEdit = useRef(false);
    const skipNextSaveOnBlurRef = useRef(false);

    useEffect(() => {
        if (editIconRef.current) {
            editIconRef.current.empty();
            setIcon(editIconRef.current, 'pencil');
        }
        if (copyIconRef.current) {
            copyIconRef.current.empty();
            setIcon(copyIconRef.current, 'copy');
        }
        if (deleteIconRef.current) {
            deleteIconRef.current.empty();
            setIcon(deleteIconRef.current, 'trash');
        }
    }, [isActive]);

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
    // markup trying to be a reading row, an open card and an editor at once.
    const cardClass = classNames('youtnote-plugin__note-card', {
        expanded: isExpanded,
        'youtnote-plugin__active-note': isActive,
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
                ? `Play from ${formatNoteTimestamp(note.timestampSec)}`
                : `Play from ${formatNoteTimestamp(note.timestampSec)} — double click to edit`}
        >
            <span className="youtnote-plugin__timestamp-text">{formatNoteTimestamp(note.timestampSec)}</span>
        </span>
    );

    // ---- One tree, as on main ----
    // The card is built once and only its body changes: the editor replaces the
    // text in place, and everything around it — header, actions, frame — is the
    // same element before and after. Two separate trees per state is what made
    // the action row vanish on entering an edit: it was drawn in the reading
    // tree and simply not drawn in the editing one.
    return (
        <div
            className={classNames(cardClass, isEditing ? 'is-editing' : 'is-reading')}
            onClick={handleCardClick}
            onContextMenu={handleContextMenu}
        >
            <div
                className={classNames(
                    'youtnote-plugin__note-header',
                    // Editing puts the phone's two buttons on this line, and
                    // that line has to hold the whole width; reading keeps the
                    // header in the timestamp's column, as it always was.
                    isEditing && 'youtnote-plugin__note-edit-head',
                )}
            >
                {timestampNode}
                {/* Phone only. The keyboard hides the note's footer and the
                    menu, so these two are the way out of an edit there. On
                    desktop they were a second way out beside Enter and the
                    menu, sitting on the line of the text being edited. */}
                {isEditing && Platform.isMobile && (
                    <div className="youtnote-plugin__edit-actions">
                        {/* A brand new row is saved by leaving it; there is no
                            original text to go back to, and cancelling leaves
                            the (empty) row in place, so a second button would
                            only offer the same thing twice. */}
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
                ) : (
                    <MarkdownNoteBody
                        app={app}
                        body={note.bodyMarkdown}
                        sourcePath=""
                        readOnly={readOnly}
                    />
                )}
            </NoteBodyZone>
            {/* An open note carries its own actions, as on main: edit and delete
                under the text, behind a divider. While the note is being edited
                the row stays where it is and greys out — a footer that goes away
                moves the text under the caret. Copy is the one action a
                read-only note keeps: it changes nothing, so the row is still
                open for it. */}
            {/* The actions belong to the lit row, not the open one: expanding
                is reading, and a row being read is not a row being edited.
                The list layout does not draw them at all (see the .is-list rule
                in styles.css): a row is a line of notes, and its menu already
                carries the same three actions. The card layout keeps them —
                a card has a footer, a line does not. */}
            {isActive && (
                <div className="youtnote-plugin__note-actions" onClick={(e) => e.stopPropagation()}>
                    {!readOnly && (
                        <button
                            ref={editIconRef}
                            type="button"
                            onClick={handleEditClick}
                            disabled={isEditing}
                            aria-label="Edit note"
                        />
                    )}
                    <button
                        ref={copyIconRef}
                        type="button"
                        onClick={handleCopyClick}
                        disabled={isEditing}
                        aria-label="Copy note as Markdown"
                    />
                    {!readOnly && (
                        <button
                            ref={deleteIconRef}
                            type="button"
                            onClick={handleDelete}
                            disabled={isEditing}
                            aria-label="Delete note"
                        />
                    )}
                </div>
            )}
        </div>
    );
});

NoteListItem.displayName = 'NoteListItem';
