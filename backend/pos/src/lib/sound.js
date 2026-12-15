// Scan sounds (Extra 2): short Web Audio tones, no files. Any failure is swallowed:
// no sound is better than a broken till. The mute is kept on this till.
export const SOUND_KEY = 'nx-pos-sound';

export const soundOn = (storage = globalThis.localStorage) => {
  try { return storage.getItem(SOUND_KEY) !== 'off'; } catch { return true; }
};
export const setSound = (on, storage = globalThis.localStorage) => {
  try {
    if (on) storage.removeItem(SOUND_KEY); else storage.setItem(SOUND_KEY, 'off');
  } catch { /* storage blocked */ }
};

let ctx = null;
const tone = (c, freq, start, ms) => {
  const o = c.createOscillator();
  const g = c.createGain();
  o.frequency.value = freq;
  // 10 ms fade in and out so there is no click.
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(0.15, start + 0.01);
  g.gain.setValueAtTime(0.15, start + ms / 1000 - 0.01);
  g.gain.linearRampToValueAtTime(0, start + ms / 1000);
  o.connect(g).connect(c.destination);
  o.start(start);
  o.stop(start + ms / 1000);
};

/** One high tone for a scan that worked, two low ones for a scan that failed. */
export function beep(ok) {
  try {
    if (!soundOn()) return;
    ctx ??= new globalThis.AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime;
    if (ok) tone(ctx, 880, t0, 90);
    else { tone(ctx, 220, t0, 120); tone(ctx, 220, t0 + 0.2, 120); }
  } catch { /* no audio */ }
}
