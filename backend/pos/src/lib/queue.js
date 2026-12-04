// Scans are handled one at a time, in arrival order (D1). The code stays in
// `waiting` while its handler runs, so the screen can show it as pending.
export function createQueue(handle, onChange = () => {}) {
  const waiting = [];
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    while (waiting.length) {
      try { await handle(waiting[0]); } catch { /* the handler reports its own errors */ }
      waiting.shift();
      onChange([...waiting]);
    }
    running = false;
  }
  return {
    push(code) {
      waiting.push(code);
      onChange([...waiting]);
      run();
    },
  };
}
