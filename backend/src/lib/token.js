const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// One place that signs and checks every JWT, so the HTTP middleware and the
// Socket.IO handshake share the same rules.
//   - Session tokens: { userId, tv }, signed with JWT_SECRET, 7 days. tv is
//     the user's tokenVersion when it was signed (lib/session.js checks it).
//     Tokens from before tv existed count as version 0.
//   - Sign-in challenges (two-step sign-in): { sub, purpose, pwd }, signed
//     with a key derived from JWT_SECRET, 10 minutes. Because the keys differ,
//     a challenge can never pass as a session, and the other way round.
//   - POS staff sessions (Phase 16): { sid, bid, sv, purpose }, signed with
//     another derived key, 12 hours. sv is the staff row's tokenVersion.
//     Neither customer kind passes as a staff token, nor the other way round.

const CHALLENGE_TTL_SECONDS = 600;
const CHALLENGE_PURPOSE = 'login-2fa';

const hasUserId = (decoded) => typeof decoded?.userId === 'string' && decoded.userId.length > 0;
const isVersion = (v) => Number.isSafeInteger(v) && v >= 0;

// Throws without a valid version, so a call site that forgets it fails in
// tests instead of quietly signing version-0 tokens.
function signSession(userId, tokenVersion) {
  if (!isVersion(tokenVersion)) throw new Error('signSession needs the user\'s tokenVersion');
  return jwt.sign({ userId, tv: tokenVersion }, process.env.JWT_SECRET, { expiresIn: '7d', algorithm: 'HS256' });
}

// { userId, exp, tv } for a valid session token, otherwise null. Never throws,
// never reads the DB (lib/session.js compares tv with the user's row).
function verifySession(token) {
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    // Only session tokens carry a userId. Without this check req.userId would
    // be undefined, and Prisma drops an undefined filter (all users' rows).
    if (!hasUserId(decoded)) return null;
    // No tv: a token from before session versions, counted as version 0.
    const tv = decoded.tv === undefined ? 0 : decoded.tv;
    if (!isVersion(tv)) return null;
    return { userId: decoded.userId, exp: decoded.exp, tv };
  } catch {
    return null;
  }
}

// Computed on each call so it always follows process.env. No new secret env var.
function challengeKey() {
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update('nexus-login-2fa').digest('hex');
}

// Ties a challenge to the password hash it was issued for, without putting
// the hash in the token. A password change voids every open challenge.
function passwordTag(hash) {
  return crypto.createHmac('sha256', challengeKey()).update(String(hash)).digest('hex').slice(0, 16);
}

function signChallenge(user) {
  return jwt.sign(
    { sub: user.id, purpose: CHALLENGE_PURPOSE, pwd: passwordTag(user.password) },
    challengeKey(),
    { algorithm: 'HS256', expiresIn: CHALLENGE_TTL_SECONDS },
  );
}

// { userId, pwd } for a valid sign-in challenge, otherwise null. Never throws.
function verifyChallenge(token) {
  try {
    const decoded = jwt.verify(token, challengeKey(), { algorithms: ['HS256'] });
    if (decoded?.purpose !== CHALLENGE_PURPOSE) return null;
    if (typeof decoded.sub !== 'string' || decoded.sub.length === 0) return null;
    if (typeof decoded.pwd !== 'string' || decoded.pwd.length === 0) return null;
    return { userId: decoded.sub, pwd: decoded.pwd };
  } catch {
    return null;
  }
}

const STAFF_PURPOSE = 'pos-staff';
const nonEmpty = (v) => typeof v === 'string' && v.length > 0;

// The POS staff key, derived like challengeKey(). No new secret env var.
function staffKey() {
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update('nexus-pos-staff').digest('hex');
}

// staff: { id, businessId, tokenVersion }.
function signStaffSession(staff) {
  if (!isVersion(staff.tokenVersion)) throw new Error('signStaffSession needs the staff tokenVersion');
  return jwt.sign(
    { sid: staff.id, bid: staff.businessId, sv: staff.tokenVersion, purpose: STAFF_PURPOSE },
    staffKey(),
    { algorithm: 'HS256', expiresIn: '12h' },
  );
}

// { staffId, businessId, sv } for a valid staff token, otherwise null. Never
// throws, never reads the DB (middleware/posAuth.js checks the row).
function verifyStaffSession(token) {
  try {
    const d = jwt.verify(token, staffKey(), { algorithms: ['HS256'] });
    if (d?.purpose !== STAFF_PURPOSE || !nonEmpty(d.sid) || !nonEmpty(d.bid) || !isVersion(d.sv)) return null;
    return { staffId: d.sid, businessId: d.bid, sv: d.sv };
  } catch {
    return null;
  }
}

module.exports = {
  hasUserId, signSession, verifySession, signChallenge, verifyChallenge, passwordTag,
  signStaffSession, verifyStaffSession, CHALLENGE_TTL_SECONDS,
};
