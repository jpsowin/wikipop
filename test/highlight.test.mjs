import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { autoHighlight, highlighted } from '../scripts/highlight.mjs';

const fb = JSON.parse(fs.readFileSync(new URL('../data/highlight-feedback.json', import.meta.url), 'utf8'));

for (const c of fb.cases) {
  test(`highlights: ${c.entry}`, () => {
    const hl = highlighted(autoHighlight(c.text));
    for (const g of c.good) assert.ok(hl.some(h => h.includes(g) || g.includes(h)), `missing "${g}" in ${JSON.stringify(hl)}`);
    for (const b of c.bad) assert.ok(!hl.some(h => h.includes(b)), `should not highlight "${b}": ${JSON.stringify(hl)}`);
  });
}

import { lintHighlight } from '../scripts/highlight.mjs';

const slides = JSON.parse(fs.readFileSync(new URL('../data/obscure-slides.json', import.meta.url), 'utf8'));
const queue = JSON.parse(fs.readFileSync(new URL('../data/featured-entries.json', import.meta.url), 'utf8'));
const upcoming = queue.slice(250, 320).map(e => e.title).filter(t => slides[t]);
const textsOf = e => [e.slide1.text, ...[e.slide2, e.slide3, ...(e.extraSlides || [])].filter(Boolean).map(s => (s.paras || []).join(' '))];

test('upcoming entries: no highlight breaks Josh\'s rules', () => {
  const problems = [];
  for (const t of upcoming) for (const tx of textsOf(slides[t])) for (const h of highlighted(tx)) {
    const bad = lintHighlight(h);
    if (bad.length) problems.push(`${t}: "${h}" (${bad.join(', ')})`);
  }
  assert.deepEqual(problems, []);
});

test('highlighter, run on entries it was not tuned on, never breaks the rules', () => {
  const tuned = new Set(['Eggnog riot', 'Icelandic Christmas book flood', 'Year 2000 problem', 'Juan Pujol García']);
  let ran = 0;
  for (const t of upcoming.filter(t => !tuned.has(t))) for (const tx of textsOf(slides[t])) {
    for (const h of highlighted(autoHighlight(tx))) { ran++; assert.deepEqual(lintHighlight(h), [], `${t}: "${h}"`); }
  }
  assert.ok(ran > 5, 'the highlighter should find something on most entries');
});

test('no curated entry anywhere highlights a bare date', () => {
  const problems = [];
  for (const [t, e] of Object.entries(slides)) for (const tx of textsOf(e)) for (const h of highlighted(tx))
    if (lintHighlight(h).includes('a bare date')) problems.push(`${t}: "${h}"`);
  assert.deepEqual(problems, []);
});
