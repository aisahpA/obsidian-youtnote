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
 * `timeline` is a row per note with the timestamp on a rail; `compact` is the
 * same row squeezed to one line; `card` is a box per note with its own frame
 * and the timestamp above the text. Three values, one control: they are three
 * degrees of the same reading surface, not three unrelated switches.
 */
export type NoteStyle = 'timeline' | 'card' | 'compact';

/** The order the style button walks: rows → boxes → one-liners → rows. */
export const NOTE_STYLES: readonly NoteStyle[] = ['timeline', 'card', 'compact'];

export interface UiPreferences {
	density: NoteDensity;
	style: NoteStyle;
}

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
	density: 'two-line',
	style: 'timeline',
};

const STORAGE_KEY = 'youtnote-ui-preferences';

/**
 * Mirrors the persisted shape so a value written by an older or a broken build
 * cannot reach the UI as an unknown string. A retired density (such as the old
 * one-line) falls back to the default instead of leaving the list unstyled.
 */
export function mergeUiPreferences(raw: unknown): UiPreferences {
	const source = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
	const density = source.density;
	const style = source.style;
	return {
		density: density === 'two-line' || density === 'full'
			? density
			: DEFAULT_UI_PREFERENCES.density,
		style: style === 'compact' || style === 'timeline' || style === 'card'
			? style
			: DEFAULT_UI_PREFERENCES.style,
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
 * One tap walks the three styles in a fixed order. It never lands on the same
 * value twice: whichever style the list is in, the next one follows it.
 */
export function cycleNoteStyle(current: NoteStyle): NoteStyle {
	const index = NOTE_STYLES.indexOf(current);
	return NOTE_STYLES[(index + 1) % NOTE_STYLES.length] ?? NOTE_STYLES[0];
}

/** Icons come from lucide through Obsidian's setIcon; names must exist there. */
export const STYLE_ICONS: Record<NoteStyle, string> = {
	timeline: 'layout-list',
	card: 'layout-grid',
	compact: 'align-left',
};

export const STYLE_LABELS: Record<NoteStyle, string> = {
	timeline: 'Rows',
	card: 'Cards',
	compact: 'Compact',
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