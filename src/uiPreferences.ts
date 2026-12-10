/**
 * Per-device UI preferences.
 *
 * How the notes list is drawn is a property of the screen it is drawn on, not of
 * the vault: a phone wants tight rows, a wide desktop pane wants room for the
 * text. Keeping this in data.json made the two fight each other through
 * whatever sync the vault happened to use, so these live in localStorage and
 * never reach data.json.
 */

/**
 * How much of a collapsed note is shown.
 *
 * Two values, not three: "two lines" and "full text" are visibly different on
 * every screen, while a one-line variant differed only in padding and leading
 * from two lines, and a switch that changes almost nothing reads as broken.
 */
export type NoteDensity = 'two-line' | 'full';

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
 */
export type NoteStyle = 'list' | 'card';

/** The order the style button walks: rows → boxes → rows. */
export const NOTE_STYLES: readonly NoteStyle[] = ['list', 'card'];

export interface UiPreferences {
	density: NoteDensity;
	style: NoteStyle;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
	density: 'two-line',
	style: 'list',
};

const STORAGE_KEY = 'youtnote-ui-preferences';

/**
 * Maps a style saved by an older build onto the value that replaced it.
 *
 * Both retired layouts were rows: `timeline` sat on a spine, `compact` was the
 * same row squeezed to one line, and `list` is that row without the spine. A
 * stored value must land on `list` rather than fall through to the default —
 * a device the user had set to `compact` should not come back as `card`.
 */
function mergeStyle(raw: unknown): NoteStyle {
	if (raw === 'list' || raw === 'card') return raw;
	if (raw === 'timeline' || raw === 'compact') return 'list';
	return DEFAULT_UI_PREFERENCES.style;
}

/**
 * Mirrors the persisted shape so a value written by an older or a broken build
 * cannot reach the UI as an unknown string. A retired density (such as the old
 * one-line) falls back to the default instead of leaving the list unstyled.
 */
export function mergeUiPreferences(raw: unknown): UiPreferences {
	const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	const density = source.density;
	return {
		density: density === 'two-line' || density === 'full'
			? density
			: DEFAULT_UI_PREFERENCES.density,
		style: mergeStyle(source.style),
	};
}

/** localStorage is absent in some headless/test environments, so never throw. */
function storage(): Storage | null {
	try {
		if (typeof localStorage === 'undefined') return null;
		return localStorage;
	} catch {
		return null;
	}
}

export function loadUiPreferences(): UiPreferences {
	const store = storage();
	if (!store) return { ...DEFAULT_UI_PREFERENCES };
	try {
		const raw = store.getItem(STORAGE_KEY);
		return mergeUiPreferences(raw ? JSON.parse(raw) : undefined);
	} catch {
		return { ...DEFAULT_UI_PREFERENCES };
	}
}

export function saveUiPreferences(preferences: UiPreferences): void {
	const store = storage();
	if (!store) return;
	try {
		store.setItem(STORAGE_KEY, JSON.stringify(preferences));
	} catch {
		// A full or disabled store must not break the list: the in-memory value
		// is already what the user asked for, it just will not survive a reload.
	}
}

/** One tap flips between the two densities. */
export function cycleNoteDensity(current: NoteDensity): NoteDensity {
	return current === 'two-line' ? 'full' : 'two-line';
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

export function loadMobileFullscreen(): boolean {
	const store = storage();
	if (!store) return false;
	try {
		return store.getItem(MOBILE_FULLSCREEN_KEY) === 'true';
	} catch {
		return false;
	}
}

export function saveMobileFullscreen(fullscreen: boolean): void {
	const store = storage();
	if (!store) return;
	try {
		store.setItem(MOBILE_FULLSCREEN_KEY, fullscreen ? 'true' : 'false');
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

/** Icons come from lucide through Obsidian's setIcon; names must exist there. */
export const DENSITY_ICONS: Record<NoteDensity, string> = {
	'two-line': 'align-justify',
	'full': 'align-left',
};

export const DENSITY_LABELS: Record<NoteDensity, string> = {
	'two-line': 'Two lines',
	'full': 'Full text',
};
/**
 * The icon for the full-screen switch. Lucide has no separate exit glyph, so
 * the same four-corners-on/off pair says which state a tap leads to.
 */
export const FULLSCREEN_ICONS = {
	enter: 'maximize',
	exit: 'minimize',
} as const;
