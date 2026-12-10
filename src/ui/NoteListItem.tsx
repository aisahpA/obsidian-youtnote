import React, { useRef, useEffect } from 'react';
import classNames from 'classnames';
import { MarkdownRenderer, Component, setIcon, Menu } from 'obsidian';
import { ObsidianEditor } from './ObsidianEditor';
import { formatNoteTimestamp, isSafeExternalUrl } from '../utils';
import { ConfirmModal } from './MessageBoxes';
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
 * How long a click waits for a possible second one. Only the timestamp block
 * still has a double click (edit the timestamp) next to a single click (play),
 * and the browser delivers one click before the dblclick: without this window
 * the seek would run again right before the editor showed up.
 */
const DOUBLE_CLICK_MS = 300;

/**
 * The note's content column. It owns the "read" gesture and nothing else.
 *
 * The click reach stops at the zone rather than the card: the timestamp block
 * beside it is a separate hot zone, and a click meant for the play control
 * must never fold the row. The zone itself is stretched over the whole row, so
 * a row without text is still a row you can click.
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
    // Two hot zones, and each one owns exactly one meaning:
    //   timestamp -> click plays, double click edits the timestamp.
    //   the rest of the row -> click opens or folds it.
    // The row itself has no double click: editing is reached from the row's
    // own edit action, so a fast tap can only ever open or fold.

    /** Timestamp block: seek the video. Making it the row is not this click's job. */
    const handleTimestampClick = (e: React.MouseEvent) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onSeek(note.id, note.timestampSec);
    };

    /**
     * One click on the rest of a row makes it the row; a second click folds it.
     * Every row answers, whatever it measures and whatever the density setting
     * is: a row that silently ignores the click is the one thing a reader
     * cannot predict. Density only decides how much a folded row shows.
     */
    const handleBodyClick = (e: React.MouseEvent<HTMLElement>) => {
        if (isEditing) return;
        onToggleExpand(e, note.id, note.timestampSec);
    };

    /** A general note has no timestamp to seek: its first cell reads the note instead. */
    const handleGeneralLabelClick = (e: React.MouseEvent<HTMLElement>) => {
        e.stopPropagation();
        if (isEditing) return;
        onToggleExpand(e, note.id, note.timestampSec);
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
            <div
                className={classNames(cardClass, 'is-editing')}
                onContextMenu={handleContextMenu}
            >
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
        <div
            className={classNames(cardClass, 'is-reading')}
            onContextMenu={handleContextMenu}
        >
            <div className="youtnote-plugin__note-header">
                {timestampNode}
            </div>
            <NoteBodyZone onClick={handleBodyClick}>
                <MarkdownNoteBody
                    app={app}
                    body={note.bodyMarkdown}
                    sourcePath=""
                    readOnly={readOnly}
                />
            </NoteBodyZone>
        </div>
    );
});

NoteListItem.displayName = 'NoteListItem';
