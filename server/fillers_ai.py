"""
fillers_ai.py — contextual filler detection with a local model
----------------------------------------------------------------
A word list cannot tell "it was, like, huge" from "I like it". This module
sends each *ambiguous* word, with the words around it, to a model running
locally under Ollama (https://ollama.com) and asks whether it is a filler
in that sentence. Nothing leaves the machine.

Config (environment):
  OLLAMA_HOST          default http://localhost:11434
  WORDLEVEL_LLM_MODEL  default llama3.2
"""

import json
import os
import re
import urllib.error
import urllib.request

MODEL = os.environ.get("WORDLEVEL_LLM_MODEL", "llama3.2")
BATCH = 20          # candidates per request
CONTEXT = 9         # words of context on each side

# Words that are sometimes fillers and sometimes carry meaning. Unambiguous
# hesitations (um, uh…) never need a model and stay on the plain word list.
AMBIGUOUS = {
    "like", "so", "right", "actually", "basically", "literally", "well",
    "okay", "ok", "just", "really", "honestly", "obviously", "anyway",
}
AMBIGUOUS_PAIRS = {("you", "know"), ("i", "mean"), ("kind", "of"), ("sort", "of"), ("you", "see")}

SYSTEM = """You label filler words in transcripts of spoken video.

Each item shows a short stretch of speech with one word or phrase wrapped in [[double brackets]].
Decide whether the bracketed text is a FILLER in that sentence.

It IS a filler when it is a verbal tic, hedge or hesitation: deleting it leaves the meaning and grammar intact.
  "it was [[like]] really hard"   "[[so]] yeah we went"   "it's [[basically]] done, [[you know]]"
It is NOT a filler when it carries meaning or grammar.
  "I [[like]] this one"   "it looks [[like]] rain"   "it was [[so]] good"   "turn [[right]]"
  "do you [[know]]"   "that's the [[right]] answer"   "it [[actually]] failed, unlike last time"

Answer for every item id. When unsure, answer false: wrongly cutting a meaningful word is worse than leaving a filler."""

SCHEMA = {
    "type": "object",
    "properties": {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"id": {"type": "integer"}, "filler": {"type": "boolean"}},
                "required": ["id", "filler"],
            },
        }
    },
    "required": ["items"],
}


class LocalModelError(RuntimeError):
    """Raised with a message that is safe to show the user."""


def _host() -> str:
    host = os.environ.get("OLLAMA_HOST", "http://localhost:11434").rstrip("/")
    return host if host.startswith("http") else f"http://{host}"


def _request(path: str, payload: dict | None = None, timeout: int = 180) -> dict:
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        _host() + path, data=data,
        headers={"Content-Type": "application/json"} if data else {},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="ignore")[:300]
        if e.code == 404 and "model" in body.lower():
            raise LocalModelError(f'The model "{MODEL}" is not downloaded. Run: ollama pull {MODEL}')
        raise LocalModelError(f"The local model returned an error ({e.code}): {body}")
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        raise LocalModelError(
            f"Could not reach Ollama at {_host()}. Install it from ollama.com, "
            f"then run: ollama pull {MODEL}"
        )


def status() -> dict:
    """Is a local model ready? Used by the UI to explain what is missing."""
    try:
        tags = _request("/api/tags", timeout=3)
    except LocalModelError as e:
        return {"ready": False, "model": MODEL, "reason": str(e)}
    names = {m.get("name", "") for m in tags.get("models", [])}
    if not any(n == MODEL or n.split(":")[0] == MODEL for n in names):
        return {"ready": False, "model": MODEL,
                "reason": f'Ollama is running but "{MODEL}" is not downloaded. Run: ollama pull {MODEL}'}
    return {"ready": True, "model": MODEL}


def _norm(word: str) -> str:
    return re.sub(r"[^\w' ]", "", (word or "").lower()).strip()


def find_candidates(words: list[dict]) -> list[dict]:
    """Ambiguous words/phrases worth asking the model about: [{ id, indices }]."""
    n = [_norm(w.get("word", "")) for w in words]
    out, i = [], 0
    while i < len(n):
        if i + 1 < len(n) and (n[i], n[i + 1]) in AMBIGUOUS_PAIRS:
            out.append({"id": len(out), "indices": [i, i + 1]})
            i += 2
            continue
        if n[i] in AMBIGUOUS:
            out.append({"id": len(out), "indices": [i]})
        i += 1
    return out


def _snippet(words: list[dict], indices: list[int]) -> str:
    text = lambda k: words[k].get("text") or words[k].get("word", "")
    a, b = indices[0], indices[-1]
    before = " ".join(text(k) for k in range(max(0, a - CONTEXT), a))
    target = " ".join(text(k) for k in indices)
    after = " ".join(text(k) for k in range(b + 1, min(len(words), b + 1 + CONTEXT)))
    return f"{before} [[{target}]] {after}".strip()


def _classify_batch(words: list[dict], batch: list[dict]) -> dict[int, bool]:
    listing = "\n".join(f'{c["id"]}: {_snippet(words, c["indices"])}' for c in batch)
    reply = _request("/api/chat", {
        "model": MODEL,
        "stream": False,
        "format": SCHEMA,
        "options": {"temperature": 0},
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": f"Items:\n{listing}"},
        ],
    })
    try:
        items = json.loads(reply["message"]["content"])["items"]
    except (KeyError, TypeError, ValueError):
        return {}          # unparseable reply: leave this batch undecided
    wanted = {c["id"] for c in batch}
    return {int(it["id"]): bool(it["filler"]) for it in items
            if isinstance(it, dict) and it.get("id") in wanted and "filler" in it}


def detect_fillers(words: list[dict]) -> dict:
    """
    Returns { model, checked: [word indices the model ruled on],
              fillers: [the subset it judged to be fillers] }.
    Words the model did not answer for are left out of both lists, so the
    plain word list keeps deciding for them.
    """
    candidates = find_candidates(words)
    checked, fillers = [], []
    for start in range(0, len(candidates), BATCH):
        batch = candidates[start:start + BATCH]
        verdicts = _classify_batch(words, batch)
        for c in batch:
            if c["id"] not in verdicts:
                continue
            checked.extend(c["indices"])
            if verdicts[c["id"]]:
                fillers.extend(c["indices"])
    return {"model": MODEL, "candidates": len(candidates), "checked": checked, "fillers": fillers}
