<script lang="ts">
	import { onMount } from 'svelte';
	import { summarizeTimingByBeat } from '#lib/audio/beat-summary.js';
	import { clampTempo, MAX_TEMPO, Metronome, MIN_TEMPO } from '#lib/audio/metronome.js';
	import {
		applyTimingCorrection,
		MicrophoneMonitor,
		type MicrophoneDiagnostics,
		type MicrophoneHit
	} from '#lib/audio/microphone-monitor.js';
	import { summarizeTiming } from '#lib/audio/timing-summary.js';

	type ScheduledBeat = { beat: number; timeMs: number };
	type TimingHit = { capturedAtMs: number; expectedAtMs: number; beat: number };
	type CorrectedTimingHit = TimingHit & { atMs: number; offsetMs: number };
	type TimingFeedback = {
		headline: string;
		detail: string;
		tone: 'early' | 'late' | 'on-time' | 'neutral';
	};

	const timingCorrectionStorageKey = 'river-crossing.mic-timing-correction-ms';

	let tempo = $state(96);
	let tempoInput = $state('96');
	let activeBeat = $state(-1);
	let inputLevel = $state(0);
	let microphoneDiagnostics = $state<MicrophoneDiagnostics | null>(null);
	let isPlaying = $state(false);
	let isListening = $state(false);
	let isStarting = $state(false);
	let isStartingMicrophone = $state(false);
	let errorMessage = $state('');
	let microphoneError = $state('');
	let settingsError = $state('');
	let sensitivity = $state(5);
	let timingCorrectionMs = $state(0);
	let detectedHitCount = $state(0);
	let currentTimeMs = $state(0);
	let lookbackSeconds = $state<30 | 60>(30);
	let timingHits = $state<TimingHit[]>([]);
	let timingFeedback = $state<TimingFeedback | null>(null);
	let correctedTimingHits = $derived(
		timingHits.map((hit): CorrectedTimingHit => {
			const atMs = applyTimingCorrection(hit.capturedAtMs, timingCorrectionMs);
			return {
				...hit,
				atMs,
				offsetMs: Math.round(atMs - hit.expectedAtMs)
			};
		})
	);
	let recentHits = $derived(correctedTimingHits.slice(-8));
	let windowHits = $derived(
		correctedTimingHits.filter((hit) => hit.atMs >= currentTimeMs - lookbackSeconds * 1000)
	);
	let windowSummary = $derived(summarizeTiming(windowHits.map((hit) => hit.offsetMs)));
	let beatAverages = $derived(summarizeTimingByBeat(windowHits));
	let metronome: Metronome | null = null;
	let microphoneMonitor: MicrophoneMonitor | null = null;
	let scheduledBeats: ScheduledBeat[] = [];
	let beatHighlightTimeout: number | null = null;

	onMount(() => {
		metronome = new Metronome(scheduleBeatHighlight);
		microphoneMonitor = new MicrophoneMonitor(
			handleMicrophoneHit,
			updateInputLevel,
			updateMicrophoneDiagnostics
		);
		restoreTimingCorrection();
		currentTimeMs = performance.now();
		const clockId = window.setInterval(() => {
			currentTimeMs = performance.now();
		}, 1000);

		return () => {
			window.clearInterval(clockId);
			clearBeatHighlight();
			metronome?.destroy();
			microphoneMonitor?.destroy();
		};
	});

	function updateTempo(value: number): void {
		tempo = clampTempo(value);
		tempoInput = String(tempo);
		metronome?.setTempo(tempo);
	}

	function commitTempoInput(): void {
		if (tempoInput.trim() === '') {
			tempoInput = String(tempo);
			return;
		}

		const nextTempo = Number(tempoInput);
		if (Number.isFinite(nextTempo)) {
			updateTempo(nextTempo);
		} else {
			tempoInput = String(tempo);
		}
	}

	async function toggleMetronome(): Promise<void> {
		if (metronome === null || isStarting) {
			return;
		}

		errorMessage = '';

		if (isPlaying) {
			metronome.stop();
			isPlaying = false;
			scheduledBeats = [];
			clearBeatHighlight();
			return;
		}

		isStarting = true;
		try {
			scheduledBeats = [];
			await metronome.start();
			isPlaying = true;
		} catch (error) {
			errorMessage =
				error instanceof Error ? error.message : 'The metronome could not start audio.';
		} finally {
			isStarting = false;
		}
	}

	async function toggleMicrophone(): Promise<void> {
		if (microphoneMonitor === null || isStartingMicrophone) {
			return;
		}

		microphoneError = '';

		if (isListening) {
			microphoneMonitor.stop();
			isListening = false;
			inputLevel = 0;
			microphoneDiagnostics = null;
			return;
		}

		isStartingMicrophone = true;
		microphoneDiagnostics = null;
		try {
			await microphoneMonitor.start();
			isListening = true;
		} catch (error) {
			microphoneDiagnostics = null;
			microphoneError =
				error instanceof Error ? error.message : 'The microphone could not be started.';
		} finally {
			isStartingMicrophone = false;
		}
	}

	function updateSensitivity(value: number): void {
		sensitivity = Math.min(10, Math.max(1, Math.round(value)));
		microphoneMonitor?.setSensitivity(sensitivity);
	}

	function updateTimingCorrection(value: number): void {
		timingCorrectionMs = Math.min(500, Math.max(-500, Math.round(value)));
		try {
			window.localStorage.setItem(timingCorrectionStorageKey, String(timingCorrectionMs));
			settingsError = '';
		} catch (error) {
			settingsError =
				error instanceof Error
					? `Could not save microphone timing correction: ${error.message}`
					: 'Could not save microphone timing correction.';
		}

		const latestHit = timingHits.at(-1);
		if (latestHit !== undefined) {
			timingFeedback = createTimingFeedback(
				Math.round(
					applyTimingCorrection(latestHit.capturedAtMs, timingCorrectionMs) -
						latestHit.expectedAtMs
				),
				latestHit.beat
			);
		}
	}

	function setLookbackSeconds(value: 30 | 60): void {
		lookbackSeconds = value;
	}

	function scheduleBeatHighlight(beat: number, timeMs: number): void {
		scheduledBeats = [...scheduledBeats, { beat, timeMs }]
			.filter((scheduledBeat) => scheduledBeat.timeMs >= timeMs - 5000)
			.slice(-24);

		if (beatHighlightTimeout !== null) {
			window.clearTimeout(beatHighlightTimeout);
		}

		const delay = Math.max(0, timeMs - performance.now());
		beatHighlightTimeout = window.setTimeout(() => showBeat(beat), delay);
	}

	function showBeat(beat: number): void {
		activeBeat = beat;
		beatHighlightTimeout = window.setTimeout(clearBeatHighlight, 140);
	}

	function clearBeatHighlight(): void {
		if (beatHighlightTimeout !== null) {
			window.clearTimeout(beatHighlightTimeout);
			beatHighlightTimeout = null;
		}
		activeBeat = -1;
	}

	function updateInputLevel(level: number): void {
		inputLevel = Math.min(1, level * 32);
	}

	function updateMicrophoneDiagnostics(diagnostics: MicrophoneDiagnostics): void {
		microphoneDiagnostics = diagnostics;
	}

	function handleMicrophoneHit(hit: MicrophoneHit): void {
		detectedHitCount += 1;

		if (!isPlaying) {
			timingFeedback = {
				headline: 'Hit detected',
				detail: 'Start the metronome to compare your timing.',
				tone: 'neutral'
			};
			return;
		}

		const nearestBeat = findNearestBeat(scheduledBeats, hit.occurredAtMs);
		if (nearestBeat === null) {
			timingFeedback = {
				headline: 'Hit detected',
				detail: 'Waiting for the next metronome beat.',
				tone: 'neutral'
			};
			return;
		}

		const timingHit: TimingHit = {
			capturedAtMs: hit.occurredAtMs,
			expectedAtMs: nearestBeat.timeMs,
			beat: nearestBeat.beat
		};
		timingHits = [...timingHits, timingHit].slice(-600);
		const offsetMs = Math.round(
			applyTimingCorrection(timingHit.capturedAtMs, timingCorrectionMs) -
				timingHit.expectedAtMs
		);
		timingFeedback = createTimingFeedback(offsetMs, timingHit.beat);
	}

	function findNearestBeat(beats: ScheduledBeat[], timeMs: number): ScheduledBeat | null {
		if (beats.length === 0) {
			return null;
		}

		return beats.reduce((closest, candidate) =>
			Math.abs(candidate.timeMs - timeMs) < Math.abs(closest.timeMs - timeMs)
				? candidate
				: closest
		);
	}

	function formatOffset(offsetMs: number): string {
		return `${offsetMs > 0 ? '+' : ''}${offsetMs} ms`;
	}

	function getOffsetTone(offsetMs: number): string {
		if (Math.abs(offsetMs) <= 25) {
			return 'on-time';
		}

		return offsetMs < 0 ? 'early' : 'late';
	}

	function getLanePosition(offsetMs: number): number {
		const boundedOffset = Math.min(200, Math.max(-200, offsetMs));
		return ((boundedOffset + 200) / 400) * 100;
	}

	function getChartX(timeMs: number): number {
		const windowStartMs = currentTimeMs - lookbackSeconds * 1000;
		const ratio = (timeMs - windowStartMs) / (lookbackSeconds * 1000);
		return 12 + Math.min(1, Math.max(0, ratio)) * 596;
	}

	function getChartY(offsetMs: number): number {
		const boundedOffset = Math.min(200, Math.max(-200, offsetMs));
		return 84 - (boundedOffset / 200) * 58;
	}

	function getOffsetColor(offsetMs: number): string {
		if (Math.abs(offsetMs) <= 25) {
			return '#a4d2a7';
		}

		return offsetMs < 0 ? '#e6c18a' : '#efa99b';
	}

	function createTimingFeedback(offsetMs: number, beat: number): TimingFeedback {
		const magnitude = Math.abs(offsetMs);
		if (magnitude <= 25) {
			return {
				headline: 'In the pocket',
				detail: `${magnitude} ms from beat ${beat + 1}.`,
				tone: 'on-time'
			};
		}

		if (offsetMs < 0) {
			return {
				headline: `${magnitude} ms early`,
				detail: `Compared with beat ${beat + 1}.`,
				tone: 'early'
			};
		}

		return {
			headline: `${magnitude} ms late`,
			detail: `Compared with beat ${beat + 1}.`,
			tone: 'late'
		};
	}

	function restoreTimingCorrection(): void {
		try {
			const savedCorrection = window.localStorage.getItem(timingCorrectionStorageKey);
			if (savedCorrection === null) {
				return;
			}

			const parsedCorrection = Number(savedCorrection);
			if (!Number.isFinite(parsedCorrection)) {
				window.localStorage.removeItem(timingCorrectionStorageKey);
				return;
			}

			timingCorrectionMs = Math.min(500, Math.max(-500, Math.round(parsedCorrection)));
		} catch (error) {
			settingsError =
				error instanceof Error
					? `Could not load saved microphone timing correction: ${error.message}`
					: 'Could not load saved microphone timing correction.';
		}
	}

</script>

<svelte:head>
	<title>River Crossing — Drumming Practice</title>
	<meta
		name="description"
		content="A focused set of tools for building steadier drumming practice."
	/>
</svelte:head>

<main class="page-shell">
	<header class="topbar">
		<a class="brand" href="/" aria-label="River Crossing home">
			<span class="brand-mark" aria-hidden="true">
				<svg viewBox="0 0 32 32" fill="none">
					<path d="M4 10h24M4 16h24M4 22h24" stroke="currentColor" stroke-width="2" />
					<path d="M11 5v22M21 5v22" stroke="currentColor" stroke-width="2" />
					<circle cx="16" cy="16" r="3" fill="currentColor" />
				</svg>
			</span>
			<span>RIVER CROSSING</span>
		</a>
		<span class="topbar-note">DRUMMING PRACTICE</span>
	</header>

	<section class="intro" aria-labelledby="page-title">
		<p class="eyebrow"><span class="eyebrow-line"></span> A PRACTICE SPACE FOR TIME</p>
		<h1 id="page-title">Find your <span>steady.</span></h1>
		<p class="intro-copy">
			Start with the pulse. Set a tempo, press play, and settle into the space between beats.
		</p>
	</section>

	<section class="metronome-panel" aria-labelledby="metronome-title">
		<div class="panel-topline">
			<div>
				<p class="section-label">01 / TIME &amp; PULSE</p>
				<h2 id="metronome-title">Metronome</h2>
			</div>
			<div class={isPlaying ? 'status running' : 'status'}>
				<span class="status-dot"></span>
				{isPlaying ? 'RUNNING' : 'READY'}
			</div>
		</div>

		<div class="tempo-readout">
			<div class="tempo-number" aria-label={`${tempo} beats per minute`}>{tempo}</div>
			<div class="tempo-unit">BPM</div>
		</div>

		<div
			class="beat-indicator"
			role="img"
			aria-label={activeBeat < 0 ? 'Four beats per bar' : `Beat ${activeBeat + 1} of 4`}
		>
			{#each [0, 1, 2, 3] as beat}
				<div
					class={`beat${activeBeat === beat ? ' active' : ''}${beat === 0 ? ' downbeat' : ''}`}
				>
					<span class="beat-number">{beat + 1}</span>
					<span class="beat-marker"></span>
				</div>
			{/each}
		</div>

		<div class="tempo-controls">
			<button
				class="step-button"
				type="button"
				aria-label="Decrease tempo by one beat per minute"
				onclick={() => updateTempo(tempo - 1)}
			>
				−
			</button>
			<input
				class="tempo-slider"
				type="range"
				min={MIN_TEMPO}
				max={MAX_TEMPO}
				step="1"
				value={tempo}
				aria-label="Tempo in beats per minute"
				oninput={(event) => updateTempo(Number(event.currentTarget.value))}
			/>
			<button
				class="step-button"
				type="button"
				aria-label="Increase tempo by one beat per minute"
				onclick={() => updateTempo(tempo + 1)}
			>
				+
			</button>
		</div>
		<div class="slider-labels">
			<span>{MIN_TEMPO} BPM</span>
			<label class="tempo-entry">
				<span class="visually-hidden">Enter tempo in beats per minute</span>
				<input
					type="number"
					min={MIN_TEMPO}
					max={MAX_TEMPO}
					step="1"
					value={tempoInput}
					oninput={(event) => (tempoInput = event.currentTarget.value)}
					onchange={commitTempoInput}
					onkeydown={(event) => {
						if (event.key === 'Enter') commitTempoInput();
					}}
				/>
				<span>BPM</span>
			</label>
			<span>{MAX_TEMPO} BPM</span>
		</div>

		<button
			class={isPlaying ? 'play-button playing' : 'play-button'}
			type="button"
			aria-pressed={isPlaying}
			disabled={isStarting}
			onclick={toggleMetronome}
		>
			<span class="play-icon" aria-hidden="true">{isPlaying ? '■' : '▶'}</span>
			<span>{isStarting ? 'Starting…' : isPlaying ? 'Stop metronome' : 'Start metronome'}</span>
		</button>

		{#if errorMessage}
			<p class="error-message" role="alert">{errorMessage}</p>
		{/if}

		<p class="panel-footnote">
			<span aria-hidden="true">⌁</span>
			Headphones recommended for accurate microphone feedback.
		</p>
	</section>

	<section class="live-panel" aria-labelledby="live-title">
		<div class="panel-topline">
			<div>
				<p class="section-label">02 / LISTEN &amp; RESPOND</p>
				<h2 id="live-title">Live timing</h2>
			</div>
			<div class={isListening ? 'status running' : 'status'}>
				<span class="status-dot"></span>
				{isListening ? 'MIC ON' : 'MIC OFF'}
			</div>
		</div>

		<div class="live-content">
			<div class="mic-controls">
				<button
					class={isListening ? 'mic-button listening' : 'mic-button'}
					type="button"
					aria-pressed={isListening}
					disabled={isStartingMicrophone}
					onclick={toggleMicrophone}
				>
					<span class="mic-icon" aria-hidden="true">{isListening ? '■' : '●'}</span>
					{isStartingMicrophone
						? 'Requesting microphone…'
						: isListening
							? 'Stop listening'
							: 'Enable microphone'}
				</button>

				<div class="input-level">
					<div class="input-level-label">
						<span>INPUT LEVEL</span>
						<span>{Math.round(inputLevel * 100)}%</span>
					</div>
					<div
						class="level-track"
						role="meter"
						aria-label="Microphone input level"
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={Math.round(inputLevel * 100)}
					>
						<span style={`width: ${inputLevel * 100}%`}></span>
					</div>
				</div>

				<label class="sensitivity-control">
					<span>
						<span>INPUT SENSITIVITY</span>
						<strong>{sensitivity}</strong>
					</span>
					<input
						type="range"
						min="1"
						max="10"
						step="1"
						value={sensitivity}
						aria-label="Input sensitivity"
						oninput={(event) => updateSensitivity(Number(event.currentTarget.value))}
					/>
					<span class="sensitivity-hints"><span>LESS</span><span>MORE</span></span>
				</label>

				<label class="correction-control">
					<span>
						<span>MIC TIMING CORRECTION</span>
						<strong>{timingCorrectionMs > 0 ? '+' : ''}{timingCorrectionMs} ms</strong>
					</span>
					<input
						type="range"
						min="-500"
						max="500"
						step="5"
						value={timingCorrectionMs}
						aria-label="Microphone timing correction in milliseconds"
						oninput={(event) => updateTimingCorrection(Number(event.currentTarget.value))}
					/>
					<span class="correction-hint">
						Positive moves hits earlier; negative moves them later.
					</span>
				</label>
				{#if settingsError}
					<p class="error-message mic-error" role="alert">{settingsError}</p>
				{/if}

				{#if microphoneError}
					<p class="error-message mic-error" role="alert">{microphoneError}</p>
				{/if}

				{#if isListening}
					<details class="mic-diagnostics">
						<summary>Microphone diagnostics</summary>
						{#if microphoneDiagnostics}
							<div class="diagnostics-grid">
								<div>
									<span>Audio context</span>
									<strong>{microphoneDiagnostics.audioContextState}</strong>
								</div>
								<div>
									<span>Input track</span>
									<strong>
										{microphoneDiagnostics.trackState}
										{microphoneDiagnostics.trackMuted === null
											? ''
											: microphoneDiagnostics.trackMuted
												? ' · muted'
												: ' · unmuted'}
									</strong>
								</div>
								<div>
									<span>RMS / peak</span>
									<strong>
										{microphoneDiagnostics.rms.toFixed(5)} /
										{microphoneDiagnostics.peak.toFixed(5)}
									</strong>
								</div>
								<div>
									<span>Peak onset threshold</span>
									<strong>{microphoneDiagnostics.onsetThreshold.toFixed(5)}</strong>
								</div>
								<div>
									<span>Last detected hit</span>
									<strong>
										{microphoneDiagnostics.millisecondsSinceLastOnset === null
											? 'none'
											: `${Math.round(
													microphoneDiagnostics.millisecondsSinceLastOnset
												)} ms ago`}
									</strong>
								</div>
							</div>
							<p class="diagnostics-hint">
								Tap your instrument and check whether RMS and peak rise.
							</p>
						{:else}
							<p class="diagnostics-hint">Waiting for microphone samples…</p>
						{/if}
					</details>
				{/if}
			</div>

			<div class="timing-result">
				<div class="result-topline">
					<span class="section-label">MOST RECENT HIT</span>
					<span class="hit-count">{detectedHitCount} {detectedHitCount === 1 ? 'HIT' : 'HITS'}</span>
				</div>
				{#if timingFeedback}
					<strong class={`feedback-${timingFeedback.tone}`}>{timingFeedback.headline}</strong>
					<p>{timingFeedback.detail}</p>
				{:else}
					<strong class="feedback-empty">{isListening ? 'Ready when you are' : 'Mic is off'}</strong>
					<p>
						{isListening
							? 'Start the metronome, then play a few beats.'
							: 'Enable the microphone to check your timing.'}
					</p>
				{/if}
			</div>
		</div>

		<div class="feedback-history">
			<section class="history-section" aria-labelledby="short-history-title">
				<div class="history-heading">
					<div>
						<p class="section-label">SHORT TERM</p>
						<h3 id="short-history-title">Last 8 hits</h3>
					</div>
					<span class="history-hint">ABOUT TWO MEASURES</span>
				</div>

				<div class="lane-axis" aria-hidden="true">
					<span>EARLY · −200</span>
					<span>ON BEAT</span>
					<span>LATE · +200</span>
				</div>
				{#if recentHits.length > 0}
					<div class="recent-lane" role="img" aria-label="Timing offsets for the last eight hits">
						{#each recentHits as hit, index (hit.atMs)}
							<div class="lane-row">
								<span class="lane-index">{index + 1}</span>
								<div class="lane-track">
									<span
										class={`lane-dot ${getOffsetTone(hit.offsetMs)}`}
										style={`left: ${getLanePosition(hit.offsetMs)}%`}
										title={`Hit ${index + 1}: ${formatOffset(hit.offsetMs)}`}
									></span>
								</div>
								<span class="lane-value">{formatOffset(hit.offsetMs)}</span>
							</div>
						{/each}
					</div>
				{:else}
					<p class="empty-history">Matched hits will appear here as you play.</p>
				{/if}

			</section>

			<section class="history-section" aria-labelledby="long-history-title">
				<div class="history-heading">
					<div>
						<p class="section-label">LONG TERM</p>
						<h3 id="long-history-title">Timing trend</h3>
					</div>
					<div class="lookback-switch" aria-label="Long-term lookback period">
						<button
							class={lookbackSeconds === 30 ? 'window-button selected' : 'window-button'}
							type="button"
							aria-pressed={lookbackSeconds === 30}
							onclick={() => setLookbackSeconds(30)}
						>
							30s
						</button>
						<button
							class={lookbackSeconds === 60 ? 'window-button selected' : 'window-button'}
							type="button"
							aria-pressed={lookbackSeconds === 60}
							onclick={() => setLookbackSeconds(60)}
						>
							60s
						</button>
					</div>
				</div>

				{#if windowSummary}
					<div class="summary-metrics">
						<div>
							<span>AVERAGE OFFSET</span>
							<strong>{formatOffset(windowSummary.averageOffsetMs)}</strong>
						</div>
						<div>
							<span>TYPICAL SPREAD</span>
							<strong>±{windowSummary.typicalSpreadMs} ms</strong>
						</div>
						<div>
							<span>HITS</span>
							<strong>{windowSummary.hitCount}</strong>
						</div>
					</div>
				{/if}

				<div class="beat-averages">
					<div class="beat-averages-heading">
						<span>AVERAGE OFFSET BY BEAT</span>
						<span>EARLY ← 0 → LATE</span>
					</div>
					<div class="beat-average-grid" role="grid" aria-label="Average offset for each beat">
						{#each beatAverages as average (average.beatNumber)}
							<div
								class="beat-average-cell"
								role="gridcell"
								aria-label={`Beat ${average.beatNumber}, ${average.averageOffsetMs === null ? 'no hits' : `average ${formatOffset(average.averageOffsetMs)}`}`}
							>
								<span class="beat-average-number">BEAT {average.beatNumber}</span>
								{#if average.averageOffsetMs !== null}
									<span class="average-track">
										<span class="average-zero"></span>
										<span
											class={`average-dot ${getOffsetTone(average.averageOffsetMs)}`}
											style={`left: ${getLanePosition(average.averageOffsetMs)}%`}
										></span>
									</span>
									<strong>{formatOffset(average.averageOffsetMs)}</strong>
									<span class="average-count">
										{average.hitCount} {average.hitCount === 1 ? 'hit' : 'hits'}
									</span>
								{:else}
									<span class="average-empty">—</span>
									<strong>No hits</strong>
									<span class="average-count">in this window</span>
								{/if}
							</div>
						{/each}
					</div>
				</div>

				<svg
					class="timing-chart"
					viewBox="0 0 620 180"
					role="img"
					aria-label={`Hit timing over the last ${lookbackSeconds} seconds; positive values are late, negative values are early`}
				>
					<line class="chart-grid" x1="12" y1="26" x2="608" y2="26" />
					<line class="chart-zero" x1="12" y1="84" x2="608" y2="84" />
					<line class="chart-grid" x1="12" y1="142" x2="608" y2="142" />
					<text class="chart-label" x="12" y="18">LATE +200 ms</text>
					<text class="chart-label" x="12" y="79">ON BEAT</text>
					<text class="chart-label" x="12" y="158">EARLY −200 ms</text>
					<text class="chart-label chart-time-label" x="12" y="176">
						{lookbackSeconds}s ago
					</text>
					<text class="chart-label chart-time-label" x="608" y="176" text-anchor="end">
						NOW
					</text>
					{#each windowHits as hit (hit.atMs)}
						<circle
							cx={getChartX(hit.atMs)}
							cy={getChartY(hit.offsetMs)}
							r="4"
							fill={getOffsetColor(hit.offsetMs)}
						>
							<title>{formatOffset(hit.offsetMs)}</title>
						</circle>
					{/each}
				</svg>

				{#if !windowSummary}
					<p class="empty-history">Matched hits from the last {lookbackSeconds} seconds will appear here.</p>
				{/if}
			</section>
		</div>

		<p class="panel-footnote">
			<span aria-hidden="true">⌁</span>
			Use headphones to keep the metronome out of the microphone.
		</p>
	</section>

	<footer class="page-footer">
		<span>ONE BEAT AT A TIME</span>
		<span class="footer-divider" aria-hidden="true"></span>
		<span>YOUR PRACTICE, YOUR PACE</span>
	</footer>
</main>

<style>
	:global(*) {
		box-sizing: border-box;
	}

	:global(body) {
		margin: 0;
		min-width: 320px;
		background:
			radial-gradient(ellipse at 50% 4%, rgb(33 71 65 / 34%), transparent 48%), #101718;
		color: #f0f3ed;
		font-family:
			'Arial Narrow', 'Aptos Narrow', 'Segoe UI', sans-serif;
		-webkit-font-smoothing: antialiased;
	}

	:global(button),
	:global(input) {
		font: inherit;
	}

	.page-shell {
		display: flex;
		min-height: 100vh;
		flex-direction: column;
		width: min(100% - 64px, 1120px);
		margin: 0 auto;
	}

	.topbar {
		display: flex;
		height: 92px;
		align-items: center;
		justify-content: space-between;
		border-bottom: 1px solid rgb(233 241 229 / 10%);
	}

	.brand {
		display: inline-flex;
		align-items: center;
		gap: 12px;
		color: #f0f3ed;
		font-size: 13px;
		font-weight: 700;
		letter-spacing: 0.13em;
		text-decoration: none;
	}

	.brand-mark {
		display: grid;
		width: 34px;
		height: 34px;
		place-items: center;
		color: #9dc9a6;
	}

	.brand-mark svg {
		width: 100%;
	}

	.topbar-note,
	.eyebrow,
	.section-label,
	.status,
	.page-footer {
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.16em;
	}

	.topbar-note {
		color: #91a09c;
	}

	.intro {
		margin: 70px auto 38px;
		text-align: center;
	}

	.eyebrow {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
		margin: 0 0 20px;
		color: #98cba1;
	}

	.eyebrow-line {
		width: 22px;
		height: 1px;
		background: currentColor;
	}

	h1 {
		margin: 0;
		font-size: clamp(42px, 7vw, 72px);
		font-weight: 500;
		letter-spacing: -0.055em;
		line-height: 1.05;
	}

	h1 span {
		color: #a4d2a7;
		font-family: Georgia, serif;
		font-style: italic;
		font-weight: 400;
	}

	.intro-copy {
		max-width: 440px;
		margin: 17px auto 0;
		color: #9baaa5;
		font-size: 15px;
		line-height: 1.65;
	}

	.metronome-panel {
		width: min(100%, 600px);
		margin: 0 auto;
		padding: 30px 42px 25px;
		border: 1px solid rgb(226 241 226 / 11%);
		border-radius: 8px;
		background: linear-gradient(145deg, rgb(29 44 43 / 95%), rgb(22 32 33 / 97%));
		box-shadow: 0 24px 80px rgb(0 0 0 / 22%);
	}

	.panel-topline {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
	}

	.section-label {
		margin: 0 0 9px;
		color: #91c69d;
	}

	h2 {
		margin: 0;
		font-size: 22px;
		font-weight: 500;
		letter-spacing: -0.025em;
	}

	.status {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		margin-top: 4px;
		color: #929e99;
		font-size: 9px;
	}

	.status-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #75817c;
	}

	.status.running {
		color: #a4d2a7;
	}

	.status.running .status-dot {
		background: #a4d2a7;
		box-shadow: 0 0 12px rgb(164 210 167 / 60%);
	}

	.tempo-readout {
		display: flex;
		align-items: baseline;
		justify-content: center;
		gap: 12px;
		margin: 27px 0 15px;
	}

	.tempo-number {
		font-size: clamp(78px, 14vw, 112px);
		font-variant-numeric: tabular-nums;
		font-weight: 300;
		letter-spacing: -0.08em;
		line-height: 0.95;
	}

	.tempo-unit {
		color: #91c69d;
		font-size: 12px;
		font-weight: 700;
		letter-spacing: 0.18em;
	}

	.beat-indicator {
		display: flex;
		justify-content: center;
		gap: clamp(20px, 6vw, 40px);
		margin: 0 auto 30px;
	}

	.beat {
		display: flex;
		width: 38px;
		flex-direction: column;
		align-items: center;
		gap: 9px;
		color: #677671;
		transition: color 100ms ease;
	}

	.beat-number {
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}

	.beat-marker {
		width: 9px;
		height: 9px;
		border: 1px solid #53615b;
		border-radius: 50%;
		background: #263431;
		transition:
			transform 100ms ease,
			background-color 100ms ease,
			box-shadow 100ms ease;
	}

	.beat.downbeat .beat-marker {
		border-color: #9fcba4;
	}

	.beat.active {
		color: #c5e1c4;
	}

	.beat.active .beat-marker {
		transform: scale(1.35);
		background: #a4d2a7;
		box-shadow: 0 0 17px rgb(164 210 167 / 62%);
	}

	.tempo-controls {
		display: flex;
		align-items: center;
		gap: 16px;
	}

	.step-button {
		display: grid;
		width: 34px;
		height: 34px;
		flex: 0 0 auto;
		place-items: center;
		border: 1px solid rgb(226 241 226 / 16%);
		border-radius: 50%;
		background: transparent;
		color: #d7e2d9;
		cursor: pointer;
		font-size: 20px;
		transition:
			border-color 140ms ease,
			background-color 140ms ease;
	}

	.step-button:hover {
		border-color: #a4d2a7;
		background: rgb(164 210 167 / 8%);
	}

	.tempo-slider {
		width: 100%;
		height: 4px;
		border-radius: 4px;
		background: #46534e;
		accent-color: #a4d2a7;
		cursor: pointer;
	}

	.tempo-slider:focus-visible,
	.step-button:focus-visible,
	.play-button:focus-visible,
	.tempo-entry input:focus-visible {
		outline: 2px solid #c1e4bb;
		outline-offset: 4px;
	}

	.slider-labels {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin: 10px 0 24px;
		color: #81908a;
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}

	.tempo-entry {
		display: flex;
		align-items: center;
		gap: 5px;
		color: #9eada5;
	}

	.tempo-entry input {
		width: 47px;
		padding: 4px 3px;
		border: 1px solid rgb(226 241 226 / 16%);
		border-radius: 4px;
		background: #182321;
		color: #e6eee5;
		font-size: 11px;
		text-align: center;
	}

	.tempo-entry input::-webkit-inner-spin-button,
	.tempo-entry input::-webkit-outer-spin-button {
		margin: 0;
		-webkit-appearance: none;
	}

	.tempo-entry input {
		appearance: textfield;
		-moz-appearance: textfield;
	}

	.play-button {
		display: flex;
		width: 100%;
		min-height: 54px;
		align-items: center;
		justify-content: center;
		gap: 11px;
		border: 0;
		border-radius: 4px;
		background: #a5cfa5;
		color: #14201b;
		cursor: pointer;
		font-size: 14px;
		font-weight: 700;
		transition:
			background-color 140ms ease,
			transform 140ms ease;
	}

	.play-button:hover:not(:disabled) {
		transform: translateY(-1px);
		background: #b8dfb5;
	}

	.play-button.playing {
		background: #d2d7cb;
	}

	.play-button:disabled {
		cursor: wait;
		opacity: 0.75;
	}

	.play-icon {
		font-size: 12px;
	}

	.live-panel {
		width: min(100%, 600px);
		margin: 16px auto 0;
		padding: 27px 32px 22px;
		border: 1px solid rgb(226 241 226 / 11%);
		border-radius: 8px;
		background: linear-gradient(145deg, rgb(26 39 39 / 94%), rgb(21 30 31 / 97%));
	}

	.live-content {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 0.9fr);
		gap: 28px;
		margin-top: 24px;
	}

	.mic-controls {
		display: flex;
		flex-direction: column;
		gap: 19px;
	}

	.mic-button {
		display: flex;
		min-height: 46px;
		align-items: center;
		justify-content: center;
		gap: 9px;
		border: 1px solid rgb(226 241 226 / 18%);
		border-radius: 4px;
		background: rgb(255 255 255 / 2%);
		color: #d6e0d9;
		cursor: pointer;
		font-size: 12px;
		font-weight: 600;
		transition:
			border-color 140ms ease,
			background-color 140ms ease;
	}

	.mic-button:hover:not(:disabled) {
		border-color: #a4d2a7;
		background: rgb(164 210 167 / 7%);
	}

	.mic-button.listening {
		border-color: rgb(164 210 167 / 55%);
		color: #b7deb8;
	}

	.mic-button:focus-visible {
		outline: 2px solid #c1e4bb;
		outline-offset: 4px;
	}

	.mic-button:disabled {
		cursor: wait;
		opacity: 0.7;
	}

	.mic-icon {
		color: #a4d2a7;
		font-size: 10px;
	}

	.input-level {
		display: grid;
		gap: 8px;
	}

	.input-level-label,
	.sensitivity-control > span:first-child,
	.correction-control > span:first-child,
	.sensitivity-hints {
		display: flex;
		align-items: center;
		justify-content: space-between;
		color: #8d9b95;
		font-size: 9px;
		font-weight: 700;
		letter-spacing: 0.1em;
	}

	.level-track {
		height: 7px;
		overflow: hidden;
		border-radius: 5px;
		background: #3b4944;
	}

	.level-track span {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: #a4d2a7;
		transition: width 80ms linear;
	}

	.sensitivity-control {
		display: grid;
		gap: 8px;
	}

	.correction-control {
		display: grid;
		gap: 8px;
	}

	.sensitivity-control strong {
		color: #c3d6c6;
		font-variant-numeric: tabular-nums;
	}

	.correction-control strong {
		color: #c3d6c6;
		font-variant-numeric: tabular-nums;
	}

	.sensitivity-control input,
	.correction-control input {
		width: 100%;
		margin: 0;
		accent-color: #a4d2a7;
		cursor: pointer;
	}

	.sensitivity-hints {
		font-size: 8px;
		font-weight: 500;
	}

	.correction-hint {
		color: #73827b;
		font-size: 9px;
		line-height: 1.4;
	}

	.timing-result {
		display: flex;
		min-height: 177px;
		flex-direction: column;
		justify-content: center;
		padding-left: 24px;
		border-left: 1px solid rgb(226 241 226 / 12%);
	}

	.result-topline {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 14px;
	}

	.result-topline .section-label {
		margin: 0;
		font-size: 8px;
	}

	.hit-count {
		color: #73827b;
		font-size: 8px;
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.1em;
	}

	.timing-result strong {
		font-size: clamp(20px, 3vw, 26px);
		font-weight: 500;
		letter-spacing: -0.035em;
	}

	.timing-result p {
		margin: 8px 0 0;
		color: #91a09a;
		font-size: 11px;
		line-height: 1.55;
	}

	.feedback-on-time {
		color: #b9e3b2;
	}

	.feedback-early {
		color: #e6c18a;
	}

	.feedback-late {
		color: #efa99b;
	}

	.feedback-neutral,
	.feedback-empty {
		color: #d0ddd1;
	}

	.mic-error {
		margin: -7px 0 0;
		text-align: left;
	}

	.mic-diagnostics {
		display: grid;
		gap: 9px;
		margin-top: 2px;
		padding-top: 10px;
		border-top: 1px solid rgb(226 241 226 / 12%);
		color: #89978f;
		font-size: 9px;
	}

	.mic-diagnostics summary {
		width: fit-content;
		color: #a4d2a7;
		cursor: pointer;
		font-size: 9px;
		font-weight: 700;
		letter-spacing: 0.06em;
	}

	.diagnostics-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 9px 12px;
	}

	.diagnostics-grid > div {
		display: grid;
		min-width: 0;
		gap: 3px;
	}

	.diagnostics-grid span {
		color: #73827b;
		font-size: 8px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.diagnostics-grid strong {
		overflow-wrap: anywhere;
		color: #c3d6c6;
		font-size: 9px;
		font-variant-numeric: tabular-nums;
		font-weight: 500;
	}

	.diagnostics-hint {
		margin: 0;
		color: #73827b;
		font-size: 9px;
		line-height: 1.4;
	}

	.feedback-history {
		display: grid;
		gap: 27px;
		margin-top: 25px;
		padding-top: 23px;
		border-top: 1px solid rgb(226 241 226 / 12%);
	}

	.history-section {
		min-width: 0;
	}

	.history-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin-bottom: 15px;
	}

	.history-heading .section-label {
		margin-bottom: 6px;
		font-size: 8px;
	}

	.history-heading h3 {
		margin: 0;
		color: #dce6dd;
		font-size: 15px;
		font-weight: 500;
	}

	.history-hint {
		color: #73827b;
		font-size: 8px;
		letter-spacing: 0.1em;
	}

	.lane-axis {
		display: grid;
		grid-template-columns: 1fr 1fr 1fr;
		margin: 0 64px 8px 26px;
		color: #75837d;
		font-size: 8px;
		letter-spacing: 0.04em;
	}

	.lane-axis span:nth-child(2) {
		color: #9dc9a6;
		text-align: center;
	}

	.lane-axis span:last-child {
		text-align: right;
	}

	.recent-lane {
		display: grid;
		gap: 2px;
	}

	.lane-row {
		display: grid;
		min-height: 19px;
		grid-template-columns: 18px minmax(0, 1fr) 58px;
		align-items: center;
		gap: 8px;
	}

	.lane-index {
		color: #718079;
		font-size: 9px;
		font-variant-numeric: tabular-nums;
		text-align: right;
	}

	.lane-track {
		position: relative;
		height: 16px;
		border-bottom: 1px solid rgb(226 241 226 / 8%);
	}

	.lane-track::after {
		position: absolute;
		top: 2px;
		bottom: 2px;
		left: 50%;
		width: 1px;
		background: rgb(164 210 167 / 48%);
		content: '';
	}

	.lane-dot {
		position: absolute;
		z-index: 1;
		top: 50%;
		width: 8px;
		height: 8px;
		transform: translate(-50%, -50%);
		border: 1px solid #14201b;
		border-radius: 50%;
	}

	.lane-dot.on-time {
		background: #a4d2a7;
		box-shadow: 0 0 7px rgb(164 210 167 / 50%);
	}

	.lane-dot.early {
		background: #e6c18a;
	}

	.lane-dot.late {
		background: #efa99b;
	}

	.lane-value {
		color: #aebcb3;
		font-size: 9px;
		font-variant-numeric: tabular-nums;
		text-align: right;
	}

	.beat-averages {
		margin: 16px 0 10px;
		padding: 14px 0 12px;
		border-top: 1px solid rgb(226 241 226 / 10%);
		border-bottom: 1px solid rgb(226 241 226 / 10%);
	}

	.beat-averages-heading {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 11px;
		color: #84938c;
		font-size: 8px;
		font-weight: 700;
		letter-spacing: 0.08em;
	}

	.beat-average-grid {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 6px;
	}

	.beat-average-cell {
		display: grid;
		min-width: 0;
		justify-items: center;
		gap: 5px;
		padding: 7px 4px 6px;
		border-radius: 3px;
		background: rgb(255 255 255 / 2%);
	}

	.beat-average-number {
		color: #89978f;
		font-size: 8px;
		font-weight: 700;
		letter-spacing: 0.05em;
	}

	.average-track {
		position: relative;
		width: 100%;
		height: 10px;
		border-bottom: 1px solid rgb(226 241 226 / 23%);
	}

	.average-zero {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		width: 1px;
		background: rgb(164 210 167 / 65%);
	}

	.average-dot {
		position: absolute;
		top: 50%;
		width: 7px;
		height: 7px;
		transform: translate(-50%, -50%);
		border-radius: 50%;
	}

	.average-dot.on-time {
		background: #a4d2a7;
	}

	.average-dot.early {
		background: #e6c18a;
	}

	.average-dot.late {
		background: #efa99b;
	}

	.beat-average-cell strong {
		overflow: hidden;
		max-width: 100%;
		color: #d3ded4;
		font-size: 9px;
		font-variant-numeric: tabular-nums;
		text-align: center;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.average-count,
	.average-empty {
		color: #73827b;
		font-size: 8px;
		text-align: center;
	}

	.empty-history {
		margin: 8px 0 0;
		color: #819089;
		font-size: 11px;
		line-height: 1.5;
	}

	.lookback-switch {
		display: inline-flex;
		padding: 2px;
		border: 1px solid rgb(226 241 226 / 12%);
		border-radius: 4px;
	}

	.window-button {
		min-width: 37px;
		padding: 5px 8px;
		border: 0;
		border-radius: 3px;
		background: transparent;
		color: #83918b;
		cursor: pointer;
		font-size: 9px;
		font-variant-numeric: tabular-nums;
	}

	.window-button.selected {
		background: #30413a;
		color: #c4e0c3;
	}

	.window-button:focus-visible {
		outline: 2px solid #c1e4bb;
		outline-offset: 2px;
	}

	.summary-metrics {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
		margin: 16px 0 7px;
	}

	.summary-metrics > div {
		display: grid;
		gap: 5px;
	}

	.summary-metrics span {
		color: #7e8d86;
		font-size: 7px;
		font-weight: 700;
		letter-spacing: 0.08em;
	}

	.summary-metrics strong {
		color: #d5e0d6;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		font-weight: 500;
	}

	.timing-chart {
		display: block;
		width: 100%;
		height: auto;
		overflow: visible;
	}

	.chart-grid {
		stroke: rgb(226 241 226 / 10%);
		stroke-width: 1;
	}

	.chart-zero {
		stroke: rgb(164 210 167 / 58%);
		stroke-dasharray: 3 4;
		stroke-width: 1;
	}

	.chart-label {
		fill: #829089;
		font-family: Arial, sans-serif;
		font-size: 9px;
		letter-spacing: 0.04em;
	}

	.chart-time-label {
		fill: #687770;
		font-size: 8px;
	}

	.timing-chart circle {
		stroke: #172220;
		stroke-width: 1.5;
	}

	.panel-footnote {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		margin: 19px 0 0;
		color: #87958f;
		font-size: 11px;
	}

	.panel-footnote span {
		color: #a4d2a7;
		font-size: 15px;
	}

	.error-message {
		margin: 14px 0 0;
		color: #ffb4a8;
		font-size: 13px;
		text-align: center;
	}

	.page-footer {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 14px;
		margin-top: auto;
		padding: 38px 0 28px;
		color: #677570;
		font-size: 9px;
	}

	.footer-divider {
		width: 3px;
		height: 3px;
		border-radius: 50%;
		background: #8ab995;
	}

	.visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		clip-path: inset(50%);
	}

	@media (max-width: 600px) {
		.page-shell {
			width: min(100% - 36px, 460px);
		}

		.topbar {
			height: 74px;
		}

		.topbar-note {
			font-size: 8px;
		}

		.intro {
			margin: 54px auto 30px;
		}

		.intro-copy {
			max-width: 330px;
			font-size: 14px;
		}

		.metronome-panel {
			padding: 26px 22px 23px;
		}

		.live-panel {
			padding: 24px 22px 21px;
		}

		.live-content {
			grid-template-columns: 1fr;
			gap: 22px;
		}

		.feedback-history {
			gap: 23px;
			margin-top: 22px;
			padding-top: 20px;
		}

		.lane-axis {
			margin-right: 60px;
			font-size: 7px;
		}

		.beat-average-grid {
			gap: 3px;
		}

		.beat-average-cell {
			padding-right: 2px;
			padding-left: 2px;
		}

		.beat-average-cell strong {
			font-size: 8px;
		}

		.timing-result {
			min-height: 115px;
			padding: 19px 0 0;
			border-top: 1px solid rgb(226 241 226 / 12%);
			border-left: 0;
		}

		.tempo-controls {
			gap: 11px;
		}

		.page-footer {
			font-size: 8px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		* {
			scroll-behavior: auto !important;
			transition-duration: 0.01ms !important;
		}
	}
</style>
