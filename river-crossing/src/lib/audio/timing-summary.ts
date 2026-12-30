export interface TimingSummary {
	averageOffsetMs: number;
	typicalSpreadMs: number;
	hitCount: number;
}

export function summarizeTiming(offsets: number[]): TimingSummary | null {
	if (offsets.length === 0) {
		return null;
	}

	if (offsets.some((offset) => !Number.isFinite(offset))) {
		throw new RangeError('Timing offsets must be finite numbers.');
	}

	const averageOffsetMs = Math.round(offsets.reduce((sum, offset) => sum + offset, 0) / offsets.length);
	const medianOffsetMs = median(offsets);
	const typicalSpreadMs = Math.round(
		median(offsets.map((offset) => Math.abs(offset - medianOffsetMs)))
	);

	return { averageOffsetMs, typicalSpreadMs, hitCount: offsets.length };
}

function median(values: number[]): number {
	const sorted = [...values].sort((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);

	if (sorted.length % 2 === 0) {
		return (sorted[middle - 1] + sorted[middle]) / 2;
	}

	return sorted[middle];
}
