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

		expect(detector.detect(0.0001, 0.0001, 0)).toBe(false);
		expect(detector.detect(0.12, 0.01, 20)).toBe(true);
	});

	it('ignores another transient during the hit cooldown', () => {
		const detector = new OnsetDetector();
		detector.detect(0.0001, 0.0001, 0);
		detector.detect(0.12, 0.01, 20);
		detector.detect(0.01, 0.001, 40);

		expect(detector.detect(0.12, 0.01, 80)).toBe(false);
	});

	it('detects a new hit after the cooldown has elapsed', () => {
		const detector = new OnsetDetector();
		detector.detect(0.0001, 0.0001, 0);
		detector.detect(0.12, 0.01, 20);
		detector.detect(0.01, 0.001, 40);

		expect(detector.detect(0.12, 0.01, 140)).toBe(true);
	});

	it('detects a quieter hit when sensitivity is increased', () => {
		const detector = new OnsetDetector();
		detector.setSensitivity(10);

		detector.detect(0.0001, 0.0001, 0);
		expect(detector.detect(0.012, 0.001, 20)).toBe(true);
	});

	it('rejects background-level input but detects a louder hit at maximum sensitivity', () => {
		const detector = new OnsetDetector();
		detector.setSensitivity(10);

		expect(detector.detect(0.00058, 0.00019, 0)).toBe(false);
		expect(detector.detect(0.0006, 0.00019, 20)).toBe(false);
		expect(detector.detect(0.0012, 0.0004, 40)).toBe(true);
	});
});

describe('MicrophoneMonitor', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('connects a silent analysis graph, detects transients, and reports microphone diagnostics', async () => {
		const startupOrder: string[] = [];
		const destination = {};
		const analyserConnect = vi.fn();
		const gainConnect = vi.fn();
		const gain = { value: 1 };
		const audioTrack = { readyState: 'live', muted: false };
		const diagnosticsListener = vi.fn();
		const hitListener = vi.fn();
		let sampleValue = 0;
		let animationFrameCallback: FrameRequestCallback = () => {};
		const analyser = {
			fftSize: 0,
			smoothingTimeConstant: 0,
			getFloatTimeDomainData: vi.fn((samples: Float32Array) => {
				samples.fill(0);
				samples[0] = sampleValue;
			}),
			connect: analyserConnect,
			disconnect: vi.fn()
		};
		const silentOutput = {
			gain,
			connect: gainConnect,
			disconnect: vi.fn()
		};
		const stream = {
			getTracks: () => [{ stop: vi.fn() }],
			getAudioTracks: () => [audioTrack]
		};

		class TestAudioContext {
			sampleRate = 48_000;
			destination = destination;
			state: AudioContextState = 'suspended';

			async resume(): Promise<void> {
				this.state = 'running';
				startupOrder.push('resume');
			}

			createAnalyser() {
				startupOrder.push('createAnalyser');
				return analyser;
			}

			createMediaStreamSource() {
				startupOrder.push('createMediaStreamSource');
				return {
					connect: vi.fn(),
					disconnect: vi.fn()
				};
			}

			createGain() {
				startupOrder.push('createGain');
				return silentOutput;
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
			requestAnimationFrame: (callback: FrameRequestCallback) => {
				animationFrameCallback = callback;
				return 1;
			},
			cancelAnimationFrame: vi.fn()
		});

		const inputLevelListener = vi.fn();
		const monitor = new MicrophoneMonitor(hitListener, inputLevelListener, diagnosticsListener);
		monitor.setSensitivity(10);
		await monitor.start();

		expect(startupOrder).toEqual([
			'resume',
			'getUserMedia',
			'createAnalyser',
			'createMediaStreamSource',
			'createGain'
		]);
		expect(gain.value).toBe(0);
		expect(analyserConnect).toHaveBeenCalledWith(silentOutput);
		expect(gainConnect).toHaveBeenCalledWith(destination);
		animationFrameCallback(performance.now());
		sampleValue = 0.005;
		animationFrameCallback(performance.now());
		expect(inputLevelListener).toHaveBeenLastCalledWith(
			expect.closeTo(Math.sqrt((sampleValue * sampleValue) / 1024), 8)
		);
		expect(hitListener).toHaveBeenCalledOnce();
		expect(diagnosticsListener).toHaveBeenCalledWith(
			expect.objectContaining({
				audioContextState: 'running',
				trackState: 'live',
				trackMuted: false,
				rms: 0,
				peak: 0
			})
		);

		monitor.destroy();
	});
});
