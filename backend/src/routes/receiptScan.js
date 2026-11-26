const express = require('express');
const authMiddleware = require('../middleware/auth');
const { aiErrorResponse } = require('../lib/ai');
const { KINDS, takeQuota, recordTokens } = require('../lib/aiUsage');
const { sniffImage, scanReceipt } = require('../lib/receiptScan');
const { countText } = require('../lib/textRules');
const { DEFAULT_AI_CAPS } = require('./ai');

const MAX_PHOTO = '3.5mb'; // ~4.7 MB in base64, under the API's per-image limit (B9)
const BAD_FORMAT = 'Nexus reads JPEG and PNG photos. Try another photo.';

// POST /api/ai/receipt-scan (Phase 13). Mounted before aiRoutes. Nothing is
// stored: the photo lives only in this request, and the draft is saved only
// when the user confirms it through POST /api/user/receipts.
// No body byte is read before auth, verification, the AI check, the limiter
// and the in-flight guard (B1).
module.exports = function receiptScanRoutes(limiters, { getAiClient, caps: capOverrides, scanGuard } = {}) {
  const router = express.Router();
  const caps = { ...DEFAULT_AI_CAPS, ...(capOverrides ?? {}) };

  const verified = (req, res, next) => (req.emailVerified ? next() : res.status(403).json({
    error: 'Verify your email to scan receipts. Typing a receipt in works now.', code: 'unverified',
  }));
  const aiOn = (req, res, next) => {
    req.aiClient = getAiClient();
    if (req.aiClient) return next();
    return res.status(503).json({
      error: "Receipt scanning isn't available right now. You can still type it in.", code: 'ai_off',
    });
  };
  // gzip → 415 from the global handler (never decompressed); too big → 413.
  const photo = express.raw({ type: ['image/jpeg', 'image/png'], limit: MAX_PHOTO, inflate: false });

  router.post('/', authMiddleware, verified, aiOn, limiters.aiScan, scanGuard.middleware, photo, async (req, res) => {
    res.removeListener('close', req.releaseScan); // from here only finally frees the slot (B4)
    const started = Date.now();
    const body = req.body;
    let usage = null;
    // One log line per request. reason is always the reply's code (or ok),
    // never an error message, the photo or the draft (B7).
    const reply = (status, json) => {
      res.status(status).json(json);
      console.log(`[ai/scan] ${status} user=${req.userId} bytes=${Buffer.isBuffer(body) ? body.length : 0}`
        + ` in=${usage?.input ?? 0} out=${usage?.output ?? 0} ${Date.now() - started}ms reason=${json.code ?? 'ok'}`);
    };
    try {
      // Not a Buffer: another type (a JSON body was already parsed by the global
      // express.json()), or an empty JPEG/PNG body, which the parser skips.
      if (!Buffer.isBuffer(body) || body.length === 0) {
        const empty = /^image\/(jpeg|png)\b/i.test(req.get('content-type') ?? '');
        return reply(empty ? 400 : 415, { error: BAD_FORMAT, code: 'bad_format' });
      }
      const mediaType = req.get('content-type').split(';')[0].trim().toLowerCase();
      if (sniffImage(body) !== mediaType) return reply(415, { error: BAD_FORMAT, code: 'bad_format' });

      // Taken after every free check, so a refused request never uses a slot.
      const left = await takeQuota(req.userId, KINDS.receiptScan, caps.scanPerDay);
      if (left === null) {
        return reply(429, {
          error: `You've used today's ${countText(caps.scanPerDay, 'receipt scan')}. You can still type it in.`,
          code: 'cap',
        });
      }

      try {
        const result = await scanReceipt(req.aiClient, body, mediaType);
        usage = result.usage;
        await recordTokens(req.userId, KINDS.receiptScan, usage);
        if (result.error) {
          return reply(422, {
            error: "We couldn't read a receipt in this photo. Try another photo or type it in.", code: 'not_receipt',
          });
        }
        return reply(200, { draft: result.draft, scansLeft: left });
      } catch (err) {
        usage = err?.usage ?? null;
        await recordTokens(req.userId, KINDS.receiptScan, usage);
        const mapped = aiErrorResponse(err, 'scan');
        if (!mapped) throw err;
        return reply(mapped.status, { error: mapped.error, code: mapped.status === 503 && mapped.reason !== 'auth' ? 'ai_busy' : 'ai_failed' });
      }
    } catch (err) {
      // Unmapped: only the error's name and status, never the error itself.
      console.error(`[ai/scan] failed name=${err?.name} status=${err?.status}`);
      return reply(500, { error: 'Could not read this photo right now. Try again or type it in.', code: 'ai_failed' });
    } finally {
      req.releaseScan();
    }
  });

  return router;
};
