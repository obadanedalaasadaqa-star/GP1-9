// The chat history the server accepts (backend parseHistory): at most 10 turns, alternating, starting with
// the user and ending with the assistant, user text <= 500 and assistant text <= 1500 code points.
// msgs: [{ role: 'user' | 'assistant', text, failed? }] in order. A failed question has no answer and is left out.
const MAX_TURNS = 10;
const LIMIT = { user: 500, assistant: 1500 };

const cut = (s, max) => [...s].slice(0, max).join('');

export function historyFor(msgs) {
  const ok = msgs.filter((m) => !m.failed);
  while (ok.length && ok.at(-1).role === 'user') ok.pop();
  const last = ok.slice(-MAX_TURNS);
  if (last[0]?.role === 'assistant') last.shift(); // the cut landed between a question and its answer
  return last.map((m) => ({ role: m.role, text: cut(m.text, LIMIT[m.role]) }));
}
