export const MIN_TEMPO = 40;
export const MAX_TEMPO = 240;

type BeatListener = (beat: number, scheduledAtMs: number) => void;

export function clampTempo(value: number): number {
	if (!Number.isFinite(value)) {
		throw new RangeError('Tempo must be a finite number.');
	}

	return Math.min(MAX_TEMPO, Math.max(MIN_TEMPO, Math.round(value)));
}

export class Metronome {
	private audioContext: AudioContext | null = null;
	private schedulerId: number | null = null;
	private readonly activeOscillators = new Set<OscillatorNode>();
	private tempo = 96;
	private nextBeatTime = 0;
	private beat = 0;

	constructor(private readonly onBeat: BeatListener) {}

	setTempo(value: number): void {
		this.tempo = clampTempo(value);
	}

	async start(): Promise<void> {
		if (this.schedulerId !== null) {
			return;
		}

		if (!('AudioContext' in window)) {
			throw new Error('This browser does not support Web Audio.');
		}

		this.audioContext ??= new AudioContext();
		await this.audioContext.resume();

		this.nextBeatTime = this.audioContext.currentTime + 0.05;
		this.beat = 0;
		this.schedulerId = window.setInterval(() => this.scheduleAhead(), 25);
		this.scheduleAhead();
	}

	stop(): void {
		if (this.schedulerId !== null) {
			window.clearInterval(this.schedulerId);
			this.schedulerId = null;
		}

		for (const oscillator of this.activeOscillators) {
			oscillator.stop();
		}
		this.activeOscillators.clear();
	}

	destroy(): void {
		this.stop();

		if (this.audioContext !== null) {
			void this.audioContext.close();
			this.audioContext = null;
		}
	}

	private scheduleAhead(): void {
		if (this.audioContext === null) {
			return;
		}

		const scheduleUntil = this.audioContext.currentTime + 0.1;
		while (this.nextBeatTime < scheduleUntil) {
			const scheduledTime = this.nextBeatTime;
			const scheduledBeat = this.beat;
			this.scheduleClick(scheduledTime, scheduledBeat === 0);
			this.scheduleBeatIndicator(scheduledTime, scheduledBeat);

			this.nextBeatTime += 60 / this.tempo;
			this.beat = (this.beat + 1) % 4;
		}
	}

	private scheduleBeatIndicator(scheduledTime: number, beat: number): void {
		if (this.audioContext === null) {
			return;
		}

		const delay = Math.max(0, (scheduledTime - this.audioContext.currentTime) * 1000);
		this.onBeat(beat, performance.now() + delay);
	}

	private scheduleClick(scheduledTime: number, isDownbeat: boolean): void {
		if (this.audioContext === null) {
			return;
		}

		const oscillator = this.audioContext.createOscillator();
		const gain = this.audioContext.createGain();
		const volume = isDownbeat ? 0.35 : 0.22;

		oscillator.type = 'sine';
		oscillator.frequency.setValueAtTime(isDownbeat ? 1320 : 880, scheduledTime);
		gain.gain.setValueAtTime(0.0001, scheduledTime);
		gain.gain.exponentialRampToValueAtTime(volume, scheduledTime + 0.002);
		gain.gain.exponentialRampToValueAtTime(0.0001, scheduledTime + 0.08);

		oscillator.connect(gain);
		gain.connect(this.audioContext.destination);
		oscillator.addEventListener(
			'ended',
			() => this.activeOscillators.delete(oscillator),
			{ once: true }
		);
		this.activeOscillators.add(oscillator);
		oscillator.start(scheduledTime);
		oscillator.stop(scheduledTime + 0.085);
	}
}
