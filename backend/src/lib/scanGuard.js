// Scans in flight (Phase 13, B4): one per user and at most [max] server-wide,
// so parallel uploads can't fill the instance's memory. Checked before the
// photo body is read. In memory, one per createApp().

const IN_FLIGHT_TEXT = 'A scan is already running. Try again in a few seconds or type it in.';
const BUSY_TEXT = 'Scanning is busy right now. Try again in a minute or type it in.';

function makeScanGuard({ max = 3 } = {}) {
  const users = new Set();

  function middleware(req, res, next) {
    if (users.has(req.userId)) return res.status(429).json({ error: IN_FLIGHT_TEXT, code: 'in_flight' });
    if (users.size >= max) return res.status(503).json({ error: BUSY_TEXT, code: 'busy' });
    users.add(req.userId);
    let released = false;
    // Called once: from the handler's finally, or when the connection closes
    // before the handler starts (upload aborted, 413, 415). The handler drops
    // the close listener first, so a hang-up never frees a running scan (B4).
    req.releaseScan = () => {
      if (released) return;
      released = true;
      users.delete(req.userId);
    };
    res.on('close', req.releaseScan);
    next();
  }

  return { middleware, inFlight: () => users.size };
}

module.exports = { makeScanGuard };
