import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueue } from '../src/lib/queue.js';

test('20 codes in 50 ms with a slow lookup: each handled once, in order', async () => {
  const done = [];
  let active = 0;
  let overlap = false;
  const q = createQueue(async (code) => {
    if (++active > 1) overlap = true;
    await new Promise((r) => setTimeout(r, Math.random() * 5));
    done.push(code);
    active--;
  });
  for (let i = 0; i < 20; i++) q.push(`code${i}`);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(done, Array.from({ length: 20 }, (_, i) => `code${i}`));
  assert.equal(overlap, false);
});

test('a failing handler does not stop the queue, and pending codes are reported', async () => {
  const seen = [];
  const pending = [];
  const q = createQueue(async (c) => { if (c === 'bad') throw new Error('x'); seen.push(c); }, (p) => pending.push(p.length));
  q.push('a'); q.push('bad'); q.push('b');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(pending.at(-1), 0);
  assert.equal(Math.max(...pending), 3);
});
