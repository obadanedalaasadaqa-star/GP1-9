const path = require('path');
const express = require('express');
const cors = require('cors');

const authRoutes     = require('./routes/auth');
const userRoutes     = require('./routes/user');
const receiptRoutes  = require('./routes/receipts');
const storeRoutes    = require('./routes/store');
const aiRoutes       = require('./routes/ai');
const budgetRoutes   = require('./routes/budgets');
const ownReceiptRoutes  = require('./routes/ownReceipts');
const loyaltyRoutes  = require('./routes/loyalty');
const receiptScanRoutes = require('./routes/receiptScan');
const posRoutes      = require('./routes/pos');
const adminRoutes    = require('./routes/admin');
const { makeScanGuard } = require('./lib/scanGuard');
const { makeLimiters } = require('./lib/rateLimit');
const { proxyCheckMiddleware } = require('./lib/proxyCheck');
const { getAiClient: realGetAiClient } = require('./lib/ai');
const { verifyIdToken } = require('./lib/idToken');
const { makeKeyStore } = require('./lib/jwks');
const { PROVIDERS } = require('./lib/oauthProviders');
const { localizeErrors, LOCALIZED_MOUNTS } = require('./lib/i18n/localizeErrors');
const authMiddleware = require('./middleware/auth');
const { PDF_BODY_LIMIT } = require('./lib/reportPdf');
const { posAuth, ready, ownerOnly } = require('./middleware/posAuth');
const { lookupProduct } = require('./lib/productLookup');

const IMPORT_BODY_LIMIT = '2mb'; // 5,000 Arabic rows can pass 1 MB

// Google's signing keys, shared by every app in this process (one fetch per
// cache lifetime, and at most one refetch a minute for unknown key ids).
const googleKeys = makeKeyStore({ url: PROVIDERS.google.jwksUrl });
const DEFAULT_ID_TOKEN_VERIFIERS = {
  google: (idToken) => verifyIdToken(idToken, 'google', { getKey: googleKeys.getKey }),
};

// Nexus POS web app (Phase 16, S17 + S23). Every /pos response, including the
// SPA fallback and the "not built" 503, carries these; /api/* gets none.
const POS_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://images.openfoodfacts.org; "
  + "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; "
  + "frame-ancestors 'none'; require-trusted-types-for 'script'";
const DEFAULT_POS_DIR = path.join(__dirname, '..', 'public', 'pos');

function posHeaders(_req, res, next) {
  res.set({
    'Content-Security-Policy': POS_CSP,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  next();
}

// index.html and boot.js are never cached (they name the hashed assets);
// Vite's hashed files under assets/ can be cached for a year.
function posCacheHeaders(res, filePath) {
  const base = path.basename(filePath);
  if (base === 'index.html' || base === 'boot.js') res.set('Cache-Control', 'no-cache');
  else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
}

// "trust proxy" from TRUST_PROXY (default 1 = one proxy hop, e.g. Render).
// A number string becomes a number; anything else (e.g. "loopback") is passed as is.
// Read on every createApp() call so a value loaded by dotenv is never missed.
function trustProxySetting() {
  const raw = process.env.TRUST_PROXY;
  if (raw == null || raw.trim() === '') return 1;
  return /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw.trim();
}

/**
 * Build the Express app. Does not load .env, listen, or touch the DB schema,
 * so tests can create it with Supertest.
 * rateLimit: false = no limits, or per-limiter overrides (see lib/rateLimit.js).
 * aiClient: undefined = the real Claude client (null without ANTHROPIC_API_KEY);
 * tests pass a fake, or null for "not configured".
 * aiCaps: overrides of the daily AI caps (see routes/ai.js DEFAULT_AI_CAPS).
 * resetFloorMs: minimum time of a forgot/reset-password answer (default
 * 700 ms, lib/passwordReset.js); tests pass 0.
 * proxyCheck: true logs one "[proxy-check]" line for the first proxied request
 * (index.js passes it; tests leave it off).
 * testRoutes: true mounts POST /api/receipts and /api/receipts/seed (tests
 * only; index.js never passes it, so production has neither route).
 * idTokenVerifiers: { google(idToken) → claims } for POST /api/auth/google.
 * undefined = the real verifier with Google's keys (lib/idToken.js); tests pass
 * a fake, or the real verifier with a local key store.
 * ownReceiptCaps: overrides of the own-receipt caps (routes/ownReceipts.js
 * DEFAULT_OWN_RECEIPT_CAPS: perDay, total, unverifiedTotal).
 * maxScansInFlight: receipt scans running at once, server-wide (default 3).
 * posCaps: overrides of the pending-only POS caps (routes/pos.js
 * DEFAULT_POS_CAPS: staff, items, serials); tests only.
 * posDir: the built POS web app (default backend/public/pos); tests only.
 * productLookup: (code) → { name, imageUrl } | null for GET /api/pos/product-lookup; default is Open
 * Food Facts (lib/productLookup.js), tests always pass a fake.
 */
function createApp({
  rateLimit, aiClient, aiCaps, resetFloorMs, proxyCheck = false, testRoutes = false, idTokenVerifiers,
  ownReceiptCaps, maxScansInFlight = 3, posCaps, posDir = DEFAULT_POS_DIR, productLookup = lookupProduct,
} = {}) {
  const app = express();
  const limiters = makeLimiters(rateLimit);
  const getAiClient = aiClient === undefined ? realGetAiClient : () => aiClient;
  const scanGuard = makeScanGuard({ max: maxScansInFlight });

  const trust = trustProxySetting();
  app.set('trust proxy', trust);
  // One "[proxy-check]" line per process for the first proxied request: the shape of the chain (no
  // IP addresses), so TRUST_PROXY can be set from the Render logs.
  if (proxyCheck) app.use(proxyCheckMiddleware(trust));
  app.use(cors({ origin: '*' }));
  // Arabic error texts (Phase 14) on these mounts only, never /api/store. The
  // array uses Express's own mount matching (any letter case). Before
  // express.json, so the error handler's replies on these paths are covered.
  app.use(LOCALIZED_MOUNTS, localizeErrors);
  // The report email may carry the PDF the app made (base64), so only this
  // route gets a bigger JSON limit. Auth runs first, so nobody without a valid
  // session can make the server read a 4.5 MB body (the router checks it
  // again). The global parser below then skips the already-read body.
  app.post('/api/ai/report/email', authMiddleware,
    express.json({ limit: PDF_BODY_LIMIT, type: 'application/json' }));
  // The CSV import takes up to 2 MB: auth and the limiter run before the body is read (S113, S114).
  // posImport is only here, never in the router, so a call counts once.
  app.post('/api/pos/items/import', posAuth, ready, ownerOnly, limiters.posImport,
    express.json({ limit: IMPORT_BODY_LIMIT, type: 'application/json' }));
  app.use(express.json());

  // Resolved once for both routers: the raw option is undefined in production (S158).
  const verifiers = idTokenVerifiers ?? DEFAULT_ID_TOKEN_VERIFIERS;
  app.use('/api/auth', authRoutes(limiters, { resetFloorMs, idTokenVerifiers: verifiers }));
  // Before userRoutes, so POST/PATCH/DELETE /api/user/receipts land here;
  // GET /api/user/receipts falls through to user.js (no router.use there).
  app.use('/api/user/receipts', ownReceiptRoutes(limiters, { caps: ownReceiptCaps }));
  // Phase 18: points cards and requests, also before userRoutes.
  app.use('/api/user/loyalty', loyaltyRoutes(limiters));
  app.use('/api/user', userRoutes(limiters, { idTokenVerifiers: verifiers }));
  if (testRoutes === true) app.use('/api/receipts', receiptRoutes());
  // Test-only: reaches the 500 handler without a token (localize-errors test).
  if (testRoutes === true) app.get('/api/ai/__test-error', (_req, _res, next) => next(new Error('test')));
  app.use('/api/store', storeRoutes(limiters));
  // Before aiRoutes: it runs authMiddleware for every /api/ai/* path, so
  // mounting after it would look the session up twice.
  app.use('/api/ai/receipt-scan', receiptScanRoutes(limiters, { getAiClient, caps: aiCaps, scanGuard }));
  app.use('/api/ai', aiRoutes(limiters, { getAiClient, caps: aiCaps }));
  app.use('/api/budgets', budgetRoutes(limiters));
  // Nexus POS (Phase 16): staff API, the Nexus team's admin API.
  app.use('/api/pos', posRoutes(limiters, { caps: posCaps, getAiClient, aiCaps, productLookup, resetFloorMs }));
  app.use('/api/admin', adminRoutes(limiters));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'nexus-backend', version: '1.0.0' });
  });

  // Store Simulator (web page for cashiers) + the QR decoder it uses,
  // served from node_modules so the demo needs no CDN.
  app.get('/store/vendor/jsQR.js', (_req, res) => {
    res.sendFile(require.resolve('jsqr/dist/jsQR.js'));
  });
  app.use('/store', express.static(path.join(__dirname, '..', 'public', 'store')));

  // Nexus POS web app (built by npm run build:pos). Any path without a file
  // extension gets index.html, so deep links like /pos/items/<id> load the app.
  app.use('/pos', posHeaders, express.static(posDir, { redirect: false, index: false, setHeaders: posCacheHeaders }));
  app.get(['/pos', '/pos/*splat'], (req, res, next) => {
    if (path.extname(req.path)) return next();
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(posDir, 'index.html'), (err) => {
      if (err && !res.headersSent) res.status(503).type('text').send('POS not built. Run npm run build:pos.');
    });
  });

  // Global error handler
  app.use((err, _req, res, _next) => {
    // Broken JSON body (express.json): the client's fault, not a server error
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON body.' });
    }
    // Other client errors Express raises itself, e.g. a URL path with broken
    // percent-encoding (/api/budgets/%E0).
    if (err.status === 400 || err instanceof URIError) {
      return res.status(400).json({ error: 'Invalid request.' });
    }
    // Other client errors from the body parser keep their own 4xx status:
    // 413 body too large, 415 unsupported charset or encoding.
    if (err.type && err.expose && err.status >= 400 && err.status < 500) {
      const error = err.status === 413 ? 'Request body is too large.'
        : err.status === 415 ? 'Unsupported request body.' : 'Invalid request.';
      return res.status(err.status).json({ error });
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp, POS_CSP };
