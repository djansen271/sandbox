import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTimingCorrection, MicrophoneMonitor, OnsetDetector } from './microphone-monitor';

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

		expect(detector.detect(0.0001, 0)).toBe(false);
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

	it('detects low-amplitude input at maximum sensitivity', () => {
		const detector = new OnsetDetector();
		detector.setSensitivity(10);

		expect(detector.detect(0.0001, 0)).toBe(false);
		expect(detector.detect(0.0003, 20)).toBe(true);
	});
});

describe('MicrophoneMonitor', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('resumes its audio context before requesting microphone access', async () => {
		const startupOrder: string[] = [];
		const stream = {
			getTracks: () => [{ stop: vi.fn() }]
		};

		class TestAudioContext {
			sampleRate = 48_000;

			async resume(): Promise<void> {
				startupOrder.push('resume');
			}

			createAnalyser() {
				startupOrder.push('createAnalyser');
				return {
					fftSize: 0,
					smoothingTimeConstant: 0,
					getFloatTimeDomainData: vi.fn()
				};
			}

			createMediaStreamSource() {
				startupOrder.push('createMediaStreamSource');
				return {
					connect: vi.fn(),
					disconnect: vi.fn()
				};
			}

			close(): Promise<void> {
				return Promise.resolve();
			}
		}

		vi.stubGlobal('AudioContext', TestAudioContext);
		vi.stubGlobal('navigator', {
			mediaDevices: {
				getUserMedia: async () => {
					startupOrder.push('getUserMedia');
					return stream;
				}
			}
		});
		vi.stubGlobal('window', {
			requestAnimationFrame: () => 1,
			cancelAnimationFrame: vi.fn()
		});

		const monitor = new MicrophoneMonitor(vi.fn(), vi.fn());
		await monitor.start();

		expect(startupOrder).toEqual([
			'resume',
			'getUserMedia',
			'createAnalyser',
			'createMediaStreamSource'
		]);

		monitor.destroy();
	});
});
