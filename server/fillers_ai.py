"""
fillers_ai.py — contextual filler detection with a local model
----------------------------------------------------------------
A word list cannot tell "it was, like, huge" from "I like it". This module
asks a model running locally under Ollama (https://ollama.com), in two passes:

  1. Scan   — read the transcript in chunks and quote the filler words and
              phrases the speaker uses. Every place those phrases occur becomes
              a candidate, together with a built-in list of usual suspects.
  2. Rate   — grammar rules (filler_rules.py) settle the clear cases. Each
              remaining candidate is shown on its own with a few words of context, after worked
              examples of that same word (filler_examples.py), and ask for a
              one-word answer: FILLER or NEEDED. The confidence is not a number
              the model makes up; it is the probability the model itself put on
              the word FILLER (read from the token log-probabilities).

The editor then applies a confidence threshold the user picks.
Nothing leaves the machine.

Both prompts were shaped by testing against llama3.2 (3B). What did NOT work
with a model that small: asking for word numbers (it flagged everything),
rating many items per request (the scores just cycled), and asking it to
write a 0-100 confidence (nearly everything came back 80-90). Measure any
prompt change with server/eval/filler_eval.py before keeping it.

Config (environment):
  OLLAMA_HOST          default http://localhost:11434
  WORDLEVEL_LLM_MODEL  default llama3.2
"""

import json
import math
import os
import re
import urllib.error
import urllib.request

from filler_examples import WORD_EXAMPLES
from filler_rules import lean, rule

MODEL = os.environ.get("WORDLEVEL_LLM_MODEL", "llama3.2")
CONTEXT = 14        # most words each side that count as "the sentence" (never past its end)
MODEL_CONTEXT = 4   # words each side the model is shown; more context made it worse on real speech
RULE_FILLER, RULE_NEEDED = 95, 5   # confidence given to a candidate the grammar rules decide
SCAN_CHUNK = 160    # words per scan request
MAX_PHRASE = 4      # longest filler phrase the scan may add, in words

# Pure hesitations are always fillers; the plain word list handles them.
HESITATIONS = {"um", "uh", "uhm", "erm", "hmm", "mhm", "ah", "er"}

# Always-checked candidates: the safety net under the model's scan.
KNOWN = [
    "like", "so", "right", "actually", "basically", "literally", "well", "okay", "ok",
    "just", "really", "honestly", "obviously", "anyway",
    "you know", "i mean", "kind of", "sort of", "you see", "i guess",
    "or whatever", "or something", "and stuff", "to be honest", "at the end of the day",
]

# A scanned phrase made only of these is noise ("and", "that is", "at the"), not a filler.
FUNCTION_WORDS = {
    "a", "an", "the", "and", "or", "but", "if", "of", "to", "in", "on", "at", "by", "for", "with",
    "is", "are", "was", "were", "be", "been", "am", "do", "does", "did", "have", "has", "had",
    "i", "you", "he", "she", "it", "we", "they", "me", "my", "your", "this", "that", "these", "those",
    "there", "here", "then", "than", "as", "not", "no", "yes", "can", "will", "would", "what", "when",
}

SCAN_SYSTEM = """You read a transcript of someone talking and list the filler words and phrases the speaker uses.
Fillers are verbal tics, hedges and hesitations that could be deleted: for example like, so, well, right, okay,
you know, I mean, kind of, sort of, I guess, basically, actually, literally, honestly, or whatever, and stuff, at the end of the day.
Copy each one exactly as it appears in the transcript, 1 to 4 words, lowercase. List each distinct filler once.
Do not list ordinary content words. If there are none, return an empty list."""

SCAN_SCHEMA = {
    "type": "object",
    "properties": {"fillers": {"type": "array", "items": {"type": "string"}}},
    "required": ["fillers"],
}

RATE_SYSTEM = """You label one bracketed word or phrase from a transcript of someone talking.
Answer with exactly one word.
FILLER  = a verbal tic, hedge or hesitation. Delete it and the sentence means the same and is still grammatical.
NEEDED  = it carries meaning or grammar: a verb, a comparison, an intensifier, a cause, a direction, part of a question."""

# Worked examples, sent as earlier turns of the conversation. Pairs of the same
# word in both roles teach the distinction better than any description.
RATE_EXAMPLES = [
    ("the trip was [[like]] super long", "FILLER"), ("she sings [[like]] a professional", "NEEDED"),
    ("we [[like]] to start early", "NEEDED"), ("[[so]] um where was I", "FILLER"),
    ("I was [[so]] tired after that", "NEEDED"), ("it rained [[so]] the game was cancelled", "NEEDED"),
    ("it is good [[you know]] for the price", "FILLER"), ("did [[you know]] about this", "NEEDED"),
    ("go [[right]] at the corner", "NEEDED"), ("so we got there [[right]] and nobody was home", "FILLER"),
    ("which [[kind of]] phone is that", "NEEDED"), ("it felt [[kind of]] cheap", "FILLER"),
    ("she plays really [[well]]", "NEEDED"), ("[[well]] it depends on the budget", "FILLER"),
    ("this is what [[I mean]]", "NEEDED"), ("[[I mean]] you could try it", "FILLER"),
    ("the two are [[basically]] the same thing", "FILLER"), ("he [[literally]] ran the whole way home", "NEEDED"),
    ("and I was [[literally]] so confused by it", "FILLER"), ("I [[just]] got here a minute ago", "NEEDED"),
    ("it is [[just]] you know a different vibe", "FILLER"), ("[[okay]] so the next thing is color", "FILLER"),
    ("is it [[okay]] to leave this on", "NEEDED"), ("we waited for [[the]] bus downtown", "NEEDED"),
]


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


def _text(words: list[dict], k: int) -> str:
    return words[k].get("text") or words[k].get("word", "")


# ── pass 1: scan ──────────────────────────────────────────────────────────────

def scan_phrases(words: list[dict]) -> list[str]:
    """Let the model quote the fillers it hears. Returns normalised phrases."""
    phrases = []
    for lo in range(0, len(words), SCAN_CHUNK):
        chunk = " ".join(_text(words, k) for k in range(lo, min(len(words), lo + SCAN_CHUNK)))
        reply = _request("/api/chat", {
            "model": MODEL, "stream": False, "format": SCAN_SCHEMA, "options": {"temperature": 0},
            "messages": [{"role": "system", "content": SCAN_SYSTEM}, {"role": "user", "content": chunk}],
        })
        try:
            found = json.loads(reply["message"]["content"]).get("fillers", [])
        except (KeyError, TypeError, ValueError, AttributeError):
            continue                       # unparseable reply: this chunk adds nothing
        for f in found if isinstance(found, list) else []:
            if isinstance(f, str):
                phrases.append(_norm(f))
    return phrases


def usable_phrase(phrase: str) -> bool:
    if phrase in KNOWN:
        return True                        # "at the end of the day" is longer than MAX_PHRASE
    toks = phrase.split()
    if not toks or len(toks) > MAX_PHRASE:
        return False
    if all(t in HESITATIONS for t in toks):
        return False                       # the word list already handles these
    return not all(t in FUNCTION_WORDS for t in toks)


def locate(words: list[dict], phrases: list[str]) -> list[dict]:
    """Every place a phrase occurs in the transcript -> [{ id, indices }], longest phrase first.
    A phrase the model invented simply never matches."""
    n = [_norm(w.get("word", "")) for w in words]
    wanted = sorted({p for p in phrases if usable_phrase(p)}, key=lambda p: -len(p.split()))
    taken, spans = set(), []
    for phrase in wanted:
        toks = phrase.split()
        for i in range(len(n) - len(toks) + 1):
            idx = list(range(i, i + len(toks)))
            if n[i:i + len(toks)] == toks and not any(k in taken for k in idx):
                taken.update(idx)
                spans.append(idx)
    spans.sort()
    return [{"id": k, "indices": idx} for k, idx in enumerate(spans)]


# ── pass 2: rate ──────────────────────────────────────────────────────────────

def _ends_sentence(words: list[dict], k: int) -> bool:
    return _text(words, k).rstrip("\"')").endswith((".", "?", "!"))


def _snippet(words: list[dict], indices: list[int]) -> str:
    """The sentence the target sits in, target in [[brackets]], at most CONTEXT
    words each side. It stops at sentence ends on purpose: with words from the
    neighbouring sentences included, llama3.2 made wrong cuts on 41 of 96 test
    sentences instead of 3."""
    a, b = indices[0], indices[-1]
    lo = a
    while lo > 0 and a - lo < CONTEXT and not _ends_sentence(words, lo - 1):
        lo -= 1
    hi = b
    while hi < len(words) - 1 and hi - b < CONTEXT and not _ends_sentence(words, hi):
        hi += 1
    before = " ".join(_text(words, k) for k in range(lo, a))
    target = " ".join(_text(words, k) for k in indices)
    after = " ".join(_text(words, k) for k in range(b + 1, hi + 1))
    # Keep punctuation outside the brackets, the way the examples are written.
    tail = re.search(r"[.,?!;:]+$", target)
    if tail:
        target, after = target[:tail.start()], tail.group(0) + (" " + after if after else "")
        return f"{before} [[{target}]]{after}".strip()
    return f"{before} [[{target}]] {after}".strip()


def _rate_messages(phrase: str = "") -> list[dict]:
    """The conversation so far: the general examples, then examples of this exact
    phrase if we have any. The phrase's own examples go last because the model
    leans hardest on what it saw most recently."""
    msgs = [{"role": "system", "content": RATE_SYSTEM}]
    for question, answer in RATE_EXAMPLES + WORD_EXAMPLES.get(phrase, []):
        msgs += [{"role": "user", "content": question}, {"role": "assistant", "content": answer}]
    return msgs


def confidence_from(reply: dict) -> int | None:
    """Probability (0-100) the model put on answering FILLER rather than NEEDED."""
    logprobs = reply.get("logprobs") or []
    if logprobs:
        filler = needed = 0.0
        for alt in logprobs[0].get("top_logprobs", []):
            tok = alt.get("token", "").strip().upper()
            if not tok:
                continue
            if "FILLER".startswith(tok):
                filler += math.exp(alt["logprob"])
            elif "NEEDED".startswith(tok):
                needed += math.exp(alt["logprob"])
        if filler + needed > 0:
            return round(100 * filler / (filler + needed))
    # Older Ollama without log-probabilities: fall back to the bare answer.
    answer = (reply.get("message") or {}).get("content", "").strip().upper()
    if answer.startswith("FILL"):
        return 90
    if answer.startswith("NEED"):
        return 10
    return None


def rate_snippet(snippet: str, base: list[dict] | None = None) -> int | None:
    """Confidence (0-100) that the [[bracketed]] part of `snippet` is a filler."""
    reply = _request("/api/chat", {
        "model": MODEL, "stream": False,
        "logprobs": True, "top_logprobs": 8,
        "options": {"temperature": 0, "num_predict": 4},
        # The examples form an identical prefix on every call, so Ollama reuses
        # its cache and each rating only costs the new line.
        "messages": (base or _rate_messages()) + [{"role": "user", "content": snippet}],
    })
    return confidence_from(reply)


def _clip(snippet: str, k: int) -> str:
    """The snippet cut down to k words either side of the [[target]]."""
    m = re.search(r"\[\[.+?\]\]", snippet)
    before = " ".join(snippet[:m.start()].split()[-k:])
    after = snippet[m.end():]
    glue = "" if after[:1] in ",.?!;:" else " "
    return f"{before} {m.group(0)}{glue}{' '.join(after.split()[:k])}".strip()


def judge_snippet(snippet: str, phrase: str) -> int | None:
    """Confidence (0-100) that the [[bracketed]] part of a sentence is a filler:
    the grammar rules if they are sure, otherwise the model, averaged with the
    way that word usually leans when it has one."""
    verdict = rule(snippet)
    if verdict:
        return RULE_FILLER if verdict == "F" else RULE_NEEDED
    conf = rate_snippet(_clip(snippet, MODEL_CONTEXT), _rate_messages(phrase))
    prior = lean(phrase)
    if conf is None or prior is None:
        return conf
    return round((conf + prior) / 2)


def rate(words: list[dict], indices: list[int]) -> int | None:
    """Confidence (0-100) that the words at `indices` are a filler where they stand."""
    phrase = " ".join(_norm(words[k].get("word", "")) for k in indices)
    return judge_snippet(_snippet(words, indices), phrase)


def detect_fillers(words: list[dict]) -> dict:
    """
    Returns { model, scanned, candidates, items: [{ indices: [word indices], confidence: 0-100 }] }.
    Candidates the model failed to rate are left out, so the plain word list
    keeps deciding for them.
    """
    scanned = [p for p in scan_phrases(words) if usable_phrase(p)]
    candidates = locate(words, scanned + KNOWN)
    # Rate phrase by phrase: every rating of the same phrase shares one prompt
    # prefix, which Ollama keeps cached.
    for c in candidates:
        c["phrase"] = " ".join(_norm(words[k].get("word", "")) for k in c["indices"])
    items = []
    for c in sorted(candidates, key=lambda c: c["phrase"]):
        conf = rate(words, c["indices"])
        if conf is not None:
            items.append({"indices": c["indices"], "confidence": conf})
    items.sort(key=lambda it: it["indices"])
    return {"model": MODEL, "scanned": sorted(set(scanned)), "candidates": len(candidates), "items": items}
