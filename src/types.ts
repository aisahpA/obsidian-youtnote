import React from 'react';
import { App, Component, TFile } from 'obsidian';
import type { AIProviderId, ConfiguredAIProviderId } from './ai/types';
import type { AIGeneralNoteMode, AINoteSaveMode } from './ai/notePersistence';
import type { VideoTaskState } from './activeVideoTasks';
import type { UiPreferences } from './uiPreferences';

/** Minimal abstract constructor shape of Obsidian's internal MarkdownEditor class. */
export type MarkdownEditorClass = abstract new (...args: unknown[]) => Component & {
    onUpdate(update: unknown, changed: boolean): void;
    buildLocalExtensions(): unknown[];
    get(): string;
    set(value: string): void;
    readonly editor?: { focus(): void };
};

/** Context for instantiating Obsidian's internal embed registry factory. */
export interface EmbedContext {
    app: App;
    containerEl: HTMLElement;
    state: Record<string, unknown>;
}

/** Shape of the object returned by Obsidian's markdown embed factory. */
export interface MarkdownEmbedInstance {
    editable?: boolean;
    editMode?: object;
    showEditor?: () => void;
    load(): void;
    unload(): void;
}

/** Controller object that Obsidian's MarkdownEditor expects as its owner. */
export interface MarkdownController {
    app: App;
    showSearch: () => void;
    toggleMode: () => void;
    onMarkdownScroll: () => void;
    getMode: () => string;
    scroll: number;
    editMode: object | null;
    readonly editor: { focus(): void } | undefined;
    readonly file: TFile | null;
    readonly path: string;
}

// Obsidian internal API augmentations
declare module 'obsidian' {
    interface App {
        commands: { executeCommandById(id: string): void };
        mobileToolbar?: { update(): void };
        embedRegistry?: {
            embedByExtension: {
                md: (context: EmbedContext, file: null, path: string) => MarkdownEmbedInstance;
            };
        };
    }
    interface WorkspaceLeaf {
        id?: string;
    }
    interface MarkdownView {
        youtnoteActionEl?: HTMLElement | null;
        youtnoteActionFilePath?: string | null;
    }
}



// Types
export type VideoId = string & {
    readonly __brand: unique symbol

};
export type NoteId = string & {
    readonly __brand: unique symbol

};


// Interfaces
export interface AISettings {
    enabled: boolean;
    provider: AIProviderId;
    secretNames: Record<ConfiguredAIProviderId, string>;
    models: Record<ConfiguredAIProviderId, string>;
    availableModels: Record<ConfiguredAIProviderId, string[]>;
    customBaseUrl: string;
    hostedTimeoutSeconds: number;
    customTimeoutSeconds: number;
}

export interface PluginSettings {
	defaultNewFileFolder: string;
	pinOnPhone: boolean;
	loadVideoOnOpen: boolean;
	autoplayOnNoteSelect: boolean;
	autoplayOnVideoSelect: boolean;
	newLineTrigger: 'shift+enter' | 'enter';
	openExportedFile: boolean;
	showNoteStats: boolean;
	switchToNotesAfterTranscriptNote: boolean;
	autoScrollTranscript: boolean;
	rememberPlaybackPosition: boolean;
	exportIncludeNotes: boolean;
	exportIncludeTranscripts: boolean;
	uriSchemeEnabled: boolean;
	ai: AISettings;
}

export interface ExportOptions {
	includeNotes: boolean;
	includeTranscripts: boolean;
}

export interface PluginData {
    settings: PluginSettings;
}

/**
 * Minimal view context passed from YoutnoteView into React components.
 * Avoids circular imports while giving components typed access to app internals.
 */
export interface YoutnoteViewContext {
    app: App;
    file: TFile | null;
    /** Tracks the active CodeMirror editor instance for mobile toolbar support. */
    activeEditor: object | null;
    plugin: Component & { MarkdownEditor: MarkdownEditorClass | null };
    videos: Video[];
    notes: Note[];
    getMutationGuard(): () => boolean;
}

export interface ObsidianEditorProps {
    app: App;
    view: YoutnoteViewContext;
    value: string;
    onChange: (value: string) => void;
    onSave: () => void;
    onBlur?: () => void;
    newLineTrigger: 'shift+enter' | 'enter';
}

export interface VideoListItemProps {
    app: App;
    video: Video;
    isActive: boolean;
    readOnly: boolean;
    onSelect: (id: VideoId) => void;
    onDelete: (id: VideoId) => void;
}

export interface NoteListItemProps {
    app: App;
    view: YoutnoteViewContext;
    note: Note;
    /** The note's video, absent when the note outlives it; copy-link uses it. */
    video: Video | null;
    isExpanded: boolean;
    /** Which layout owns the click gestures: card folds from the header, list from the body. */
    layout: 'card' | 'list';
    /** Derived from the playback position: this note's segment is on screen now. */
    isPlaying: boolean;
    isEditing: boolean;
    /**
     * This edit is the "add note" flow rather than a rewrite of an existing
     * note. On a phone the two buttons differ only in whether the body is
     * written — cancelling an add leaves the empty row behind either way — so
     * the add flow offers one way out instead of two.
     */
    isAddingNote: boolean;
    editingTimestampId: NoteId | null;
    editTimestampValue: string;
    timestampError: string | null;
    editNoteBody: string;
    maxDuration: number;
    newLineTrigger: PluginSettings['newLineTrigger'];
    isGeneral: boolean;
    readOnly: boolean;
    onToggleExpand: (e: React.MouseEvent<HTMLElement>, noteId: NoteId) => void;
    onSeek: (noteId: NoteId, timestampSec: number) => void;
    onStartEdit: (noteId: NoteId, body: string) => void;
    onSaveEdit: () => void;
    onCancelEdit: () => void;
    onBodyChange: (value: string) => void;
    onStartTimestampEdit: (noteId: NoteId, currentValue: string) => void;
    onSaveTimestampEdit: (noteId: NoteId) => void;
    onCancelTimestampEdit: () => void;
    onTimestampChange: (value: string) => void;
    onDelete: (noteId: NoteId) => void;
}

export interface TranscriptEntry {
    startMs: number;
    durationMs?: number;
    text: string;
}

export interface CaptionTrack {
    baseUrl: string;
    languageCode: string;
    name: string;
    isAutoGenerated: boolean;
    isDefault: boolean;
}

export interface Video {
    id: VideoId;
    url: string;
    title?: string;
    thumbnail?: string;
    durationSec?: number;
    /** Runtime flag: public video whose owner disabled iframe embedding (oEmbed returns 401). */
    embedDisabled?: boolean;
    pinned?: boolean;
    transcript?: TranscriptEntry[];
}

export interface Note {
    id: NoteId;
    videoId: VideoId;
    timestampSec: number;
    bodyMarkdown: string;
    createdAt: string;
    updatedAt: string;
    /** Marks a timestamp-less note pinned at the top of a video's note list. */
    isGeneral?: boolean;
}

export interface TranscriptListItemProps {
    entry: TranscriptEntry;
    index: number;
    displayTimestamp: string;
    isActive: boolean;
    isEditing: boolean;
    readOnly: boolean;
    onSeek: (index: number, startMs: number) => void;
    onCopy: (entry: TranscriptEntry, displayTimestamp: string) => void;
    onCreateNote: (entry: TranscriptEntry, displayTimestamp: string) => void;
    onStartEdit: (index: number) => void;
    onSaveEdit: (index: number, text: string) => void;
    onCancelEdit: () => void;
}

export interface AIGenerationDialogOptions {
    customInstructions: string;
    maxNotes?: number;
    includeGeneralNote: boolean;
    generalNoteMode: AIGeneralNoteMode;
    mode: AINoteSaveMode;
}

export type VideoSelectionSource = 'manual' | 'automatic';

export interface VideoSelectionRequest {
    id: VideoId | null;
    source: VideoSelectionSource;
    sequence: number;
}

export interface YoutubePluginViewProps {
    app: App;
    view: YoutnoteViewContext;
    settings: PluginSettings;
    videos: Video[];
    notes: Note[];
    activeVideoId: VideoId | null;
    videoTaskState: VideoTaskState;
    videoSelectionRequest: VideoSelectionRequest | null;
    setActiveVideoId: (id: VideoId | null, source?: VideoSelectionSource) => void;
    onUpdateVideos: (videos: Video[]) => void;
    onUpdateNotes: (notes: Note[]) => void;
    /** Per-device list appearance; kept out of data.json, see uiPreferences.ts. */
    uiPreferences: UiPreferences;
    onChangeUiPreferences: (next: UiPreferences) => void;
    onExportSingleVideo: (videoId: VideoId) => Promise<void>;
    onExportAllVideos: () => Promise<void>;
    onFetchTranscript: (videoId: VideoId) => void;
    onGenerateAINotes: (videoId: VideoId, options: AIGenerationDialogOptions) => void;
    onCancelVideoTasks: (videoId: VideoId, kind?: 'transcript' | 'ai') => void;
    onOpenAISettings: () => void;
    readOnly: boolean;
    canConvert: boolean;
    conversionPending: boolean;
    onRequestConversion: () => void;
}

export interface PlayerAdapter {
    seek(timestampSec: number, isValid?: () => boolean): Promise<void>;
    subscribeToTimeUpdates(listener: (currentTimeSec: number) => void): () => void;
    getCurrentTime(): Promise<number>;
    getDuration(): Promise<number>;
    play(): Promise<void>;
    pause(): Promise<void>;
    isReady(): boolean;
    getPlayerState(): Promise<number>;
    loadVideo(videoId: string): Promise<void>;
    destroy(): void;
}
