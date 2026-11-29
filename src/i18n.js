// Tiny i18n: every src/locales/<code>.json is a language, picked up at build time.
// A message is either a key string or { key, params }; arrays of messages are joined.
const files = import.meta.glob('./locales/*.json', { eager: true, import: 'default' });

export const locales = {};
for (const [path, data] of Object.entries(files)) {
  const code = path.match(/([\w-]+)\.json$/)[1];
  locales[code] = data;
}

const FALLBACK = 'en';
const STORE = 'fox-molder-lang';
let lang = pickInitial();
const listeners = new Set();

function pickInitial() {
  const saved = localStorage.getItem(STORE);
  if (saved && locales[saved]) return saved;
  for (const l of navigator.languages || [navigator.language || '']) {
    const short = l.toLowerCase().split('-')[0];
    if (locales[l]) return l;
    if (locales[short]) return short;
  }
  return locales[FALLBACK] ? FALLBACK : Object.keys(locales)[0];
}

export function getLang() {
  return lang;
}

export function setLang(code) {
  if (!locales[code] || code === lang) return;
  lang = code;
  localStorage.setItem(STORE, code);
  for (const fn of listeners) fn(code);
}

export function onLangChange(fn) {
  listeners.add(fn);
}

export function langName(code) {
  return locales[code]?._meta?.name || code;
}

// One decimal is enough for millimetres and millilitres; tiny values such as
// a 0.002 mm tolerance keep two significant digits instead of becoming 0.
function fmtNumber(v) {
  const small = v !== 0 && Math.abs(v) < 0.1;
  return new Intl.NumberFormat(lang, small ? { maximumSignificantDigits: 2 } : { maximumFractionDigits: 1 }).format(v);
}

// t('key', {n: 2}) or t({key, params}) or t([msg, msg]).
export function t(key, params) {
  if (Array.isArray(key)) return key.map((m) => t(m)).join(' ');
  if (key && typeof key === 'object') return t(key.key, key.params);
  const text = locales[lang]?.[key] ?? locales[FALLBACK]?.[key] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, name) => {
    const v = params[name];
    if (v === undefined) return m;
    if (typeof v === 'number') return fmtNumber(v);
    if (v && typeof v === 'object') return t(v);
    return String(v);
  });
}

// Fills every element marked with data-i18n (text) or data-i18n-title (tooltip).
export function applyDom(root = document) {
  document.documentElement.lang = lang;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  document.title = t('app.title');
}
