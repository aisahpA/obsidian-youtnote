import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_UI_PREFERENCES,
	NOTE_STYLES,
	cycleNoteDensity,
	cycleNoteStyle,
	mergeUiPreferences,
	loadUiPreferences,
	loadMobileFullscreen,
	saveMobileFullscreen,
	saveUiPreferences,
} from './uiPreferences';

describe('mergeUiPreferences', () => {
	it('defaults an absent or unusable value', () => {
		expect(mergeUiPreferences(undefined)).toEqual(DEFAULT_UI_PREFERENCES);
		expect(mergeUiPreferences('nonsense')).toEqual(DEFAULT_UI_PREFERENCES);
		expect(mergeUiPreferences({ density: 42, style: 'grid' })).toEqual(DEFAULT_UI_PREFERENCES);
	});

	it('accepts the two densities it has', () => {
		expect(mergeUiPreferences({ density: 'two-line' }).density).toBe('two-line');
		expect(mergeUiPreferences({ density: 'full' }).density).toBe('full');
	});

	it('accepts each of the two list layouts', () => {
		expect(mergeUiPreferences({ style: 'list' }).style).toBe('list');
		expect(mergeUiPreferences({ style: 'card' }).style).toBe('card');
	});

	it('retires the row styles into the list layout', () => {
		// `timeline` and `compact` were both rows; a device set to either must
		// come back as a row, not fall through to the default (which may change).
		expect(mergeUiPreferences({ style: 'timeline' }).style).toBe('list');
		expect(mergeUiPreferences({ style: 'compact' }).style).toBe('list');
		expect(mergeUiPreferences({ style: 'compact', density: 'full' }).density).toBe('full');
	});

	it('retires the one-line density instead of keeping an unknown value', () => {
		// A build before the simplification wrote this; it must not reach the list.
		expect(mergeUiPreferences({ density: 'one-line' }).density).toBe('two-line');
		expect(mergeUiPreferences({ density: 'one-line', style: 'card' }).style).toBe('card');
	});
});

describe('cycleNoteDensity', () => {
	it('flips between the two densities', () => {
		expect(cycleNoteDensity('two-line')).toBe('full');
		expect(cycleNoteDensity('full')).toBe('two-line');
	});
});

describe('cycleNoteStyle', () => {
	it('flips between the list and the cards', () => {
		expect(cycleNoteStyle('list')).toBe('card');
		expect(cycleNoteStyle('card')).toBe('list');
	});

	it('never lands on the style it started from, from any value', () => {
		for (const style of NOTE_STYLES) {
			expect(cycleNoteStyle(style)).not.toBe(style);
		}
	});
});

describe('ui preference storage', () => {
	// The test environment has no localStorage; a tiny stand-in is enough to
	// prove the module writes, reads, and survives a corrupt entry.
	const memory = new Map<string, string>();

	beforeEach(() => {
		memory.clear();
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => memory.get(key) ?? null,
			setItem: (key: string, value: string) => { memory.set(key, value); },
			removeItem: (key: string) => { memory.delete(key); },
			clear: () => { memory.clear(); },
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('round-trips through localStorage', () => {
		saveUiPreferences({ density: 'full', style: 'card' });
		expect(loadUiPreferences()).toEqual({ density: 'full', style: 'card' });
	});

	it('falls back to the defaults for a corrupt entry', () => {
		localStorage.setItem('youtnote-ui-preferences', '{not json');
		expect(loadUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
	});
});
describe('mobile full screen storage', () => {
	const memory = new Map<string, string>();

	beforeEach(() => {
		memory.clear();
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => memory.get(key) ?? null,
			setItem: (key: string, value: string) => { memory.set(key, value); },
			removeItem: (key: string) => { memory.delete(key); },
			clear: () => { memory.clear(); },
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('is off on a device that has never used it', () => {
		expect(loadMobileFullscreen()).toBe(false);
	});

	it('round-trips both values', () => {
		saveMobileFullscreen(true);
		expect(loadMobileFullscreen()).toBe(true);
		saveMobileFullscreen(false);
		expect(loadMobileFullscreen()).toBe(false);
	});

	it('reads anything that is not the stored true as off', () => {
		// A build that wrote another shape must not open the view into a mode
		// its button is not showing.
		vi.stubGlobal('localStorage', {
			getItem: () => 'yes',
			setItem: () => undefined,
		});
		expect(loadMobileFullscreen()).toBe(false);
	});

	it('stays off when storage is missing', () => {
		vi.unstubAllGlobals();
		expect(loadMobileFullscreen()).toBe(false);
		expect(() => saveMobileFullscreen(true)).not.toThrow();
	});
});
