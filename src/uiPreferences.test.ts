import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	DEFAULT_UI_PREFERENCES,
	cycleNoteDensity,
	mergeUiPreferences,
	loadUiPreferences,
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

	it('retires the one-line density instead of keeping an unknown value', () => {
		// A build before the simplification wrote this; it must not reach the list.
		expect(mergeUiPreferences({ density: 'one-line' }).density).toBe('two-line');
		expect(mergeUiPreferences({ density: 'one-line', style: 'compact' }).style).toBe('compact');
	});
});

describe('cycleNoteDensity', () => {
	it('flips between the two densities', () => {
		expect(cycleNoteDensity('two-line')).toBe('full');
		expect(cycleNoteDensity('full')).toBe('two-line');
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
		saveUiPreferences({ density: 'full', style: 'compact' });
		expect(loadUiPreferences()).toEqual({ density: 'full', style: 'compact' });
	});

	it('falls back to the defaults for a corrupt entry', () => {
		localStorage.setItem('youtnote-ui-preferences', '{not json');
		expect(loadUiPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
	});
});