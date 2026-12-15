const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { Prisma } = require('@prisma/client');
const prisma = require('../lib/prisma');
const storeKeys = require('../lib/storeKeys');
const { normalizeEmail, emailError } = require('../lib/email');
const { nameError } = require('../lib/names');
const { passwordError } = require('../lib/password');
const { normalizeLang, reqLang } = require('../lib/lang');
const { BUSINESS_CATEGORIES } = require('../lib/categories');
const { signStaffSession } = require('../lib/token');
const {
  sendEmailCode, resendWaitSeconds, checkEmailCode, checkResetCode, issueCode, waitError, CODE_TTL_SECONDS,
} = require('../lib/verification');
const { sendPasswordResetEmail, sendPasswordChangedEmail } = require('../lib/mailer');
const {
  RESET_TYPE, DEFAULT_FLOOR_MS, FORGOT_SENT, RESET_FAILED, looseEmailError, codeError, padTo, errTag,
} = require('../lib/passwordReset');
const { posAuth, ready, ownerOnly, safeStaff, safeBusiness } = require('../middleware/posAuth');
const {
  USERNAME_RE, UUID_RE, isPlainObject, cleanText, isTaxBp, parseUsername, parseSpecialty, parseItem,
  parseListQuery, encodeCursor, escapeLike, parseRecipe, parseImport,
} = require('../lib/posItems');
const { generateStoreKey, hashStoreKey } = storeKeys;
const storeAuth = require('../middleware/storeAuth');
const { parseStock } = require('../lib/posStock');
const stockQueries = require('../lib/stockQueries');
const recipeQueries = require('../lib/recipeQueries');
const posBillRoutes = require('./posBills');
const posRewardRoutes = require('./posRewards');
const posDashboardRoutes = require('./posDashboard');
const posAiRoutes = require('./posAi');
const { parseEarnRule } = require('../lib/loyalty');

// Pending-only caps (D11), except refundsPerBill and recipeIngredientsPerBill, which bound every bill (S70, S79).
const DEFAULT_POS_CAPS = { staff: 50, items: 5000, serials: 20000, bills: 500, rewards: 100, refunds: 500, refundsPerBill: 50,
  recipeIngredientsPerBill: 300, exportRows: 20000 };
const TYPES = ['retail', 'restaurant', 'services'];
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/;
const LOGIN_FAILED = 'Invalid business code, username or password.';
const SERVER_ERROR = 'Internal server error';

// A real bcrypt-12 hash of a random password, so an unknown code or username
// costs the same one compare as a wrong password (S3).
const DUMMY_HASH = bcrypt.hash(crypto.randomBytes(16).toString('hex'), 12);

const STAFF_COLS = Prisma.sql`id, "businessId", role, username, "firstName", "lastName", email, language,
  "emailVerified", active, "tokenVersion"`;
const ITEM_COLS = Prisma.sql`id, kind, name, category, "priceFils", "taxRateBp", barcode, "trackStock",
  "serialTracked", "stockMilli", "lowStockMilli", "imageUrl", favourite, active, "createdAt", "updatedAt"`;
const BUSINESS_COLS = Prisma.sql`id, code, name, type, category, specialty, status, "taxRateBp", "pricesIncludeTax",
  "loyaltyEarnPoints", "loyaltyEarnPerJd", "cashierDiscountMaxBp"`;

const safeItem = (r) => ({
  id: r.id, kind: r.kind, name: r.name, category: r.category, priceFils: r.priceFils, taxRateBp: r.taxRateBp,
  barcode: r.barcode, trackStock: r.trackStock, serialTracked: r.serialTracked, stockMilli: r.stockMilli,
  lowStockQty: r.lowStockMilli == null ? null : r.lowStockMilli / 1000, imageUrl: r.imageUrl ?? null, favourite: r.favourite, active: r.active, createdAt: r.createdAt, updatedAt: r.updatedAt,
});
const len = (s) => [...s].length;

// The constraint name of a unique violation from raw SQL (Prisma P2010 with
// PG 23505), otherwise null. Prisma's meta.message is only PG's detail line
// ("Key (cols)=(values) already exists."), so the key columns name the
// constraint. Each raw path maps only its own constraint.
const UNIQUE_KEYS = {
  'code': 'nexus_businesses_code_key',
  '\x22businessId\x22, username': 'nexus_business_staff_username_key',
  '\x22businessId\x22, barcode': 'nexus_catalog_items_barcode_key',
  '\x22businessId\x22, serial': 'nexus_item_serials_serial_key',
  '\x22businessId\x22, \x22clientId\x22': 'nexus_bills_client_key', // the refund key has the same columns (see posBills.js)
};
function uniqueViolation(err) {
  if (err?.code !== 'P2010' || err.meta?.code !== '23505') return null;
  const m = /^Key \(([^)]*)\)=/.exec(String(err.meta?.message ?? ''));
  return (m && Object.hasOwn(UNIQUE_KEYS, m[1])) ? UNIQUE_KEYS[m[1]] : null;
}

/**
 * The first row of [query] (a $queryRaw not yet awaited). For a pending
 * business the business row is locked first, in the same transaction, so two
 * parallel writes can't both pass a pending-only cap (S11).
 */
async function firstRow(query, { pending = false, bid } = {}) {
  if (!pending) return (await query)[0];
  const [, rows] = await prisma.$transaction([
    prisma.$executeRaw`SELECT 1 FROM nexus_businesses WHERE id = ${bid} FOR UPDATE`,
    query,
  ]);
  return rows[0];
}

// Async handler with a generic 500. Logs only error codes: Prisma/PG texts
// can carry input values (usernames, serials), which never reach a log (S16).
const handle = (tag, fn) => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (err) {
    console.error(`[pos] ${tag} failed`, err?.code ?? err?.name, err?.meta?.code ?? '');
    if (!res.headersSent) res.status(500).json({ error: SERVER_ERROR });
  }
};

// Router factory: every createApp() gets its own router and limiters.
// caps: overrides of DEFAULT_POS_CAPS (tests only).
module.exports = function posRoutes(limiters, { caps, getAiClient, aiCaps, productLookup, resetFloorMs = DEFAULT_FLOOR_MS } = {}) {
  const posCaps = { ...DEFAULT_POS_CAPS, ...caps };
  const router = express.Router();
  // posWrite / posWriteDay count every method except GET and HEAD; reads stay unlimited.
  const onWrites = (mw) => (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? next() : mw(req, res, next));

  // POST /api/pos/auth/register — a new business (pending), its store row and
  // its owner, in one statement. One code email per successful register.
  router.post('/auth/register', limiters.posRegister, limiters.posRegisterEmail, async (req, res) => {
    const b = isPlainObject(req.body) ? req.body : {};
    const businessName = cleanText(b.businessName);
    if (!businessName || len(businessName) > 60) {
      return res.status(400).json({ error: 'Business name must be 1 to 60 characters.' });
    }
    if (!TYPES.includes(b.type)) return res.status(400).json({ error: 'Choose a business type.' });
    // includes, never `in`: Bills and anything else are refused.
    if (!BUSINESS_CATEGORIES.includes(b.category)) return res.status(400).json({ error: 'Choose a receipt category.' });
    const specialty = parseSpecialty(b.specialty);
    if (specialty.error) return res.status(400).json({ error: specialty.error });
    const firstName = cleanText(b.firstName);
    const lastName = cleanText(b.lastName);
    const nameProblem = nameError(firstName, lastName);
    if (nameProblem) return res.status(400).json({ error: nameProblem });
    const username = parseUsername(b.username);
    if (!username) {
      return res.status(400).json({ error: 'Username must be 3 to 30 letters, numbers, dots, dashes or underscores.' });
    }
    const email = normalizeEmail(b.email);
    if (emailError(email)) return res.status(400).json({ error: emailError(email) });
    const pwError = passwordError(b.password);
    if (pwError) return res.status(400).json({ error: pwError });
    const language = normalizeLang(b.language) ?? reqLang(req);

    try {
      const hash = await bcrypt.hash(b.password, 12);
      // The store key is thrown away at once: only its hash is written (S15).
      const keyHash = storeKeys.hashStoreKey(storeKeys.generateStoreKey());
      const insert = (code) => prisma.$queryRaw`
        WITH st AS (
          INSERT INTO nexus_stores (name, category, "apiKeyHash")
          VALUES (${businessName}, ${b.category}, ${keyHash})
          RETURNING id
        ), biz AS (
          INSERT INTO nexus_businesses (code, name, type, category, specialty, "storeId")
          SELECT ${code}, ${businessName}, ${b.type}, ${b.category}, ${specialty.value}::text, st.id FROM st
          RETURNING ${BUSINESS_COLS}
        ), o AS (
          INSERT INTO nexus_business_staff
            ("businessId", role, username, email, password, "firstName", "lastName", language)
          SELECT biz.id, 'owner', ${username}, ${email}, ${hash}, ${firstName}, ${lastName}, ${language} FROM biz
          RETURNING ${STAFF_COLS}
        )
        SELECT row_to_json(biz) AS business, row_to_json(o) AS staff FROM biz, o`;
      let rows;
      try {
        rows = await insert(storeKeys.generateBusinessCode());
      } catch (err) {
        // 729 million codes, so a clash is rare: one retry with a new code.
        if (uniqueViolation(err) !== 'nexus_businesses_code_key') throw err;
        rows = await insert(storeKeys.generateBusinessCode());
      }
      const { business, staff } = rows[0];
      await sendEmailCode(staff, { staff: true });
      res.status(201).json({ token: signStaffSession(staff), staff: safeStaff(staff), business: safeBusiness(business) });
    } catch (err) {
      console.error('[pos/register] failed', err?.code ?? err?.name, err?.meta?.code ?? '');
      res.status(500).json({ error: 'Registration failed. Please try again.' });
    }
  });

  // POST /api/pos/auth/login — business code + username + password, the same
  // 401 for every miss after exactly one bcrypt compare (S3).
  router.post('/auth/login', limiters.posLogin, async (req, res) => {
    const { businessCode, username, password } = isPlainObject(req.body) ? req.body : {};
    if (typeof businessCode !== 'string' || typeof username !== 'string' || typeof password !== 'string'
      || !businessCode.trim() || !username.trim() || !password) {
      return res.status(400).json({ error: 'Business code, username and password are required.' });
    }
    const code = businessCode.trim().toUpperCase();
    const user = username.trim().toLowerCase();
    try {
      const rows = CODE_RE.test(code) && USERNAME_RE.test(user)
        ? await prisma.$queryRaw`
            SELECT row_to_json(s) AS staff, row_to_json(b) AS business
              FROM nexus_businesses b
              JOIN nexus_business_staff s ON s."businessId" = b.id AND s.username = ${user}
             WHERE b.code = ${code}`
        : [];
      const row = rows[0]?.staff.active ? rows[0] : null;
      const ok = await bcrypt.compare(password, row?.staff.password ?? await DUMMY_HASH);
      if (!row || !ok) return res.status(401).json({ error: LOGIN_FAILED });
      res.json({ token: signStaffSession(row.staff), staff: safeStaff(row.staff), business: safeBusiness(row.business) });
    } catch (err) {
      console.error('[pos/login] failed', err?.code ?? err?.name);
      res.status(500).json({ error: 'Login failed. Please try again.' });
    }
  });

  // The one forgot answer: the same bytes for every case (S133).
  const FORGOT_BODY = { message: FORGOT_SENT, expiresInSeconds: CODE_TTL_SECONDS };
  const BIZ_CODE_ERROR = 'Enter your business code.';
  // Business code (any case, trimmed) or null.
  const cleanBizCode = (raw) => {
    const c = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    return CODE_RE.test(c) ? c : null;
  };
  // The active owner of a business by code + email (owner emails aren't unique across businesses, S131).
  const findOwner = async (code, email) => (await prisma.$queryRaw`
    SELECT row_to_json(s) AS staff, row_to_json(b) AS business
      FROM nexus_businesses b
      JOIN nexus_business_staff s ON s."businessId" = b.id AND s.role = 'owner' AND s.email = ${normalizeEmail(email)} AND s.active
     WHERE b.code = ${code}`)[0] ?? null;

  // POST /api/pos/auth/forgot-password { businessCode, email } — no auth, so never 401 (S130).
  router.post('/auth/forgot-password', limiters.posForgotIp, limiters.posForgotEmail, limiters.posForgotEmailDay, async (req, res) => {
    const b = isPlainObject(req.body) ? req.body : {};
    const code = cleanBizCode(b.businessCode);
    if (!code) return res.status(400).json({ error: BIZ_CODE_ERROR });
    const emailProblem = looseEmailError(b.email);
    if (emailProblem) return res.status(400).json({ error: emailProblem });
    const started = Date.now();
    try {
      const found = await findOwner(code, b.email);
      if (found) {
        const owner = found.staff;
        // { waitSeconds } (a code went out under a minute ago): do nothing.
        const r = await issueCode(owner.id, RESET_TYPE, { email: owner.email, staff: true });
        // The stored address, never the typed one; not awaited.
        if (r.code) {
          sendPasswordResetEmail(owner.email, owner.firstName, r.code, owner.language)
            .catch((err) => console.error('[pos/forgot] send failed', owner.id, errTag(err)));
        }
      }
    } catch (err) {
      console.error('[pos/forgot] failed', errTag(err));
    }
    await padTo(started, resetFloorMs);
    res.json(FORGOT_BODY);
  });

  // POST /api/pos/auth/reset-password { businessCode, email, code, newPassword } — new password, ends every
  // older session, signs in. One 400 for every failure, never 401.
  router.post('/auth/reset-password', limiters.posResetIp, limiters.posResetEmail, async (req, res) => {
    const b = isPlainObject(req.body) ? req.body : {};
    // All checks before any DB read, so a bad body never uses up a code try.
    const bizCode = cleanBizCode(b.businessCode);
    if (!bizCode) return res.status(400).json({ error: BIZ_CODE_ERROR });
    const problem = looseEmailError(b.email) ?? codeError(b.code) ?? passwordError(b.newPassword);
    if (problem) return res.status(400).json({ error: problem });
    const started = Date.now();
    let owner;
    try {
      const found = await findOwner(bizCode, b.email);
      owner = found?.staff;
      if (!owner || !(await checkResetCode(owner.id, owner.email, b.code, { staff: true }))) {
        await padTo(started, resetFloorMs);
        return res.status(400).json({ error: RESET_FAILED });
      }
      const hash = await bcrypt.hash(b.newPassword, 12);
      // Typing a code sent to this address proves the inbox, so the email counts as verified.
      const [row] = await prisma.$queryRaw`
        UPDATE nexus_business_staff
           SET password = ${hash}, "tokenVersion" = "tokenVersion" + 1, "emailVerified" = true, "updatedAt" = NOW()
         WHERE id = ${owner.id} AND role = 'owner'
        RETURNING ${STAFF_COLS}`;
      sendPasswordChangedEmail(row.email, row.firstName, row.language)
        .catch((err) => console.error('[pos/reset] notice failed', row.id, errTag(err)));
      res.json({ token: signStaffSession(row), staff: safeStaff(row), business: safeBusiness(found.business) });
    } catch (err) {
      console.error('[pos/reset]', owner?.id ?? '-', errTag(err));
      res.status(500).json({ error: 'Reset failed. Please try again.' });
    }
  });

  // Everything below needs a staff session. Writes pass the per-staff and the
  // pending-only per-business limiters (S10a).
  router.use(posAuth, onWrites(limiters.posWrite), onWrites(limiters.posWriteDay));
  // Phase 17: catalog, customer lookup, bills (own file; shares posAuth and the write limiters).
  router.use(posBillRoutes(limiters, { posCaps, handle, uniqueViolation }));
  // Phase 18: rewards (owner writes, staff reads).
  router.use(posRewardRoutes({ posCaps, handle }));
  // Phase 19: the owner's dashboard.
  router.use(posDashboardRoutes(limiters, { handle, posCaps }));
  // Phase 22: business AI. aiCaps.business only comes from createApp options (tests), never env or a request.
  router.use(posAiRoutes(limiters, { getAiClient, caps: aiCaps?.business }));

  // Answers "already verified" and the resend wait before posSendCode, so they
  // don't use up the hourly cap (like sendCodePrecheck in user.js).
  const sendPrecheck = handle('send-code', async (req, res, next) => {
    if (req.staff.emailVerified) return res.status(400).json({ error: 'Email is already verified.' });
    const waitSeconds = await resendWaitSeconds(req.staff.id, 'email', { staff: true });
    if (waitSeconds > 0) return res.status(429).json(waitError(waitSeconds));
    next();
  });

  // POST /api/pos/auth/send-code — owners only (S5): cashiers have no email.
  router.post('/auth/send-code', ownerOnly, sendPrecheck, limiters.posSendCode, handle('send-code', async (req, res) => {
    const result = await sendEmailCode(req.staff, { staff: true });
    if (result.waitSeconds) return res.status(429).json(waitError(result.waitSeconds));
    if (result.error) return res.status(502).json({ error: result.error });
    res.json({ message: 'Code sent.' });
  }));

  // POST /api/pos/auth/verify-email — { code }
  router.post('/auth/verify-email', ownerOnly, limiters.posVerifyCode, handle('verify-email', async (req, res) => {
    const code = req.body?.code;
    if ((typeof code !== 'string' && typeof code !== 'number') || !/^\d{6}$/.test(String(code).trim())) {
      return res.status(400).json({ error: 'Enter the 6-digit code.' });
    }
    const result = await checkEmailCode(req.staff.id, code, { staff: true });
    if (result.problem) return res.status(400).json({ error: result.problem });
    // Only verifies the address the code was sent to.
    const rows = result.email === null ? [] : await prisma.$queryRaw`
      UPDATE nexus_business_staff SET "emailVerified" = true, "updatedAt" = NOW()
       WHERE id = ${req.staff.id} AND email = ${result.email}
      RETURNING ${STAFF_COLS}`;
    if (!rows[0]) {
      return res.status(400).json({ error: 'This code was sent to a different address. Tap "Resend code" for a new one.' });
    }
    res.json({ staff: safeStaff(rows[0]) });
  }));

  // PATCH /api/pos/auth/password { currentPassword, newPassword } — owner only. A wrong current password is a
  // 400, never a 401: the till signs out on any 401 (S138).
  router.patch('/auth/password', ready, ownerOnly, limiters.posPassword, handle('password', async (req, res) => {
    const { currentPassword, newPassword } = isPlainObject(req.body) ? req.body : {};
    if (typeof currentPassword !== 'string' || !currentPassword || typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ error: 'Current and new password are required.' });
    }
    const pwError = passwordError(newPassword);
    if (pwError) return res.status(400).json({ error: pwError });
    if (newPassword === currentPassword) return res.status(400).json({ error: 'New password must be different from the current one.' });
    const [cur] = await prisma.$queryRaw`SELECT password FROM nexus_business_staff WHERE id = ${req.staff.id}`;
    if (!cur || !(await bcrypt.compare(currentPassword, cur.password))) {
      return res.status(400).json({ error: 'Current password is incorrect.', code: 'wrong_password' });
    }
    const hash = await bcrypt.hash(newPassword, 12);
    // A reset code mailed before the change must not undo it.
    const [rows] = await prisma.$transaction([
      prisma.$queryRaw`
        UPDATE nexus_business_staff SET password = ${hash}, "tokenVersion" = "tokenVersion" + 1, "updatedAt" = NOW()
         WHERE id = ${req.staff.id} AND role = 'owner'
        RETURNING ${STAFF_COLS}`,
      prisma.$executeRaw`DELETE FROM nexus_staff_codes WHERE "staffId" = ${req.staff.id} AND type = ${RESET_TYPE}`,
    ]);
    res.json({ token: signStaffSession(rows[0]), staff: safeStaff(rows[0]) });
  }));

  // GET /api/pos/me — the only route a suspended business may call (S4).
  router.get('/me', (req, res) => {
    res.json({ staff: safeStaff(req.staff), business: safeBusiness(req.business) });
  });

  // PATCH /api/pos/business — { name?, specialty?, taxRateBp?, pricesIncludeTax?, loyaltyEarnPoints?, loyaltyEarnPerJd?, cashierDiscountMaxBp? }
  router.patch('/business', ready, ownerOnly, handle('business', async (req, res) => {
    const b = req.body;
    if (!isPlainObject(b)) return res.status(400).json({ error: 'Invalid request.' });
    const sets = [];
    let name;
    if (b.name !== undefined) {
      name = cleanText(b.name);
      if (!name || len(name) > 60) return res.status(400).json({ error: 'Business name must be 1 to 60 characters.' });
      sets.push(Prisma.sql`name = ${name}`);
    }
    if (b.specialty !== undefined) {
      const sp = parseSpecialty(b.specialty);
      if (sp.error) return res.status(400).json({ error: sp.error });
      sets.push(Prisma.sql`specialty = ${sp.value}::text`);
    }
    if (b.taxRateBp !== undefined) {
      if (!isTaxBp(b.taxRateBp)) return res.status(400).json({ error: 'Tax rate must be between 0% and 100%.' });
      sets.push(Prisma.sql`"taxRateBp" = ${b.taxRateBp}::int`);
    }
    if (b.pricesIncludeTax !== undefined) {
      if (typeof b.pricesIncludeTax !== 'boolean') return res.status(400).json({ error: 'Invalid request.' });
      sets.push(Prisma.sql`"pricesIncludeTax" = ${b.pricesIncludeTax}`);
    }
    if (b.cashierDiscountMaxBp !== undefined) {
      if (!Number.isSafeInteger(b.cashierDiscountMaxBp) || b.cashierDiscountMaxBp < 0 || b.cashierDiscountMaxBp > 10000) {
        return res.status(400).json({ error: 'The cashier discount limit must be between 0% and 100%.' });
      }
      sets.push(Prisma.sql`"cashierDiscountMaxBp" = ${b.cashierDiscountMaxBp}::int`);
    }
    const rule = parseEarnRule(b);
    if (rule.error) return res.status(400).json({ error: rule.error });
    for (const [col, v] of Object.entries(rule.data)) sets.push(Prisma.sql`${Prisma.raw(`"${col}"`)} = ${v}::int`);
    if (sets.length === 0) return res.status(400).json({ error: 'Nothing to change.' });
    // A new name also renames the linked store row (its id from the session, never input).
    const renameStore = name === undefined ? Prisma.empty : Prisma.sql`, st AS (
      UPDATE nexus_stores SET name = ${name} WHERE id = ${req.business.storeId} RETURNING 1
    )`;
    const rows = await prisma.$queryRaw`
      WITH biz AS (
        UPDATE nexus_businesses SET ${Prisma.join(sets)}, "updatedAt" = NOW()
         WHERE id = ${req.staff.businessId}
        RETURNING ${BUSINESS_COLS}
      )${renameStore}
      SELECT * FROM biz`;
    res.json({ business: safeBusiness(rows[0]) });
  }));

  // GET /api/pos/staff — owner first, then by join date.
  router.get('/staff', ready, ownerOnly, handle('staff', async (req, res) => {
    const rows = await prisma.$queryRaw`
      SELECT ${STAFF_COLS} FROM nexus_business_staff
       WHERE "businessId" = ${req.staff.businessId}
       ORDER BY (role = 'owner') DESC, "createdAt", id`;
    res.json({ staff: rows.map(safeStaff) });
  }));

  // POST /api/pos/staff — a cashier: username + password, no email (no mail sent).
  router.post('/staff', ready, ownerOnly, handle('staff/add', async (req, res) => {
    const b = isPlainObject(req.body) ? req.body : {};
    const firstName = cleanText(b.firstName);
    const lastName = cleanText(b.lastName);
    const nameProblem = nameError(firstName, lastName);
    if (nameProblem) return res.status(400).json({ error: nameProblem });
    const username = parseUsername(b.username);
    if (!username) {
      return res.status(400).json({ error: 'Username must be 3 to 30 letters, numbers, dots, dashes or underscores.' });
    }
    const pwError = passwordError(b.password); // S27
    if (pwError) return res.status(400).json({ error: pwError });

    const bid = req.staff.businessId;
    const pending = req.business.status === 'pending';
    const hash = await bcrypt.hash(b.password, 12);
    let row;
    try {
      row = await firstRow(prisma.$queryRaw`
        INSERT INTO nexus_business_staff ("businessId", role, username, password, "firstName", "lastName", language)
        SELECT ${bid}, 'cashier', ${username}, ${hash}, ${firstName}, ${lastName}, ${reqLang(req)}
         WHERE NOT ${pending}::boolean
            OR (SELECT count(*) FROM nexus_business_staff WHERE "businessId" = ${bid}) < ${posCaps.staff}::int
        RETURNING ${STAFF_COLS}`, { pending, bid });
    } catch (err) {
      if (uniqueViolation(err) === 'nexus_business_staff_username_key') {
        return res.status(409).json({ error: 'This username is already taken in your business.' });
      }
      throw err;
    }
    if (!row) return res.status(409).json({ error: 'A business can have up to 50 staff.' });
    res.status(201).json({ staff: safeStaff(row) });
  }));

  // PATCH /api/pos/staff/:id — { active?, password? } for a cashier. Deactivate
  // and a new password end the cashier's sessions (tokenVersion + 1, same UPDATE).
  router.patch('/staff/:id', ready, ownerOnly, handle('staff/edit', async (req, res) => {
    const b = req.body;
    if (!isPlainObject(b) || (b.active !== undefined && typeof b.active !== 'boolean')) {
      return res.status(400).json({ error: 'Invalid request.' });
    }
    if (b.active === undefined && b.password === undefined) return res.status(400).json({ error: 'Nothing to change.' });
    // Checked before the UPDATE: a weak password changes nothing (S27).
    if (b.password !== undefined) {
      const pwError = passwordError(b.password);
      if (pwError) return res.status(400).json({ error: pwError });
    }
    const { id } = req.params;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Staff member not found.' });
    const bid = req.staff.businessId;
    const hash = b.password === undefined ? null : await bcrypt.hash(b.password, 12);
    const active = b.active ?? null;
    const rows = await prisma.$queryRaw`
      UPDATE nexus_business_staff
         SET active = COALESCE(${active}::boolean, active),
             password = COALESCE(${hash}::text, password),
             "tokenVersion" = "tokenVersion"
               + CASE WHEN ${active}::boolean IS FALSE OR ${hash}::text IS NOT NULL THEN 1 ELSE 0 END,
             "updatedAt" = NOW()
       WHERE id = ${id} AND "businessId" = ${bid} AND role = 'cashier'
      RETURNING ${STAFF_COLS}`;
    if (rows[0]) return res.json({ staff: safeStaff(rows[0]) });
    const owner = await prisma.$queryRaw`
      SELECT 1 FROM nexus_business_staff WHERE id = ${id} AND "businessId" = ${bid} AND role = 'owner'`;
    if (owner.length) return res.status(400).json({ error: "The owner can't be changed here." });
    res.status(404).json({ error: 'Staff member not found.' });
  }));

  // GET /api/pos/items — one keyset page (name, id) of the business's items,
  // searchable on the server; ?barcode= is the exact lookup for scanner Enter.
  router.get('/items', ready, handle('items', async (req, res) => {
    const p = parseListQuery(req.query);
    if (p.error) return res.status(400).json({ error: p.error });
    const bid = req.staff.businessId;
    if (p.barcode) {
      const rows = await prisma.$queryRaw`
        SELECT ${ITEM_COLS} FROM nexus_catalog_items WHERE "businessId" = ${bid} AND barcode = ${p.barcode}`;
      return res.json({ items: rows.map(safeItem), nextCursor: null, total: rows.length });
    }
    const like = p.q && `%${escapeLike(p.q)}%`;
    const filter = Prisma.sql`"businessId" = ${bid} AND active = ${!p.archived}${p.kind
      ? Prisma.sql` AND kind = ${p.kind}` : Prisma.empty}${p.q
      ? Prisma.sql` AND (name ILIKE ${like} OR category ILIKE ${like} OR barcode LIKE ${`${escapeLike(p.q)}%`})`
      : Prisma.empty}`;
    const after = p.cursor ? Prisma.sql` AND (name, id) > (${p.cursor.name}, ${p.cursor.id})` : Prisma.empty;
    const [rows, counted] = await Promise.all([
      prisma.$queryRaw`
        SELECT ${ITEM_COLS} FROM nexus_catalog_items WHERE ${filter}${after}
         ORDER BY name, id LIMIT ${p.limit + 1}`,
      // The total only on the first page.
      p.cursor ? null : prisma.$queryRaw`SELECT count(*)::int AS n FROM nexus_catalog_items WHERE ${filter}`,
    ]);
    const items = rows.slice(0, p.limit);
    const last = items[items.length - 1];
    res.json({
      items: items.map(safeItem),
      nextCursor: rows.length > p.limit ? encodeCursor(last.name, last.id) : null,
      total: counted ? counted[0].n : null,
    });
  }));

  // GET /api/pos/items/:id — active or archived (deep links).
  router.get('/items/:id', ready, handle('item', async (req, res) => {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Item not found.' });
    const rows = await prisma.$queryRaw`
      SELECT ${ITEM_COLS} FROM nexus_catalog_items WHERE id = ${req.params.id} AND "businessId" = ${req.staff.businessId}`;
    if (!rows[0]) return res.status(404).json({ error: 'Item not found.' });
    res.json({ item: safeItem(rows[0]) });
  }));

  // POST /api/pos/items/import — { items: [{ name, category?, priceFils, taxRateBp?, barcode? }] }, all or none.
  // app.js already ran posAuth, ready, ownerOnly and posImport and read the body (S114); the cap
  // check always locks the business row first, for every business (S115).
  router.post('/items/import', ready, ownerOnly, handle('items/import', async (req, res) => {
    const p = parseImport(req.body);
    if (p.error) return res.status(400).json(p.index === undefined ? { error: p.error } : { error: p.error, index: p.index });
    const bid = req.staff.businessId;
    const cap = posCaps.items;
    // The rows go in as one JSON text, so nulls (no barcode, group or tax) need no array typing.
    const row = await firstRow(prisma.$queryRaw`
      WITH x AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(p.rows)}::jsonb)
                      AS x(name text, category text, price int, tax int, barcode text)),
      ok AS (SELECT (SELECT count(*) FROM nexus_catalog_items WHERE "businessId" = ${bid})
             + (SELECT count(*) FROM x WHERE barcode IS NULL
                 OR NOT EXISTS (SELECT 1 FROM nexus_catalog_items WHERE "businessId" = ${bid} AND barcode = x.barcode))
             <= ${cap}::int AS ok),
      ins AS (
        INSERT INTO nexus_catalog_items ("businessId", name, category, "priceFils", "taxRateBp", barcode)
        SELECT ${bid}, name, category, price, tax, barcode FROM x
         WHERE (SELECT ok FROM ok)
        ON CONFLICT ("businessId", barcode) WHERE barcode IS NOT NULL DO NOTHING
        RETURNING 1)
      SELECT (SELECT ok FROM ok) AS ok, (SELECT count(*)::int FROM ins) AS created`, { pending: true, bid });
    if (!row.ok) return res.status(409).json({ error: 'A business can have up to 5,000 items.' });
    const skipped = p.rows.length - row.created;
    console.log(`[pos] import ${bid} created=${row.created} skipped=${skipped}`);
    res.status(201).json({ created: row.created, skipped });
  }));

  // GET /api/pos/product-lookup?barcode= — Open Food Facts name and photo for the add form. Always 200;
  // a bad code, a miss and an outage all give { product: null } (S109). Outside /items/ on purpose.
  router.get('/product-lookup', ready, ownerOnly, limiters.posLookup, handle('lookup', async (req, res) => {
    const code = req.query.barcode;
    const product = typeof code === 'string' && /^[0-9]{8,14}$/.test(code) ? await productLookup(code) : null;
    res.json({ product });
  }));

  // POST /api/pos/business/store-key — a new store key for the receipt API, shown once (S107, S108).
  router.post('/business/store-key', ready, ownerOnly, handle('store-key', async (req, res) => {
    const storeKey = generateStoreKey();
    const rows = await prisma.$queryRaw`
      UPDATE nexus_stores SET "apiKeyHash" = ${hashStoreKey(storeKey)} WHERE id = ${req.business.storeId} RETURNING id`;
    if (!rows[0]) return res.status(500).json({ error: SERVER_ERROR });
    storeAuth.forget(rows[0].id);
    console.log(`[pos] store-key ${req.staff.businessId}`);
    res.status(201).json({ storeKey });
  }));

  // POST /api/pos/items
  router.post('/items', ready, ownerOnly, handle('items/add', async (req, res) => {
    const parsed = parseItem(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const d = parsed.data;
    const bid = req.staff.businessId;
    const pending = req.business.status === 'pending';
    let row;
    try {
      row = await firstRow(prisma.$queryRaw`
        INSERT INTO nexus_catalog_items
          ("businessId", kind, name, category, "priceFils", "taxRateBp", barcode, "trackStock", "serialTracked", "lowStockMilli", "imageUrl", favourite)
        SELECT ${bid}, ${d.kind}::text, ${d.name}, ${d.category}::text, ${d.priceFils}::int, ${d.taxRateBp}::int, ${d.barcode}::text,
               ${d.trackStock}::boolean, ${d.serialTracked}::boolean, ${d.lowStockQty === null ? null : d.lowStockQty * 1000}::int,
               ${d.imageUrl}::text, ${d.favourite}::boolean
         WHERE NOT ${pending}::boolean
            OR (SELECT count(*) FROM nexus_catalog_items WHERE "businessId" = ${bid}) < ${posCaps.items}::int
        RETURNING ${ITEM_COLS}`, { pending, bid });
    } catch (err) {
      if (uniqueViolation(err) === 'nexus_catalog_items_barcode_key') {
        return res.status(409).json({ error: 'This barcode is already used by another item.' });
      }
      throw err;
    }
    if (!row) return res.status(409).json({ error: 'A business can have up to 5,000 items.' });
    res.status(201).json({ item: safeItem(row) });
  }));

  // PATCH /api/pos/items/:id — partial item body + active (archive/restore).
  router.patch('/items/:id', ready, ownerOnly, handle('items/edit', async (req, res) => {
    const parsed = parseItem(req.body, { partial: true });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const { id } = req.params;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Item not found.' });
    const d = parsed.data;
    const COLS = {
      name: (v) => Prisma.sql`name = ${v}`,
      category: (v) => Prisma.sql`category = ${v}::text`,
      priceFils: (v) => Prisma.sql`"priceFils" = ${v}::int`,
      taxRateBp: (v) => Prisma.sql`"taxRateBp" = ${v}::int`,
      barcode: (v) => Prisma.sql`barcode = ${v}::text`,
      trackStock: (v) => Prisma.sql`"trackStock" = ${v}::boolean`,
      serialTracked: (v) => Prisma.sql`"serialTracked" = ${v}::boolean`,
      lowStockQty: (v) => Prisma.sql`"lowStockMilli" = ${v === null ? null : v * 1000}::int`,
      imageUrl: (v) => Prisma.sql`"imageUrl" = ${v}::text`,
      favourite: (v) => Prisma.sql`favourite = ${v}::boolean`,
      active: (v) => Prisma.sql`active = ${v}::boolean`,
    };
    const sets = Object.entries(d).map(([k, v]) => COLS[k](v));
    // Stock tracking only changes while stock is 0 (checked in the same UPDATE).
    const guard = Prisma.sql`${d.trackStock === undefined ? Prisma.empty
      : Prisma.sql` AND ("stockMilli" = 0 OR "trackStock" = ${d.trackStock}::boolean)`}${d.serialTracked === undefined
      ? Prisma.empty : Prisma.sql` AND ("stockMilli" = 0 OR "serialTracked" = ${d.serialTracked}::boolean)`}${d.trackStock === true
      || d.serialTracked === true || (d.lowStockQty ?? null) !== null ? Prisma.sql` AND kind = 'product'` : Prisma.empty}`;
    const bid = req.staff.businessId;
    let rows;
    try {
      rows = await prisma.$queryRaw`
        UPDATE nexus_catalog_items SET ${Prisma.join(sets)}, "updatedAt" = NOW()
         WHERE id = ${id} AND "businessId" = ${bid}${guard}
        RETURNING ${ITEM_COLS}`;
    } catch (err) {
      if (uniqueViolation(err) === 'nexus_catalog_items_barcode_key') {
        return res.status(409).json({ error: 'This barcode is already used by another item.' });
      }
      throw err;
    }
    if (rows[0]) return res.json({ item: safeItem(rows[0]) });
    const found = await prisma.$queryRaw`SELECT kind FROM nexus_catalog_items WHERE id = ${id} AND "businessId" = ${bid}`;
    if (found[0]?.kind === 'menu_item') return res.status(400).json({ error: "Menu items don't keep stock. Their recipe does." });
    if (found[0]?.kind === 'service') return res.status(400).json({ error: "Services don't keep stock." });
    if (found.length) return res.status(409).json({ error: 'Stock tracking can only change when stock is 0.' });
    res.status(404).json({ error: 'Item not found.' });
  }));

  // GET /api/pos/items/:id/recipe — a product has none ([]). One 404 for a bad, unknown or foreign id (S76).
  router.get('/items/:id/recipe', ready, handle('recipe', async (req, res) => {
    const { id } = req.params;
    const bid = req.staff.businessId;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Item not found.' });
    const found = await prisma.$queryRaw`SELECT 1 FROM nexus_catalog_items WHERE id = ${id} AND "businessId" = ${bid}`;
    if (!found.length) return res.status(404).json({ error: 'Item not found.' });
    res.json({ recipe: await recipeQueries.readRecipe(bid, id) });
  }));

  // PUT /api/pos/items/:id/recipe — { lines: [{ itemId, qty }] } replaces the whole recipe.
  router.put('/items/:id/recipe', ready, ownerOnly, handle('recipe/save', async (req, res) => {
    const parsed = parseRecipe(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const { id } = req.params;
    const bid = req.staff.businessId;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Item not found.' });
    const row = await recipeQueries.saveRecipe({ bid, id, ids: parsed.ids, qtyMilli: parsed.qtyMilli });
    if (row.notFound) return res.status(404).json({ error: 'Item not found.' });
    if (row.notMenu) return res.status(409).json({ error: 'Only menu items have a recipe.', code: 'not_menu_item' });
    if (row.badIds) {
      return res.status(409).json({
        error: 'Ingredients must be active stock items of this business, tracked and without serial numbers.',
        code: 'bad_ingredient', itemIds: row.badIds,
      });
    }
    res.json({ recipe: await recipeQueries.readRecipe(bid, id) });
  }));

  // POST /api/pos/items/:id/stock — restock / count / add serials / remove serials.
  router.post('/items/:id/stock', ready, ownerOnly, handle('stock', async (req, res) => {
    const parsed = parseStock(req.body);
    if (parsed.error) {
      return res.status(400).json(parsed.serials ? { error: parsed.error, serials: parsed.serials } : { error: parsed.error });
    }
    const { id } = req.params;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Item not found.' });
    const d = parsed.data;
    const bid = req.staff.businessId;
    const pending = req.business.status === 'pending';
    const args = { bid, itemId: id, staffId: req.staff.id, note: d.note };
    let row;
    try {
      if (d.mode === 'restock') row = await firstRow(stockQueries.restock({ ...args, qtyMilli: d.qtyMilli }));
      else if (d.mode === 'count') row = await firstRow(stockQueries.count({ ...args, countedMilli: d.countedMilli }));
      else if (d.mode === 'removeSerials') row = await firstRow(stockQueries.removeSerials({ ...args, serials: d.serials }));
      else {
        row = await firstRow(stockQueries.restockSerials({
          ...args, serials: d.serials, pending, serialCap: posCaps.serials,
        }), { pending, bid });
      }
    } catch (err) {
      // A parallel restock added one of these serials first.
      if (d.mode === 'restockSerials' && uniqueViolation(err) === 'nexus_item_serials_serial_key') {
        const taken = await prisma.$queryRaw`
          SELECT serial FROM nexus_item_serials
           WHERE "businessId" = ${bid} AND serial = ANY(${d.serials}::text[]) ORDER BY serial`;
        return res.status(409).json({ error: 'Some serial numbers already exist.', serials: taken.map((t) => t.serial) });
      }
      throw err;
    }
    if (!row.found) return res.status(404).json({ error: 'Item not found.' });
    if (row.wrongType) return res.status(400).json({ error: "This kind of stock change doesn't fit this item." });
    if (row.dups?.length) return res.status(409).json({ error: 'Some serial numbers already exist.', serials: row.dups });
    if (row.missing?.length) {
      return res.status(409).json({ error: 'Some serial numbers are not in stock.', serials: row.missing });
    }
    if (row.capHit) return res.status(409).json({ error: 'This business has reached the serial number limit.' });
    if (row.outOfRange) return res.status(400).json({ error: 'Stock must stay between -1,000,000 and 1,000,000.' });
    res.json({ item: safeItem(row) });
  }));

  // GET /api/pos/items/:id/movements — the last 100 ledger rows.
  router.get('/items/:id/movements', ready, handle('movements', async (req, res) => {
    const { id } = req.params;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Item not found.' });
    const bid = req.staff.businessId;
    const [item, rows] = await Promise.all([
      prisma.$queryRaw`SELECT 1 FROM nexus_catalog_items WHERE id = ${id} AND "businessId" = ${bid}`,
      prisma.$queryRaw`
        SELECT m.kind, m."qtyMilli", s.serial, st."firstName" || ' ' || st."lastName" AS "staffName",
               m.note, m."createdAt"
          FROM nexus_stock_movements m
          JOIN nexus_business_staff st ON st.id = m."staffId" AND st."businessId" = m."businessId"
          LEFT JOIN nexus_item_serials s ON s.id = m."serialId" AND s."businessId" = m."businessId"
         WHERE m."itemId" = ${id} AND m."businessId" = ${bid}
         ORDER BY m."createdAt" DESC, m.id DESC
         LIMIT 100`,
    ]);
    if (!item.length) return res.status(404).json({ error: 'Item not found.' });
    res.json({ movements: rows });
  }));

  // GET /api/pos/items/:id/serials?status= — the first 200 by serial, plus the total.
  router.get('/items/:id/serials', ready, handle('serials', async (req, res) => {
    const status = req.query.status ?? 'in_stock';
    if (!['in_stock', 'sold', 'removed'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
    const { id } = req.params;
    if (!UUID_RE.test(id)) return res.status(404).json({ error: 'Item not found.' });
    const bid = req.staff.businessId;
    const [item, rows, counted] = await Promise.all([
      prisma.$queryRaw`SELECT 1 FROM nexus_catalog_items WHERE id = ${id} AND "businessId" = ${bid}`,
      prisma.$queryRaw`
        SELECT serial FROM nexus_item_serials
         WHERE "itemId" = ${id} AND "businessId" = ${bid} AND status = ${status}
         ORDER BY serial LIMIT 200`,
      prisma.$queryRaw`
        SELECT count(*)::int AS n FROM nexus_item_serials
         WHERE "itemId" = ${id} AND "businessId" = ${bid} AND status = ${status}`,
    ]);
    if (!item.length) return res.status(404).json({ error: 'Item not found.' });
    res.json({ serials: rows.map((r) => r.serial), total: counted[0].n });
  }));

  return router;
};

module.exports.DEFAULT_POS_CAPS = DEFAULT_POS_CAPS;
module.exports.uniqueViolation = uniqueViolation;
