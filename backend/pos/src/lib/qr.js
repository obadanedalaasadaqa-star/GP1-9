// The claim QR as SVG path data (S41): only the dark modules, never the
// library's own tag or data-URL writers. The 4-module quiet zone is inside the viewBox.
import qrcode from 'qrcode-generator';

const QUIET = 4;

/** { size, d }: viewBox "0 0 size size"; d is one path of horizontal runs of dark modules. */
export function qrPath(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!q.isDark(r, c)) continue;
      let len = 1;
      while (c + len < n && q.isDark(r, c + len)) len++;
      d += `M${c + QUIET} ${r + QUIET}h${len}v1h-${len}z`;
      c += len - 1;
    }
  }
  return { size: n + 2 * QUIET, d };
}
