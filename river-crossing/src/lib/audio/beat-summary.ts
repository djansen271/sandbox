export interface BeatTimingOffset {
	beat: number;
	offsetMs: number;
}

export interface BeatTimingAverage {
	beatNumber: number;
	averageOffsetMs: number | null;
	hitCount: number;
}

export function summarizeTimingByBeat(hits: BeatTimingOffset[]): BeatTimingAverage[] {
	return Array.from({ length: 4 }, (_, beatIndex) => {
		const offsets = hits
			.filter((hit) => hit.beat === beatIndex)
			.map((hit) => hit.offsetMs);

		if (offsets.some((offset) => !Number.isFinite(offset))) {
			throw new RangeError('Timing offsets must be finite numbers.');
		}

		const averageOffsetMs =
			offsets.length > 0
				? Math.round(offsets.reduce((sum, offset) => sum + offset, 0) / offsets.length)
				: null;

		return {
			beatNumber: beatIndex + 1,
			averageOffsetMs,
			hitCount: offsets.length
		};
	});
}
