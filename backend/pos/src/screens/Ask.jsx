// Ask AI (Phase 22, design.md): a written sales report and a chat, both answered from this business's own data.
// Owner only. The report and the chat live only in this component's state (Q4, S96): nothing is stored, and
// AI text is shown as plain React text.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { t } from '../i18n/index.js';
import { historyFor } from '../lib/chat.js';
import { formatDayRange } from '../lib/when.js';
import { Icon } from '../icons.jsx';
import { Field, FormError, Ltr, Sent, Spinner, SubmitButton, errorText, isPlainEnter } from '../ui.jsx';
import { printNow } from './PrintBill.jsx';
import { PageHead } from './Shell.jsx';

const PRESETS = ['1m', '3m', '6m', '1y'];
const EXAMPLES = ['ai.ex1', 'ai.ex2', 'ai.ex3'];
const MAX_QUESTION = 500;
// The server expects minutes ahead of UTC; getTimezoneOffset() has the opposite sign.
const tzOffsetMinutes = () => -new Date().getTimezoneOffset();

export function Ask({ session }) {
  const { business } = session;
  const [period, setPeriod] = useState('1m');
  const [report, setReport] = useState(null); // { headline, narrative, tips, period, remainingToday, preset }
  const [notEnough, setNotEnough] = useState(null);
  const [reportError, setReportError] = useState(null);
  const [writing, setWriting] = useState(false);
  const [msgs, setMsgs] = useState([]); // { id, role, text, failed?, error? }
  const [input, setInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [left, setLeft] = useState(null);
  const [status, setStatus] = useState('');
  const reportReq = useRef(0);
  const nextId = useRef(0);
  const box = useRef(null);
  const lastAnswer = useRef(null);
  const timer = useRef(null);

  // One polite live region; cleared first so a repeated sentence is announced again.
  const announce = (text) => {
    clearTimeout(timer.current);
    setStatus('');
    timer.current = setTimeout(() => setStatus(text), 100);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const focusBox = () => box.current?.focus({ preventScroll: true });
  const lastRole = msgs.at(-1)?.role;
  useEffect(() => {
    if (lastRole === 'assistant') lastAnswer.current?.scrollIntoView({ block: 'nearest' });
  }, [msgs.length, lastRole]);

  if (business.status !== 'active') {
    return (
      <>
        <PageHead title={t('ai.title')} business={business} count={t('ai.sub')} />
        <div className="nx-card nx-pad-22 nx-stack nx-gap-8 nx-w-640">
          <p className="nx-display nx-fs-18">{t('ai.pending')}</p>
          <p className="nx-fs-13 nx-muted">{t('ai.pendingHelp')}</p>
        </div>
      </>
    );
  }

  const pick = (p) => {
    reportReq.current++; // a late reply for the old period is dropped
    setPeriod(p);
    setReport(null);
    setNotEnough(null);
    setReportError(null);
    setWriting(false);
  };

  const write = async () => {
    if (writing) return;
    const req = ++reportReq.current;
    setWriting(true);
    setReportError(null);
    try {
      const res = await api('/api/pos/ai/report', { method: 'POST', body: { period, tzOffsetMinutes: tzOffsetMinutes() } });
      if (req !== reportReq.current) return;
      if (res.status === 'ready') {
        setNotEnough(null);
        setReport({ ...res, preset: period });
        announce(t('ai.ready', { headline: res.headline }));
      } else {
        setReport(null);
        setNotEnough(res);
      }
    } catch (err) {
      if (req === reportReq.current) setReportError(errorText(err));
    }
    if (req === reportReq.current) setWriting(false);
  };

  const ask = async (question) => {
    const q = question.trim();
    if (asking || !q) return;
    const kept = msgs.filter((m) => !m.failed); // a failed question and its error go when another is sent
    const mine = { id: nextId.current++, role: 'user', text: q };
    const history = historyFor(kept);
    setMsgs([...kept, mine]);
    setInput('');
    setAsking(true);
    try {
      const res = await api('/api/pos/ai/chat', { method: 'POST', body: { question: q, history, tzOffsetMinutes: tzOffsetMinutes() } });
      setMsgs((m) => [...m, { id: nextId.current++, role: 'assistant', text: res.answer }]);
      setLeft(typeof res.remainingToday === 'number' ? res.remainingToday : null);
      announce(res.answer);
    } catch (err) {
      setMsgs((m) => m.map((x) => (x.id === mine.id ? { ...x, failed: true, error: errorText(err) } : x)));
    }
    setAsking(false);
    focusBox();
  };

  const clear = () => {
    if (asking) return;
    setMsgs([]);
    focusBox();
  };

  const range = report && formatDayRange(report.period.from, report.period.to);
  const name = report && t(`ai.p${report.preset}`);
  const bills = notEnough?.bills ?? 0;
  const periodLine = report && t(report.period.soFar ? 'ai.periodLineSoFar' : 'ai.periodLine', { name, range });

  // Save as PDF (Extra 3): the browser's print window, so no server call and no AI call. The title becomes the file name.
  const savePdf = async () => {
    const before = document.title;
    const restore = () => { document.title = before; window.removeEventListener('afterprint', restore); };
    document.title = `${business.name} - ${name}`;
    window.addEventListener('afterprint', restore);
    await printNow();
    restore();
  };

  return (
    <>
      <PageHead title={t('ai.title')} business={business} count={t('ai.sub')} />
      <p className="nx-visually-hidden" role="status">{status}</p>
      <div className="nx-stack nx-gap-16 nx-w-640">
        <section className="nx-card nx-pad-22 nx-stack nx-gap-16" aria-labelledby="ai-report-h" aria-busy={writing || undefined}>
          <div className="nx-stack nx-gap-6">
            <h2 id="ai-report-h" className="nx-display nx-fs-22">{t('ai.reportTitle')}</h2>
            <p className="nx-fs-13 nx-muted">{t('ai.reportHelp')}</p>
          </div>
          <fieldset className="nx-stack nx-gap-6">
            <legend className="nx-visually-hidden">{t('ai.period')}</legend>
            <div className="nx-segment">
              {PRESETS.map((p) => (
                <label key={p}>
                  <input className="nx-visually-hidden" type="radio" name="ai-period" value={p} checked={period === p} onChange={() => pick(p)} />
                  {t(`ai.p${p}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="nx-stack nx-gap-8">
            <div>
              <button type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-disabled={writing || undefined} onClick={write}>
                {writing && <Spinner small />}{t('ai.write')}
              </button>
            </div>
            {writing && <p className="nx-fs-13 nx-muted">{t('ai.writing')}</p>}
          </div>
          <FormError text={reportError} />
          {reportError && (
            <div><button type="button" className="nx-btn nx-btn--outline nx-btn--compact" aria-disabled={writing || undefined} onClick={write}>{t('common.tryAgain')}</button></div>
          )}
          {notEnough && (
            <div className="nx-stack nx-gap-8">
              <p className="nx-display nx-fs-18">{t('ai.notEnough')}</p>
              <p className="nx-fs-13 nx-muted">{t('ai.notEnoughHelp', { n: bills, min: notEnough.minBills })}</p>
            </div>
          )}
          {report && (
            <>
              <hr className="nx-rule" />
              <div className="nx-stack nx-gap-12">
                <p className="nx-label nx-muted">{t(report.period.soFar ? 'ai.periodLineSoFar' : 'ai.periodLine', { name, range })}</p>
                <h3 className="nx-display nx-fs-22" dir="auto">{report.headline}</h3>
                <p dir="auto" className="nx-prose">{report.narrative}</p>
                <p className="nx-label nx-muted">{t('ai.tips')}</p>
                <ol className="nx-rules nx-stack nx-gap-8 nx-tips">
                  {report.tips.map((tip, i) => (
                    <li key={i}><Ltr className="nx-mono nx-fs-14 nx-muted">{i + 1}</Ltr><span dir="auto">{tip}</span></li>
                  ))}
                </ol>
                <div className="nx-row nx-spread nx-gap-8">
                  <p className="nx-mono nx-fs-13 nx-muted">{t('ai.reportsLeft', { n: report.remainingToday })}</p>
                  <p className="nx-fs-13 nx-muted">{t('ai.byAi')}</p>
                </div>
                <div className="nx-stack nx-gap-6">
                  <div><button type="button" className="nx-btn nx-btn--outline nx-btn--compact" onClick={savePdf}><Icon name="printer" />{t('ai.savePdf')}</button></div>
                  <p className="nx-help">{t('ai.pdfHelp')}</p>
                </div>
              </div>
            </>
          )}
        </section>

        <section className="nx-card nx-pad-22 nx-stack nx-gap-16" aria-labelledby="ai-chat-h" aria-busy={asking || undefined}>
          <div className="nx-row nx-spread nx-no-wrap">
            <h2 id="ai-chat-h" className="nx-display nx-fs-22">{t('ai.chatTitle')}</h2>
            {msgs.length > 0 && <button type="button" className="nx-text-btn" aria-disabled={asking || undefined} onClick={clear}>{t('ai.clear')}</button>}
          </div>
          {msgs.length === 0 && !asking && (
            <div className="nx-stack nx-gap-8">
              <p className="nx-fs-13 nx-muted">{t('ai.examplesHelp')}</p>
              <div className="nx-chips">
                {EXAMPLES.map((k) => <button key={k} type="button" className="nx-chip" onClick={() => ask(t(k))}>{t(k)}</button>)}
              </div>
            </div>
          )}
          {(msgs.length > 0 || asking) && (
            <div className="nx-stack nx-gap-12">
              {msgs.map((m, i) => {
                const prefix = <span className="nx-visually-hidden" dir={document.documentElement.dir}>{t(m.role === 'user' ? 'ai.you' : 'ai.answer')} </span>;
                if (m.role === 'user') {
                  return (
                    <div key={m.id} className="nx-stack nx-gap-8">
                      <p className="nx-msg nx-msg--you" dir="auto">{prefix}{m.text}</p>
                      {m.failed && (
                        <>
                          <FormError text={m.error} />
                          <div><button type="button" className="nx-text-btn" aria-disabled={asking || undefined} onClick={() => ask(m.text)}>{t('common.tryAgain')}</button></div>
                        </>
                      )}
                    </div>
                  );
                }
                return <p key={m.id} ref={i === msgs.length - 1 ? lastAnswer : undefined} className="nx-msg nx-msg--ai" dir="auto">{prefix}{m.text}</p>;
              })}
              {asking && <p className="nx-msg nx-msg--ai nx-row nx-gap-8"><Spinner small /><span className="nx-muted">{t('ai.thinking')}</span></p>}
            </div>
          )}
          <form className="nx-stack nx-gap-12" onSubmit={(e) => { e.preventDefault(); ask(input); }}>
            <Field label={t('ai.questionLabel')} help={t('ai.questionHelp')}>
              {(a) => (
                <textarea
                  {...a} ref={box} className="nx-input" rows={2} maxLength={MAX_QUESTION} autoComplete="off" value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (isPlainEnter(e) && !e.shiftKey) { e.preventDefault(); ask(input); } }}
                />
              )}
            </Field>
            <div className="nx-row nx-spread nx-gap-12">
              <p className="nx-mono nx-fs-13 nx-muted">
                {left !== null && t('ai.questionsLeft', { n: left })}
                {left !== null && input.length >= 450 && ' · '}
                {input.length >= 450 && <Ltr className="nx-latin">{input.length}/{MAX_QUESTION}</Ltr>}
              </p>
              <SubmitButton busy={asking} aria-disabled={asking || !input.trim() || undefined}>{t('ai.ask')}</SubmitButton>
            </div>
          </form>
        </section>
      </div>
      {report && (
        <div className="nx-print nx-print--page" aria-hidden="true">
          <div className="nx-print-col nx-print-col--page">
            <h2 className="nx-display nx-fs-24"><Sent>{business.name}</Sent></h2>
            <p className="nx-mono nx-fs-13">{periodLine}</p>
            <hr className="nx-print-rule" />
            <h3 className="nx-display nx-fs-24" dir="auto">{report.headline}</h3>
            <p dir="auto" className="nx-prose">{report.narrative}</p>
            <p className="nx-label">{t('ai.tips')}</p>
            <ol className="nx-rules nx-stack nx-gap-8 nx-tips">
              {report.tips.map((tip, i) => (
                <li key={i}><Ltr className="nx-mono nx-fs-14">{i + 1}</Ltr><span dir="auto">{tip}</span></li>
              ))}
            </ol>
            <hr className="nx-print-rule" />
            <p className="nx-fs-13">{t('ai.byAi')}</p>
          </div>
        </div>
      )}
    </>
  );
}
