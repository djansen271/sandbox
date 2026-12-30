import { describe, expect, it } from 'vitest';
import { clampTempo } from './metronome';

describe('clampTempo', () => {
	it('clamps a tempo below the supported range', () => {
		expect(clampTempo(12)).toBe(40);
	});

	it('clamps a tempo above the supported range', () => {
		expect(clampTempo(300)).toBe(240);
	});

	it('rounds a fractional tempo to the nearest whole beat per minute', () => {
		expect(clampTempo(96.6)).toBe(97);
	});

	it('rejects non-finite tempo values', () => {
		expect(() => clampTempo(Number.NaN)).toThrow(RangeError);
	});
});
