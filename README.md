# WordLevel

Edit talking-head video by editing its transcript. Import a recording and WordLevel
transcribes it with word-level timestamps, tightens the pauses, flags filler words,
finds the lines you restarted, and plays the result back live before you render.

## What it does

- **Transcript editing** — select words and press Delete to cut them; bleep or mute a word,
  or every occurrence of it, from the right-click menu.
- **Retake picker** — when you restart a sentence or say a line twice, the attempts are grouped
  as takes. Audition each one and keep the best; the others are cut.
- **Pacing** — instead of removing silences outright, pauses longer than a threshold are
  tightened to a length you choose. One slider re-flows the whole edit.
- **Contextual filler detection** — optional. A model running on your own computer decides
  whether words such as "like" and "so" are fillers in each sentence, so "it was, like, huge"
  is cut and "I like it" is not.
- **Source / Program monitors** — Program plays the edit in real time (cuts skipped, mutes
  silenced, bleeps toned) with no render step. Source plays the original.
- **Track timeline** — filmstrip, waveform, timecode ruler, in/out marks, range cuts with
  trim handles, J/K/L shuttle, frame stepping, zoom.
- **Export** — render an MP4, or hand the cut to Premiere Pro / DaVinci Resolve (FCP7 XML),
  Final Cut Pro (FCPXML) or anything else (EDL) as a sequence that points at your original file.

Press `?` in the editor for the full shortcut list.

## Stack

- **Backend** — Python, FastAPI, ffmpeg, SQLite
- **Transcription** — Deepgram nova-2 (word-level timestamps)
- **Frontend** — Preact + htm as plain ES modules. No build step, no Node: the FastAPI
  server serves the `client/` folder as-is.

## Setup

1. Install **ffmpeg** (it must be on your `PATH`):
   `brew install ffmpeg` · `sudo apt install ffmpeg` · Windows: a gyan.dev build.
2. Install the Python dependencies:
   ```bash
   cd server
   python -m venv venv
   source venv/bin/activate        # Windows: venv\Scripts\activate
   pip install -r requirements.txt
   ```
3. Set a Deepgram key (https://console.deepgram.com, free credit on sign-up):
   ```bash
   export DEEPGRAM_API_KEY="your_key_here"
   ```
4. Run it:
   ```bash
   cd server
   uvicorn main:app --reload --port 8000
   ```
5. Open http://localhost:8000

### Optional: contextual filler detection

This runs on a local open-source model through [Ollama](https://ollama.com); nothing is uploaded.

```bash
ollama pull llama3.2
```

Then use **Scan with AI** under *Remove filler words* in the inspector. The model first scans the
transcript for filler words and phrases, then rates each occurrence from 0 to 100 in context.
You choose how confident it must be before a word is cut (High, Medium or Low); hover a word
in the transcript to see its rating. To use a different
model, set `WORDLEVEL_LLM_MODEL` (and `OLLAMA_HOST` if Ollama is not on `localhost:11434`)
before starting the server.

## Layout

```
server/
  main.py          routes, project state, waveform peaks, filmstrip thumbnails
  transcribe.py    ffmpeg audio extract → Deepgram → word list
  render.py        ffmpeg cut / mute / bleep / audio chain
  fillers_ai.py    contextual filler detection via a local Ollama model
  filler_rules.py  grammar rules that settle the clear filler cases without the model
  filler_examples.py  worked examples per filler word, shown to the model
  eval/            labelled test sentences and the script that scores the model on them
  db.py            SQLite helpers
client/
  index.html
  css/app.css
  vendor/preact-htm.js       Preact + hooks + htm, one file
  js/
    main.js                  routing between Projects and the Editor
    store.js                 app state, undo/redo, autosave, edit actions
    derive.js                edit document → cuts, kept segments, stats
    retakes.js               repeated-line detection
    player.js                playback engine (live cut skipping, bleep tone, J/K/L)
    export.js                FCP7 XML, FCPXML and EDL builders
    components/              Home, Editor, Transcript, Monitor, Timeline, ui
```

See `context.md` for how the pieces fit together.
