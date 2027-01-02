// Picks the phrases to highlight on an obscure slide: [[double brackets]] around the parts a reader
// should see first. Rules come from Josh's feedback (data/highlight-feedback.json, checked by
// test/highlight.test.mjs):
//   highlight what happened or what is surprising: a striking action ("smuggled in whiskey for their
//   eggnog", "turned into a riot"), effort that went nowhere ("spent 20 years fruitlessly trying"),
//   a concrete amount a reader can picture ("charged about 8 million won", "30,000 cash registers"),
//   or a plain, surprising claim ("the most popular Christmas gift is a book").
//   never highlight a person's name on its own, a technical rate ("one dollar per bit"), an age or
//   "N years overdue" modifier, a vague share ("more than a third of the cadets"), or scene-setting
//   ("how the holiday season officially begins").

const DRAMATIC = /\b(smuggl\w*|riot\w*|vanish\w*|banned|arrest\w*|stole\w*|escap\w*|exploded|killed|wrongly|refus\w*|destroyed|abandoned|forged|poison\w*)\b/i;
const STRONG_VERB = /\b(smuggl\w*|riot\w*|vanish\w*|banned|arrest\w*|stole\w*|escap\w*|invented|discover\w*|exploded|killed|survived|wrongly|refus\w*|charged|printed|offered|paid|lost|built|flood\w*|freed|fruitlessly|admitted|accus\w*|predicted|spent|tried|trying|turned into|became|renamed|disappeared|sold|bought|won|cost|gets|get|gave|hid|hidden|forced|banned|fired|abandoned|destroyed|rebuilt|rebuilt)\b/i;
const COUNT_NOUN = /(?<![\d,.])\b(?:about |nearly |over |almost |around )?\d[\d,.]*(?: (?:million|billion|thousand|hundred))? (?:[a-z-]+ ){0,2}(?:won|dollars|people|registers|visitors|chapters|words|cats|bytes|euros|pounds|yen|points|goals|houses|books|trillion|attendees|spectators|agents|records|miles|tonnes|years)\b/i;
const ROLE = /\b(double agents?|spy|spies|smugglers?|pirates?|hoax|fraud|con artist|assassin|impostor|forger|cult|heist|prank|curse|ghost|riot|feud|scam)\b/i;
const SUPER = /\b(most|biggest|largest|only|longest)\b/i;
const SOFT_SUPER = /\b(every|never|nobody|free|no one|entire)\b/i;

const PEN = [
  [/\b(per|each) (bit|byte|unit|kilobyte)\b|\$\d+ per|\bdollar per\b/i, -6],            // technical rates
  [/\b\d+-year-old\b|\b\d+ years (?:old|of age)\b/i, -5],                                // ages
  [/\b\d+ years (?:overdue|late|ago|earlier)\b/i, -5],                                    // "100 years overdue"
  [/\b(?:more than |about |nearly |almost |roughly |over )?(?:a third|a quarter|a fifth|a tenth)\b/i, -6], // vague shares
  [/\b(?:officially|begins?|kicks? off|season|history|reputation|tradition(?:al)?|known as|called)\b/i, -3], // scene-setting
  [/\b(?:in|on|during|by) (?:the )?(?:1[0-9]{3}|20[0-9]{2}|1[0-9]{2}0s)\b/i, -2],         // bare dates
];

const words = s => s.split(/\s+/).filter(Boolean);
const capRun = s => { // proper-name density, ignoring the first word of the span
  const w = words(s).slice(1).filter(x => /^[A-Z][\p{L}'’.-]+$/u.test(x));
  return words(s).length ? w.length / Math.max(1, words(s).length - 1) : 0;
};

export function clauses(sentence) {
  const parts = [];
  const re = /,\s+(?:and|but|so|while|after|when|because)\s+|,\s+|;\s+|\s+(?:and|but|so|while|because)\s+/g;
  let last = 0, m;
  while ((m = re.exec(sentence))) { parts.push(sentence.slice(last, m.index)); last = m.index + m[0].length; }
  parts.push(sentence.slice(last));
  return parts.map(p => p.trim()).filter(Boolean);
}

function scoreSpan(span, ctx) {
  let s = 0;
  if (STRONG_VERB.test(span)) s += 2;
  if (DRAMATIC.test(span)) s += 2;
  if (COUNT_NOUN.test(span)) s += 3;
  if (SUPER.test(span)) s += 4;
  if (SOFT_SUPER.test(span)) s += 1.5;
  if (/^(?:every|no|all) \w+ /i.test(span)) s += 1.5;                 // a quantified subject is part of the claim
  if (ROLE.test(span)) s += 3.5;
  if (/\bfruitlessly\b/i.test(span)) s += 3;
  if (/\b(spent|tried|trying)\b/i.test(span) && /\b(years|decades)\b/i.test(span)) s += 2;
  for (const [re, p] of PEN) if (re.test(span) || (ctx && re.test(ctx) && re.test(span))) s += p;
  if (capRun(span) > 0.5) s -= 5;
  const n = words(span).length;
  s -= 0.12 * n;                                              // prefer the tighter phrase
  if (n < 2) s -= 4;
  if (n > 11) s -= 3;
  return s;
}

export function spansOf(clause) {
  const out = [];
  let c = clause.replace(/^(?:in|on|at|during|after|before) [^,]{0,40},\s+/i, '');
  c = c.replace(/^(?:and|but|so|that|then|also)\s+/i, '').replace(/[.!?]+$/, '');
  out.push(c);                                              // the whole clause
  const v = c.match(STRONG_VERB);                           // from the strong verb to the end
  if (v && v.index > 0) {
    out.push(c.slice(v.index));
    const subj = c.slice(0, v.index).trim();
    if (words(subj).length <= 3 && SOFT_SUPER.test(subj)) out.push(c);
  }
  for (const r of c.matchAll(new RegExp(ROLE.source, 'gi'))) out.push(r[0]); // a striking noun on its own
  const n = c.match(COUNT_NOUN);                            // the amount, with a verb just before it
  if (n) {
    const before = c.slice(0, n.index).match(/((?:\w+\s+){0,1}(?:charged|paid|cost|spent|printed|offered|lost|won)\s*)$/i);
    out.push(before ? c.slice(before.index) .slice(0, before[0].length + n[0].length) : n[0]);
  }
  return [...new Set(out.map(x => x.trim()).filter(x => x.length > 3))];
}

// Returns the text with [[highlights]] added (at most `max` phrases, never overlapping).
export function autoHighlight(plainText, { max = 2, min = 3 } = {}) {
  const text = plainText.replace(/\[\[|\]\]/g, '');
  const sentences = text.match(/(?:[^.!?]|[.](?=\d)|\b(?:[A-Z]|St|Mr|Mrs|Dr|vs|c|ca)[.](?=\s))+[.!?]*/g) || [text];
  const picks = [];
  for (const sent of sentences) {
    for (const cl of clauses(sent)) {
      let best = null;
      for (const sp of spansOf(cl)) {
        const sc = scoreSpan(sp, cl);
        if (!best || sc > best.sc) best = { sp, sc };
      }
      if (best && best.sc >= min) picks.push(best);
    }
  }
  picks.sort((a, b) => b.sc - a.sc);
  let out = text;
  const used = [];
  for (const p of picks.slice(0, max)) {
    const i = out.indexOf(p.sp);
    if (i < 0 || used.some(([a, b]) => i < b && i + p.sp.length > a)) continue;
    used.push([i, i + p.sp.length]);
  }
  used.sort((a, b) => b[0] - a[0]);
  for (const [a, b] of used) out = out.slice(0, a) + '[[' + out.slice(a, b) + ']]' + out.slice(b);
  return out;
}

export const highlighted = s => [...s.matchAll(/\[\[(.+?)\]\]/g)].map(m => m[1]);

// Problems with a highlighted phrase, from Josh's feedback. An empty list means it is fine.
const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
export function lintHighlight(phrase) {
  const bad = [];
  // A date on its own is never the interesting part ("November 2006", "October 22, 1844", "in 1991").
  const bare = phrase.replace(/^(?:in|on|since|by|from|until|during|of)\s+/i, '').replace(/[.,;]$/, '');
  if (new RegExp(`^(?:(?:early|mid|late)\\s+)?(?:${MONTH}\\s+(?:\\d{1,2},?\\s+)?)?\\d{3,4}s?(?:\\s+(?:and|to|or|-|–)\\s+(?:${MONTH}\\s+)?\\d{3,4})?$|^${MONTH}\\s+\\d{1,2}(?:,\\s*\\d{4})?$`, 'i').test(bare)) bad.push('a bare date');
  if (/\b(per|each) (bit|byte|unit|kilobyte)\b|\$\d+ per|\bdollar per\b/i.test(phrase)) bad.push('technical rate');
  if (/\b\d+-year-old\b|\b\d+ years (?:old|of age)\b/i.test(phrase)) bad.push('age');
  if (/\b\d+ years (?:overdue|late)\b/i.test(phrase)) bad.push('years overdue');
  if (/\b(?:a third|a quarter|a fifth|a tenth)\b/i.test(phrase)) bad.push('vague share');
  if (/\b(?:officially|begins?|kicks? off|holiday season)\b/i.test(phrase)) bad.push('scene-setting');
  const w = phrase.split(/\s+/).filter(Boolean);
  if (w.length >= 2 && w.length <= 3 && w.every(x => /^[A-Z][\p{L}'’.-]+$/u.test(x))) bad.push('a name on its own');
  if (w.length === 1 && /^[A-Z]/.test(w[0]) && !/^\d/.test(w[0])) bad.push('a single name');
  if (w.length > 14) bad.push('too long');
  return bad;
}
