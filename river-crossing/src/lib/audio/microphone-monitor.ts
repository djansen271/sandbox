export interface MicrophoneHit {
	occurredAtMs: number;
	level: number;
}

export function applyTimingCorrection(timestampMs: number, correctionMs: number): number {
	if (!Number.isFinite(timestampMs) || !Number.isFinite(correctionMs)) {
		throw new RangeError('Timing values must be finite numbers.');
	}

	return timestampMs - correctionMs;
}

type HitListener = (hit: MicrophoneHit) => void;
type LevelListener = (level: number) => void;

export class OnsetDetector {
	private noiseFloor = 0.0001;
	private previousLevel = 0;
	private lastHitAtMs = Number.NEGATIVE_INFINITY;
	private sensitivity = 5;

	setSensitivity(value: number): void {
		if (!Number.isFinite(value)) {
			throw new RangeError('Sensitivity must be a finite number.');
		}

		this.sensitivity = Math.min(10, Math.max(1, Math.round(value)));
	}

	reset(): void {
		this.noiseFloor = 0.0001;
		this.previousLevel = 0;
		this.lastHitAtMs = Number.NEGATIVE_INFINITY;
	}

	detect(level: number, timestampMs: number): boolean {
		const threshold =
			Math.max(0.0002, this.noiseFloor * 4) * (1.5 - this.sensitivity * 0.1);
		const isRising = level - this.previousLevel >= Math.max(0.00005, threshold * 0.35);
		const isAboveThreshold = level >= threshold;
		const isOutsideCooldown = timestampMs - this.lastHitAtMs >= 120;

		if (level < threshold * 1.5) {
			this.noiseFloor = this.noiseFloor * 0.995 + level * 0.005;
		}

		this.previousLevel = level;

		if (isAboveThreshold && isRising && isOutsideCooldown) {
			this.lastHitAtMs = timestampMs;
			return true;
		}

		return false;
	}
}

export class MicrophoneMonitor {
	private audioContext: AudioContext | null = null;
	private analyser: AnalyserNode | null = null;
	private source: MediaStreamAudioSourceNode | null = null;
	private stream: MediaStream | null = null;
	private frameId: number | null = null;
	private readonly samples = new Float32Array(1024);
	private readonly onsetDetector = new OnsetDetector();

	constructor(
		private readonly onHit: HitListener,
		private readonly onLevel: LevelListener
	) {}

	setSensitivity(value: number): void {
		this.onsetDetector.setSensitivity(value);
	}

	async start(): Promise<void> {
		if (this.stream !== null) {
			return;
		}

		if (!navigator.mediaDevices?.getUserMedia) {
			throw new Error('Microphone access requires HTTPS or localhost in a supported browser.');
		}

		this.audioContext = new AudioContext();
		try {
			await this.audioContext.resume();
			this.stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					echoCancellation: false,
					noiseSuppression: false,
					autoGainControl: true
				}
			});
			this.analyser = this.audioContext.createAnalyser();
			this.analyser.fftSize = this.samples.length;
			this.analyser.smoothingTimeConstant = 0;
			this.source = this.audioContext.createMediaStreamSource(this.stream);
			this.source.connect(this.analyser);
			this.onsetDetector.reset();
			this.frameId = window.requestAnimationFrame(() => this.sample());
		} catch (error) {
			this.stop();
			throw error;
		}
	}

	stop(): void {
		if (this.frameId !== null) {
			window.cancelAnimationFrame(this.frameId);
			this.frameId = null;
		}

		this.source?.disconnect();
		this.source = null;
		this.analyser = null;

		for (const track of this.stream?.getTracks() ?? []) {
			track.stop();
		}
		this.stream = null;

		if (this.audioContext !== null) {
			void this.audioContext.close();
			this.audioContext = null;
		}
	}

	destroy(): void {
		this.stop();
	}

	private sample(): void {
		if (this.audioContext === null || this.analyser === null) {
			return;
		}

		this.analyser.getFloatTimeDomainData(this.samples);
		const sumOfSquares = this.samples.reduce((sum, sample) => sum + sample * sample, 0);
		const level = Math.sqrt(sumOfSquares / this.samples.length);
		const captureTimeMs =
			performance.now() - (this.samples.length / this.audioContext.sampleRate) * 500;

		this.onLevel(level);
		if (this.onsetDetector.detect(level, captureTimeMs)) {
			this.onHit({ occurredAtMs: captureTimeMs, level });
		}

		this.frameId = window.requestAnimationFrame(() => this.sample());
	}
}
