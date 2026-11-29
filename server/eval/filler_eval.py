"""
filler_eval.py — measure the filler rater against the labelled sentences
------------------------------------------------------------------------
    python3 server/eval/filler_eval.py              # dev sentences, current prompt
    python3 server/eval/filler_eval.py --split test # the held-out third
    python3 server/eval/filler_eval.py --split all

Sentences live in filler_cases.txt. Two thirds are "dev" (tune prompts against
these), one third is "test" (only look at it to confirm a change generalises).
The split is a hash of the sentence, so it never moves when cases are added.

Needs Ollama running with the model from fillers_ai.MODEL.
"""

import argparse
import hashlib
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import fillers_ai  # noqa: E402

CASES = Path(__file__).with_name("filler_cases.txt")
LEVELS = {"high": 70, "medium": 55, "low": 35}   # keep in step with AI_LEVELS in client/js/derive.js


def load_cases(split: str = "dev", path: Path | None = None) -> list[dict]:
    cases = []
    for line in (path or CASES).read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        label, kind, text = (p.strip() for p in line.split("|", 2))
        target = re.search(r"\[\[(.+?)\]\]", text).group(1).lower()
        part = "test" if int(hashlib.md5(text.encode()).hexdigest(), 16) % 3 == 0 else "dev"
        if split in ("all", part):
            cases.append({"label": label, "kind": kind, "text": text, "word": target, "split": part})
    return cases


def as_transcript(case: dict, everything: list[dict]) -> tuple[list[dict], list[int]]:
    """The case as the app meets it: word dicts, with other sentences before and
    after it. Returns (words, indices of the target words)."""
    i = everything.index(case)
    before = everything[i - 1]["text"]
    after = everything[(i + 1) % len(everything)]["text"]
    words, indices = [], []
    for part, text in (("b", before), ("t", case["text"]), ("a", after)):
        inside = False
        for tok in text.split():
            opens, closes = "[[" in tok, "]]" in tok
            inside = inside or opens
            if inside and part == "t":
                indices.append(len(words))
            if closes:
                inside = False
            tok = tok.replace("[[", "").replace("]]", "")
            words.append({"word": re.sub(r"[^\w']", "", tok).lower(), "text": tok})
    return words, indices


def run(cases: list[dict], isolated: bool = False) -> list[dict]:
    """Adds `conf` (0-100, or None if the model gave no usable answer) to each case.
    By default each sentence is placed between two others and goes through the
    same snippet code as the app; `isolated` sends the sentence exactly as written."""
    everything = load_cases("all")
    for c in sorted(cases, key=lambda c: c["word"]):
        if isolated:
            phrase = re.sub(r"[^\w' ]", "", c["word"]).strip()
            c["conf"] = fillers_ai.judge_snippet(c["text"], phrase)
        else:
            twin = next(e for e in everything if e["text"] == c["text"])
            c["conf"] = fillers_ai.rate(*as_transcript(twin, everything))
    return cases


def score(cases: list[dict], threshold: int) -> dict:
    fillers = [c for c in cases if c["label"] == "FILLER"]
    needed = [c for c in cases if c["label"] == "NEEDED"]
    missed = [c for c in fillers if (c["conf"] or 0) < threshold]
    wrong = [c for c in needed if (c["conf"] or 0) >= threshold]
    return {"fillers": len(fillers), "needed": len(needed), "missed": missed, "wrong": wrong}


def report(cases: list[dict], threshold: int = LEVELS["medium"]) -> None:
    print(f"{len(cases)} sentences, model {fillers_ai.MODEL}\n")
    print("threshold      fillers caught   wrong cuts")
    for name, t in LEVELS.items():
        s = score(cases, t)
        print(f"  {name:<7}{t:>3}   {s['fillers'] - len(s['missed']):>3}/{s['fillers']:<3}          "
              f"{len(s['wrong']):>3}/{s['needed']}")

    s = score(cases, threshold)
    for title, key, field in (("by word", "word", None), ("by kind", "kind", None)):
        groups = defaultdict(lambda: [0, 0, 0])   # total, missed, wrong
        for c in cases:
            groups[(c[key], c["label"]) if key == "kind" else c[key]][0] += 1
        for c in s["missed"]:
            groups[(c[key], c["label"]) if key == "kind" else c[key]][1] += 1
        for c in s["wrong"]:
            groups[(c[key], c["label"]) if key == "kind" else c[key]][2] += 1
        bad = {k: v for k, v in groups.items() if v[1] or v[2]}
        print(f"\nerrors {title} at {threshold}:")
        for k, (n, m, w) in sorted(bad.items(), key=lambda kv: -(kv[1][1] + kv[1][2]) / kv[1][0]):
            name = f"{k[1]}/{k[0]}" if isinstance(k, tuple) else k
            print(f"  {name:<24} {m + w}/{n} wrong" + (f"  ({m} missed, {w} wrong cuts)" if m and w else ""))

    print(f"\nmissed fillers at {threshold} (rated too low):")
    for c in sorted(s["missed"], key=lambda c: c["conf"] or 0):
        print(f"  {c['conf']!s:>4}  {c['text']}")
    print(f"\nwrong cuts at {threshold} (rated too high):")
    for c in sorted(s["wrong"], key=lambda c: -(c["conf"] or 0)):
        print(f"  {c['conf']!s:>4}  {c['text']}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", choices=["dev", "test", "all"], default="dev")
    ap.add_argument("--threshold", type=int, default=LEVELS["medium"])
    ap.add_argument("--cases", type=Path, help="another cases file, scored whole and as written "
                    "(for example server/eval/real/cases.txt)")
    ap.add_argument("--isolated", action="store_true",
                    help="send each sentence as written instead of through the app's snippet code")
    args = ap.parse_args()
    try:
        if args.cases:
            report(run(load_cases("all", args.cases), isolated=True), args.threshold)
        else:
            report(run(load_cases(args.split), args.isolated), args.threshold)
    except fillers_ai.LocalModelError as e:
        sys.exit(str(e))
