import { prefs } from './prefs'

const LOCAL = { ps: '۰۱۲۳۴۵۶۷۸۹', ar: '٠١٢٣٤٥٦٧٨٩' }
/** Digits in the chosen numeral style. */
export function digits(s: string | number): string {
  const x = String(s)
  if (prefs.numerals === 'latin' || prefs.language === 'en') return x
  const d = LOCAL[prefs.language]
  return x.replace(/\d/g, (c) => d[+c])
}
export function num(n: number, dec = 0): string {
  const [w, f] = Math.abs(n).toFixed(dec).split('.')
  const local = prefs.numerals === 'local' && prefs.language !== 'en'
  const g = w.replace(/\B(?=(\d{3})+(?!\d))/g, local ? '٬' : ',')
  const neg = n < 0 && /[1-9]/.test(w + (f ?? ''))
  return (neg ? '−' : '') + digits(g + (f ? (local ? '٫' : '.') + f : ''))
}

const decs: Record<string, number> = {}
export function setCurrencies(items: { code: string; decimals: number }[]) { for (const c of items) decs[c.code] = c.decimals }
export const decimals = (cur: string) => decs[cur] ?? 2
export const money = (minor: number | null | undefined, cur: string) => (minor == null ? '—' : num(minor / 10 ** decimals(cur), decimals(cur)))
/** Short form for chart axes. */
export function compact(minor: number, cur: string): string {
  const v = minor / 10 ** decimals(cur)
  const a = Math.abs(v)
  const [d, u] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e3 ? [1e3, 'K'] : [1, '']
  const x = v / d
  return num(x, Math.abs(x) < 10 && x % 1 !== 0 ? 1 : 0) + u
}
/** Minor units as an editable decimal string. */
export function plain(minor: number, cur: string): string {
  const d = decimals(cur)
  const s = String(Math.abs(minor)).padStart(d + 1, '0')
  const r = d ? `${s.slice(0, -d)}.${s.slice(-d)}`.replace(/\.?0+$/, '') : s
  return (minor < 0 ? '-' : '') + r
}
/** Accept numbers typed on any keyboard: ۱۲٬۳۴۵٫۵۰ and 12,345.50 mean the same. */
export function cleanNumber(s: string): string {
  return s
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, '.')
    .replace(/[٬,\s\u200e\u200f\u061c]/g, '')
    .replace(/−/g, '-')
}
export const rateText = (e12: number) => num(Math.round(e12 / 1e6) / 1e6, 6).replace(/[0۰٠]+$/, '').replace(/[.٫]$/, '')
export const fileSize = (n: number) => (n < 1024 ? `${digits(n)} B` : n < 1048576 ? `${num(n / 1024)} KB` : `${num(n / 1048576, 1)} MB`)
