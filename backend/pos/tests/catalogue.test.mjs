import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialList, listReducer } from '../src/lib/paging.js';

const page = (ids, nextCursor = null, total = null) => ({ items: ids.map((id) => ({ id })), nextCursor, total });

test('pages append, and the total stays from the first page', () => {
  let s = listReducer(initialList, { type: 'start', req: 1, append: false });
  s = listReducer(s, { type: 'done', req: 1, data: page(['a', 'b'], 'c1', 3) });
  s = listReducer(s, { type: 'start', req: 2, append: true });
  s = listReducer(s, { type: 'done', req: 2, data: page(['c']) });
  assert.deepEqual(s.items.map((i) => i.id), ['a', 'b', 'c']);
  assert.equal(s.total, 3);
  assert.equal(s.nextCursor, null);
  assert.equal(s.loading, false);
});

test('a new search or toggle replaces the list', () => {
  let s = listReducer(initialList, { type: 'start', req: 1, append: false });
  s = listReducer(s, { type: 'done', req: 1, data: page(['a', 'b'], 'c1', 120) });
  s = listReducer(s, { type: 'start', req: 2, append: false });
  assert.equal(s.items.length, 2, 'old rows stay until the new ones arrive');
  s = listReducer(s, { type: 'done', req: 2, data: page(['x'], null, 1) });
  assert.deepEqual(s.items.map((i) => i.id), ['x']);
  assert.equal(s.total, 1);
});

test('a reply from a cancelled request is dropped', () => {
  let s = listReducer(initialList, { type: 'start', req: 1, append: false });
  s = listReducer(s, { type: 'start', req: 2, append: false });
  const before = s;
  s = listReducer(s, { type: 'done', req: 1, data: page(['old'], null, 1) });
  assert.equal(s, before);
  s = listReducer(s, { type: 'fail', req: 1, error: new Error('x') });
  assert.equal(s, before);
  s = listReducer(s, { type: 'done', req: 2, data: page(['new'], null, 1) });
  assert.deepEqual(s.items.map((i) => i.id), ['new']);
});
