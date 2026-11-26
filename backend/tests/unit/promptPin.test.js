// Phase 14 (14C-5a): pinned on main at 506fe5e, before any change to
// aiFormat.js, insight.js, report.js or aiChat.js. The hex digests and the
// fixtures in tests/fixtures/prompts-en/ were captured from the old code, so
// the English prompts and the English cache hash are proved unchanged (E2, E3).
const fs = require('fs');
const path = require('path');
const { factsHash } = require('../../src/lib/aiFormat');

const facts = { total: '287.99' };
const PINNED = {
  insight: 'b1a791da19581fad247181289d6e812fadd8bb605b2e9862e0cab1f20a03b49a',
  report: '628de59aadb2ef4a8b39720c9341e0eb4e5e66ab1dcf6e616f1d6e5b256ba28b',
  chat: '81da5290383edbdf6a2dd4d4808dcc82c23469da36b4feeff41dbabf33f78384',
};

const fixture = (name) =>
  fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'prompts-en', `${name}.txt`), 'utf8');

describe('E3: the English cache hash is unchanged', () => {
  test.each(Object.keys(PINNED))('%s: factsHash(f, m, k) equals the pinned literal', (kind) => {
    expect(factsHash(facts, 'claude-haiku-5-5', kind)).toBe(PINNED[kind]);
  });
});

describe('E2: the English prompts are unchanged (fixtures from main)', () => {
  // The constant and what the AI call actually sends for 'en' (systemFor),
  // so a later edit to localizePrompt can't change English unnoticed.
  test.each([
    ['insight', '../../src/lib/insight'],
    ['report', '../../src/lib/report'],
    ['chat', '../../src/lib/aiChat'],
  ])('%s: systemFor() and systemFor("en") equal the fixture', (name, mod) => {
    expect(require(mod).systemFor('en')).toBe(fixture(name));
    expect(require(mod).systemFor()).toBe(fixture(name));
  });

  test('insight', () => {
    expect(require('../../src/lib/insight').INSIGHT_SYSTEM).toBe(fixture('insight'));
  });
  test('report', () => {
    expect(require('../../src/lib/report').REPORT_SYSTEM).toBe(fixture('report'));
  });
  test('chat', () => {
    expect(require('../../src/lib/aiChat').CHAT_SYSTEM).toBe(fixture('chat'));
  });
});
