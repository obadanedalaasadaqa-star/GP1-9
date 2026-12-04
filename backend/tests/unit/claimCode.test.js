// Phase 17, S37: the claim code is a derived bearer secret.
const crypto = require('crypto');
const { claimCodeFor, normalizeClaimCode, hashClaimCode, claimKey, CLAIM_WINDOW_DAYS } = require('../../src/lib/claimCode');

const FORMAT = /^NXC-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/;

test('the window is 30 days, one constant', () => expect(CLAIM_WINDOW_DAYS).toBe(30));

test('format, determinism, and 1,000 ids give 1,000 distinct valid codes', () => {
  const id = crypto.randomUUID();
  expect(claimCodeFor(id)).toMatch(FORMAT);
  expect(claimCodeFor(id)).toBe(claimCodeFor(id));
  const codes = new Set(Array.from({ length: 1000 }, () => claimCodeFor(crypto.randomUUID())));
  expect(codes.size).toBe(1000);
  for (const c of codes) expect(c).toMatch(FORMAT);
});

test('its own key: not the raw secret, not the staff or the challenge key', () => {
  const secret = process.env.JWT_SECRET;
  const h = (label) => crypto.createHmac('sha256', secret).update(label).digest('hex');
  const key = claimKey();
  expect(key.toString('hex')).not.toBe(h('nexus-pos-staff'));
  expect(key.toString('hex')).not.toBe(h('nexus-login-2fa'));
  expect(key.toString('hex')).not.toBe(secret);
  // different secret, different code
  const id = crypto.randomUUID();
  const before = claimCodeFor(id);
  const old = process.env.JWT_SECRET;
  process.env.JWT_SECRET = `${old}-rotated`;
  try { expect(claimCodeFor(id)).not.toBe(before); } finally { process.env.JWT_SECRET = old; }
});

test('normalizeClaimCode: case, dashes, spaces, Arabic digits, the NXC prefix; bad text gives null', () => {
  expect(normalizeClaimCode('NXC-23456-ABCDE')).toBe('NXC-23456-ABCDE');
  expect(normalizeClaimCode('nxc-23456-abcde')).toBe('NXC-23456-ABCDE');
  expect(normalizeClaimCode('  23456 abcde ')).toBe('NXC-23456-ABCDE');
  expect(normalizeClaimCode('nxc23456abcde')).toBe('NXC-23456-ABCDE');
  expect(normalizeClaimCode('NXC-٢٣٤٥٦-ABCDE')).toBe('NXC-23456-ABCDE');
  for (const bad of ['', 'NXC-23456', 'NXC-0OIL1-ABCDE', 'NXC-23456-ABCDEF', 'https://x.test', null, 5, 'a'.repeat(50)]) {
    expect(normalizeClaimCode(bad)).toBeNull();
  }
});

test('the hash is SHA-256 hex and differs from the code', () => {
  const code = claimCodeFor(crypto.randomUUID());
  expect(hashClaimCode(code)).toMatch(/^[0-9a-f]{64}$/);
  expect(hashClaimCode(code)).not.toContain(code);
  expect(hashClaimCode(code)).toBe(crypto.createHash('sha256').update(code).digest('hex'));
});
