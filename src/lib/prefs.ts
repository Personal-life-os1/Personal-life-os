export type Lang = 'ps' | 'ar' | 'en'
export type Cal = 'shamsi' | 'hijri' | 'gregorian'
export type Prefs = { language: Lang; theme: 'light' | 'dark' | 'system'; calendar: Cal; numerals: 'local' | 'latin'; week_start: number; sidebar?: 'open' | 'closed' }

/** Defaults follow the language until the user chooses otherwise. */
export const langDefaults: Record<Lang, Pick<Prefs, 'calendar' | 'numerals' | 'week_start'>> = {
  ps: { calendar: 'shamsi', numerals: 'local', week_start: 6 },
  ar: { calendar: 'gregorian', numerals: 'local', week_start: 0 },
  en: { calendar: 'gregorian', numerals: 'latin', week_start: 1 },
}
const KEY = 'plos-display'
function load(): Prefs {
  const base: Prefs = { language: 'ps', theme: 'light', ...langDefaults.ps }
  try { return { ...base, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return base }
}
export let prefs: Prefs = load()
const subs = new Set<() => void>()
export const onPrefs = (f: () => void) => (subs.add(f), () => void subs.delete(f))

export const isRtl = () => prefs.language !== 'en'
export const isDark = () => prefs.theme === 'dark' || (prefs.theme === 'system' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches)
export function applyPrefs() {
  const h = document.documentElement
  h.lang = prefs.language
  h.dir = isRtl() ? 'rtl' : 'ltr'
  h.classList.toggle('dark', isDark())
}
/** Only display choices are kept here, so the lock screen appears in the right language. */
export function setPrefs(p: Partial<Prefs>) {
  prefs = { ...prefs, ...p }
  if (typeof document === 'undefined') return
  try { localStorage.setItem(KEY, JSON.stringify(prefs)) } catch { /* display only */ }
  applyPrefs()
  subs.forEach((f) => f())
}
