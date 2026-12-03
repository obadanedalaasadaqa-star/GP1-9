// Light / Dark / System (design 2.2). System = nothing stored and the
// color-scheme <meta> at "light dark"; Light or Dark is stored literally.
export const THEME_KEY = 'nx-pos-theme';

// Only these two values ever reach the page (S25).
const clean = (v) => (v === 'light' || v === 'dark' ? v : null);
const apply = (v) => document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', v ?? 'light dark');

export function getTheme() {
  try { return clean(localStorage.getItem(THEME_KEY)) ?? 'system'; } catch { return 'system'; }
}

export function setTheme(choice) {
  const v = clean(choice);
  try {
    if (v) localStorage.setItem(THEME_KEY, v);
    else localStorage.removeItem(THEME_KEY);
  } catch { /* storage blocked: still switch this page */ }
  apply(v);
}

// Another tab changed the theme: follow it. Returns the unsubscribe function.
export function followOtherTabs(onChange) {
  const handler = (e) => {
    if (e.key !== THEME_KEY && e.key !== null) return;
    const v = clean(e.newValue);
    apply(v);
    onChange?.(v ?? 'system');
  };
  globalThis.addEventListener('storage', handler);
  return () => globalThis.removeEventListener('storage', handler);
}
