const prisma = require('../lib/prisma');
const { verifyStaffSession } = require('../lib/token');

const ENDED = 'Your session has ended. Sign in again.';

// The reply shapes (S15): never password, tokenVersion or storeId.
const safeStaff = (r) => ({
  id: r.id, role: r.role, username: r.username, firstName: r.firstName, lastName: r.lastName,
  email: r.email ?? null, language: r.language, emailVerified: r.emailVerified, active: r.active,
});
const safeBusiness = (b) => ({
  id: b.id, code: b.code, name: b.name, type: b.type, category: b.category, specialty: b.specialty ?? null,
  status: b.status, taxRateBp: b.taxRateBp, pricesIncludeTax: b.pricesIncludeTax,
  loyaltyEarnPoints: b.loyaltyEarnPoints, loyaltyEarnPerJd: b.loyaltyEarnPerJd, cashierDiscountMaxBp: b.cashierDiscountMaxBp,
});

/**
 * POS staff session (Phase 16, S2): Bearer staff token, then one query for the
 * staff row and its business. No cache, so a deactivation, password reset,
 * suspension or approval applies on the next request. Sets req.staff and
 * req.business (req.business.storeId is for server use only, never replied).
 */
async function posAuth(req, res, next) {
  const header = req.headers.authorization;
  const s = header?.startsWith('Bearer ') ? verifyStaffSession(header.slice(7)) : null;
  if (!s) return res.status(401).json({ error: ENDED });

  let row;
  try {
    const rows = await prisma.$queryRaw`
      SELECT s.id, s."businessId", s.role, s.username, s.active, s."tokenVersion", s."emailVerified",
             s."firstName", s."lastName", s.email, s.language,
             b.code, b.status, b.name AS "businessName", b.type, b.category, b.specialty,
             b."taxRateBp", b."pricesIncludeTax", b."storeId", b."loyaltyEarnPoints", b."loyaltyEarnPerJd", b."cashierDiscountMaxBp"
        FROM nexus_business_staff s JOIN nexus_businesses b ON b.id = s."businessId"
       WHERE s.id = ${s.staffId}`;
    row = rows[0];
  } catch (err) {
    // DB down: never 401, because the POS signs out on 401.
    console.error('[posAuth]', err.message);
    return res.status(503).json({ error: 'Could not check your session. Try again.' });
  }
  if (!row || !row.active || row.tokenVersion !== s.sv || row.businessId !== s.businessId) {
    return res.status(401).json({ error: ENDED });
  }
  req.staff = { ...safeStaff(row), businessId: row.businessId };
  req.business = { ...safeBusiness({ ...row, id: row.businessId, name: row.businessName }), storeId: row.storeId };
  next();
}

// Every POS route except /me, /auth/send-code and /auth/verify-email (S4).
function ready(req, res, next) {
  if (req.business.status === 'suspended') {
    return res.status(403).json({ error: 'This business is suspended.', code: 'suspended' });
  }
  if (req.staff.role === 'owner' && !req.staff.emailVerified) {
    return res.status(403).json({ error: 'Verify your email first.', code: 'unverified' });
  }
  next();
}

function ownerOnly(req, res, next) {
  if (req.staff.role !== 'owner') {
    return res.status(403).json({ error: 'Only the owner can do this.', code: 'owner_only' });
  }
  next();
}

module.exports = { posAuth, ready, ownerOnly, safeStaff, safeBusiness };
