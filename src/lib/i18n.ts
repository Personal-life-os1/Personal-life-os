import { dict } from './dict'
import { digits } from './format'
import { prefs, type Lang } from './prefs'

/** English text is the key; the dictionary holds [Pashto, Arabic]. A unit test proves none is missing. */
export function t(key: string, vars?: Record<string, string | number>): string {
  let s = prefs.language === 'en' ? (en[key] ?? key) : (dict[key]?.[prefs.language === 'ps' ? 0 : 1] ?? key)
  if (vars) for (const k in vars) s = s.replace(`{${k}}`, typeof vars[k] === 'number' ? digits(vars[k]) : String(vars[k]))
  return s
}
/** English wording for keys that are codes rather than text. */
import { codes } from './dict'
const en: Record<string, string> = Object.fromEntries(Object.entries(codes).map(([k, v]) => [k, v[0]]))
for (const [k, v] of Object.entries(codes)) dict[k] = [v[1], v[2]]

export const labels = (lang: Lang = prefs.language) => (lang === 'en' ? en : Object.fromEntries(Object.entries(dict).map(([k, v]) => [k, v[lang === 'ps' ? 0 : 1]])))
export const errText = (x: any) => {
  const code = x?.code ?? 'UNEXPECTED'
  const k = `err:${code}`
  return t(k in en ? k : 'err:UNEXPECTED', { d: x?.detail ?? '' })
}
