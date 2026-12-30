# River Crossing

A browser-based drumming practice app built with SvelteKit and TypeScript.

## Development

```sh
npm install
npm run dev
```

The metronome starts audio only after you press **Start metronome**, as required by browser audio policies. **Live timing** requests microphone access only when you enable it; the current version analyzes input in memory and does not record or store audio. While listening, expand **Microphone diagnostics** to inspect the audio context, input track, and live RMS/peak levels. Headphones help prevent the metronome from leaking into the microphone. If the microphone and output devices have a consistent timing offset, use the correction slider; positive values move detected hits earlier. The correction is saved in this browser. Feedback includes a last-eight-hit lane, a selectable 30- or 60-second trend, and long-term average offset by beat.

## Checks

```sh
npm run check
npm test
npm run build
```
