import { describe, expect, it } from 'vitest';
import { applyTimingCorrection, OnsetDetector } from './microphone-monitor';

describe('applyTimingCorrection', () => {
	it('moves a detected hit earlier for a positive input delay correction', () => {
		expect(applyTimingCorrection(1000, 390)).toBe(610);
	});

	it('moves a detected hit later for a negative input delay correction', () => {
		expect(applyTimingCorrection(1000, -40)).toBe(1040);
	});
});

describe('OnsetDetector', () => {
	it('detects a sharp hit above the ambient level', () => {
		const detector = new OnsetDetector();

		expect(detector.detect(0.002, 0)).toBe(false);
		expect(detector.detect(0.12, 20)).toBe(true);
	});

	it('ignores another transient during the hit cooldown', () => {
		const detector = new OnsetDetector();
		detector.detect(0.12, 0);
		detector.detect(0.01, 40);

		expect(detector.detect(0.12, 80)).toBe(false);
	});

	it('detects a new hit after the cooldown has elapsed', () => {
		const detector = new OnsetDetector();
		detector.detect(0.12, 0);
		detector.detect(0.01, 40);

		expect(detector.detect(0.12, 140)).toBe(true);
	});

	it('detects a quieter hit when sensitivity is increased', () => {
		const detector = new OnsetDetector();
		detector.setSensitivity(10);

		expect(detector.detect(0.012, 20)).toBe(true);
	});
});
