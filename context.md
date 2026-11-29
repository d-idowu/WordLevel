# WordLevel — project context

## What this is
Self-hosted transcript-based video editor. Import video → Deepgram transcribes →
edit by text / timeline → preview live → render MP4 or export a sequence to an NLE.

## Running
- `uvicorn main:app --reload --port 8000` from `server/`, then open http://localhost:8000.
  The server serves `client/` itself; there is no separate frontend server or build step.
- Needs `ffmpeg`/`ffprobe` on PATH and `DEEPGRAM_API_KEY` in the environment.

## API
- `POST /upload`                 save video, start transcription, return `job_id`
- `GET  /status/{id}`            uploaded / transcribing / ready / rendering / rendered / error
- `GET  /sessions`               all projects (including ones still processing or failed)
- `PATCH /sessions/{id}`         rename · `DELETE /sessions/{id}` delete project + files
- `GET  /project/{id}`           `{ words, meta, state, media_path, display_name }` for the editor
- `PUT  /project/{id}/state`     save the edit document (autosaved, debounced)
- `GET  /video/{id}`             original media for the `<video>` element
- `GET  /peaks/{id}`             waveform peaks, 50/s, cached as `uploads/{id}_peaks.json`
- `GET  /thumbs/{id}`            filmstrip sprite (N frames of 106×60), cached as `uploads/{id}_thumbs.jpg`
- `GET  /ai/status`               is a local model (Ollama) reachable and downloaded?
- `POST /project/{id}/ai-fillers` `{ model, candidates, checked, fillers }` (word indices)
- `POST /render`                 `{ job_id, operations, audio, output_filename }`
- `GET  /download/{id}`          rendered MP4

SQLite `jobs` columns: job_id, status, filename, display_name, video_path, words_json,
edl_json (legacy), state_json (edit document), meta_json (ffprobe result), error, timestamps.

## The edit model (client/js/derive.js)
The saved edit document stores intent, not cuts:

```js
{
  wordState:   { [wordIndex]: 'cut' | 'keep' | 'bleep' | 'mute' },  // explicit overrides
  rangeCuts:   [{ id, start, end }],                                // timeline range cuts
  keepSilence: { [gapKey]: true },      // pauses exempted from pacing (key = word before the pause, -1 = head)
  takes:       { [groupKey]: keptTakeIndex },
  pacing:      { on, min, keep },       // tighten pauses longer than `min` down to `keep`
  fillers:     { on, list },
  ai:          { model, checked: [i], fillers: [i] } | null,   // local-model verdicts
  audio:       { denoise, compress, loudnorm, lufs },
}
```

`derive(words, edit, duration, groups)` turns that into per-word status, coloured cut
`pieces` (for the timeline), merged `cuts`, `keeps` (with edited-time offsets), bleep/mute
ranges and stats. Order of precedence for a word: range cut > explicit override >
rejected retake > filler rule > keep.

Pacing works on the stretch between two kept words: the cut words inside it are removed,
and if the silence left over is ≥ `pacing.min` the whole stretch is cut down to `pacing.keep`.

Everything downstream reads `derived()` from `store.js` (memoised): the transcript, the
timeline, the player, the stats, the render payload and the NLE exports.

## Contextual fillers (server/fillers_ai.py)
Only *ambiguous* words ("like", "so", "right", "you know"…) are sent to the model, each
with ±9 words of context and the target in [[brackets]], 20 per request, answered as
schema-constrained JSON. `edit.ai.checked` lists the words the model ruled on; for those,
its verdict replaces the word list in `derive()`. Words it did not answer for fall back to
the list. Unambiguous hesitations (um, uh) never go to the model.

## Retakes (client/js/retakes.js)
Splits the transcript into phrases (pause ≥ 0.45 s, sentence punctuation, or a mid-phrase
restart), then links a phrase to one of the next two when they open with the same words or
share most of their words. Chains of links become take groups. Detection only — cutting
happens when the user picks a take (`chooseTake`) or uses "Keep last takes".

## Playback (client/js/player.js)
One `<video>` plays the source. A requestAnimationFrame loop runs while playing:
in Program mode it seeks past each cut as the playhead reaches it, mutes the element inside
mute/bleep ranges and gates a 1 kHz Web Audio tone for bleeps. `onTime(fn)` is how the
timecode, playhead and transcript highlight follow along without re-rendering.
Reverse shuttle (J) is stepped seeking, so it is silent.

## Rendering (server/render.py)
The client sends merged cuts as `free_cut` operations plus `bleep` and `mute` ranges.
render.py trims and concats the kept segments, remaps bleeps/mutes onto the new timeline,
then runs afftdn → acompressor → loudnorm, and encodes H.264 / AAC.

## UI conventions
- Styling lives in `client/css/app.css`; colours are CSS variables at the top. Cut causes
  have fixed colours shared by the transcript, timeline and inspector
  (pause blue, filler amber, retake violet, manual red, bleep teal, mute grey).
- Components are htm tagged templates (`html\`...\``), no JSX.
- State changes go through `commit()` in store.js so they are undoable and autosaved.

## Backlog
1. Tune the filler prompt and default model against real recordings (only the plumbing
   has been tested so far, not a real model's judgement).
2. Speaker labels (Deepgram diarization) in the transcript.
3. Captions: burn-in and .srt export from the edited timing.
4. Render progress from ffmpeg instead of an indeterminate bar.
5. Ripple view: collapse cuts on the timeline to see the edited sequence.
6. Batch processing.
