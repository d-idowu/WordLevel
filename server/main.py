"""
main.py — WordLevel backend
---------------------------
Run with:  uvicorn main:app --reload --port 8000
Then open: http://localhost:8000   (the server also serves the client)
"""

import array
import asyncio
import json
import math
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any, List, Optional

from fastapi import BackgroundTasks, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from db import delete_job, init_db, load_all_jobs, load_job, upsert_job
import fillers_ai
from render import render_edit
from transcribe import transcribe_video

app = FastAPI(title="WordLevel")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR   = Path(__file__).resolve().parent
CLIENT_DIR = BASE_DIR.parent / "client"
UPLOAD_DIR = BASE_DIR / "uploads"
OUTPUT_DIR = BASE_DIR / "outputs"
UPLOAD_DIR.mkdir(exist_ok=True)
OUTPUT_DIR.mkdir(exist_ok=True)

PEAKS_PER_SEC = 50
THUMB_W, THUMB_H = 106, 60

MEDIA_TYPES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime",
    ".webm": "video/webm", ".mkv": "video/x-matroska", ".avi": "video/x-msvideo",
    ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
}

# ── in-memory job cache (source of truth is SQLite, this is the hot cache) ───
jobs: dict = {}


def _abs(path: Optional[str]) -> Optional[Path]:
    """Older rows stored paths relative to server/; resolve those against BASE_DIR."""
    if not path:
        return None
    p = Path(path)
    return p if p.is_absolute() else BASE_DIR / p


def _job_to_mem(db_row: dict) -> dict:
    return {
        "status":       db_row["status"],
        "filename":     db_row["filename"],
        "display_name": db_row.get("display_name") or db_row["filename"],
        "video_path":   str(_abs(db_row["video_path"])),
        "transcript":   db_row["words"],
        "edl":          db_row["edl"],
        "state":        db_row.get("state"),
        "meta":         db_row.get("meta"),
        "error":        db_row["error"],
    }


def get_job(job_id: str) -> dict:
    """Return a job from the hot cache, falling back to SQLite."""
    if job_id not in jobs:
        row = load_job(job_id)
        path = _abs(row["video_path"]) if row else None
        if not row or not path or not path.exists():
            raise HTTPException(404, "Job not found")
        jobs[job_id] = _job_to_mem(row)
    return jobs[job_id]


@app.on_event("startup")
async def startup():
    init_db()
    for row in load_all_jobs():
        path = _abs(row["video_path"])
        if path and path.exists():
            jobs[row["job_id"]] = _job_to_mem(row)
    print(f"[startup] Restored {len(jobs)} job(s) from DB")
    if not shutil.which("ffmpeg"):
        print("[startup] WARNING: ffmpeg not found on PATH — transcription, "
              "waveforms, thumbnails and rendering will fail until it is installed.")


# ── DATA MODELS ───────────────────────────────────────────────────────────────

class CutOperation(BaseModel):
    id: int
    type: str
    start: float
    end: float
    enabled: bool

class AudioSettings(BaseModel):
    noise_gate: bool = True
    compressor: bool = True
    loudnorm: bool = True
    target_lufs: float = -14.0

class RenderRequest(BaseModel):
    job_id: str
    operations: List[CutOperation]
    audio: AudioSettings
    output_filename: Optional[str] = None

class RenameRequest(BaseModel):
    display_name: str

class StateRequest(BaseModel):
    state: Any


# ── MEDIA HELPERS ─────────────────────────────────────────────────────────────

def probe_meta(video_path: str) -> Optional[dict]:
    """Duration / fps / frame size via ffprobe. None if ffprobe is unavailable."""
    if not shutil.which("ffprobe"):
        return None
    result = subprocess.run([
        "ffprobe", "-v", "quiet", "-print_format", "json",
        "-show_format", "-show_streams", video_path,
    ], capture_output=True, text=True)
    if result.returncode != 0:
        return None
    info = json.loads(result.stdout)
    meta = {"duration": float(info.get("format", {}).get("duration") or 0),
            "fps": 30.0, "width": 0, "height": 0, "has_video": False,
            "sample_rate": 48000, "channels": 2}
    for s in info.get("streams", []):
        if s.get("codec_type") == "video" and not meta["has_video"]:
            if s.get("disposition", {}).get("attached_pic"):
                continue
            num, _, den = (s.get("avg_frame_rate") or "30/1").partition("/")
            try:
                fps = float(num) / float(den or 1)
            except (ValueError, ZeroDivisionError):
                fps = 30.0
            meta.update(has_video=True, fps=round(fps, 3) or 30.0,
                        width=int(s.get("width") or 0), height=int(s.get("height") or 0))
        elif s.get("codec_type") == "audio":
            meta["sample_rate"] = int(s.get("sample_rate") or 48000)
            meta["channels"] = int(s.get("channels") or 2)
    return meta


def peaks_from_pcm(pcm: bytes, sample_rate: int, per_sec: int = PEAKS_PER_SEC) -> list:
    """Reduce signed 16-bit mono PCM to a list of 0..1 peak values."""
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    step = max(1, sample_rate // per_sec)
    peaks = []
    for i in range(0, len(samples), step):
        chunk = samples[i:i + step]
        peaks.append(round(max(max(chunk), -min(chunk)) / 32768, 3))
    top = max(peaks, default=0) or 1
    return [round(p / top, 3) for p in peaks]


def compute_peaks(video_path: str) -> dict:
    rate = 8000
    result = subprocess.run([
        "ffmpeg", "-v", "error", "-i", video_path,
        "-vn", "-ac", "1", "-ar", str(rate), "-f", "s16le", "-",
    ], capture_output=True)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.decode(errors="ignore")[-500:])
    return {"rate": PEAKS_PER_SEC, "peaks": peaks_from_pcm(result.stdout, rate)}


def build_thumbs(video_path: str, out_path: Path, duration: float):
    frames = max(1, min(40, math.ceil(duration / 2)))
    result = subprocess.run([
        "ffmpeg", "-y", "-v", "error", "-i", video_path,
        "-vf", (f"fps={frames}/{max(duration, 0.1)},"
                f"scale={THUMB_W}:{THUMB_H}:force_original_aspect_ratio=increase,"
                f"crop={THUMB_W}:{THUMB_H},tile={frames}x1"),
        "-frames:v", "1", "-q:v", "5", str(out_path),
    ], capture_output=True)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.decode(errors="ignore")[-500:])


def ensure_meta(job_id: str, job: dict) -> Optional[dict]:
    if not job.get("meta"):
        meta = probe_meta(job["video_path"])
        if meta:
            job["meta"] = meta
            upsert_job(job_id, meta_json=json.dumps(meta))
    return job.get("meta")


# ── ROUTES ────────────────────────────────────────────────────────────────────

@app.get("/health")
async def health():
    return {"status": "ok", "ffmpeg": bool(shutil.which("ffmpeg"))}


@app.get("/sessions")
async def list_sessions():
    """All projects, newest first — including ones still processing or failed."""
    sessions = []
    for row in load_all_jobs():
        path = _abs(row["video_path"])
        if not path or not path.exists():
            continue
        live = jobs.get(row["job_id"], {})
        sessions.append({
            "job_id":       row["job_id"],
            "filename":     row["filename"],
            "display_name": row.get("display_name") or row["filename"],
            "status":       live.get("status") or row["status"],
            "error":        live.get("error") or row["error"],
            "duration":     (row.get("meta") or {}).get("duration"),
            "updated_at":   row["updated_at"],
        })
    return {"sessions": sessions}


@app.patch("/sessions/{job_id}")
async def rename_session(job_id: str, req: RenameRequest):
    name = req.display_name.strip()
    if not name:
        raise HTTPException(400, "display_name cannot be empty")
    if len(name) > 120:
        raise HTTPException(400, "display_name too long (max 120 chars)")
    if not load_job(job_id):
        raise HTTPException(404, "Job not found")

    upsert_job(job_id, display_name=name)
    if job_id in jobs:
        jobs[job_id]["display_name"] = name
    return {"job_id": job_id, "display_name": name}


@app.delete("/sessions/{job_id}")
async def delete_session(job_id: str):
    row = load_job(job_id)
    if job_id not in jobs and not row:
        raise HTTPException(404, "Job not found")

    video_path = jobs.get(job_id, {}).get("video_path") or (row and _abs(row["video_path"]))
    targets = [
        Path(video_path) if video_path else None,
        OUTPUT_DIR / f"{job_id}_edited.mp4",
        UPLOAD_DIR / f"{job_id}_preview.mp3",
        UPLOAD_DIR / f"{job_id}_peaks.json",
        UPLOAD_DIR / f"{job_id}_thumbs.jpg",
    ]
    for path in targets:
        try:
            if path and path.exists():
                path.unlink()
        except OSError:
            pass

    jobs.pop(job_id, None)
    delete_job(job_id)
    return {"deleted": job_id}


@app.post("/upload")
async def upload_video(background_tasks: BackgroundTasks, file: UploadFile = File(...)):
    allowed = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}
    ext = Path(file.filename).suffix.lower()
    if ext not in allowed:
        raise HTTPException(400, f"Unsupported format: {ext}")

    job_id = str(uuid.uuid4())
    video_path = UPLOAD_DIR / f"{job_id}{ext}"
    with open(video_path, "wb") as f:
        shutil.copyfileobj(file.file, f)

    jobs[job_id] = {
        "status": "uploaded", "filename": file.filename, "display_name": file.filename,
        "video_path": str(video_path), "transcript": None, "edl": None,
        "state": None, "meta": None, "error": None,
    }
    upsert_job(job_id, status="uploaded", filename=file.filename,
               display_name=file.filename, video_path=str(video_path))

    background_tasks.add_task(run_transcription, job_id, video_path)
    return {"job_id": job_id, "status": "transcribing"}


@app.get("/status/{job_id}")
async def get_status(job_id: str):
    job = get_job(job_id)
    return {
        "status":       job["status"],
        "filename":     job["filename"],
        "display_name": job.get("display_name") or job["filename"],
        "error":        job["error"],
    }


@app.get("/project/{job_id}")
async def get_project(job_id: str):
    """Everything the editor needs to open a project."""
    job = get_job(job_id)
    if job["status"] not in ("ready", "rendered", "rendering"):
        raise HTTPException(400, f"Not ready yet — status: {job['status']}")
    meta = await asyncio.to_thread(ensure_meta, job_id, job)
    return {
        "job_id":       job_id,
        "filename":     job["filename"],
        "display_name": job.get("display_name") or job["filename"],
        "words":        job["transcript"] or [],
        "meta":         meta,
        "state":        job.get("state"),
        "media_path":   job["video_path"],
    }


@app.put("/project/{job_id}/state")
async def save_state(job_id: str, req: StateRequest):
    """Persist the editor's edit document (cuts, pacing, takes, audio settings)."""
    job = get_job(job_id)
    job["state"] = req.state
    upsert_job(job_id, state_json=json.dumps(req.state))
    return {"saved": True}


@app.get("/ai/status")
async def ai_status():
    """Whether a local model is available for contextual filler detection."""
    return await asyncio.to_thread(fillers_ai.status)


@app.post("/project/{job_id}/ai-fillers")
async def ai_fillers(job_id: str):
    """Ask the local model which ambiguous words ("like", "so"…) are fillers in context."""
    job = get_job(job_id)
    words = job["transcript"] or []
    try:
        return await asyncio.to_thread(fillers_ai.detect_fillers, words)
    except fillers_ai.LocalModelError as e:
        raise HTTPException(503, str(e))


@app.get("/transcript/{job_id}")
async def get_transcript(job_id: str):
    job = get_job(job_id)
    if job["status"] not in ("ready", "rendered"):
        raise HTTPException(400, f"Not ready yet — status: {job['status']}")
    return {
        "words":        job["transcript"],
        "edl":          job["edl"],
        "display_name": job.get("display_name") or job["filename"],
    }


@app.post("/render")
async def render_video(req: RenderRequest, background_tasks: BackgroundTasks):
    job = get_job(req.job_id)
    if job["status"] not in ("ready", "rendered"):
        raise HTTPException(400, "Transcript not ready")

    job["status"] = "rendering"
    job["error"] = None
    job["output_filename"] = req.output_filename
    upsert_job(req.job_id, status="rendering")
    background_tasks.add_task(run_render, req.job_id, req.operations, req.audio)
    return {"job_id": req.job_id, "status": "rendering"}


@app.get("/download/{job_id}")
async def download_video(job_id: str):
    job = get_job(job_id)
    if job["status"] != "rendered":
        raise HTTPException(400, f"Not rendered yet — status: {job['status']}")
    output_path = OUTPUT_DIR / f"{job_id}_edited.mp4"
    if not output_path.exists():
        raise HTTPException(500, "Output file missing")

    out_name = job.get("output_filename") or job.get("display_name") or job["filename"]
    if not out_name.lower().endswith(".mp4"):
        out_name = Path(out_name).stem + ".mp4"
    return FileResponse(str(output_path), media_type="video/mp4", filename=out_name)


@app.get("/video/{job_id}")
async def stream_video(job_id: str):
    path = Path(get_job(job_id)["video_path"])
    if not path.exists():
        raise HTTPException(404, "Video file not found")
    return FileResponse(str(path), media_type=MEDIA_TYPES.get(path.suffix.lower(), "video/mp4"))


@app.get("/peaks/{job_id}")
async def get_peaks(job_id: str):
    """Waveform peaks for the timeline (cached next to the upload)."""
    job = get_job(job_id)
    cache = UPLOAD_DIR / f"{job_id}_peaks.json"
    if not cache.exists():
        try:
            data = await asyncio.to_thread(compute_peaks, job["video_path"])
        except Exception as e:
            raise HTTPException(500, f"Waveform extraction failed: {e}")
        cache.write_text(json.dumps(data))
    return FileResponse(str(cache), media_type="application/json")


@app.get("/thumbs/{job_id}")
async def get_thumbs(job_id: str):
    """Filmstrip sprite for the video track: N frames of 106x60 in one row."""
    job = get_job(job_id)
    cache = UPLOAD_DIR / f"{job_id}_thumbs.jpg"
    if not cache.exists():
        meta = await asyncio.to_thread(ensure_meta, job_id, job)
        if not meta or not meta.get("has_video"):
            raise HTTPException(404, "No video track")
        try:
            await asyncio.to_thread(build_thumbs, job["video_path"], cache, meta["duration"])
        except Exception as e:
            raise HTTPException(500, f"Thumbnail extraction failed: {e}")
    return FileResponse(str(cache), media_type="image/jpeg")


# ── BACKGROUND TASKS ─────────────────────────────────────────────────────────

async def run_transcription(job_id: str, video_path: Path):
    try:
        jobs[job_id]["status"] = "transcribing"
        upsert_job(job_id, status="transcribing")

        words, edl = await asyncio.to_thread(transcribe_video, str(video_path))

        jobs[job_id].update(transcript=words, edl=edl, status="ready")
        upsert_job(job_id, status="ready",
                   words_json=json.dumps(words), edl_json=json.dumps(edl))
    except Exception as e:
        jobs[job_id]["status"] = "error"
        jobs[job_id]["error"]  = str(e)
        upsert_job(job_id, status="error", error=str(e))


async def run_render(job_id: str, operations: List[CutOperation], audio: AudioSettings):
    try:
        video_path  = jobs[job_id]["video_path"]
        output_path = str(OUTPUT_DIR / f"{job_id}_edited.mp4")
        ops = [op.model_dump() for op in operations if op.enabled]
        await asyncio.to_thread(render_edit, video_path, output_path, ops, audio.model_dump())
        jobs[job_id]["status"] = "rendered"
        upsert_job(job_id, status="rendered")
    except Exception as e:
        # A failed render leaves the project editable: keep it "ready" and report the error.
        jobs[job_id]["status"] = "ready"
        jobs[job_id]["error"]  = str(e)
        upsert_job(job_id, status="ready", error=str(e))


# ── SERVE FRONTEND ────────────────────────────────────────────────────────────
# Mounted last so API routes above take precedence.
app.mount("/", StaticFiles(directory=str(CLIENT_DIR), html=True), name="client")
