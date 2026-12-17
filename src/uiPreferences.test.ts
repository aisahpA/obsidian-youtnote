import { beforeEach, describe, expect, it } from 'vitest';
import type { App } from 'obsidian';
import {
	DEFAULT_UI_PREFERENCES,
	NOTE_STYLES,
	cycleNoteStyle,
	mergeUiPreferences,
	loadUiPreferences,
	loadMobileFullscreen,
	saveMobileFullscreen,
	saveUiPreferences,
} from './uiPreferences';

type StorageApp = Pick<App, 'loadLocalStorage' | 'saveLocalStorage'>;

function makeStorageApp() {
	const memory = new Map<string, unknown>();
	const app: StorageApp = {
		loadLocalStorage: (key) => memory.get(key) ?? null,
		saveLocalStorage: (key, data) => { memory.set(key, data); },
	};
	return { app, memory };
}

describe('mergeUiPreferences', () => {
	it('starts a device that never chose on the cards', () => {
		expect(DEFAULT_UI_PREFERENCES.style).toBe('card');
		expect(mergeUiPreferences(undefined)).toEqual(DEFAULT_UI_PREFERENCES);
		expect(mergeUiPreferences('nonsense')).toEqual(DEFAULT_UI_PREFERENCES);
		expect(mergeUiPreferences({})).toEqual(DEFAULT_UI_PREFERENCES);
	});

	it('drops anything an entry carries besides the layout', () => {
		expect(mergeUiPreferences({ density: 'full', style: 'card' })).toEqual({ style: 'card' });
		expect(mergeUiPreferences({ density: 'one-line' })).toEqual(DEFAULT_UI_PREFERENCES);
	});

	it('accepts each of the two list layouts', () => {
		expect(mergeUiPreferences({ style: 'list' }).style).toBe('list');
		expect(mergeUiPreferences({ style: 'card' }).style).toBe('card');
	});

	it('falls back to the default for an unknown layout', () => {
		expect(mergeUiPreferences({ style: 'timeline' }).style).toBe('card');
		expect(mergeUiPreferences({ style: 'compact' }).style).toBe('card');
		expect(mergeUiPreferences({ style: 'grid' }).style).toBe('card');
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
	let app: StorageApp;
	let memory: Map<string, unknown>;

	beforeEach(() => {
		({ app, memory } = makeStorageApp());
	});

	it('round-trips through the app local storage', () => {
		saveUiPreferences(app, { style: 'list' });
		expect(loadUiPreferences(app)).toEqual({ style: 'list' });
	});

	it('falls back to the defaults for a corrupt entry', () => {
		memory.set('youtnote-ui-preferences', '{not json');
		expect(loadUiPreferences(app)).toEqual(DEFAULT_UI_PREFERENCES);
	});

	it('falls back to the defaults when local storage is unusable', () => {
		const unavailable: StorageApp = {
			loadLocalStorage: () => { throw new Error('storage disabled'); },
			saveLocalStorage: () => { throw new Error('storage disabled'); },
		};
		expect(loadUiPreferences(unavailable)).toEqual(DEFAULT_UI_PREFERENCES);
		expect(() => saveUiPreferences(unavailable, { style: 'list' })).not.toThrow();
	});
});
describe('mobile full screen storage', () => {
	let app: StorageApp;
	let memory: Map<string, unknown>;

	beforeEach(() => {
		({ app, memory } = makeStorageApp());
	});

	it('is off on a device that has never used it', () => {
		expect(loadMobileFullscreen(app)).toBe(false);
	});

	it('round-trips both values', () => {
		saveMobileFullscreen(app, true);
		expect(loadMobileFullscreen(app)).toBe(true);
		saveMobileFullscreen(app, false);
		expect(loadMobileFullscreen(app)).toBe(false);
	});

	it('reads anything that is not a stored boolean as off', () => {
		for (const value of ['yes', 'true', 1, null]) {
			memory.set('youtnote-plugin__mobile-fullscreen', value);
			expect(loadMobileFullscreen(app)).toBe(false);
		}
	});

	it('stays off when local storage is unusable', () => {
		const unavailable: StorageApp = {
			loadLocalStorage: () => { throw new Error('storage disabled'); },
			saveLocalStorage: () => { throw new Error('storage disabled'); },
		};
		expect(loadMobileFullscreen(unavailable)).toBe(false);
		expect(() => saveMobileFullscreen(unavailable, true)).not.toThrow();
	});
});
