"""
filler_rules.py — the cases grammar settles without a model
-----------------------------------------------------------
Most filler candidates are not ambiguous once you look at the words next to
them and the punctuation around them:

  "right now", "some kind of", "feels like", "do you know"   -> needed
  "So, ...", "..., you know, ...", "..., I guess."            -> filler

rule() answers 'F' (filler), 'N' (needed) or None (not sure: ask the model).
On real podcast speech it decided about 6 candidates in 10 and was right on
131 of 132; the local model alone was barely better than a coin flip on the
same sentences (see server/eval/). It relies on punctuation, which Deepgram's
punctuated words provide.

To extend: add the neighbouring word to BEFORE_NEEDED / AFTER_NEEDED under the
phrase, then run server/eval/filler_eval.py on all three case files.
"""

import re
W = lambda t: re.sub(r"[^\w']", "", t).lower()
BEFORE_NEEDED = {
 "right": {"all", "the", "a", "or", "left", "get", "got", "that's", "thats", "exactly", "you're", "is", "are", "was", "be"},
 "kind of": {"what", "some", "the", "that", "this", "same", "a", "any", "every", "which", "different", "these", "those", "certain", "another", "other", "one", "no", "new", "whatever"},
 "like": {"feel", "feels", "felt", "feeling", "look", "looks", "looked", "sound", "sounds", "sounded", "seem", "seems", "seemed", "something", "things", "stuff",
          "anything", "nothing", "i", "you", "we", "they", "would", "don't", "didn't", "really", "be", "people", "someone", "much", "more", "exactly", "lot", "just", "what's", "act", "acts"},
 "so": {"think", "hope", "do", "or", "say", "guess", "suppose", "even", "not", "is", "was", "are", "be", "been", "feel", "doing", "did", "ever"},
 "well": {"as", "very", "pretty", "really", "so", "works", "work", "worked", "going", "go", "goes", "went", "done", "out", "quite", "too", "how", "it", "did", "do", "does", "fairly", "extremely", "that"},
 "just": {"only", "not", "can't", "cant", "don't", "dont", "isn't", "wasn't", "couldn't", "didn't"},
}
BEFORE_NEEDED["sort of"] = BEFORE_NEEDED["kind of"]
CLAUSE = {"do", "did", "does", "if", "as", "how", "what", "when", "once", "someone", "everyone", "people", "that", "don't", "didn't", "would", "could", "can",
          "more", "whatever", "where", "who", "before", "after", "until", "unless", "time", "because", "everything", "anything", "something", "things", "and", "let"}
for p in ("you know", "you see", "i guess", "i mean"): BEFORE_NEEDED[p] = CLAUSE - ({"and"} if p in ("i guess", "i mean", "you know") else set())
AFTER_NEEDED = {
 "right": {"now", "away", "here", "there", "after", "before", "in", "at", "next", "behind", "back", "side", "hand", "thing", "way", "time", "answer"},
 "so": {"much", "many", "far", "that", "on", "long", "called", "few", "little"},
 "well": {"known", "over", "as", "worth", "enough", "done", "being", "into", "above", "below", "beyond"},
 "or something": {"like", "else", "that", "more", "similar", "i", "you", "we", "they"},
 "or whatever": {"the", "you", "it", "they", "we", "one", "else", "is", "that", "color"},
 "you know": {"what", "how", "who", "where", "why", "about", "nothing", "anything", "the", "a", "that"},
 "you see": {"the", "a", "that", "it", "in", "here", "there", "them", "this", "what", "how"},
 "like": {"that", "this", "it"},
}
OPENERS = {"so", "well", "okay", "ok", "anyway", "i mean", "obviously", "honestly", "basically", "actually", "literally", "to be honest", "at the end of the day", "i guess", "you know"}
NEED_COMMA_TO_OPEN = {"right", "like", "really", "you see", "just"}
def rule(text):
    """'F', 'N' or None for a snippet with the target in [[brackets]]."""
    m = re.search(r"\[\[(.+?)\]\]", text)
    phrase = " ".join(W(t) for t in m.group(1).split())
    before, after = text[:m.start()].split(), text[m.end():].split()
    prev, nxt = (W(before[-1]) if before else ""), (W(after[0].lstrip(",.?!")) if after else "")
    tail = text[m.end():].lstrip()
    comma_after = tail[:1] == "," or m.group(1).rstrip('"').endswith(",")
    ends = tail[:1] in (".", "?", "!") or not tail or m.group(1).rstrip('"').endswith((".", "?", "!"))
    comma_before = bool(before) and before[-1].rstrip('"').endswith(",")
    starts = not before or before[-1].rstrip('"').endswith((".", "?", "!", "…"))
    lead = starts or (len(before) == 1 and W(before[0]) in {"and", "but", "so", "yeah", "well"})
    if not ends and nxt in AFTER_NEEDED.get(phrase, ()): return "N"
    if not comma_before and prev in BEFORE_NEEDED.get(phrase, ()): return "N"
    if comma_before and (comma_after or ends): return "F"                 # set off by commas, or trailing after a comma
    if lead and (phrase in OPENERS or (phrase in NEED_COMMA_TO_OPEN and comma_after)): return "F"
    return None


# Once rule() has taken out the structural uses above, what is left of some
# words leans one way: a leftover "kind of" or "I guess" is nearly always a
# filler, a leftover "really" or "like" nearly always is not. The model's
# rating is averaged with this lean; other words are left to the model alone.
LEAN_FILLER = {"i guess", "i mean", "kind of", "sort of", "or something", "or whatever", "obviously",
               "to be honest", "at the end of the day", "and stuff"}
LEAN_NEEDED = {"really", "so", "like", "right", "well", "you know", "you see", "okay", "ok"}


def lean(phrase):
    """75 (leans filler), 25 (leans needed) or None for a phrase rule() could not decide."""
    return 75 if phrase in LEAN_FILLER else 25 if phrase in LEAN_NEEDED else None
