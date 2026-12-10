import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyFor } from '../src/lib/chat.js';

const turn = (i) => [{ role: 'user', text: `q${i}` }, { role: 'assistant', text: `a${i}` }];

test('empty', () => assert.deepEqual(historyFor([]), []));

test('drops a trailing unanswered question and a failed one', () => {
  const msgs = [...turn(1), { role: 'user', text: 'broke', failed: true }, { role: 'user', text: 'waiting' }];
  assert.deepEqual(historyFor(msgs), turn(1));
});

test('keeps only the last 10 messages, starting with a question and ending with an answer', () => {
  const msgs = [1, 2, 3, 4, 5, 6, 7].flatMap(turn);
  const h = historyFor(msgs);
  assert.equal(h.length, 10);
  assert.deepEqual(h[0], { role: 'user', text: 'q3' });
  assert.deepEqual(h.at(-1), { role: 'assistant', text: 'a7' });
  h.forEach((m, i) => assert.equal(m.role, i % 2 === 0 ? 'user' : 'assistant'));
});

test('cuts at code points, never inside an emoji', () => {
  const h = historyFor([{ role: 'user', text: '😀'.repeat(600) }, { role: 'assistant', text: 'ب'.repeat(2000) }]);
  assert.equal([...h[0].text].length, 500);
  assert.equal([...h[0].text].every((c) => c === '😀'), true);
  assert.equal([...h[1].text].length, 1500);
});
