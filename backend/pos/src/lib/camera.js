// Camera scanning (D5). BarcodeDetector where the browser has it, else the
// @zxing/library fallback, loaded only when needed. Both give plain text to onCode.
// The zxing build is plain JS (no eval, no wasm), so the page CSP stays as it is (S41).
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];
const EVERY_MS = 150;
const SAME_CODE_MS = 1500;

// shortcut: a dev switch (localStorage nx-pos-scan = zxing) forces the fallback so it can be tried in Chrome.
const forceZxing = () => { try { return localStorage.getItem('nx-pos-scan') === 'zxing'; } catch { return false; } };

async function makeReader() {
  if ('BarcodeDetector' in globalThis && !forceZxing()) {
    const known = (await globalThis.BarcodeDetector.getSupportedFormats?.()) ?? FORMATS;
    const formats = FORMATS.filter((f) => known.includes(f));
    if (formats.length) {
      const d = new globalThis.BarcodeDetector({ formats });
      return async (video) => (await d.detect(video))[0]?.rawValue ?? null;
    }
  }
  const { BrowserMultiFormatReader, DecodeHintType, BarcodeFormat: F } = await import('@zxing/library');
  // Only the formats a till needs: fewer readers to try, and far less console noise from zxing.
  const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.ITF, F.QR_CODE]]]);
  const reader = new BrowserMultiFormatReader(hints);
  return async (video) => {
    try { return reader.decode(video).getText(); } catch { return null; }
  };
}

/**
 * Starts the camera on [video]. Resolves { stop } or rejects with an Error whose
 * message is 'blocked' (permission refused) or 'none' (no camera).
 */
export async function startCamera(video, onCode) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('none');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  } catch (err) {
    throw new Error(err?.name === 'NotAllowedError' || err?.name === 'SecurityError' ? 'blocked' : 'none');
  }
  let timer = null;
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    stream.getTracks().forEach((tr) => tr.stop());
    video.srcObject = null;
  };
  try {
    const read = await makeReader();
    video.srcObject = stream;
    await video.play().catch(() => {});
    let last = '';
    let lastAt = 0;
    let busy = false;
    timer = setInterval(async () => {
      if (busy || stopped || video.readyState < 2) return;
      busy = true;
      try {
        const code = await read(video);
        const now = Date.now();
        // The same code is ignored for 1.5 s, so one held item doesn't add twice.
        if (code && !(code === last && now - lastAt < SAME_CODE_MS)) onCode(code);
        if (code) { last = code; lastAt = now; }
      } catch { /* a bad frame is skipped */ } finally { busy = false; }
    }, EVERY_MS);
  } catch {
    stop();
    throw new Error('none');
  }
  return { stop };
}
