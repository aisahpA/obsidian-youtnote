import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import classNames from 'classnames';
import { setIcon, Platform } from 'obsidian';
import Sortable, { SortableEvent } from 'sortablejs';
import { YouTubeIframeAdapter } from '../PlayerAdapter';
import { DEFAULT_IOS_SHELL_URL, VIDEO_LOAD_TIMEOUT_MS } from '../constants';
import { PlaybackPositionMemory, findPlayingNoteId, isPlayerPlaying, seekToSelection } from '../playback';
import { VideoId, NoteId, Video, Note, TranscriptEntry } from '../types';
import type { VideoSelectionRequest } from '../types';
import { FULLSCREEN_ICONS, STYLE_ICONS, STYLE_LABELS, cycleNoteStyle, loadMobileFullscreen, loadUiPreferences, saveMobileFullscreen, saveUiPreferences } from '../uiPreferences';
import type { UiPreferences } from '../uiPreferences';
import { VideoListItem } from './VideoListItem';
import { NoteListItem } from './NoteListItem';
import { TranscriptListItem } from './TranscriptListItem';
import { useStableCallback } from './useStableCallback';
import { AlertModal, AIGenerationModal, ConfirmModal, MISSING_AI_API_KEY_MESSAGE, showAISetupModal } from './MessageBoxes';
import { PasteTranscriptModal } from './PasteTranscriptModal';
import { getAINoteGenerationSetupError } from '../ai/registry';
import { showYoutnoteNotice } from '../notices';
import { fetchVideoMetadata } from '../videoMetadata';
import { YoutubePluginViewProps } from '../types';
import {
    findActiveCaptionIndex
} from '../transcript';
import {
    compareNotes,
    extractYouTubeId,
    normalizeYouTubeUrl,
    parseTimestampInput,
    calculateTotalWords,
    calculateTotalCharacters,
    formatTimestamp
} from '../utils';

/** Stable no-op: `onMenuOpened` used to be a fresh arrow in every row render. */

// The adapter may spend up to VIDEO_LOAD_TIMEOUT_MS on the load itself, after
// up to ~10s of shell probe/mount. Keep the alert behind both so a slow load
// does not report a false failure.
const PLAYER_LOAD_ALERT_TIMEOUT_MS = VIDEO_LOAD_TIMEOUT_MS + 15_000;

/** External YouTube link for embedding-blocked videos (matches export format). */
function buildExternalVideoUrl(url: string, timestampSec?: number): string {
    const ytId = extractYouTubeId(url);
    if (!ytId) return url;
    return timestampSec !== undefined && timestampSec >= 0
        ? `https://youtu.be/${ytId}?t=${Math.floor(timestampSec)}`
        : `https://youtu.be/${ytId}`;
}

function useTranscriptFloatingButton(icon: string) {
    const pointerStartedRef = useRef(false);
    const setButtonRef = useCallback((el: HTMLButtonElement | null) => {
        pointerStartedRef.current = false;
        if (el) {
            el.empty();
            setIcon(el, icon);
        }
    }, [icon]);
    const onPointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        pointerStartedRef.current = event.isPrimary && event.button === 0;
    }, []);
    const onPointerCancel = useCallback(() => {
        pointerStartedRef.current = false;
    }, []);
    const onPointerLeave = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        if (event.buttons > 0) {
            pointerStartedRef.current = false;
        }
    }, []);
    const acceptClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        const wasArmed = pointerStartedRef.current;
        pointerStartedRef.current = false;
        const isPointerActivation =
            event.detail > 0 || Boolean((event.nativeEvent as PointerEvent).pointerType);
        if (isPointerActivation && !wasArmed) {
            event.preventDefault();
            event.stopPropagation();
            return false;
        }
        return true;
    }, []);
    return { setButtonRef, onPointerDown, onPointerCancel, onPointerLeave, acceptClick };
}

/**
 * Bottom edge of whatever is pinned at the top, or null when nothing is.
 *
 * Two layouts pin different boxes: the player alone, or (since the notes tools
 * moved into it) the whole player card — video plus search row plus tools row.
 * Measuring the player container in the second case stops ~60px short of the
 * real edge and the row lands behind the pinned card, so measure the outermost
 * sticky ancestor of the player instead of assuming which one moved.
 *
 * On an unpinned phone the player scrolls away and the search row sticks in
 * its place; include that too so a revealed note is not hidden under it.
 */
function getStickyStripBottom(scope: HTMLElement): number | null {
    // No layout environment (unit tests call this path with plain objects).
    if (typeof window === 'undefined') return null;
    let bottom: number | null = null;
    const consider = (el: HTMLElement | null | undefined) => {
        if (!el) return;
        if (window.getComputedStyle(el).position === 'sticky') {
            const edge = Math.max(0, el.getBoundingClientRect().bottom);
            bottom = bottom === null ? edge : Math.max(bottom, edge);
        }
    };
    const player = scope.querySelector<HTMLElement>('.youtnote-plugin__player-container');
    if (player) {
        for (let el: HTMLElement | null = player; el && el !== scope.parentElement; el = el.parentElement) {
            consider(el);
            if (el === scope) break;
        }
    }
    consider(scope.querySelector<HTMLElement>('.youtnote-plugin__note-tool-row-band'));
    return bottom;
}

/** Breathing room between the pinned player and the row revealed under it. */
export const NOTE_REVEAL_GAP = 8;

/**
 * Marks the view's leaf as full screen, so the CSS can hide the title row beside
 * the content and drop the spacing that row leaves behind. The row is a sibling
 * of our content, not a descendant, so it has to be found from our container.
 * The cleanup restores both the leaf and the body.
 */
export function applyMobileFullscreenChrome(
    container: Pick<HTMLElement, 'closest' | 'ownerDocument'> | null,
    documentFallback: Document | undefined,
): () => void {
    const body = (container?.ownerDocument ?? documentFallback)?.body;
    body?.classList.add('youtnote-mobile-fullscreen');
    const leafContent = container?.closest('.workspace-leaf-content') ?? null;
    leafContent?.classList.add('youtnote-plugin__mobile-fullscreen');
    return () => {
        body?.classList.remove('youtnote-mobile-fullscreen');
        leafContent?.classList.remove('youtnote-plugin__mobile-fullscreen');
    };
}

/**
 * The fold rule, as one line: a tap that follows another within the
 * double-click window is the second half of that gesture, not a new one.
 */

export const YoutubePluginView: React.FC<YoutubePluginViewProps> = ({ 
    app,
    view,
    settings, 
    videos, 
    notes, 
    activeVideoId,
    videoSelectionRequest,
    setActiveVideoId,
    onUpdateVideos,
    onUpdateNotes,
    uiPreferences: uiPreferencesProp,
    onChangeUiPreferences: onChangeUiPreferencesProp,
    onExportSingleVideo,
    onExportAllVideos,
    videoTaskState,
    onFetchTranscript,
    onGenerateAINotes,
    onCancelVideoTasks,
    onOpenAISettings,
    readOnly,
    canConvert,
    conversionPending,
    onRequestConversion
}) => {
    const renderMutationGuard = view.getMutationGuard();
    const activeVideoNotes = useMemo(
        () => notes
            .filter(n => n.videoId === activeVideoId)
            .sort(compareNotes),
        [notes, activeVideoId]
    );
    const activeVideoTimestampedNotes = useMemo(
        () => activeVideoNotes.filter(note => note.isGeneral !== true && note.timestampSec !== -1),
        [activeVideoNotes]
    );
    const activeVideo = useMemo(
        () => videos.find(v => v.id === activeVideoId),
        [videos, activeVideoId]
    );
    const activeVideoUrl = activeVideo?.url ?? null;
    const hasGeneralNote = useMemo(
        () => activeVideoNotes.some(n => n.isGeneral === true || n.timestampSec === -1),
        [activeVideoNotes]
    );
    // State for notes search (active video only)
    const [searchQuery, setSearchQuery] = useState('');
    /**
     * Pinned mode on a phone: the keyboard leaves a sliver of the list under
     * the video, so the row gets a real search mode that trades the video for
     * the results, and starts from wherever the list was scrolled to.
     */
    const searchListRef = useRef<HTMLDivElement>(null);
    const [isMobileSearchActive, setIsMobileSearchActive] = useState(false);
    const searchStartScrollRef = useRef(0);
    const exitMobileSearch = useCallback(() => {
        setIsMobileSearchActive(false);
        // Same trap as the edit restore: on a phone the page scrolls, so the
        // saved position has to go back to the container, not to the list.
        const restore = () => {
            const container = containerRef.current;
            if (container) container.scrollTop = searchStartScrollRef.current;
        };
        window.requestAnimationFrame(() => {
            window.requestAnimationFrame(restore);
        });
    }, []);

    const filteredVideoNotes = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return activeVideoNotes;
        return activeVideoNotes.filter(note => {
            if (note.bodyMarkdown.toLowerCase().includes(q)) return true;
            const isGeneral = note.isGeneral === true || note.timestampSec === -1;
            if (isGeneral) return false;
            return formatTimestamp(note.timestampSec).toLowerCase().includes(q);
        });
    }, [activeVideoNotes, searchQuery]);

    const activeVideoStats = useMemo(() => {
        const noteBodies = activeVideoNotes.map(n => n.bodyMarkdown);
        return {
            words: calculateTotalWords(noteBodies),
            characters: calculateTotalCharacters(noteBodies),
        };
    }, [activeVideoNotes]);

    const activeTranscript = useMemo(() => activeVideo?.transcript ?? [], [activeVideo]);
    const hasTranscript = activeTranscript.length > 0;

    /**
     * Which note is being played right now.
     *
     * This is a read-only consequence of the playback position, not a
     * selection: it is the last timestamped note at or before the playhead, and
     * it only runs while the video is actually going. Clicking a note never
     * changes it, so reading a note and playing a note never fight each other.
     *
     * The sync below runs on every 250ms tick, but only writes this state when
     * the playhead crosses into a different note: while two ticks land on the
     * same note React sees an unchanged value and skips the render, so steady
     * playback costs no renders at all.
     */
    const [playingNoteId, setPlayingNoteId] = useState<NoteId | null>(null);
    // The sync below is subscribed once per video, so it reads the current note
    // list through a ref: adding or editing a note must not re-subscribe to the
    // player, and the boundary check needs the list as it is at tick time.
    const timestampedNotesRef = useRef<readonly Note[]>(activeVideoTimestampedNotes);
    useEffect(() => {
        timestampedNotesRef.current = activeVideoTimestampedNotes;
    });
    const filteredTranscript = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return activeTranscript
            .map((entry, index) => ({
                entry,
                index,
                // One clock for the whole interface: the caption reads like the
                // note that was made from it, and like what the search indexes.
                display: formatTimestamp(entry.startMs / 1000),
            }))
            .filter(item => !q || item.entry.text.toLowerCase().includes(q) || item.display.includes(q));
    }, [activeTranscript, searchQuery]);

    const iframeRef = useRef<HTMLIFrameElement>(null);
    const playerAdapterRef = useRef<YouTubeIframeAdapter | null>(null);
    const adapterIframeRef = useRef<HTMLIFrameElement | null>(null);
    const videoListRef = useRef<HTMLDivElement>(null);
    const transcriptListRef = useRef<HTMLDivElement>(null);
    // Pending animation frame for the coalesced scroll measurement below.
    const transcriptScrollFrameRef = useRef<number | null>(null);
    const exportButtonRef = useRef<HTMLButtonElement>(null);
    const exportAllButtonRef = useRef<HTMLButtonElement>(null);
    const mergeNotesButtonRef = useRef<HTMLButtonElement>(null);
    const addGeneralNoteButtonRef = useRef<HTMLButtonElement>(null);
    const [isPlayerReady, setIsPlayerReady] = useState(true);
    const [hasPlaybackProgress, setHasPlaybackProgress] = useState(false);
    const playerTimeoutRef = useRef<ReturnType<typeof activeWindow.setTimeout> | null>(null);
    const videoLoadRequestRef = useRef(0);
    const playbackMemoryRef = useRef(new PlaybackPositionMemory());
    const loadedPlayerRef = useRef<{ adapter: YouTubeIframeAdapter; ytId: string } | null>(null);
    const latestSelectionRequestRef = useRef<VideoSelectionRequest | null>(null);
    latestSelectionRequestRef.current = videoSelectionRequest;
    const autoplayEnabledRef = useRef(settings.autoplayOnVideoSelect);
    // Completion of a lazy player activation happens asynchronously, possibly
    // after the settings changed; read the latest values there.
    const settingsRef = useRef(settings);
    settingsRef.current = settings;
    const autoplayEpochRef = useRef(0);
    if (autoplayEnabledRef.current !== settings.autoplayOnVideoSelect) {
        autoplayEnabledRef.current = settings.autoplayOnVideoSelect;
        if (!settings.autoplayOnVideoSelect) {
            autoplayEpochRef.current++;
        }
    }

    // State for new video input
    const [newVideoUrl, setNewVideoUrl] = useState('');
    const [isFetchingMetadata, setIsFetchingMetadata] = useState(false);

    // State for transcript view
    const [showTranscript, setShowTranscript] = useState(false);
    const [activeTranscriptIndex, setActiveTranscriptIndex] = useState<number | null>(null);
    const [editingTranscriptIndex, setEditingTranscriptIndex] = useState<number | null>(null);
    const [followTranscriptPlayback, setFollowTranscriptPlayback] = useState(true);
    const [captionCenterRequest, setCaptionCenterRequest] = useState<number | null>(null);
    const isTranscriptFollowing = settings.autoScrollTranscript && followTranscriptPlayback;
    const isFetchingTranscript = videoTaskState.transcriptPhase !== null || videoTaskState.aiPhase === 'fetching-transcript';

    /**
     * Which rows show their whole body.
     *
     * Expansion is a set, not a single id: a reader may keep several notes open
     * while working through one passage, and the bulk button in the tool row
     * opens and closes every visible row at once.
     */
    const [expandedNoteIds, setExpandedNoteIds] = useState<Set<NoteId>>(() => new Set());

    const isNoteExpanded = (noteId: NoteId) => expandedNoteIds.has(noteId);

    const expandNote = useCallback((noteId: NoteId) => {
        setExpandedNoteIds(prev => (prev.has(noteId) ? prev : new Set(prev).add(noteId)));
    }, []);

    const collapseNote = useCallback((noteId: NoteId) => {
        setExpandedNoteIds(prev => {
            if (!prev.has(noteId)) return prev;
            const next = new Set(prev);
            next.delete(noteId);
            return next;
        });
    }, []);

    /** Row ids the bulk button acts on: what the search left on screen. */
    const visibleNoteIds = useMemo(() => filteredVideoNotes.map(note => note.id), [filteredVideoNotes]);

    /**
     * The bulk button reads as one control with two jobs: if every visible row
     * is already open, the only thing left to do is close them all; otherwise a
     * click finishes the job by opening the ones still folded. A partly open
     * list therefore gets "expand all", never a toggle that folds what the
     * reader just opened.
     */
    const allVisibleNotesExpanded = visibleNoteIds.length > 0
        && visibleNoteIds.every(id => expandedNoteIds.has(id));
    
    // State for active/highlighted note (last note that triggered a seek)
    // Missing values fall back to the per-device defaults so an embedder that
    // has not been updated yet still renders a usable list.
    const uiPreferences: UiPreferences = uiPreferencesProp ?? loadUiPreferences(app);
    const onChangeUiPreferences = onChangeUiPreferencesProp ?? ((next: UiPreferences) => {
        saveUiPreferences(app, next);
    });

    // State for newly created note (to trigger scroll into view)
    const [newlyCreatedNoteId, setNewlyCreatedNoteId] = useState<NoteId | null>(null);
    /**
     * The row opened by "add note", as opposed to one the reader chose to
     * rewrite. The add flow keeps the player on screen (the timestamp it
     * records comes from the playhead, and cancel/done differ only in whether
     * the body is written); rewriting an existing note hides it.
     */
    const [addedNoteId, setAddedNoteId] = useState<NoteId | null>(null);
    
    // State for editing note
    const [editingNoteId, setEditingNoteId] = useState<NoteId | null>(null);
    const [editNoteBody, setEditNoteBody] = useState('');
    
    // State for editing timestamp
    const [editingTimestampId, setEditingTimestampId] = useState<NoteId | null>(null);
    const [editTimestampValue, setEditTimestampValue] = useState('');
    const [timestampError, setTimestampError] = useState<string | null>(null);

    // State for resizable panes
    const paneWidthStorageKey = 'youtnote-plugin__notes-left-pane-width';
    const containerRef = useRef<HTMLDivElement>(null);
    /**
     * When the last fold/open gesture started. A tap inside the double-click
     * window stays out of it: after a row opens the list moves under the
     * finger, so the second tap of a double click can land on any row.
     */
    /**
     * Where the list stood when the editor took over. Restoring it on the way
     * out is what keeps "edit this note" from reading as "go back to the top".
     */
    const editScrollRestoreRef = useRef<{ scrollTop: number; noteId: NoteId; offset: number } | null>(null);
    /**
     * The note under the top of the list when the editor opened — the row the
     * user was actually reading. Anchoring on the edited note itself was wrong:
     * editing pins that card to the top, so it was already at the list's top
     * and the saved offset degenerated into "scroll to the edited note", which
     * sat below the fold and under the native toolbar.
     */
    const editTopAnchorRef = useRef<{ noteId: NoteId; offset: number } | null>(null);
    /**
     * A note just added from the add button while the player is pinned: on the
     * way out of its editor the list goes to that note instead of back to
     * where it stood before.
     */
    const revealAfterEditRef = useRef<NoteId | null>(null);
    /**
     * The iOS shell cannot report the playhead, so a new note stops at the
     * timestamp input first. Remember which note it is so the body editor can be
     * opened once the timestamp is filled in or skipped.
     */
    const pendingTimestampNoteRef = useRef<NoteId | null>(null);
    /**
     * Scrolls the pane that actually scrolls so a note sits right under the
     * pinned strip (or under the top of the list on desktop). The row is
     * measured from the obstruction's bottom, not the viewport top, because a
     * sticky player or search bar can be "visible" while hiding the row.
     */
    const revealNoteInList = useCallback((noteId: NoteId) => {
        const apply = () => {
            const container = containerRef.current;
            if (!container) return;
            const card = container.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
            if (!card) return;
            const list = container.querySelector<HTMLElement>('.youtnote-plugin__notes-list');
            // Desktop: the list itself scrolls. Phone: the page scrolls.
            const scroller = list && list.scrollHeight > list.clientHeight + 1 ? list : container;
            const scrollerTop = scroller.getBoundingClientRect().top;
            const stripBottom = getStickyStripBottom(container);
            const origin = stripBottom ?? scrollerTop;
            const cardOffset = card.getBoundingClientRect().top - scrollerTop + scroller.scrollTop;
            const target = cardOffset - (origin - scrollerTop) - NOTE_REVEAL_GAP;
            scroller.scrollTop = Math.max(0, target);
        };
        // First pass once the editing layout is gone, a second one after the
        // row has taken its reading height back (a taller/shorter card moves
        // the exact offset by a few pixels).
        apply();
        window.requestAnimationFrame(() => {
            window.requestAnimationFrame(apply);
        });
    }, []);
    const restoreEditScroll = useCallback(() => {
        const saved = editScrollRestoreRef.current;
        const anchor = editTopAnchorRef.current;
        const revealAfterEdit = revealAfterEditRef.current;
        editScrollRestoreRef.current = null;
        editTopAnchorRef.current = null;
        revealAfterEditRef.current = null;
        if (!Platform.isMobile || (!saved && !revealAfterEdit)) return;
        // A note added from the add button wins over "put me back where I was".
        if (revealAfterEdit) {
            revealNoteInList(revealAfterEdit);
            return;
        }
        if (!saved) return;
        const container = containerRef.current;
        if (!container) return;
        const list = container.querySelector<HTMLElement>('.youtnote-plugin__notes-list');
        // Restoring may re-sort nothing, but the row could have been deleted
        // while editing; fall back to the edited note if the anchor is gone.
        const card =
            (anchor && container.querySelector<HTMLElement>(`[data-note-id="${anchor.noteId}"]`)) ||
            container.querySelector<HTMLElement>(`[data-note-id="${saved.noteId}"]`);
        const offset = anchor && card?.dataset.noteId === anchor.noteId ? anchor.offset : saved.offset;
        // The page is what scrolls on a phone; the list is not a scroller
        // (overflow: visible), so writing list.scrollTop silently did nothing.
        const scroller = list && list.scrollHeight > list.clientHeight + 1 ? list : container;
        const noteId = card?.dataset.noteId;
        const apply = () => {
            if (!noteId) return;
            const live = containerRef.current;
            if (!live) return;
            const liveCard = live.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
            if (!liveCard) return;
            // Measured from the pinned player's bottom, matching the anchor.
            // The card may still be the pinned editor with a shorter body than
            // the normal row will get, so the caller runs this again after the
            // row re-mounts.
            const liveTop = getStickyStripBottom(live) ?? live.getBoundingClientRect().top;
            const target = liveCard.getBoundingClientRect().top + live.scrollTop - liveTop - offset;
            live.scrollTop = Math.max(0, target);
        };
        if (!card) {
            scroller.scrollTop = Math.max(0, saved.scrollTop);
            return;
        }
        // Applied only after React has swapped the editing layout back, else
        // the measurement is taken against the still-short list.
        window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
                apply();
                // Second pass after the row re-rendered, so a card that grew
                // back to its reading height does not leave the anchor low.
                window.requestAnimationFrame(() => {
                    apply();
                });
            });
        });
    }, [revealNoteInList]);
    const transcriptHeaderRef = useRef<HTMLDivElement>(null);
    const transcriptScrollTopButton = useTranscriptFloatingButton('chevron-up');
    const [showTranscriptScrollTop, setShowTranscriptScrollTop] = useState(false);
    const [leftPaneWidth, setLeftPaneWidth] = useState<number>(50);
    const leftPaneWidthRef = useRef(leftPaneWidth);
    const [isResizing, setIsResizing] = useState(false);

    // Minimum widths in percentage
    const MIN_LEFT_WIDTH = 25;
    const MIN_RIGHT_WIDTH = 25;

    // Video player timeout message
    const TIMEOUT_TITLE = 'YouTube video player failed to load'
    const TIMEOUT_MESSAGE = 'The video player failed to load properly. Troubleshooting: Check your internet connection, close the tab and reopen it or restart Obsidian.'

    const isMobile = Platform.isMobile;
    const isStickyEnabled = isMobile && settings.pinOnPhone;

    /**
     * Our own full screen. Obsidian's auto full screen cannot hold this: its
     * nav bar slides back in on the first scroll and its title row sits over
     * the video. Offered wherever the tool row is, with or without the pinned
     * layout: the unpinned layout still gives way to a video at the top, it
     * just does not stay there on its own.
     */
    const [isMobileFullscreen, setIsMobileFullscreen] = useState<boolean>(() => loadMobileFullscreen(app));
    /**
     * By default the player starts idle so opening a file is a pure note-reading
     * action: no iframe is given a src, no adapter is created, and nothing in
     * the notes pane waits on the network. The `loadVideoOnOpen` setting opts
     * into loading the video as soon as the file opens. Read once at mount: a
     * later settings change takes effect the next time a file is opened, not
     * in the view already on screen. Either way the first gesture that asks for
     * video playback (the placeholder button, a timestamp, a caption) flips
     * this on for the rest of this mounted view, and video-list clicks keep
     * loading the new selection afterwards.
     */
    const [isPlayerActivated, setIsPlayerActivated] = useState(() => settings.loadVideoOnOpen);
    const playerActivatedRef = useRef(isPlayerActivated);
    playerActivatedRef.current = isPlayerActivated;
    /**
     * Videos whose iframe reported 101/150 (embedding disabled) while this
     * view has been open. Older files predate the `embedDisabled` runtime flag,
     * so the player discovers it on load. Switching them to the external-link
     * placeholder without touching `videos` keeps the file format untouched.
     */
    const [runtimeEmbedDisabledIds, setRuntimeEmbedDisabledIds] = useState<Set<VideoId>>(() => new Set());
    const isEmbedDisabled = (video: Video | undefined): boolean =>
        Boolean(video && (video.embedDisabled || runtimeEmbedDisabledIds.has(video.id)));
    type PendingPlayerAction =
        | { kind: 'play'; videoId: VideoId }
        | {
            kind: 'seek';
            videoId: VideoId;
            timestampSec: number;
            selection: 'note' | 'caption';
            /** Passed through to `seekToSelection`: a running video stays playing. */
            keepPlaying: boolean;
        };
    const pendingPlayerActionRef = useRef<PendingPlayerAction | null>(null);
    const showFullscreenToggle = isMobile;
    // A remembered full screen means nothing without a video on screen: with
    // no button left there would be no way back to the chrome.
    // The transcript view is a page like any other: the toggle lives in its
    // pinned row too, so the mode has to cover it. No `!showTranscript` here —
    // leaving the page must not silently drop the chrome or the button that
    // brings it back would be gone with it.
    const isFullscreenActive = showFullscreenToggle && isMobileFullscreen && activeVideoId !== null;
    /**
     * The layout the full screen needs: the player held in place while the
     * notes scroll. The setting gives it all the time; the full screen on an
     * unpinned phone gives it for as long as it is on.
     */
    const isPinnedLayout = isStickyEnabled || isFullscreenActive;
    const isSearchMode = isMobile && isPinnedLayout && isMobileSearchActive;

    // Pinned without full screen, or leaving full screen by any route (the
    // toggle, the setting turning off, the view unmounting): give the chrome
    // back, or it would stay hidden with no button left to bring it back.
    useEffect(() => {
        if (!isFullscreenActive) return;
        // The view's own document: on Obsidian mobile the chrome lives in the
        // main window, and this is the element the CSS class has to land on.
        return applyMobileFullscreenChrome(containerRef.current, typeof document === 'undefined' ? undefined : document);
    }, [isFullscreenActive]);

    const toggleMobileFullscreen = useCallback(() => {
        const next = !isMobileFullscreen;
        setIsMobileFullscreen(next);
        saveMobileFullscreen(app, next);
    }, [app, isMobileFullscreen]);
    
    // A different video has a different list. Open rows stay, because a note
    // keeps its id across videos and comes back open when its video does.
    useEffect(() => {
        // Clear search query when switching to a different video
        setSearchQuery('');
        setActiveTranscriptIndex(null);
        setEditingTranscriptIndex(null);
        setFollowTranscriptPlayback(true);
        setCaptionCenterRequest(null);
    }, [activeVideoId]);

    // Clear search and caption editing state when toggling between notes and transcript
    useEffect(() => {
        setSearchQuery('');
        setEditingTranscriptIndex(null);
        setFollowTranscriptPlayback(true);
        setCaptionCenterRequest(null);
    }, [showTranscript]);

    useEffect(() => {
        if (readOnly) {
            setEditingNoteId(null);
            setEditingTimestampId(null);
            setTimestampError(null);
            setEditingTranscriptIndex(null);
        }
    }, [readOnly]);
    
    // Use a ref for videos so we can access the latest state in the async onReady callback without adding it to dependencies
    const videosRef = useRef(videos);
    useEffect(() => {
        videosRef.current = videos;
    }, [videos]);

    useEffect(() => {
        leftPaneWidthRef.current = leftPaneWidth;
    }, [leftPaneWidth]);

    useEffect(() => {
        let isMounted = true;

        const loadStoredPaneWidth = () => {
            try {
                const savedWidth: unknown = app.loadLocalStorage(paneWidthStorageKey);
                if (!isMounted) {
                    return;
                }
                if (typeof savedWidth === 'string' && savedWidth) {
                    const parsedWidth = Number.parseFloat(savedWidth);
                    if (!Number.isNaN(parsedWidth)) {
                        setLeftPaneWidth(parsedWidth);
                        leftPaneWidthRef.current = parsedWidth;
                    }
                }
            } catch (err) {
                console.error('Failed to load pane width from local storage:', err);
            }
        };

        loadStoredPaneWidth();

        return () => {
            isMounted = false;
        };
    }, [app, paneWidthStorageKey]);

    useEffect(() => {
        if (exportButtonRef.current) {
            setIcon(exportButtonRef.current, 'file-down');
        }
        if (exportAllButtonRef.current) {
            setIcon(exportAllButtonRef.current, 'file-down');
        }
        if (mergeNotesButtonRef.current) {
            setIcon(mergeNotesButtonRef.current, 'list-plus');
        }
        if (addGeneralNoteButtonRef.current) {
            setIcon(addGeneralNoteButtonRef.current, 'file-plus');
        }
    }, [activeVideoId, activeVideoNotes.length, activeVideoTimestampedNotes.length, videos.length, notes.length, hasGeneralNote, showTranscript, hasTranscript, isPinnedLayout]);

    useEffect(() => {
        if (!readOnly && videoListRef.current) {
            const guard = renderMutationGuard;
            const sortable = Sortable.create(videoListRef.current, {
                handle: '.youtnote-plugin__drag-handle',
                animation: 150,
                forceFallback: true,
                fallbackOnBody: true,
                onEnd: (evt: SortableEvent) => {
                    if (!guard()) return;
                    const oldIndex = evt.oldIndex!;
                    const newIndex = evt.newIndex!;
                    if (oldIndex !== newIndex) {
                        const newVideos = [...videosRef.current];
                        const [moved] = newVideos.splice(oldIndex, 1);
                        newVideos.splice(newIndex, 0, moved);
                        onUpdateVideos(newVideos);
                    }
                }
            });
            return () => {
                sortable.destroy();
            };
        }
    }, [onUpdateVideos, readOnly, videos]);

    useEffect(() => {
        const requestId = ++videoLoadRequestRef.current;
        const isLatestRequest = () => videoLoadRequestRef.current === requestId;
        const memory = playbackMemoryRef.current;
        memory.stopTracking();

        const takePendingAction = (videoId: VideoId | null): PendingPlayerAction | null => {
            const action = pendingPlayerActionRef.current;
            if (!action || action.videoId !== videoId) return null;
            pendingPlayerActionRef.current = null;
            return action;
        };

        const applyPendingAction = async (adapter: YouTubeIframeAdapter, ytId: string) => {
            // Read at completion time: a timestamp clicked while the player is
            // still loading lands here after the load settles.
            const action = takePendingAction(activeVideoId);
            if (!action) return;
            if (action.kind === 'play') {
                await adapter.play();
                return;
            }
            if (ytId) {
                await seekToSelection(
                    adapter,
                    action.timestampSec,
                    action.selection,
                    settingsRef.current,
                    action.keepPlaying,
                );
            }
        };

        const staleAction = pendingPlayerActionRef.current;
        if (staleAction && staleAction.videoId !== activeVideoId) {
            // The pending gesture named another video; it must not fire on
            // whichever video happens to be active when the load completes.
            pendingPlayerActionRef.current = null;
        }

        const selectionRequest = latestSelectionRequestRef.current;
        const autoplayRequest = (
            selectionRequest !== null
            && selectionRequest.source === 'manual'
            && selectionRequest.id === activeVideoId
            && autoplayEnabledRef.current
        ) ? { request: selectionRequest, epoch: autoplayEpochRef.current } : null;

        const clearPlayerTimeout = () => {
            if (playerTimeoutRef.current) {
                window.clearTimeout(playerTimeoutRef.current);
                playerTimeoutRef.current = null;
            }
        };

        const startPlayerLoadTimeout = () => {
            clearPlayerTimeout();
            playerTimeoutRef.current = window.setTimeout(() => {
                if (!isLatestRequest()) return;
                new AlertModal(app, TIMEOUT_TITLE, TIMEOUT_MESSAGE).open();
                setIsPlayerReady(true);
                playerTimeoutRef.current = null;
            }, PLAYER_LOAD_ALERT_TIMEOUT_MS);
        };

        const cleanupPlayerEffect = () => {
            videoLoadRequestRef.current++;
            clearPlayerTimeout();
            memory.stopTracking();
            loadedPlayerRef.current = null;
        };

        const cleanupActiveAdapter = () => {
            if (!playerAdapterRef.current) return;
            playerAdapterRef.current.destroy();
            playerAdapterRef.current = null;
            adapterIframeRef.current = null;
        };

        const restoreAndTrack = async (adapter: YouTubeIframeAdapter, targetYtId: string) => {
            if (!isLatestRequest()) return;
            loadedPlayerRef.current = { adapter, ytId: targetYtId };
            const session = memory.version;
            const pending = pendingPlayerActionRef.current;
            const hasPendingSeek = pending?.kind === 'seek' && pending.videoId === activeVideoId;
            // A click on a timestamp already names the moment to land on; the
            // remembered position must not move the player once before it.
            if (!hasPendingSeek) {
                let saved = memory.isEnabled() ? memory.get(targetYtId) : undefined;
                if (saved !== undefined && saved > 0) {
                    const duration = await adapter.getDuration();
                    if (!isLatestRequest()) return;
                    if (duration > 0) saved = Math.min(saved, duration);
                    if (saved > 0) {
                        await adapter.seekAndPause(saved, () =>
                            isLatestRequest() && memory.isEnabled() && memory.version === session);
                    }
                }
            }
            if (!isLatestRequest()) return;
            memory.startTracking(adapter, targetYtId);
            if (pendingPlayerActionRef.current?.videoId === activeVideoId) {
                await applyPendingAction(adapter, targetYtId);
                return;
            }
            const shouldAutoplay = autoplayRequest !== null
                && latestSelectionRequestRef.current === autoplayRequest.request
                && autoplayEnabledRef.current
                && autoplayEpochRef.current === autoplayRequest.epoch
                && playerAdapterRef.current === adapter
                && adapter.isReady();
            if (shouldAutoplay) {
                await adapter.play();
            }
        };

        const currentIframe = iframeRef.current;
        const currentActiveVideo = videosRef.current.find(v => v.id === activeVideoId);

        if (!isPlayerActivated || !currentActiveVideo || !currentIframe) {
            if (!isPlayerActivated) {
                // No player is built while the view is only showing notes:
                // the iframe keeps no src and no adapter subscribes to it.
                cleanupActiveAdapter();
                setHasPlaybackProgress(false);
            }
            setIsPlayerReady(true);
            if (!currentActiveVideo && playerAdapterRef.current) {
                // Keep adapter alive – reuse via cueVideoById for the next
                // video selection rather than destroying and recreating.
                void playerAdapterRef.current.pause();
            }
            return cleanupPlayerEffect;
        }

        if (adapterIframeRef.current !== currentIframe && playerAdapterRef.current) {
            playerAdapterRef.current.destroy();
            playerAdapterRef.current = null;
        }
        adapterIframeRef.current = currentIframe;

        const ytId = extractYouTubeId(currentActiveVideo.url);
        if (!ytId || isEmbedDisabled(currentActiveVideo)) {
            // Embedding-blocked videos never get an iframe or an adapter. A
            // video caught at runtime may have left a src on the iframe; clear
            // it so the hidden YouTube error page stops loading.
            cleanupActiveAdapter();
            currentIframe.removeAttribute?.('src');
            pendingPlayerActionRef.current = null;
            setIsPlayerReady(true);
            setHasPlaybackProgress(false);
            return cleanupPlayerEffect;
        }

        const existingAdapter = playerAdapterRef.current;

        const handleDurationUpdate = async (adapter: YouTubeIframeAdapter, videoId: VideoId) => {
            const guard = renderMutationGuard;
            if (readOnly) return;
            try {
                const duration = await adapter.getDuration();
                if (!guard() || !isLatestRequest()) return;
                // Read from the view's videos (source of truth) instead of videosRef.current
                // which can be stale if an external caller (e.g. URI scheme) updated videos
                const latestVideos = view.videos;
                const latestVideo = latestVideos.find(v => v.id === videoId);
                if (latestVideo && duration > 0 && duration !== latestVideo.durationSec) {
                    const updatedVideos = latestVideos.map(v =>
                        v.id === videoId ? { ...v, durationSec: duration } : v
                    );
                    onUpdateVideos(updatedVideos);
                }
            } catch (err) {
                console.warn('Could not fetch video duration', err);
            }
        };

        let playerErrorShown = false;
        const markEmbedDisabled = () => {
            if (playerErrorShown || !isLatestRequest()) return;
            playerErrorShown = true;
            pendingPlayerActionRef.current = null;
            clearPlayerTimeout();
            const blockedVideoId = currentActiveVideo.id;
            setRuntimeEmbedDisabledIds(prev =>
                prev.has(blockedVideoId) ? prev : new Set(prev).add(blockedVideoId));
            setIsPlayerReady(true);
        };
        let authErrorSeen = false;
        const handleAuthError = () => {
            authErrorSeen = true;
            pendingPlayerActionRef.current = null;
            clearPlayerTimeout();
            setIsPlayerReady(true);
        };
        const handleLoadProgress = () => {
            if (!isLatestRequest() || playerErrorShown || authErrorSeen) return;
            setHasPlaybackProgress(true);
        };

        if (existingAdapter && existingAdapter.isReady()) {
            console.debug('[YoutnoteView] Loading new video in existing player');

            startPlayerLoadTimeout();
            existingAdapter.loadVideo(ytId).then(() => {
                if (!isLatestRequest()) return;
                clearPlayerTimeout();
                return restoreAndTrack(existingAdapter, ytId);
            }).then(() => {
                if (!isLatestRequest()) return;
                return handleDurationUpdate(existingAdapter, currentActiveVideo.id).then(() => {
                    if (isLatestRequest()) {
                        setIsPlayerReady(true);
                    }
                });
            }).catch((err: unknown) => {
                if (!isLatestRequest()) return;
                const errorMessage = err instanceof Error ? err.message : String(err);
                if (errorMessage === 'auth') {
                    handleAuthError();
                    return;
                }
                const numericErrorCode = Number(errorMessage);
                if (numericErrorCode === 101 || numericErrorCode === 150) {
                    markEmbedDisabled();
                    return;
                }
                console.warn('[YoutnoteView] Failed to load video in existing player', err);
                clearPlayerTimeout();
                setIsPlayerReady(true);
            });
        } else {
            if (existingAdapter) {
                console.debug('[YoutnoteView] Existing adapter not ready, destroying before re-creating');
                existingAdapter.destroy();
                playerAdapterRef.current = null;
            }
            console.debug('[YoutnoteView] Creating new player adapter');
            setIsPlayerReady(false);
            setHasPlaybackProgress(false);

            const adapter = new YouTubeIframeAdapter(currentIframe, ytId, () => {
                if (!isLatestRequest() || playerErrorShown || authErrorSeen) return;
                adapter.loadVideo(ytId).then(() => {
                    if (!isLatestRequest()) return;
                    clearPlayerTimeout();
                    return restoreAndTrack(adapter, ytId);
                }).then(() => {
                    if (!isLatestRequest()) return;
                    return handleDurationUpdate(adapter, currentActiveVideo.id).then(() => {
                        if (isLatestRequest()) {
                            setIsPlayerReady(true);
                        }
                    });
                }).catch((err: unknown) => {
                    if (!isLatestRequest()) return;
                    const errorMessage = err instanceof Error ? err.message : String(err);
                    if (errorMessage === 'auth') {
                        handleAuthError();
                        return;
                    }
                    const numericErrorCode = Number(errorMessage);
                    if (numericErrorCode === 101 || numericErrorCode === 150) {
                        markEmbedDisabled();
                    } else {
                        clearPlayerTimeout();
                        setIsPlayerReady(true);
                    }
                });
            }, (errorCode: number | string) => {
                if (errorCode === 'auth') {
                    handleAuthError();
                } else if (errorCode === 101 || errorCode === 150) {
                    markEmbedDisabled();
                }
            }, (() => {
                // On iOS prefer the self-hosted controllable shell: it exposes a
                // JS bridge, so seeking does not reload the player and pause works.
                // Desktop and Android embed YouTube directly.
                if (Platform.isIosApp) {
                    return {
                        proxyShellUrl: DEFAULT_IOS_SHELL_URL,
                        onLoadProgress: handleLoadProgress,
                    };
                }
                return { shellMode: false, onLoadProgress: handleLoadProgress };
            })());

            playerAdapterRef.current = adapter;
            adapterIframeRef.current = currentIframe;
            startPlayerLoadTimeout();
        }

        return cleanupPlayerEffect;
    }, [activeVideoId, activeVideoUrl, isPlayerActivated, runtimeEmbedDisabledIds]);

    useEffect(() => {
        const memory = playbackMemoryRef.current;
        memory.setEnabled(settings.rememberPlaybackPosition);
        if (!settings.rememberPlaybackPosition) return;
        const loaded = loadedPlayerRef.current;
        if (loaded && loaded.adapter === playerAdapterRef.current && loaded.adapter.isReady()) {
            memory.startTracking(loaded.adapter, loaded.ytId);
        }
    }, [settings.rememberPlaybackPosition]);

    useEffect(() => {
        return () => {
            if (playerAdapterRef.current) {
                playerAdapterRef.current.destroy();
                playerAdapterRef.current = null;
                adapterIframeRef.current = null;
            }
            if (playerTimeoutRef.current) {
                window.clearTimeout(playerTimeoutRef.current);
                playerTimeoutRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        const adapter = playerAdapterRef.current;
        if (!showTranscript || !hasTranscript || !adapter || !adapter.isReady()) {
            return;
        }

        let isActive = true;
        let lastIndex: number | null = null;

        const updateActiveCaption = (currentTimeSec: number) => {
            const index = findActiveCaptionIndex(activeTranscript, Math.round(currentTimeSec * 1000));
            if (index !== lastIndex) {
                lastIndex = index;
                setActiveTranscriptIndex(index);
            }
        };

        void adapter.getCurrentTime().then(currentTime => {
            if (isActive) {
                updateActiveCaption(currentTime);
            }
        });

        const unsubscribe = adapter.subscribeToTimeUpdates(updateActiveCaption);

        return () => {
            isActive = false;
            unsubscribe();
        };
    }, [showTranscript, hasTranscript, activeTranscript, activeVideoId, isPlayerReady]);

    // The playing highlight follows playback even when the transcript is closed
    useEffect(() => {
        const adapter = playerAdapterRef.current;
        if (!adapter || !adapter.isReady()) {
            return;
        }

        // The adapter caches the player state (1 = playing, 2 = paused) and
        // refreshes it from the iframe's state changes.
        const YT_STATE_PLAYING = 1;
        let isActive = true;
        const sync = (currentTime: number) => {
            if (!isActive) return;
            void adapter.getPlayerState().then(state => {
                if (!isActive) return;
                // A paused player keeps its position but plays nothing: no note
                // is "being played" then, and the list goes back to neutral.
                // Same note as the previous tick => same value => no render.
                setPlayingNoteId(state === YT_STATE_PLAYING
                    ? findPlayingNoteId(timestampedNotesRef.current, currentTime)
                    : null);
            });
        };

        void adapter.getCurrentTime().then(sync);
        const unsubscribe = adapter.subscribeToTimeUpdates(sync);

        return () => {
            isActive = false;
            unsubscribe();
        };
    }, [activeVideoId, isPlayerReady]);

    const seekToTimestamp = useCallback(async (
        timestampSec: number,
        selection: 'note' | 'caption',
        keepPlaying = false,
    ) => {
        const currentActiveVideo = videosRef.current.find(v => v.id === activeVideoId);
        if (currentActiveVideo && isEmbedDisabled(currentActiveVideo)) {
            window.open(buildExternalVideoUrl(currentActiveVideo.url, timestampSec), '_blank', 'noopener');
            return;
        }
        const adapter = playerAdapterRef.current;
        if (!playerActivatedRef.current || !adapter || !adapter.isReady()) {
            if (!activeVideoId) return;
            // Reading a timestamp is the request to play: the player is built
            // on demand, and a gesture that lands while it is still loading is
            // kept until the load confirms instead of being dropped.
            pendingPlayerActionRef.current = {
                kind: 'seek',
                videoId: activeVideoId,
                timestampSec,
                selection,
                keepPlaying,
            };
            if (!playerActivatedRef.current) {
                setIsPlayerActivated(true);
            }
            return;
        }
        await seekToSelection(adapter, timestampSec, selection, settingsRef.current, keepPlaying);
    }, [activeVideoId, runtimeEmbedDisabledIds]);

    const handleActivatePlayer = useCallback(() => {
        if (playerActivatedRef.current || !activeVideoId) return;
        pendingPlayerActionRef.current = { kind: 'play', videoId: activeVideoId };
        setIsPlayerActivated(true);
    }, [activeVideoId]);

    const handleVideoSelect = useCallback((id: VideoId) => {
        if (id === activeVideoId) return;
        setActiveVideoId(id, 'manual');
    }, [activeVideoId, setActiveVideoId]);

    /**
     * The arrow toggles how much of the note shows and nothing else. Lighting
     * has its own gesture — a click on the card, the right-click menu, or the
     * editor — so folding never takes the action row with it and opening never
     * claims the light. Seeking belongs to the timestamp alone, and the
     * playhead alone decides which row is playing.
     */
    const handleNoteToggleExpand = (e: React.MouseEvent, noteId: NoteId) => {
        e.stopPropagation();
        if (isEditingNote(noteId)) return;
        if (isNoteExpanded(noteId)) collapseNote(noteId);
        else expandNote(noteId);
    };

    /** The tool-row bulk button: open every visible row, or close them all. */
    const handleToggleExpandAllVisible = () => {
        setExpandedNoteIds(prev => {
            const next = new Set(prev);
            if (allVisibleNotesExpanded) {
                for (const id of visibleNoteIds) next.delete(id);
            } else {
                for (const id of visibleNoteIds) next.add(id);
            }
            return next;
        });
    };

    /** Timestamp block click: play from this note. General notes have no timestamp. */
    const handleNoteSeek = async (_noteId: NoteId, timestampSec: number) => {
        if (timestampSec === -1) return;
        // The timestamp names a moment even while the video runs: seeking there
        // must not pause what the reader was listening to.
        const keepPlaying = await isPlayerPlaying(playerAdapterRef.current);
        await seekToTimestamp(timestampSec, 'note', keepPlaying);
    };

    const isEditingNote = (noteId: NoteId) => !readOnly && editingNoteId === noteId;

    /**
     * A note is open in the editor. On mobile that editor takes the screen, so
     * the player must not sit on top of it full size: the CSS classes below
     * shrink the existing player to a strip and pin the editor under it.
     */
    const isFocusEditing = Platform.isMobile && editingNoteId !== null;
    // Editing replaces the whole page with the editor and the shrunken player:
    // the note list and every control above it are out of the way, so there is
    // no scrolling around the page to find the editor.
    const hideForFocus = isFocusEditing ? 'youtnote-plugin__focus-hidden' : null;
    /** Phones scroll the whole pane, so the add control lives in a fixed bar. */

    const handleStartEdit = (noteId: NoteId, body: string) => {
        // Editing needs the room, so the row opens on the way in and stays open
        // when the edit ends. A folded row double-clicked into the editor comes
        // back with its text visible instead of snapping shut on save.
        expandNote(noteId);
        const container = containerRef.current;
        const card = container?.querySelector<HTMLElement>(`[data-note-id="${noteId}"]`);
        editScrollRestoreRef.current = container
            ? {
                scrollTop: container.scrollTop,
                noteId,
                offset: card ? card.getBoundingClientRect().top - container.getBoundingClientRect().top : 0,
            }
            : null;
        // Snapshot the row the reader is looking at before the editor pins its
        // own card to the top and takes the list's scroll position away. The
        // reference is the viewport top, not the list box: on a phone the page
        // (plugin-container) scrolls, the list is not a scroller, and the list
        // box itself travels with the content.
        const list = container?.querySelector<HTMLElement>('.youtnote-plugin__notes-list');
        // The list top is not the reference: the pinned player covers part of
        // the container's top, so a row measured from there comes back a
        // player-height too high. Anchor on the bottom of whatever is pinned.
        const origin = container
            ? getStickyStripBottom(container) ?? container.getBoundingClientRect().top
            : undefined;
        const firstVisible = list && origin !== undefined
            ? Array.from(list.querySelectorAll<HTMLElement>('[data-note-id]')).find(
                row => row.getBoundingClientRect().bottom > origin + 1
            )
            : undefined;
        editTopAnchorRef.current = firstVisible && origin !== undefined
            ? {
                noteId: firstVisible.dataset.noteId as NoteId,
                offset: firstVisible.getBoundingClientRect().top - origin,
            }
            : null;
        revealAfterEditRef.current = null;
        setAddedNoteId(null);
        setEditingNoteId(noteId);
        setEditNoteBody(body);
    };

    /**
     * Shared tail of both add flows: once the timestamp is known — from the
     * playhead or from the timestamp input — the body editor and the reveal
     * follow the same path. Setting `newlyCreatedNoteId` here re-triggers the
     * row's reveal after a timestamp edit has re-sorted the list.
     */
    const openNewNoteBody = (noteId: NoteId) => {
        setNewlyCreatedNoteId(noteId);
        setAddedNoteId(noteId);
        setEditingNoteId(noteId);
        setEditNoteBody('');
    };

    const handleAddNote = async () => {
        const guard = renderMutationGuard;
        if (readOnly || !activeVideoId) return;

        let currentTime = 0;
        const playerAdapter = playerAdapterRef.current;
        if (playerAdapter && playerAdapter.isReady()) {
            try {
                currentTime = await playerAdapter.getCurrentTime() || 0;
            } catch (err) {
                console.warn("Could not get current time from player adapter", err);
            }
        }
        if (!guard()) return;

        const normalizedTimestamp = Math.floor(currentTime);
        const newNoteId = crypto.randomUUID() as NoteId;
        const newNote: Note = {
            id: newNoteId,
            videoId: activeVideoId,
            timestampSec: normalizedTimestamp,
            bodyMarkdown: '',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };

        const newNotes = [...notes, newNote].sort((a, b) => a.timestampSec - b.timestampSec);
        onUpdateNotes(newNotes);

        // Clear search so the new note is visible
        setSearchQuery('');

        // Mark as newly created for scroll into view
        setNewlyCreatedNoteId(newNoteId);

        // Editing collapses the list on a phone, so leaving the editor is
        // where the list has to return to the new note's real position — on
        // both pinned and unpinned layouts.
        if (isMobile) revealAfterEditRef.current = newNoteId;

        if (!playerAdapter || !playerAdapter.isReady() || playerAdapter.isShellMode()) {
            // No playhead is available yet: either the player has not been
            // activated (opening a file is a note-reading action and touches
            // no network), or the iOS shell cannot report its position. Stop
            // at the timestamp input right away instead of silently recording
            // 0s; Enter skips it, saving confirms it, and the body editor
            // follows through `openNewNoteBody`.
            setEditingNoteId(null);
            setEditNoteBody('');
            setTimestampError(null);
            setEditTimestampValue('');
            setEditingTimestampId(newNoteId);
            pendingTimestampNoteRef.current = newNoteId;
            setAddedNoteId(newNoteId);
            return;
        }

        openNewNoteBody(newNoteId);
    };

    const handleAddGeneralNote = () => {
        if (readOnly || !activeVideoId || !renderMutationGuard()) return;
        // Enforce at most one general note per video
        if (hasGeneralNote) return;

        const newNoteId = crypto.randomUUID() as NoteId;
        const newNote: Note = {
            id: newNoteId,
            videoId: activeVideoId,
            timestampSec: -1,
            bodyMarkdown: '',
            isGeneral: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };

        const newNotes = [...notes, newNote].sort(compareNotes);
        onUpdateNotes(newNotes);

        // Clear search so the new note is visible
        setSearchQuery('');

        if (isMobile) revealAfterEditRef.current = newNoteId;
        openNewNoteBody(newNoteId);
    };

    const handleAddVideoSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        const guard = renderMutationGuard;
        if (readOnly || !newVideoUrl || isFetchingMetadata) return;

        const ytId = extractYouTubeId(newVideoUrl);
        if (!ytId) {
            new AlertModal(app, "Invalid URL", "The URL you provided is not a valid YouTube URL.").open();
            return;
        }

        // Normalize URL to consistent format (strips playlist params, converts shorts/youtu.be)
        const normalizedUrl = normalizeYouTubeUrl(newVideoUrl);
        if (!normalizedUrl) {
            new AlertModal(app, "Invalid URL", "The URL you provided is not a valid YouTube URL.").open();
            return;
        }

        // Check if a video with the same YouTube ID already exists
        const existingVideo = videos.find(v => extractYouTubeId(v.url) === ytId);
        if (existingVideo) {
            new AlertModal(app, "Video duplication", "This video already exists in your list.").open();
            // Select the existing video after alert is dismissed
            window.setTimeout(() => {
                setActiveVideoId(existingVideo.id);
                // Scroll to the existing video
                if (videoListRef.current) {
                    const videoElements = videoListRef.current.querySelectorAll('.youtnote-plugin__video-item');
                    const existingIndex = videos.findIndex(v => v.id === existingVideo.id);
                    if (existingIndex !== -1 && videoElements[existingIndex]) {
                        videoElements[existingIndex].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }
                }
            }, 100);
            setNewVideoUrl('');
            return;
        }

        setIsFetchingMetadata(true);
        try {
            // oEmbed validates existence for embeddable videos; public videos
            // with embedding disabled return 401 and fall back to the watch page.
            const metadata = await fetchVideoMetadata(normalizedUrl);
            if (!guard()) return;

            const newVideo: Video = {
                id: crypto.randomUUID() as VideoId,
                url: normalizedUrl,
                title: metadata.title,
                thumbnail: metadata.thumbnail,
                durationSec: metadata.durationSec,
                ...(metadata.embedDisabled ? { embedDisabled: true } : {}),
            };
            onUpdateVideos([...videos, newVideo]);
            setNewVideoUrl('');
            
            // Set the newly added video as active
            setActiveVideoId(newVideo.id);
            
            // Auto-scroll to the newly added video
            window.setTimeout(() => {
                if (videoListRef.current) {
                    videoListRef.current.scrollTop = videoListRef.current.scrollHeight;
                }
            }, 100);
        } catch (error) {
            console.error("Error fetching YouTube metadata:", error);
            new AlertModal(app, "Unable to add video", "The video may not exist, be private, be unavailable or be with invalid ID.").open();
        } finally {
            setIsFetchingMetadata(false);
        }
    };

    const saveNoteEdit = () => {
        if (readOnly || !renderMutationGuard()) return;
        if (editingNoteId) {
            const newNotes = notes.map(n => n.id === editingNoteId ? { ...n, bodyMarkdown: editNoteBody, updatedAt: new Date().toISOString() } : n)
                .sort((a, b) => a.timestampSec - b.timestampSec);
            onUpdateNotes(newNotes);
            setAddedNoteId(null);
            setEditingNoteId(null);
            restoreEditScroll();
        }
    };

    /** Leaves editing without writing: the original text stays untouched. */
    const cancelNoteEdit = useCallback(() => {
        setAddedNoteId(null);
        setEditingNoteId(null);
        setEditNoteBody('');
        restoreEditScroll();
    }, [restoreEditScroll]);

    /** Timestamp block: opening the inline editor is row-local state, no seek. */
    const handleStartTimestampEdit = (noteId: NoteId, value: string) => {
        setEditingTimestampId(noteId);
        setEditTimestampValue(value);
    };

    const handleTimestampChange = (value: string) => {
        setEditTimestampValue(value);
        
        // Validate in real-time if there's actual input
        if (value.trim()) {
            const maxDuration = activeVideo?.durationSec || 0;
            const result = parseTimestampInput(value, maxDuration);
            
            // Show error immediately if validation fails
            if (result.error) {
                setTimestampError(result.error);
            } else {
                setTimestampError(null);
            }
        } else {
            setTimestampError(null);
        }
    };

    /**
     * The note just added that is still waiting for its timestamp: once that step
     * is done (filled in or skipped), open the body editor so the note can be
     * written in one pass.
     */
    const continueToBodyAfterTimestamp = (noteId: NoteId) => {
        if (pendingTimestampNoteRef.current !== noteId) return;
        pendingTimestampNoteRef.current = null;
        openNewNoteBody(noteId);
    };

    const saveTimestampEdit = async (noteId: NoteId) => {
        if (readOnly || !renderMutationGuard()) return;
        if (!editTimestampValue.trim()) {
            setEditingTimestampId(null);
            setTimestampError(null);
            continueToBodyAfterTimestamp(noteId);
            return;
        }

        // Get max duration from active video, default to 0 if not available
        const maxDuration = activeVideo?.durationSec || 0;
        
        // Parse with validation
        const result = parseTimestampInput(editTimestampValue, maxDuration);
        
        // If there's an error, show it and prevent saving until the user fixes it or cancels
        if (result.error) {
            setTimestampError(result.error);
            return;
        }
        
        const newNotes = notes.map(n => n.id === noteId ? { ...n, timestampSec: result.seconds, updatedAt: new Date().toISOString() } : n)
            .sort((a, b) => a.timestampSec - b.timestampSec);
        
        onUpdateNotes(newNotes);
        setEditingTimestampId(null);
        setTimestampError(null);
        
        // Seek to the new timestamp in the player. When the player is still
        // idle (notes only) confirming a timestamp must not pull it in: the
        // note flow stays offline until the reader explicitly asks for video.
        if (playerActivatedRef.current) {
            await seekToTimestamp(result.seconds, 'note');
        }
        continueToBodyAfterTimestamp(noteId);
    };

    const cancelTimestampEdit = () => {
        const noteId = editingTimestampId;
        setEditingTimestampId(null);
        setTimestampError(null);
        if (noteId) continueToBodyAfterTimestamp(noteId);
    };

    const deleteNote = (noteId: NoteId) => {
        if (readOnly || !renderMutationGuard()) return;
        // Deleting the note that was just added leaves nothing to reveal.
        if (revealAfterEditRef.current === noteId) revealAfterEditRef.current = null;
        onUpdateNotes(notes.filter(n => n.id !== noteId));
    };

    const deleteVideo = (videoId: VideoId) => {
        if (readOnly || !renderMutationGuard()) return;
        onCancelVideoTasks(videoId);
        const remainingVideos = videos.filter(v => v.id !== videoId);
        onUpdateVideos(remainingVideos);
        if (remainingVideos.length === 0) {
            setShowTranscript(false);
        }
        if (activeVideoId === videoId) {
            setActiveVideoId(remainingVideos.length > 0 ? remainingVideos[0].id : null);
        }
    };

    const handleMergeDuplicateNotes = () => {
        if (readOnly || !activeVideoId || !renderMutationGuard()) return;

        const notesByTimestamp = new Map<number, Note[]>();
        activeVideoTimestampedNotes.forEach(note => {
            const existing = notesByTimestamp.get(note.timestampSec) || [];
            existing.push(note);
            notesByTimestamp.set(note.timestampSec, existing);
        });

        const duplicateGroups: { primary: Note; duplicates: Note[] }[] = [];

        notesByTimestamp.forEach(group => {
            if (group.length <= 1) return;
            const [first, ...rest] = group;
            duplicateGroups.push({ primary: first, duplicates: rest });
        });

        if (!duplicateGroups.length) {
            new AlertModal(
                app,
                'No duplicates',
                'No notes with duplicate timestamps found!'
            ).open();
            return;
        }

        const formattedTimestamps = duplicateGroups
            .map(group => formatTimestamp(group.primary.timestampSec));
        const timestampSummary = formattedTimestamps.length
            ? `: ${formattedTimestamps.map(ts => `(${ts})`).join(', ')}`
            : '';

        new ConfirmModal(
            app,
            'Merge duplicates?',
            `Found ${duplicateGroups.length} group(s) of notes with duplicate timestamps${timestampSummary}. Do you really want to merge them?`,
            () => {
                if (!renderMutationGuard()) return;
                const now = new Date().toISOString();
                const notesToDelete = new Set<NoteId>();
                const mergedBodies = new Map<NoteId, string>();
                const mergedTargetIds = duplicateGroups.map(group => group.primary.id);

                duplicateGroups.forEach(({ primary, duplicates }) => {
                    const mergedBody = [primary, ...duplicates]
                        .map(n => n.bodyMarkdown)
                        .join('\n\n');
                    mergedBodies.set(primary.id, mergedBody);
                    duplicates.forEach(n => notesToDelete.add(n.id));
                });

                const newNotes = notes
                    .map(note => {
                        if (mergedBodies.has(note.id)) {
                            return { ...note, bodyMarkdown: mergedBodies.get(note.id) || note.bodyMarkdown, updatedAt: now };
                        }
                        return note;
                    })
                    .filter(note => !notesToDelete.has(note.id))
                    .sort((a, b) => a.timestampSec - b.timestampSec);

                onUpdateNotes(newNotes);
                showYoutnoteNotice(`Merged ${mergedTargetIds.length} group(s) of duplicates`, { duration: 2000 });
            },
            'Merge',
            'Cancel',
            'primary'
        ).open();
    };

    const handleFetchTranscript = () => {
        if (readOnly || !activeVideo) return;
        onFetchTranscript(activeVideo.id);
    };

    const handleRefetchTranscript = () => {
        const guard = renderMutationGuard;
        if (readOnly) return;
        new ConfirmModal(
            app,
            'Re-fetch transcript?',
            'This will replace the current transcript, including any edits you made.',
            () => {
                if (!guard() || readOnly) return;
                handleFetchTranscript();
            },
            'Re-fetch',
            'Cancel'
        ).open();
    };

    const handlePasteTranscript = () => {
        if (readOnly || !activeVideoId || !activeVideo) return;
        const guard = renderMutationGuard;
        const targetVideoId = activeVideoId;

        new PasteTranscriptModal(
            app,
            activeTranscript.length,
            activeVideo.durationSec,
            (entries) => {
                if (!guard() || readOnly) return;
                onCancelVideoTasks(targetVideoId, 'transcript');
                onUpdateVideos(videosRef.current.map(video => {
                    if (video.id !== targetVideoId) return video;
                    return { ...video, transcript: entries };
                }));
                setActiveTranscriptIndex(null);
                setEditingTranscriptIndex(null);
                setSearchQuery('');
                setFollowTranscriptPlayback(true);
                setCaptionCenterRequest(null);
            },
        ).open();
    };

    const handleDeleteTranscript = () => {
        const guard = renderMutationGuard;
        if (readOnly || !activeVideoId || !hasTranscript) return;
        const targetVideoId = activeVideoId;

        new ConfirmModal(
            app,
            'Delete transcript?',
            'Do you really want to delete this transcript and all its captions? Notes created from captions will not be deleted.',
            () => {
                if (!guard()) return;
                onCancelVideoTasks(targetVideoId, 'transcript');
                onUpdateVideos(videosRef.current.map(video => {
                    if (video.id !== targetVideoId) return video;
                    const updatedVideo = { ...video };
                    delete updatedVideo.transcript;
                    return updatedVideo;
                }));
                setActiveTranscriptIndex(null);
                setEditingTranscriptIndex(null);
                setSearchQuery('');
                setFollowTranscriptPlayback(true);
                setCaptionCenterRequest(null);
            },
            'Delete',
            'Cancel'
        ).open();
    };

    const openAIGenerationDialog = (targetVideoId: VideoId) => {
        const guard = renderMutationGuard;
        if (readOnly) return;
        const targetNotes = view.notes.filter(note => note.videoId === targetVideoId);
        new AIGenerationModal(
            app,
            targetNotes.length > 0,
            targetNotes.some(note => note.isGeneral === true || note.timestampSec === -1),
            (dialogOptions) => {
                if (!guard() || readOnly) return;
                onGenerateAINotes(targetVideoId, dialogOptions);
            },
            uiPreferences.lastCustomInstructions,
            (value) => onChangeUiPreferences({ ...uiPreferences, lastCustomInstructions: value })
        ).open();
    };

    const handleGenerateAINotes = () => {
        if (readOnly) return;
        const setupError = getAINoteGenerationSetupError(
            settings.ai,
            name => app.secretStorage.getSecret(name) ?? null,
        );
        if (setupError) {
            showAISetupModal(
                app,
                setupError.kind === 'missing-key' ? MISSING_AI_API_KEY_MESSAGE : setupError.message,
                onOpenAISettings,
            );
            return;
        }
        const video = activeVideo;
        if (!video) return;
        const transcript = video.transcript ?? [];
        if (transcript.length === 0) {
            const guard = renderMutationGuard;
            new ConfirmModal(
                app,
                'Fetch transcript first?',
                'AI note generation needs a transcript. The transcript will be fetched in the background before notes are generated.',
                () => {
                    if (!guard() || readOnly) return;
                    openAIGenerationDialog(video.id);
                },
                'Continue',
                'Cancel',
                'primary'
            ).open();
            return;
        }
        openAIGenerationDialog(video.id);
    };

    const handleTranscriptSeek = useCallback((index: number, startMs: number) => {
        setActiveTranscriptIndex(index);
        void seekToTimestamp(startMs / 1000, 'caption');
    }, [seekToTimestamp]);

    const handleCopyCaption = useCallback(async (entry: TranscriptEntry, displayTimestamp: string) => {
        try {
            await navigator.clipboard.writeText(`${displayTimestamp} ${entry.text}`);
            showYoutnoteNotice('Caption copied to the clipboard!', { duration: 2000 });
        } catch (err) {
            console.error('Failed to copy caption:', err);
            showYoutnoteNotice('Failed to copy caption!', { severity: 'error' });
        }
    }, []);

    const handleCopyCaptionClick = useCallback((entry: TranscriptEntry, displayTimestamp: string) => {
        void handleCopyCaption(entry, displayTimestamp);
    }, [handleCopyCaption]);

    const handleCreateNoteFromCaption = useCallback((entry: TranscriptEntry, displayTimestamp: string) => {
        if (readOnly || !activeVideoId || !renderMutationGuard()) return;

        const newNoteId = crypto.randomUUID() as NoteId;
        const newNote: Note = {
            id: newNoteId,
            videoId: activeVideoId,
            timestampSec: Math.floor(entry.startMs / 1000),
            bodyMarkdown: entry.text,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };

        onUpdateNotes([...notes, newNote].sort(compareNotes));
        showYoutnoteNotice(`Note created from timestamp ${displayTimestamp}`, { duration: 2000 });

        if (settings.switchToNotesAfterTranscriptNote) {
            setShowTranscript(false);
            setSearchQuery('');
            setNewlyCreatedNoteId(newNoteId);
        }
    }, [activeVideoId, notes, onUpdateNotes, readOnly, renderMutationGuard, settings.switchToNotesAfterTranscriptNote]);

    const handleSaveTranscriptEdit = useCallback((index: number, rawText: string) => {
        if (readOnly || !renderMutationGuard()) {
            setEditingTranscriptIndex(null);
            return;
        }
        const text = rawText.replace(/\s+/g, ' ').trim();
        const current = activeTranscript[index];
        if (!text || !current || text === current.text) {
            setEditingTranscriptIndex(null);
            return;
        }
        onUpdateVideos(view.videos.map(v =>
            v.id === activeVideoId && v.transcript
                ? { ...v, transcript: v.transcript.map((e, i) => (i === index ? { ...e, text } : e)) }
                : v
        ));
        setEditingTranscriptIndex(null);
    }, [activeTranscript, activeVideoId, onUpdateVideos, readOnly, renderMutationGuard, view]);

    const handleCancelTranscriptEdit = useCallback(() => setEditingTranscriptIndex(null), []);

    // P2: the note, video and caption rows are memoized, but their handlers
    // used to be re-created on every render (inline arrows and plain closures),
    // so any one-row change re-rendered the whole list. These wrappers keep the
    // prop identities stable while still running the newest closure, which is
    // what lets `React.memo` skip untouched rows.
    const onVideoSelect = useStableCallback(handleVideoSelect);
    const onVideoDelete = useStableCallback(deleteVideo);
    const onNoteToggleExpand = useStableCallback(handleNoteToggleExpand);
    // `onSeek` / `onSaveTimestampEdit` must stay void-returning: the lazy
    // reader below runs the promise, the row only reports the gesture.
    const onNoteSeek = useStableCallback((noteId: NoteId, timestampSec: number) => {
        void handleNoteSeek(noteId, timestampSec);
    });
    const onNoteStartEdit = useStableCallback(handleStartEdit);
    const onNoteSaveEdit = useStableCallback(saveNoteEdit);
    const onNoteCancelEdit = useStableCallback(cancelNoteEdit);
    const onNoteStartTimestampEdit = useStableCallback(handleStartTimestampEdit);
    const onNoteSaveTimestampEdit = useStableCallback((noteId: NoteId) => {
        void saveTimestampEdit(noteId);
    });
    const onNoteCancelTimestampEdit = useStableCallback(cancelTimestampEdit);
    const onNoteTimestampChange = useStableCallback(handleTimestampChange);
    const onNoteDelete = useStableCallback(deleteNote);
    const onTranscriptCreateNote = useStableCallback(handleCreateNoteFromCaption);
    const onTranscriptSaveEdit = useStableCallback(handleSaveTranscriptEdit);

    const centerTranscriptCaption = useCallback((index: number, behavior: ScrollBehavior) => {
        const list = transcriptListRef.current;
        if (!list) return;
        const row = list.querySelector<HTMLElement>(`[data-caption-index="${index}"]`);
        if (!row) return;

        if (list.scrollHeight > list.clientHeight + 1) {
            const listRect = list.getBoundingClientRect();
            const rowRect = row.getBoundingClientRect();
            const top = list.scrollTop + (rowRect.top - listRect.top) - (list.clientHeight - rowRect.height) / 2;
            list.scrollTo({ top, behavior });
        } else {
            row.scrollIntoView({ block: 'center', behavior });
        }
    }, []);

    useEffect(() => {
        if (!showTranscript || searchQuery.trim() !== '') return;

        if (captionCenterRequest !== null) {
            centerTranscriptCaption(captionCenterRequest, 'instant');
            setCaptionCenterRequest(null);
            return;
        }

        if (!settings.autoScrollTranscript || !followTranscriptPlayback || activeTranscriptIndex === null) return;
        centerTranscriptCaption(activeTranscriptIndex, 'instant');
    }, [
        showTranscript,
        searchQuery,
        captionCenterRequest,
        settings.autoScrollTranscript,
        followTranscriptPlayback,
        activeTranscriptIndex,
        centerTranscriptCaption,
    ]);

    const handleTranscriptManualScroll = useCallback(() => {
        setFollowTranscriptPlayback(false);
    }, []);

    const updateTranscriptScrollTopVisibility = useCallback(() => {
        if (!isMobile || !showTranscript || !hasTranscript || filteredTranscript.length === 0 || isFetchingTranscript) {
            setShowTranscriptScrollTop(false);
            return;
        }
        const container = containerRef.current;
        const header = transcriptHeaderRef.current;
        if (!container || !header) {
            setShowTranscriptScrollTop(false);
            return;
        }
        const containerRect = container.getBoundingClientRect();
        const headerRect = header.getBoundingClientRect();
        const stickyObstruction = isPinnedLayout
            ? container.querySelector('.youtnote-plugin__player-container')?.getBoundingClientRect().height ?? 0
            : 0;
        setShowTranscriptScrollTop(
            container.scrollTop > 0 && headerRect.bottom < containerRect.top + stickyObstruction
        );
    }, [isMobile, showTranscript, hasTranscript, filteredTranscript.length, isFetchingTranscript, isPinnedLayout]);

    // Scroll fires in bursts (wheel, touch, inertial scrolling). Coalesce the
    // measurement into one animation frame so a burst costs one layout read
    // instead of one per event; hosts without requestAnimationFrame (the unit
    // tests run without a window) keep the direct, synchronous call.
    const runTranscriptScrollUpdate = useStableCallback(updateTranscriptScrollTopVisibility);
    const handleTranscriptScroll = useStableCallback(() => {
        if (transcriptScrollFrameRef.current !== null) return;
        if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
            runTranscriptScrollUpdate();
            return;
        }
        transcriptScrollFrameRef.current = window.requestAnimationFrame(() => {
            transcriptScrollFrameRef.current = null;
            runTranscriptScrollUpdate();
        });
    });
    useEffect(() => () => {
        if (transcriptScrollFrameRef.current === null) return;
        if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(transcriptScrollFrameRef.current);
        }
        transcriptScrollFrameRef.current = null;
    }, []);

    useEffect(() => {
        updateTranscriptScrollTopVisibility();
        const container = containerRef.current;
        const win = container?.ownerDocument?.defaultView;
        if (!win) return;
        win.addEventListener('resize', updateTranscriptScrollTopVisibility);
        return () => win.removeEventListener('resize', updateTranscriptScrollTopVisibility);
    }, [updateTranscriptScrollTopVisibility, activeVideoId, editingTranscriptIndex]);

    const handleTranscriptScrollTop = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        if (!transcriptScrollTopButton.acceptClick(event)) return;
        handleTranscriptManualScroll();
        const container = containerRef.current;
        const header = transcriptHeaderRef.current;
        if (!container || !header) {
            setShowTranscriptScrollTop(false);
            return;
        }
        const containerRect = container.getBoundingClientRect();
        const headerRect = header.getBoundingClientRect();
        const stickyObstruction = isPinnedLayout
            ? container.querySelector('.youtnote-plugin__player-container')?.getBoundingClientRect().height ?? 0
            : 0;
        const top = Math.max(0, container.scrollTop + headerRect.top - containerRect.top - stickyObstruction - 20);
        container.scrollTo({ top, behavior: 'instant' });
        setShowTranscriptScrollTop(false);
    }, [handleTranscriptManualScroll, isPinnedLayout, transcriptScrollTopButton.acceptClick]);

    const handleSyncTranscriptPlayback = useCallback(async () => {
        let index = activeTranscriptIndex;
        const adapter = playerAdapterRef.current;
        if (adapter && adapter.isReady()) {
            try {
                const currentTime = await adapter.getCurrentTime();
                index = findActiveCaptionIndex(activeTranscript, Math.round(currentTime * 1000));
                setActiveTranscriptIndex(index);
            } catch (err) {
                console.warn('Could not get current time from player adapter', err);
            }
        }
        setSearchQuery('');
        setFollowTranscriptPlayback(true);
        setCaptionCenterRequest(index);
    }, [activeTranscript, activeTranscriptIndex]);

    // Resize handlers
    const handleMouseDown = (e: React.MouseEvent) => {
        e.preventDefault();
        setIsResizing(true);
    };

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (!isResizing || !containerRef.current) return;

            const container = containerRef.current;
            const containerRect = container.getBoundingClientRect();
            const containerWidth = containerRect.width;
            const mouseX = e.clientX - containerRect.left;
            
            let newLeftWidth = (mouseX / containerWidth) * 100;
            
            // Apply constraints
            newLeftWidth = Math.max(MIN_LEFT_WIDTH, Math.min(100 - MIN_RIGHT_WIDTH, newLeftWidth));
            
            setLeftPaneWidth(newLeftWidth);
        };

        const handleMouseUp = () => {
            if (isResizing) {
                setIsResizing(false);
                void app.saveLocalStorage(paneWidthStorageKey, leftPaneWidthRef.current.toString());
            }
        };

        if (isResizing) {
           activeDocument.addEventListener('mousemove', handleMouseMove);
           activeDocument.addEventListener('mouseup', handleMouseUp);
        }

        return () => {
           activeDocument.removeEventListener('mousemove', handleMouseMove);
           activeDocument.removeEventListener('mouseup', handleMouseUp);
        };
    }, [app, isResizing, paneWidthStorageKey]);

    const aiGenerateButton = (
        <button
            ref={(el) => {
                if (el) {
                    el.empty();
                    setIcon(el, 'bot');
                }
            }}
            className="youtnote-plugin__small-btn"
            onClick={handleGenerateAINotes}
            disabled={readOnly || isFetchingTranscript}
            aria-label="Generate notes with AI"
        />
    );

    // Shared by both tool rows: the notes row already carried it, and the
    // transcript row takes the same control so the video can be given the
    // screen from captions without going back to the notes page.
    const fullscreenButton = showFullscreenToggle ? (
        <button
            ref={(el) => {
                if (el) {
                    el.empty();
                    setIcon(el, isMobileFullscreen ? FULLSCREEN_ICONS.exit : FULLSCREEN_ICONS.enter);
                }
            }}
            className={classNames('youtnote-plugin__note-tool-btn youtnote-plugin__fullscreen-btn', {
                'is-active': isMobileFullscreen,
            })}
            onClick={toggleMobileFullscreen}
            aria-label={isMobileFullscreen ? 'Exit full screen' : 'Enter full screen'}
            aria-pressed={isMobileFullscreen}
        />
    ) : null;

    // The view switch: notes -> transcript. On a phone it sits in the pinned
    // row, so the two pages are one tap apart even while the list is scrolled.
    const showTranscriptButton = (
        <button
            ref={(el) => {
                if (el) {
                    el.empty();
                    setIcon(el, 'captions');
                }
            }}
            className="youtnote-plugin__note-tool-btn youtnote-plugin__view-switch-btn"
            onClick={() => setShowTranscript(true)}
            aria-label="Show transcript"
        />
    );

    // The notes search row: search box, expand-all switch and add button.
    // On a phone it renders inside the player card, so the video and this row
    // are one sticky element: two separate sticky boxes have to agree on an
    // offset, and every disagreement showed up as a strip of notes between
    // them.
    const notesToolRow = activeVideoId && !showTranscript ? (
            <div className="youtnote-plugin__note-tool-row">
                            {activeVideoNotes.length > 0 && (
                                <div className="youtnote-plugin__note-search-container">
                                    <input
                                        className="youtnote-plugin__note-search-input"
                                        placeholder="Search notes..."
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        onFocus={() => {
                                            if (!isMobile || !isPinnedLayout) return;
                                            setIsMobileSearchActive(true);
                                            const list = searchListRef.current;
                                            searchStartScrollRef.current = list?.scrollTop ?? 0;
                                            // Looking at the results, not the notes
                                            // they were found in: start at the top
                                            // so the matches are never below the fold.
                                            // The list scrolls the page here (the list box
                                            // is not a scroll container), so reset the
                                            // page too — otherwise the first rows stay
                                            // scrolled up behind the search field.
                                            if (list) list.scrollTop = 0;
                                            if (containerRef.current) containerRef.current.scrollTop = 0;
                                            window.requestAnimationFrame(() => {
                                                if (containerRef.current) containerRef.current.scrollTop = 0;
                                            });
                                        }}
                                        // Closing the keyboard must not close search: the
                                        // reader may be scrolling the results. Only an
                                        // explicit exit does that.
                                        onKeyDown={(e) => {
                                            // Prevent editor shortcuts from being hijacked
                                            e.stopPropagation();
                                            if (e.key === 'Escape') {
                                                setSearchQuery('');
                                                exitMobileSearch();
                                            }
                                        }}
                                        aria-label="Search notes"
                                    />
                                    {searchQuery && (
                                        <button
                                            ref={(el) => {
                                                if (el) {
                                                    el.empty();
                                                    setIcon(el, 'x');
                                                }
                                            }}
                                            className="clickable-icon youtnote-plugin__note-search-clear"
                                            onClick={() => {
                                                // Clearing is not leaving: the field keeps
                                                // focus so the keyboard stays and the reader
                                                // can type the next query. Only the back
                                                // arrow (or Esc) exits search mode.
                                                setSearchQuery('');
                                            }}
                                            aria-label="Clear search"
                                        />
                                    )}
                                </div>
                            )}
                            {/* Search mode narrows the row to the searching
                                controls: the list and card switches stay (they
                                change how the results are read), while adding,
                                changing page and full screen step aside. The
                                field and the exit keep the rest. */}
                            {/* One control for the whole list: open every visible
                                row, then close them all. It acts on what the
                                search left on screen, so "all" never means the
                                notes the reader cannot see. */}
                            <button
                                key={allVisibleNotesExpanded ? 'collapse-all' : 'expand-all'}
                                ref={(el) => {
                                    if (el) {
                                        el.empty();
                                        setIcon(el, allVisibleNotesExpanded ? 'chevrons-up' : 'chevrons-down');
                                    }
                                }}
                                className="youtnote-plugin__note-tool-btn"
                                onClick={handleToggleExpandAllVisible}
                                aria-label={allVisibleNotesExpanded ? 'Collapse all notes' : 'Expand all notes'}
                            />
                            {/* Layout is the other half of the same question: how
                                much room a note gets and how many fit on screen. */}
                            <button
                                ref={(el) => {
                                    if (el) {
                                        el.empty();
                                        setIcon(el, STYLE_ICONS[uiPreferences.style]);
                                    }
                                }}
                                className="youtnote-plugin__note-tool-btn youtnote-plugin__note-layout-btn"
                                onClick={() => {
                                    const style = cycleNoteStyle(uiPreferences.style);
                                    onChangeUiPreferences({ ...uiPreferences, style });
                                }}
                                aria-label={`Layout: ${STYLE_LABELS[uiPreferences.style]}`}
                            />
                            {/* Adding a note used to sit at the end of the list,
                                inside the scrolling box: it was only reachable
                                after scrolling past every note. This row sticks
                                on a phone, so the control is always on screen. */}
                            {!isSearchMode && !readOnly && !showTranscript && (
                                <button
                                    ref={(el) => {
                                        if (el) {
                                            el.empty();
                                            setIcon(el, 'plus');
                                        }
                                    }}
                                    className="youtnote-plugin__note-tool-btn youtnote-plugin__add-note-btn"
                                    onClick={() => { void handleAddNote(); }}
                                    aria-label="Add note at the current playback position"
                                />
                            )}
                            {/* The two pages are one switch: this is the same
                                control as the arrow in the transcript row, only
                                pointing the other way. Only the pinned row owns
                                it; the band row is shared with the header, which
                                already carries the switch everywhere else. */}
                            {!isSearchMode && isMobile && isPinnedLayout && showTranscriptButton}
                            {/* Search mode is a mode, not a suggestion: without a
                                visible way out it could only be left by clearing
                                text that may never have been typed. */}
                            {isSearchMode && (
                                <button
                                    ref={(el) => {
                                        if (el) {
                                            setIcon(el, 'arrow-left');
                                        }
                                    }}
                                    className="youtnote-plugin__note-tool-btn youtnote-plugin__search-exit"
                                    onClick={() => {
                                        setSearchQuery('');
                                        exitMobileSearch();
                                    }}
                                    aria-label="Exit search"
                                />
                            )}
                            {/* Last on the row. It is not part of the search
                                mode: exiting the search brings the row back, so
                                the search itself only needs its own exit. */}
                            {!isSearchMode && fullscreenButton}
                        </div>
    ) : null;

    // On a phone the transcript actions follow the same rule as the notes
    // tools: when the video is pinned the buttons and the caption search ride
    // inside the card, so they stay on screen while the captions scroll.
    const transcriptActionsPinned = isMobile && isPinnedLayout && showTranscript && hasTranscript;

    const transcriptSearch = (
        <div className="youtnote-plugin__note-search-container">
            <input
                className="youtnote-plugin__note-search-input"
                placeholder="Search transcript..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => {
                    // The search is a mode even here: a phone pins the field
                    // over the captions, and folding the video is what gives
                    // the field and the results the screen.
                    if (isMobile && isPinnedLayout) {
                        setIsMobileSearchActive(true);
                    }
                }}
                onKeyDown={(e) => {
                    e.stopPropagation();
                }}
                aria-label="Search transcript"
            />
            {searchQuery && (
                <button
                    ref={(el) => {
                        if (el) {
                            el.empty();
                            setIcon(el, 'x');
                        }
                    }}
                    className="clickable-icon youtnote-plugin__note-search-clear"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                />
            )}
        </div>
    );

    // The pages switch both ways. In the pinned row the switch is the captions
    // glyph in both directions: it is one control, not a "back" and a "show"
    // that happen to do the same thing. The header keeps the arrow, where it
    // reads as "leave this page" among the other page actions.
    const hideTranscriptButton = (
        <button
            ref={(el) => {
                if (el) {
                    el.empty();
                    setIcon(el, 'captions');
                }
            }}
            className="youtnote-plugin__note-tool-btn youtnote-plugin__view-switch-btn"
            onClick={() => setShowTranscript(false)}
            aria-label="Show notes"
        />
    );

    // Re-fetch and delete rebuild or destroy the transcript; they are the rare
    // pair, so they sit in the scrolling header at the top of the list rather
    // than on the row that stays on screen.
    const transcriptRefetchButton = hasTranscript && !readOnly ? (
        <button
            ref={(el) => {
                if (el) {
                    el.empty();
                    setIcon(el, 'list-restart');
                }
            }}
            className="youtnote-plugin__small-btn"
            onClick={handleRefetchTranscript}
            disabled={isFetchingTranscript}
            aria-label="Re-fetch transcript from YouTube"
        />
    ) : null;

    const transcriptPasteButton = !readOnly ? (
        <button
            ref={(el) => {
                if (el) {
                    el.empty();
                    setIcon(el, 'clipboard-paste');
                }
            }}
            className="youtnote-plugin__small-btn"
            onClick={handlePasteTranscript}
            disabled={isFetchingTranscript}
            aria-label="Paste transcript"
        />
    ) : null;

    const transcriptDeleteButton = hasTranscript && !readOnly ? (
        <button
            ref={(el) => {
                if (el) {
                    el.empty();
                    setIcon(el, 'trash');
                }
            }}
            className="youtnote-plugin__small-btn"
            onClick={handleDeleteTranscript}
            disabled={isFetchingTranscript}
            aria-label="Delete transcript"
        />
    ) : null;

    // What the pinned row carries: the search field, following playback, the
    // page switch and full screen. Everything that changes the transcript
    // itself stays in the header above. Searching is the same mode as on the
    // notes page: only the exit stays beside the field.
    const transcriptBarButtons = (
        <>
            {isSearchMode && (
                <button
                    ref={(el) => {
                        if (el) {
                            el.empty();
                            setIcon(el, 'arrow-left');
                        }
                    }}
                    className="youtnote-plugin__note-tool-btn youtnote-plugin__search-exit"
                    onClick={() => {
                        setSearchQuery('');
                        exitMobileSearch();
                    }}
                    aria-label="Exit search"
                />
            )}
            {!isSearchMode && (<>
            {hasTranscript && (
                <button
                    ref={(el) => {
                        if (el) {
                            el.empty();
                            setIcon(el, 'locate-fixed');
                        }
                    }}
                    className={classNames('youtnote-plugin__note-tool-btn youtnote-plugin__transcript-sync-btn', {
                        'youtnote-plugin__active': isTranscriptFollowing,
                    })}
                    onClick={() => { void handleSyncTranscriptPlayback(); }}
                    aria-pressed={isTranscriptFollowing}
                    aria-label={isTranscriptFollowing ? 'Following playback' : 'Sync transcript with playback'}
                />
            )}
            {hideTranscriptButton}
            {fullscreenButton}
            </>)}
        </>
    );

    // Header actions. With the row pinned on a phone the row owns the switch and
    // the sync, so the header only keeps the rare pair (and AI); everywhere else
    // the header still hands over the whole set, because there is no row.
    const transcriptHeaderButtons = transcriptActionsPinned ? (
        <>
            {transcriptRefetchButton}
            {transcriptPasteButton}
            {transcriptDeleteButton}
            {aiGenerateButton}
        </>
    ) : (
        <>
            <button
                ref={(el) => {
                    if (el) {
                        el.empty();
                        setIcon(el, 'arrow-left');
                    }
                }}
                className="youtnote-plugin__small-btn"
                onClick={() => setShowTranscript(false)}
                aria-label="Back to notes"
            />
            {transcriptRefetchButton}
            {transcriptPasteButton}
            {transcriptDeleteButton}
            {hasTranscript && (
                <button
                    ref={(el) => {
                        if (el) {
                            el.empty();
                            setIcon(el, 'locate-fixed');
                        }
                    }}
                    className={classNames('youtnote-plugin__small-btn youtnote-plugin__transcript-sync-btn', {
                        'youtnote-plugin__active': isTranscriptFollowing,
                    })}
                    onClick={() => { void handleSyncTranscriptPlayback(); }}
                    aria-pressed={isTranscriptFollowing}
                    aria-label={isTranscriptFollowing ? 'Following playback' : 'Sync transcript with playback'}
                />
            )}
            {aiGenerateButton}
            {/* Without a pinned row (or without captions to pin it for) this
                is the only way in or out of the mode. */}
            {fullscreenButton}
        </>
    );

    const transcriptToolRow = transcriptActionsPinned ? (
        <div className="youtnote-plugin__note-tool-row">
            {transcriptSearch}
            {transcriptBarButtons}
        </div>
    ) : null;

    const playerSection = (
        <div className={classNames('youtnote-plugin__player-card', {
            // Two layouts exist for this row, chosen by whether the phone pins
            // the video. Pinned: the row rides inside the card, so the video and
            // the row are one sticky element. Not pinned: the row stays in the
            // notes pane, right above the list, where it belongs.
            'youtnote-plugin__player-card--with-notes-tools': isMobile && isPinnedLayout && (notesToolRow !== null || transcriptToolRow !== null),
            // On a phone the search field trades the video for the results:
            // the pinned strip plus the keyboard left a sliver of list.
            'youtnote-plugin__player-card--search-folded': isMobile && isPinnedLayout && isMobileSearchActive,
        })}>
            <div className={classNames('youtnote-plugin__player-container', {
                // Only the player box reflects the load; the notes pane stays
                // fully interactive while the video buffer fills.
                'youtnote-plugin__player-container--loading': isPlayerActivated && !isPlayerReady && !hasPlaybackProgress && !isEmbedDisabled(activeVideo),
            })}>
            <iframe
                ref={iframeRef}
                className={classNames('youtnote-plugin__iframe', {
                    // Nothing is loaded while the view is just showing notes:
                    // the iframe keeps no src and stays out of sight.
                    'youtnote-plugin__iframe-hidden': !activeVideo || !isPlayerActivated || isEmbedDisabled(activeVideo),
                })}
                allow="autoplay; encrypted-media; fullscreen"
                referrerPolicy="strict-origin-when-cross-origin"
            />
            {!activeVideo && (
                <div className="youtnote-plugin__empty-state">
                    {videos.length === 0 ? "Add a video to get started" : "Select a video"}
                </div>
            )}
            {activeVideo && isEmbedDisabled(activeVideo) && (
                <div className="youtnote-plugin__player-placeholder youtnote-plugin__player-placeholder--embed-disabled">
                    <a
                        className="youtnote-plugin__player-activate-btn"
                        href={buildExternalVideoUrl(activeVideo.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <span
                            ref={(el) => {
                                if (el) {
                                    el.empty();
                                    setIcon(el, 'external-link');
                                }
                            }}
                        />
                        <span className="youtnote-plugin__player-activate-label">Watch on YouTube</span>
                    </a>
                    {activeVideo.title && (
                        <div className="youtnote-plugin__player-placeholder-title">{activeVideo.title}</div>
                    )}
                    <div className="youtnote-plugin__player-placeholder-note">
                        Embedding is disabled by the video owner. Click a timestamp to open YouTube at that moment.
                    </div>
                </div>
            )}
            {activeVideo && !isEmbedDisabled(activeVideo) && !isPlayerActivated && (
                <div className="youtnote-plugin__player-placeholder">
                    <button
                        type="button"
                        className="youtnote-plugin__player-activate-btn"
                        onClick={handleActivatePlayer}
                        aria-label="Play video"
                    >
                        <span
                            ref={(el) => {
                                if (el) {
                                    el.empty();
                                    setIcon(el, 'play');
                                }
                            }}
                        />
                        <span className="youtnote-plugin__player-activate-label">Play video</span>
                    </button>
                    {activeVideo.title && (
                        <div className="youtnote-plugin__player-placeholder-title">{activeVideo.title}</div>
                    )}
                </div>
            )}
            {activeVideo && !isEmbedDisabled(activeVideo) && isPlayerActivated && !isPlayerReady && !hasPlaybackProgress && (
                <div className="youtnote-plugin__loading-container">
                    <div className="youtnote-plugin__dot-pulse"></div>
                    <div className="youtnote-plugin__loading-text">Loading video player...</div>
                </div>
            )}
            </div>
            {/* Inside the card, after the video: one sticky element carries
                both, so the pair can never drift apart. */}
            {isMobile && isPinnedLayout && notesToolRow}
            {transcriptToolRow}
        </div>
    );

    const noteStats = !showTranscript && settings.showNoteStats && activeVideoNotes.length > 0 ? (
        <div className="youtnote-plugin__note-stats">Total words: <span className="youtnote-plugin__note-stats-words">{activeVideoStats.words}</span>{' • '}Total characters: <span className="youtnote-plugin__note-stats-characters">{activeVideoStats.characters}</span></div>
    ) : null;

    return (
        <>
            {readOnly && canConvert && (
                <div className="youtnote-plugin__readonly-banner" role="status">
                    <span className="youtnote-plugin__readonly-banner-text">
                        Read-only: this file still uses the legacy format. Convert to v2 to edit.
                    </span>
                    <button
                        className="youtnote-plugin__readonly-banner-convert-button mod-cta"
                        onClick={onRequestConversion}
                        disabled={conversionPending}
                    >
                        See options
                    </button>
                </div>
            )}
            <div
                ref={containerRef}
                onScroll={handleTranscriptScroll}
                className={classNames('youtnote-plugin__plugin-container', {
                    'youtnote-plugin__iframe-sticky': isPinnedLayout,
                    'youtnote-plugin__is-resizing': isResizing,
                    // While a note is being edited the player shrinks to a strip
                    // instead of being replaced by a second (reloading) copy.
                    'youtnote-plugin__focus-editing': isFocusEditing,
                    // Adding a note keeps the player; rewriting one hides it.
                    'youtnote-plugin__focus-adding': isFocusEditing && editingNoteId === addedNoteId,
                    // Full screen: the card keeps the view's top free (see the
                    // safe-area rules) instead of pinning to the very edge.
                    'youtnote-plugin__mobile-fullscreen': isFullscreenActive,
                })}
            >
            {/* On mobile, player is hoisted out of video-pane as a stable direct flex child
               of plugin-container. This keeps its tree position constant so toggling
               isStickyEnabled never causes the iframe to remount/reload. It also makes
               position:sticky span the full scroll height without needing display:contents. */}
            {isMobile && playerSection}

            {/* Left Pane / Top Column */}
            <div
                className={classNames('youtnote-plugin__video-pane', { 'youtnote-plugin__focus-hidden': isSearchMode }, hideForFocus)}
                style={isMobile ? undefined : { width: `${leftPaneWidth}%` }}
            >
                {!isMobile && playerSection}
                
                <div className="youtnote-plugin__video-list-header">
                    <div className="youtnote-plugin__video-list-header-content">
                        Videos: <span>{videos.length}</span>
                    </div>
                    {videos.length > 0 && (notes.length > 0 || videos.some(video => (video.transcript?.length ?? 0) > 0)) && (
                        <button
                            ref={exportAllButtonRef}
                            className="youtnote-plugin__small-btn youtnote-plugin__export-btn"
                            onClick={() => { void onExportAllVideos(); }}
                            aria-label="Export all videos as Markdown"
                        />
                    )}
                </div>
                <div className="youtnote-plugin__video-list" ref={videoListRef}>
                    {videos.map(v => (
                        <VideoListItem
                            key={v.id}
                            app={app}
                            video={v}
                            isActive={activeVideoId === v.id}
                            readOnly={readOnly}
                            onSelect={onVideoSelect}
                            onDelete={onVideoDelete}
                        />
                    ))}
                </div>
                
                {!readOnly && (
                <form className="youtnote-plugin__add-video-form" onSubmit={(e) => { void handleAddVideoSubmit(e); }}>
                    <input 
                        type="url" 
                        className="youtnote-plugin__add-video-input" 
                        placeholder="YouTube URL..." 
                        value={newVideoUrl}
                        onChange={(e) => setNewVideoUrl(e.target.value)}
                        disabled={isFetchingMetadata}
                    />
                    <button
                        ref={(el) => {
                            if (el) {
                                el.empty();
                                setIcon(el, isFetchingMetadata? 'hourglass': 'plus')
                            }
                        }}
                        type="submit"
                        className="youtnote-plugin__add-btn youtnote-plugin__add-video-submit"
                        disabled={isFetchingMetadata}
                    >
                    </button>
                </form>
                )}
            </div>

            {/* Resize Handle */}
            <div 
                className={classNames('youtnote-plugin__resize-handle', hideForFocus)}
                onMouseDown={handleMouseDown}
            >
                <div className="youtnote-plugin__resize-handle-line" />
            </div>

            {/* Right Pane / Bottom Column */}
            <div 
                className="youtnote-plugin__notes-pane"
                style={isMobile ? undefined : { width: `${100 - leftPaneWidth}%` }}
            >
                <div
                    className={classNames('youtnote-plugin__note-list-header', { 'youtnote-plugin__focus-hidden': isSearchMode })}
                    ref={transcriptHeaderRef}
                >
                    <div className="youtnote-plugin__note-list-header-row">
                        <div className="youtnote-plugin__note-list-header-content">
                            {showTranscript ? (
                                <>Transcript: <span>{activeTranscript.length}</span></>
                            ) : (
                                <>
                                    Notes: <span className="youtnote-plugin__note-count">{activeVideoNotes.length}</span>
                                    {!isMobile && noteStats && <>{' • '}{noteStats}</>}
                                </>
                            )}
                        </div>
                        {activeVideoId && (showTranscript || !transcriptActionsPinned) && (
                            <div className="youtnote-plugin__note-list-header-actions">
                                <div className="youtnote-plugin__note-list-action-btns-container">
                                    {showTranscript ? transcriptHeaderButtons : (
                                        <>
                                            {/* The switch moved into the pinned row on a phone. */}
                                            {!(isMobile && isPinnedLayout) && showTranscriptButton}
                                            {aiGenerateButton}
                                            {!readOnly && (
                                            <button
                                                ref={addGeneralNoteButtonRef}
                                                className="youtnote-plugin__small-btn"
                                                onClick={handleAddGeneralNote}
                                                disabled={hasGeneralNote}
                                                aria-label="Add general note"
                                            />
                                            )}
                                            {activeVideoTimestampedNotes.length >= 2 && !readOnly && (
                                                <button
                                                    ref={mergeNotesButtonRef}
                                                    className="youtnote-plugin__small-btn"
                                                    onClick={handleMergeDuplicateNotes}
                                                    aria-label="Merge notes with the same timestamp"
                                                />
                                            )}
                                            {(activeVideoNotes.length > 0 || hasTranscript) && (
                                                <button
                                                    ref={exportButtonRef}
                                                    className="youtnote-plugin__small-btn youtnote-plugin__export-btn"
                                                    onClick={() => { void onExportSingleVideo(activeVideoId); }}
                                                    aria-label="Export selected video as Markdown"
                                                />
                                            )}
                                        </>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                    {isMobile && noteStats}
                </div>
                {/* Only this row sticks: the counts and the header buttons above
                    it scroll away, so what stays on screen is just the search
                    box and its two controls. With the video pinned the
                    transcript row lives inside the card instead. */}
                <div className="youtnote-plugin__note-tool-row-band">
                    {isMobile && isPinnedLayout ? null : notesToolRow}
                    {activeVideoId && showTranscript && hasTranscript && !transcriptActionsPinned && (
                        <div className="youtnote-plugin__note-tool-row">
                            {transcriptSearch}
                        </div>
                    )}
                </div>
                {showTranscript ? (
                    <div
                        ref={transcriptListRef}
                        // Not `focus-hidden` while searching: the captions are
                        // the search results, the same way the notes list stays
                        // visible in the notes search. Only the header folds away.
                        className="youtnote-plugin__transcript-list"
                        onWheel={handleTranscriptManualScroll}
                        onTouchMove={handleTranscriptManualScroll}
                        onPointerDown={(e) => {
                            if (e.target === e.currentTarget) {
                                handleTranscriptManualScroll();
                            }
                        }}
                    >
                        {isFetchingTranscript ? (
                            <div className="youtnote-plugin__transcript-empty">
                                <div className="youtnote-plugin__dot-pulse" />
                                <div className="youtnote-plugin__loading-text">Fetching transcript...</div>
                            </div>
                        ) : !hasTranscript ? (
                            <div className="youtnote-plugin__transcript-empty">
                                <div>No transcript fetched for this video yet.</div>
                                {!readOnly && (
                                <button
                                    className="mod-cta"
                                    onClick={handleFetchTranscript}
                                >
                                    Fetch transcript
                                </button>
                                )}
                            </div>
                        ) : filteredTranscript.length === 0 ? (
                            <div className="youtnote-plugin__transcript-empty">
                                No captions match your search.
                            </div>
                        ) : (
                            filteredTranscript.map(item => (
                                <TranscriptListItem
                                    key={item.index}
                                    entry={item.entry}
                                    index={item.index}
                                    displayTimestamp={item.display}
                                    isActive={activeTranscriptIndex === item.index}
                                    isEditing={!readOnly && editingTranscriptIndex === item.index}
                                    readOnly={readOnly}
                                    onSeek={handleTranscriptSeek}
                                    onCopy={handleCopyCaptionClick}
                                    onCreateNote={onTranscriptCreateNote}
                                    onStartEdit={setEditingTranscriptIndex}
                                    onSaveEdit={onTranscriptSaveEdit}
                                    onCancelEdit={handleCancelTranscriptEdit}
                                />
                            ))
                        )}
                    </div>
                ) : (
                <div
                    ref={searchListRef}
                    className={classNames('youtnote-plugin__notes-list', {
                        // Card layout: one framed box per note, see uiPreferences.ts
                        'is-card': uiPreferences.style === 'card',
                        // List layout: a plain row per note, the default
                        'is-list': uiPreferences.style === 'list',
                    })}
                >
                    {filteredVideoNotes.map(note => (
                        <div
                            key={note.id}
                            data-note-id={note.id}
                            ref={note.id === newlyCreatedNoteId ? (el: HTMLDivElement | null) => {
                                if (!el) return;
                                // Scroll the box that actually scrolls — the
                                // notes list on desktop, the plugin container on
                                // a phone — so the row's top sits under whatever
                                // is pinned. Scrolling the pane itself did
                                // nothing on desktop, where the pane is clipped
                                // and already fully inside the viewport.
                                revealNoteInList(note.id);
                                setNewlyCreatedNoteId(null);
                            } : undefined}
                        >
                            <NoteListItem
                                app={app}
                                view={view}
                                note={note}
                                video={activeVideo ?? null}
                            isExpanded={isNoteExpanded(note.id)}
                            isPlaying={playingNoteId === note.id}
                            layout={uiPreferences.style === 'card' ? 'card' : 'list'}
                            isEditing={!readOnly && editingNoteId === note.id}
                            isAddingNote={note.id === addedNoteId}
                            readOnly={readOnly}
                            editingTimestampId={editingTimestampId}
                            editTimestampValue={editTimestampValue}
                            timestampError={timestampError}
                            editNoteBody={editNoteBody}
                            maxDuration={activeVideo?.durationSec || 0}
                            newLineTrigger={settings.newLineTrigger}
                            isGeneral={note.isGeneral === true || note.timestampSec === -1}
                            onToggleExpand={onNoteToggleExpand}
                            onSeek={onNoteSeek}
                            onStartEdit={onNoteStartEdit}
                            onSaveEdit={onNoteSaveEdit}
                            onCancelEdit={onNoteCancelEdit}
                            onBodyChange={setEditNoteBody}
                            onStartTimestampEdit={onNoteStartTimestampEdit}
                            onSaveTimestampEdit={onNoteSaveTimestampEdit}
                            onCancelTimestampEdit={onNoteCancelTimestampEdit}
                            onTimestampChange={onNoteTimestampChange}
                            onDelete={onNoteDelete}
                        />
                        </div>
                    ))}
                </div>
                )}
            </div>
            </div>
            {/* The sync control lives on the pinned row now, so the floating
                layer keeps only the way back to the top. */}
            {isMobile && showTranscript && hasTranscript && filteredTranscript.length > 0 && !isFetchingTranscript && editingTranscriptIndex === null && showTranscriptScrollTop && (
                <div className="youtnote-plugin__transcript-floating-actions">
                    <button
                        type="button"
                        ref={transcriptScrollTopButton.setButtonRef}
                        className="youtnote-plugin__transcript-floating-btn youtnote-plugin__transcript-scroll-top-btn"
                        onClick={handleTranscriptScrollTop}
                        onPointerDown={transcriptScrollTopButton.onPointerDown}
                        onPointerCancel={transcriptScrollTopButton.onPointerCancel}
                        onPointerLeave={transcriptScrollTopButton.onPointerLeave}
                        aria-label="Back to captions header"
                    />
                </div>
            )}
        </>
    );
};
