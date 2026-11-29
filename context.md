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
- `POST /project/{id}/ai-fillers` `{ model, scanned, candidates, items: [{ indices, confidence }] }`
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
  ai:          { model, level, items: [{ indices, confidence }] } | null,   // local-model ratings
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

## Contextual fillers (server/fillers_ai.py, filler_rules.py, filler_examples.py)
1. **Scan** — the transcript goes to a local Ollama model as plain text, 160 words per
   request, and the model quotes the filler words and phrases it hears. Each quoted phrase
   is located in the transcript by exact match, and a built-in list (`KNOWN`) is always added.
2. **Rules** (`filler_rules.py`) — for each candidate, look at the neighbouring words and
   the punctuation. "right now", "some kind of", "feels like", "do you know" → needed (5).
   "So, …" opening a sentence, anything set off by commas, "…, I guess." → filler (95).
   Decides about 6 candidates in 10.
3. **Model** — the rest go to the model one at a time: 4 words either side, target in
   [[brackets]], after 24 general worked examples and the examples for that exact phrase
   (`filler_examples.py`), all as earlier chat turns. It answers FILLER or NEEDED; the
   confidence is the probability it put on FILLER (token `logprobs`).
4. **Lean** — for words whose leftover uses lean one way once the rules have run
   (`LEAN_FILLER` / `LEAN_NEEDED` in `filler_rules.py`: "kind of", "I guess" → 75;
   "really", "like", "so" → 25), the model's rating is averaged with that lean.

Stored as `edit.ai = { model, level, items: [{ indices, confidence }] }`. In `derive()`, a
rated word is a filler when its confidence ≥ `AI_LEVELS[level]` (high 70, medium 55, low 35).

### Measuring it (server/eval/)
`python3 server/eval/filler_eval.py` scores the judge on labelled sentences and lists every
miss and wrong cut. Three sets:
- `filler_cases.txt` — 181 hand-written sentences (in git). Clean and short, so flattering.
- `real/cases.txt` — 173 candidates from two real podcast transcripts, balanced per word.
- `real/cases_fresh.txt` — 92 more at natural frequency, labelled before the rules were
  run on them. Confirm on this one; never tune against it.
`real/` is git-ignored (the transcripts are not ours to publish), so it exists only on the
machine where it was made. Score them with `--cases server/eval/real/cases.txt`.

Results with llama3.2 (3B) at medium, 2026-11-29 (fillers caught / wrong cuts):

| | hand-written | real | real, unseen |
|---|---|---|---|
| model only, general examples | 54/85, 14/96 | – | – |
| model only, per-phrase examples | 66/85, 4/96 | 48/102, 33/71 | 27/51, 17/41 |
| rules + model | 82/85, 6/96 | 71/102, 8/71 | 45/51, 7/41 |
| rules + model + lean (current) | 81/85, 6/96 | 81/102, 6/71 | 43/51, 1/41 |

What was learned:
- The hand-written set hid the real problem. On real speech the model alone ranks fillers
  barely better than chance (AUC 0.57–0.62); long, messy sentences defeat a 3B model.
- The rules were right on 131 of 132 real candidates they decided (59/59 on the unseen set).
  Rules with no model at all score AUC 0.92–0.94 on real speech; the model adds ~0.02.
- Less context is better for this model: 2–4 words either side beat the whole sentence on
  real speech, and words from neighbouring sentences are worst of all.
- Per-phrase examples help on clean sentences (AUC 0.84 → 0.96) but not on real ones.
- Separate "sandbox" meaning checks, tested on real speech: restating the sentence with and
  without the phrase in two isolated calls and comparing the restatements scored AUC 0.64
  (the model invents details when it restates). One call asking "do A and B say the same
  thing" scored 0.75, about the same as the rater; averaging the two reached 0.78.
- A larger model did not help. qwen2.5:7b with the same prompt calls nearly everything a
  filler on real speech (alone: 92/102 caught but 56/71 wrong cuts; AUC 0.68 vs 0.57 for
  llama3.2), and behind the rules it scored lower than llama3.2 on the unseen set (AUC 0.92
  vs 0.97). It mostly disagrees with the labels on intensifiers ("really good", "so much").
  The prompt and examples were tuned for llama3.2; a prompt written for the larger model
  was not tried.
- The leans were chosen on `real/cases.txt` and confirmed on `real/cases_fresh.txt`
  (wrong cuts at medium 7/41 → 1/41, fillers caught 45 → 43 of 51).
- Still missed: softener "just" ("you just have a situation"), mid-sentence "basically"
  and "like" with no commas. Still wrongly cut: quoting "like" ("I was like, hey").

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
1. Filler detection (parked 2026-11-29; state and numbers are in "Contextual fillers" above):
   - Label candidates from our own Deepgram transcripts (the real sets are podcast text with
     the "um"s already removed) and re-measure.
   - Click through High / Medium / Low in the editor on a real project; so far the new judge
     has only been checked through the `/ai-fillers` endpoint on the demo project.
   - Rules for the known misses: softener "just", mid-sentence "basically" / "like" with no
     commas, and quoting "like" ("I was like, hey"), which is wrongly cut.
   - Try a prompt written for a larger model (qwen2.5:7b was only tested with the llama3.2
     prompt, and over-called fillers).
   - Let the user correct a rating in the editor and keep those corrections as labelled cases.
   - Use word timing as a signal: a pause before or after a word, or a drawn-out word, often
     marks a filler, and Deepgram already gives the timestamps.
2. Speaker labels (Deepgram diarization) in the transcript.
3. Captions: burn-in and .srt export from the edited timing.
4. Render progress from ffmpeg instead of an indeterminate bar.
5. Ripple view: collapse cuts on the timeline to see the edited sequence.
6. Batch processing.
