export interface MicrophoneHit {
	occurredAtMs: number;
	level: number;
}

export interface MicrophoneDiagnostics {
	audioContextState: AudioContextState;
	trackState: MediaStreamTrackState | 'unavailable';
	trackMuted: boolean | null;
	rms: number;
	peak: number;
	onsetThreshold: number;
	millisecondsSinceLastOnset: number | null;
}

export function applyTimingCorrection(timestampMs: number, correctionMs: number): number {
	if (!Number.isFinite(timestampMs) || !Number.isFinite(correctionMs)) {
		throw new RangeError('Timing values must be finite numbers.');
	}

	return timestampMs - correctionMs;
}

type HitListener = (hit: MicrophoneHit) => void;
type LevelListener = (level: number) => void;
type DiagnosticsListener = (diagnostics: MicrophoneDiagnostics) => void;

export class OnsetDetector {
	private noiseFloor = 0.0001;
	private hasPreviousLevel = false;
	private threshold = 0;
	private previousLevel = 0;
	private lastHitAtMs = Number.NEGATIVE_INFINITY;
	private sensitivity = 5;

	setSensitivity(value: number): void {
		if (!Number.isFinite(value)) {
			throw new RangeError('Sensitivity must be a finite number.');
		}

		this.sensitivity = Math.min(10, Math.max(1, Math.round(value)));
	}

	getThreshold(): number {
		return this.threshold;
	}

	reset(): void {
		this.noiseFloor = 0.0001;
		this.hasPreviousLevel = false;
		this.threshold = 0;
		this.previousLevel = 0;
		this.lastHitAtMs = Number.NEGATIVE_INFINITY;
	}

	detect(level: number, timestampMs: number): boolean {
		if (!this.hasPreviousLevel) {
			this.noiseFloor = level;
			this.previousLevel = level;
			this.hasPreviousLevel = true;
			this.threshold =
				Math.max(0.0002, this.noiseFloor * 2) * (1.5 - this.sensitivity * 0.1);
			return false;
		}

		this.threshold =
			Math.max(0.0002, this.noiseFloor * 2) * (1.5 - this.sensitivity * 0.1);
		const isRising =
			level - this.previousLevel >= Math.max(0.00005, this.threshold * 0.35);
		const isAboveThreshold = level >= this.threshold;
		const isOutsideCooldown = timestampMs - this.lastHitAtMs >= 120;

		if (level < this.threshold * 1.5) {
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
	private silentOutput: GainNode | null = null;
	private stream: MediaStream | null = null;
	private frameId: number | null = null;
	private lastDiagnosticsAtMs = Number.NEGATIVE_INFINITY;
	private lastOnsetAtMs: number | null = null;
	private readonly samples = new Float32Array(1024);
	private readonly onsetDetector = new OnsetDetector();

	constructor(
		private readonly onHit: HitListener,
		private readonly onLevel: LevelListener,
		private readonly onDiagnostics: DiagnosticsListener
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
			this.silentOutput = this.audioContext.createGain();
			this.silentOutput.gain.value = 0;
			this.source.connect(this.analyser);
			this.analyser.connect(this.silentOutput);
			this.silentOutput.connect(this.audioContext.destination);
			this.onsetDetector.reset();
			this.lastDiagnosticsAtMs = Number.NEGATIVE_INFINITY;
			this.lastOnsetAtMs = null;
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
		this.analyser?.disconnect();
		this.analyser = null;
		this.silentOutput?.disconnect();
		this.silentOutput = null;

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
		let sumOfSquares = 0;
		let peak = 0;
		for (const sample of this.samples) {
			sumOfSquares += sample * sample;
			peak = Math.max(peak, Math.abs(sample));
		}
		const level = Math.sqrt(sumOfSquares / this.samples.length);
		const nowMs = performance.now();
		const captureTimeMs = nowMs - (this.samples.length / this.audioContext.sampleRate) * 500;

		this.onLevel(level);
		if (this.onsetDetector.detect(peak, captureTimeMs)) {
			this.lastOnsetAtMs = captureTimeMs;
			this.onHit({ occurredAtMs: captureTimeMs, level });
		}

		if (nowMs - this.lastDiagnosticsAtMs >= 100) {
			const track = this.stream?.getAudioTracks()[0] ?? null;
			this.onDiagnostics({
				audioContextState: this.audioContext.state,
				trackState: track?.readyState ?? 'unavailable',
				trackMuted: track?.muted ?? null,
				rms: level,
				peak,
				onsetThreshold: this.onsetDetector.getThreshold(),
				millisecondsSinceLastOnset:
					this.lastOnsetAtMs === null ? null : nowMs - this.lastOnsetAtMs
			});
			this.lastDiagnosticsAtMs = nowMs;
		}

		this.frameId = window.requestAnimationFrame(() => this.sample());
	}
}
