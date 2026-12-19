/**
 * Per-device UI preferences.
 *
 * How the notes list is drawn is a property of the screen it is drawn on, not of
 * the vault: a phone wants tight rows, a wide desktop pane wants room for the
 * text. Keeping this in data.json made the two fight each other through
 * whatever sync the vault happened to use, so these live in Obsidian's local
 * storage and never reach data.json.
 */

import type { App } from 'obsidian';

/**
 * How the notes list looks.
 *
 * Two layouts, one axis: `list` is a plain row over a shared surface — the
 * timestamp on the left, the text beside it — and `card` is a box per note
 * whose own frame, fill and inner text panel separate it from the list. They
 * differ in whether a note owns a surface, nothing else; the row rules the
 * list uses are also what the card is built from, so every state (folded,
 * open, playing, editing) is defined once.
 *
 * `timeline` (rows over a vertical spine) and the old `compact` one-liner were
 * retired into `list`: they differed only in the spine and a few paddings,
 * which made three names for one reading surface and three places to fix a bug.
 *
 * A device that has never chosen starts on `card`, the layout a note is read
 * in; the list is the one-tap answer for a video with many notes.
 */
export type NoteStyle = 'list' | 'card';

/** The order the style button walks: cards → list → cards. */
export const NOTE_STYLES: readonly NoteStyle[] = ['card', 'list'];

export interface UiPreferences {
	style: NoteStyle;
	/** The last Custom instructions submitted in the AI generation dialog, per device. */
	lastCustomInstructions: string;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
	style: 'card',
	lastCustomInstructions: '',
};

type LocalStorageApp = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>;

const STORAGE_KEY = 'youtnote-ui-preferences';

/**
 * Mirrors the persisted shape so a value written by an older or a broken build
 * cannot reach the UI as an unknown string.
 */
function mergeStyle(raw: unknown): NoteStyle {
	if (raw === 'list' || raw === 'card') return raw;
	return DEFAULT_UI_PREFERENCES.style;
}

/**
 * Only `style` and `lastCustomInstructions` are preferences; anything else a
 * stored entry carries is dropped. A remembered instruction must be a string —
 * an older or broken entry never reaches the dialog as a non-text value.
 */
export function mergeUiPreferences(raw: unknown): UiPreferences {
	const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	return {
		style: mergeStyle(source.style),
		lastCustomInstructions: typeof source.lastCustomInstructions === 'string'
			? source.lastCustomInstructions
			: DEFAULT_UI_PREFERENCES.lastCustomInstructions,
	};
}

export function loadUiPreferences(app: LocalStorageApp): UiPreferences {
	try {
		return mergeUiPreferences(app.loadLocalStorage(STORAGE_KEY));
	} catch {
		return { ...DEFAULT_UI_PREFERENCES };
	}
}

export function saveUiPreferences(app: LocalStorageApp, preferences: UiPreferences): void {
	try {
		app.saveLocalStorage(STORAGE_KEY, preferences);
	} catch {
		// A disabled or failing store must not break the list: the in-memory
		// value is already what the user asked for, it just will not survive a
		// reload.
	}
}

/**
 * Whether a phone hides Obsidian's own chrome while the video is pinned.
 *
 * A full-screen mode of our own rather than a follow-the-app one: the video
 * strip, the search row and a way out are all this plugin draws, so the mode
 * can be one tap in the tool row instead of Obsidian's auto full screen (whose
 * nav bar comes back the moment the page scrolls). Per device, like the list
 * look: a tablet and a phone want different answers.
 */
const MOBILE_FULLSCREEN_KEY = 'youtnote-plugin__mobile-fullscreen';

export function loadMobileFullscreen(app: LocalStorageApp): boolean {
	try {
		return app.loadLocalStorage(MOBILE_FULLSCREEN_KEY) === true;
	} catch {
		return false;
	}
}

export function saveMobileFullscreen(app: LocalStorageApp, fullscreen: boolean): void {
	try {
		app.saveLocalStorage(MOBILE_FULLSCREEN_KEY, fullscreen);
	} catch {
		// Same as above: the tap is honoured for this session even when it cannot
		// be remembered.
	}
}

/**
 * One tap walks the two layouts in a fixed order. It never lands on the same
 * value twice: whichever layout the list is in, the next one follows it.
 */
export function cycleNoteStyle(current: NoteStyle): NoteStyle {
	const index = NOTE_STYLES.indexOf(current);
	return NOTE_STYLES[(index + 1) % NOTE_STYLES.length] ?? NOTE_STYLES[0];
}

/** Icons come from lucide through Obsidian's setIcon; names must exist there. */
export const STYLE_ICONS: Record<NoteStyle, string> = {
	list: 'layout-list',
	card: 'layout-grid',
};

export const STYLE_LABELS: Record<NoteStyle, string> = {
	list: 'List',
	card: 'Cards',
};

/**
 * The icon for the full-screen switch. Lucide has no separate exit glyph, so
 * the same four-corners-on/off pair says which state a tap leads to.
 */
export const FULLSCREEN_ICONS = {
	enter: 'maximize',
	exit: 'minimize',
} as const;
