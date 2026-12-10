// Business AI for the POS (Phase 22): POST /api/pos/ai/chat and /api/pos/ai/report. Mounted by posRoutes
// after posAuth. Owner only, approved businesses only, every query scoped by req.staff.businessId, and the
// daily caps belong to the business. Logs carry ids, codes and counts only, never a question, answer, name or
// error object (S92).
const crypto = require('crypto');
const express = require('express');
const { ready, ownerOnly } = require('../middleware/posAuth');
const { reqLang } = require('../lib/lang');
const { aiErrorResponse } = require('../lib/ai');
const { AiError } = require('../lib/aiFormat');
const { answerQuestion } = require('../lib/aiChat');
const { resolvePeriod, generateReportText } = require('../lib/report');
const { parseTz } = require('../lib/aiDates');
const { KINDS, takeBusinessQuota, recordBusinessTokens } = require('../lib/aiUsage');
const { summary, lowStock } = require('../lib/dashboardQueries');
const { hasSales } = require('../lib/businessAiQueries');
const { parseHistory } = require('./ai');
const {
  MIN_REPORT_BILLS, NO_BILLS_ANSWER, BIZ_KIT, bizReportSystem, buildBusinessReportFacts,
} = require('../lib/businessAi');
const { NO_BILLS_ANSWER_AR } = require('../lib/i18n/aiLang');

const DEFAULT_CAPS = Object.freeze({ chatPerDay: 30, reportPerDay: 10 });
const MAX_QUESTION = 500;
const NOT_ACTIVE = 'Ask AI opens once Nexus approves this business.';
const NOT_SET_UP = 'Ask AI is not set up on this server.';
const REPORT_CAP_TEXT = "This business has reached today's limit of AI reports. Try again tomorrow.";
const REPORT_CAP = Symbol('report cap');

const len = (s) => [...s].length;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const codeOf = (err) => err?.reason ?? err?.code ?? err?.status ?? err?.name ?? 'error';

module.exports = function posAiRoutes(limiters, { getAiClient, caps: capOverrides } = {}) {
  const router = express.Router();
  const caps = { ...DEFAULT_CAPS, ...(capOverrides ?? {}) };

  // Gate steps 1 to 4 (the same for both routes): approved business, then the key. Nothing here costs a slot.
  const approved = (req, res, next) => {
    if (req.business.status !== 'active') return res.status(403).json({ error: NOT_ACTIVE, code: 'not_active' });
    next();
  };
  const needKey = (_req, res, next) => (getAiClient() ? next() : res.status(503).json({ error: NOT_SET_UP }));

  // ── POST /api/pos/ai/chat ──────────────────────────────────────────────
  async function chatPrecheck(req, res, next) {
    try {
      const body = isPlainObject(req.body) ? req.body : {};
      const question = typeof body.question === 'string'
        ? body.question.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()
        : '';
      if (len(question) < 1 || len(question) > MAX_QUESTION) {
        return res.status(400).json({ error: 'Type a question (up to 500 characters).' });
      }
      const history = parseHistory(body.history);
      if (!history) return res.status(400).json({ error: 'Invalid chat history.' });
      const tz = parseTz(body.tzOffsetMinutes);
      if (tz.error) return res.status(400).json({ error: tz.error });
      res.locals.chat = { question, history, tz };
      next();
    } catch (err) {
      console.error('[pos/ai/chat]', codeOf(err));
      res.status(500).json({ error: 'Failed to answer.' });
    }
  }

  // No sales at all: a fixed answer, no model call and no slot. After the key check, before the limiter.
  async function noSales(req, res, next) {
    try {
      if (await hasSales(req.staff.businessId)) return next();
      const answer = reqLang(req) === 'ar' ? NO_BILLS_ANSWER_AR : NO_BILLS_ANSWER;
      res.json({ answer, toolsUsed: [], remainingToday: null });
    } catch (err) {
      console.error('[pos/ai/chat]', codeOf(err));
      res.status(500).json({ error: 'Failed to answer.' });
    }
  }

  async function chatHandler(req, res) {
    const bid = req.staff.businessId;
    try {
      const { question, history, tz } = res.locals.chat;
      const remaining = await takeBusinessQuota(bid, KINDS.bizChat, caps.chatPerDay);
      if (remaining === null) {
        return res.status(429).json({ error: `You've reached today's limit of ${caps.chatPerDay} questions. Try again tomorrow.` });
      }
      const started = Date.now();
      let result = null;
      let failure = null;
      try {
        result = await answerQuestion(getAiClient(), {
          bid, tz, history, question, now: new Date(), lang: reqLang(req), kit: BIZ_KIT,
        });
      } catch (err) {
        failure = err;
      }
      // Success or failure: paid calls always count.
      const info = result ?? failure ?? {};
      await recordBusinessTokens(bid, KINDS.bizChat, info.usage);
      const mapped = failure ? aiErrorResponse(failure, 'chat') : null;
      const u = info.usage ?? { input: 0, output: 0 };
      console.log(`[pos/ai/chat] business=${bid} staff=${req.staff.id} calls=${info.calls ?? 0} ` +
        `tools=${(result?.toolsUsed ?? []).join(',') || '-'} in=${u.input} out=${u.output} ${Date.now() - started}ms` +
        (failure ? ` reason=${codeOf(failure)}` : result.refused ? ' reason=refusal' : ''));
      if (failure) {
        if (!mapped) return res.status(500).json({ error: 'Failed to answer.' });
        return res.status(mapped.status).json({ error: mapped.error });
      }
      res.json({ answer: result.answer, toolsUsed: result.toolsUsed, remainingToday: remaining });
    } catch (err) {
      console.error('[pos/ai/chat]', codeOf(err));
      if (!res.headersSent) res.status(500).json({ error: 'Failed to answer.' });
    }
  }

  router.post('/ai/chat', ready, ownerOnly, approved, chatPrecheck, needKey, noSales, limiters.posAiChat, chatHandler);

  // ── POST /api/pos/ai/report ────────────────────────────────────────────
  const reportInFlight = new Map();

  function reportPrecheck(req, res, next) {
    const body = isPlainObject(req.body) ? req.body : {};
    const tz = parseTz(body.tzOffsetMinutes);
    if (tz.error) return res.status(400).json({ error: tz.error });
    const r = resolvePeriod(body, new Date(), tz);
    if (r.error) return res.status(400).json({ error: r.error });
    res.locals.report = { r };
    next();
  }

  // The AI part, shared by parallel identical requests. The key starts with the business id, so a promise
  // can never serve another business. The quota is taken inside, so a double click pays once (S91).
  function reportAi(bid, client, r, facts, lang) {
    const hash = crypto.createHash('sha256').update(JSON.stringify(facts)).digest('hex');
    const key = `${bid}:${r.rangeKey}:${lang}:${hash}`;
    let p = reportInFlight.get(key);
    if (p) return p;
    p = (async () => {
      let usage = null;
      try {
        const left = await takeBusinessQuota(bid, KINDS.bizReport, caps.reportPerDay);
        if (left === null) throw REPORT_CAP;
        try {
          const out = await generateReportText(client, facts, lang, bizReportSystem(lang));
          usage = out.usage;
          return { out, left };
        } catch (err) {
          usage = usage ?? err?.usage ?? null;
          throw err;
        } finally {
          await recordBusinessTokens(bid, KINDS.bizReport, usage); // never throws
        }
      } finally {
        reportInFlight.delete(key);
      }
    })();
    reportInFlight.set(key, p);
    return p;
  }

  async function reportHandler(req, res) {
    const bid = req.staff.businessId;
    try {
      const { r } = res.locals.report;
      const [cur, prev, low] = await Promise.all([
        summary(bid, r.fromUtc, r.toUtc), summary(bid, r.previous.fromUtc, r.previous.toUtc), lowStock(bid, 5),
      ]);
      const period = { label: r.label, from: r.from, to: r.to, soFar: r.soFar };
      const bills = Number(cur.sales.bills);
      if (bills < MIN_REPORT_BILLS) {
        return res.json({ status: 'not_enough_data', bills, minBills: MIN_REPORT_BILLS, period });
      }
      const facts = buildBusinessReportFacts(cur, prev, low, r);
      const { out, left } = await reportAi(bid, getAiClient(), r, facts, reqLang(req));
      console.log(`[pos/ai/report] business=${bid} staff=${req.staff.id} period=${r.period} in=${out.usage.input} out=${out.usage.output}`);
      res.json({
        status: 'ready', headline: out.headline, narrative: out.narrative, tips: out.tips, period, remainingToday: left,
      });
    } catch (err) {
      if (err === REPORT_CAP) return res.status(429).json({ error: REPORT_CAP_TEXT });
      const mapped = aiErrorResponse(err, 'report');
      console.log(`[pos/ai/report] failed business=${bid} reason=${codeOf(err)}`);
      if (!mapped) return res.status(500).json({ error: 'Failed to write the report.' });
      res.status(mapped.status).json({ error: mapped.error });
    }
  }

  // The burst limiter runs before any aggregate (S94).
  router.post('/ai/report', ready, ownerOnly, approved, reportPrecheck, needKey, limiters.posAiReport, reportHandler);

  return router;
};
