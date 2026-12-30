import { describe, expect, it } from 'vitest';
import { summarizeTiming } from './timing-summary';

describe('summarizeTiming', () => {
	it('shows timing spread even when early and late hits average out', () => {
		expect(summarizeTiming([-40, 40])).toEqual({
			averageOffsetMs: 0,
			typicalSpreadMs: 40,
			hitCount: 2
		});
	});

	it('returns no summary when there are no matched hits', () => {
		expect(summarizeTiming([])).toBeNull();
	});

	it('rejects non-finite offsets', () => {
		expect(() => summarizeTiming([Number.NaN])).toThrow(RangeError);
	});
});
