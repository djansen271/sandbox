import { describe, expect, it } from 'vitest';
import { summarizeTimingByBeat } from './beat-summary';

describe('summarizeTimingByBeat', () => {
	it('averages hit offsets separately for each beat number', () => {
		expect(
			summarizeTimingByBeat([
				{ beat: 0, offsetMs: -20 },
				{ beat: 0, offsetMs: 20 },
				{ beat: 2, offsetMs: 35 }
			])
		).toEqual([
			{ beatNumber: 1, averageOffsetMs: 0, hitCount: 2 },
			{ beatNumber: 2, averageOffsetMs: null, hitCount: 0 },
			{ beatNumber: 3, averageOffsetMs: 35, hitCount: 1 },
			{ beatNumber: 4, averageOffsetMs: null, hitCount: 0 }
		]);
	});

	it('rejects non-finite offsets', () => {
		expect(() => summarizeTimingByBeat([{ beat: 0, offsetMs: Number.NaN }])).toThrow(
			RangeError
		);
	});
});
