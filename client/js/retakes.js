/**
 * retakes.js — finds lines the speaker restarted or repeated.
 *
 * The transcript is split into phrases (at pauses, sentence ends, and at
 * mid-phrase restarts). Neighbouring phrases that open with the same words,
 * or that are mostly the same words, are grouped as alternate takes of one
 * line. Nothing is cut here — the editor lets the user pick the keeper.
 */

import { normWords } from './derive.js';

const PAUSE = 0.45;            // seconds of silence that ends a phrase
const HESITATIONS = new Set(['um', 'uh', 'uhm', 'erm', 'hmm', 'mhm', 'ah']);

function splitPhrases(words, n) {
  const phrases = [];
  let from = 0;
  const close = to => { if (to >= from) phrases.push({ from, to }); from = to + 1; };
  for (let i = 0; i < words.length - 1; i++) {
    const gap = words[i + 1].start - words[i].end;
    const sentenceEnd = /[.?!]["')]?$/.test(words[i].text || '');
    if (gap >= PAUSE || sentenceEnd) { close(i); continue; }
    // Mid-phrase restart: the speaker goes back to the phrase's opening words
    // without pausing ("I think that the— I think that we should…").
    const j = i + 1, len = j - from;
    if (len >= 2 && len <= 8 && j + 1 < words.length &&
        n[j] && n[j] === n[from] && n[j + 1] === n[from + 1]) close(i);
  }
  close(words.length - 1);
  return phrases;
}

function lcs(a, b) {
  const row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = a[i - 1] === b[j - 1] ? diag + 1 : Math.max(row[j], row[j - 1]);
      diag = tmp;
    }
  }
  return row[b.length];
}

/** Is the earlier phrase `a` an abandoned or repeated attempt at `b`? */
function isRetake(a, b) {
  if (a.length < 2 || b.length < 2) return false;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  const shorter = Math.min(a.length, b.length);
  const overlap = lcs(a, b) / shorter;
  if (prefix === a.length) return true;                       // false start: a is the opening of b
  if (prefix >= 3 && (a.length <= 6 || overlap >= 0.5)) return true;
  if (prefix >= 2 && a.length <= 4) return true;
  return shorter >= 4 && overlap >= 0.7;
}

export function findRetakes(words) {
  if (words.length < 4) return [];
  const n = normWords(words);
  const phrases = splitPhrases(words, n).map(p => {
    const tokens = [];
    for (let i = p.from; i <= p.to; i++) if (n[i] && !HESITATIONS.has(n[i])) tokens.push(n[i]);
    return { ...p, tokens };
  });

  // Link each phrase to a matching phrase one or two positions later, then
  // read the links off as chains.
  const next = new Array(phrases.length).fill(-1);
  const linked = new Uint8Array(phrases.length);
  for (let i = 0; i < phrases.length; i++) {
    for (let j = i + 1; j <= i + 2 && j < phrases.length; j++) {
      if (isRetake(phrases[i].tokens, phrases[j].tokens)) { next[i] = j; linked[j] = 1; break; }
    }
  }

  const groups = [];
  for (let i = 0; i < phrases.length; i++) {
    if (next[i] < 0 || linked[i]) continue;      // only start chains at their head
    const takes = [];
    for (let k = i; k >= 0; k = next[k]) {
      const p = phrases[k];
      takes.push({
        from: p.from, to: p.to,
        start: words[p.from].start, end: words[p.to].end,
        text: words.slice(p.from, p.to + 1).map(w => w.text || w.word).join(' '),
      });
    }
    groups.push({ key: `${takes[0].from}-${takes[takes.length - 1].to}`, takes });
  }
  return groups;
}
