import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beep, setSound, soundOn, SOUND_KEY } from '../src/lib/sound.js';

const fake = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};

test('sound is on by default; muting stores "off" and turning it on removes it', () => {
  const s = fake();
  assert.equal(soundOn(s), true);
  setSound(false, s);
  assert.equal(s.getItem(SOUND_KEY), 'off');
  assert.equal(soundOn(s), false);
  setSound(true, s);
  assert.equal(soundOn(s), true);
  assert.equal(s.m.size, 0);
});

test('blocked storage means sound on, and beep never throws without audio', () => {
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(soundOn(blocked), true);
  assert.doesNotThrow(() => setSound(false, blocked));
  assert.doesNotThrow(() => { beep(true); beep(false); });
});
