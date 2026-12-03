// S18: no raw-HTML sinks and no inline code in the POS source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const BANNED = [
  'dangerouslySetInnerHTML', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function',
];

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'fonts' ? [] : files(p);
    return /\.(jsx?|mjs|css)$/.test(name) ? [p] : [];
  });
}

test('no banned token in pos/src or pos/public', () => {
  const all = [...files(join(root, 'src')), ...files(join(root, 'public'))];
  assert.ok(all.length > 10);
  for (const f of all) {
    const text = readFileSync(f, 'utf8');
    for (const token of BANNED) assert.ok(!text.includes(token), `${token} in ${f}`);
    // A string passed to setTimeout is eval in disguise.
    assert.ok(!/setTimeout\(\s*['"`]/.test(text), `string setTimeout in ${f}`);
    // Stored values never go into a URL attribute; links are built from ids only.
    assert.ok(!/\b(src|action)=\{/.test(text), `dynamic src/action in ${f}`);
  }
});

test('index.html has no inline script, no <style> and no style=', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  for (const tag of html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g)) {
    assert.match(tag, /\bsrc="/, tag);
    assert.match(tag, /><\/script>$/, `inline code in ${tag}`);
  }
  assert.ok(!/<style\b/i.test(html));
  assert.ok(!/\sstyle=/i.test(html));
});
