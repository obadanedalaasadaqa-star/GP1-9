// S41: only the module matrix of the QR library is used, never its tag or data-URL writers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const src = new URL('../src', import.meta.url).pathname;
const files = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  if (statSync(p).isDirectory()) return n === 'fonts' ? [] : files(p);
  return /\.jsx?$/.test(n) ? [p] : [];
});

test('createSvgTag, createImgTag and createDataURL appear nowhere in pos/src', () => {
  for (const f of files(src)) {
    const text = readFileSync(f, 'utf8');
    for (const name of ['createSvgTag', 'createImgTag', 'createDataURL', 'createASCII']) assert.ok(!text.includes(name), `${name} in ${f}`);
  }
});
