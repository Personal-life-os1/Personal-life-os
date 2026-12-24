import { cleanNumber, digits } from './format'
import { prefs } from './prefs'

/** Exact fractions, so 0.1 + 0.2 is 0.3 and 10 ÷ 3 × 3 is 10. */
type Q = { n: bigint; d: bigint }
const abs = (x: bigint) => (x < 0n ? -x : x)
const gcd = (a: bigint, b: bigint): bigint => (b ? gcd(b, a % b) : a)
function q(n: bigint, d = 1n): Q {
  if (d === 0n) throw new Error('zero')
  const g = gcd(abs(n), abs(d)) || 1n
  return d < 0n ? { n: -n / g, d: -d / g } : { n: n / g, d: d / g }
}
const add = (a: Q, b: Q) => q(a.n * b.d + b.n * a.d, a.d * b.d)
const mul = (a: Q, b: Q) => q(a.n * b.n, a.d * b.d)
const neg = (a: Q) => q(-a.n, a.d)

/** Value of + − × ÷ % and brackets. After + or −, a percentage is taken of what precedes it: 200 + 10% = 220. */
export function calculate(input: string): Q | null {
  const s = cleanNumber(input).replace(/[×x*]/gi, '*').replace(/[÷/]/g, '/').replace(/٪/g, '%')
  if (!s || s.length > 200) return null
  const tok = s.match(/\d+\.?\d*|\.\d+|[-+*/%()]/g)
  if (!tok || tok.join('') !== s) return null
  let i = 0
  const factor = (): { v: Q; pct: boolean } => {
    const t = tok[i++]
    let v: Q
    if (t === '-') { const f = factor(); return { v: neg(f.v), pct: f.pct } }
    if (t === '+') return factor()
    if (t === '(') { v = sum(); if (tok[i++] !== ')') throw new Error('bracket') }
    else if (t && /\d/.test(t)) { const [w, f = ''] = t.split('.'); v = q(BigInt((w || '0') + f), 10n ** BigInt(f.length)) }
    else throw new Error('syntax')
    let pct = false
    while (tok[i] === '%') { i++; v = mul(v, q(1n, 100n)); pct = true }
    return { v, pct }
  }
  const term = () => {
    let { v, pct } = factor()
    while (tok[i] === '*' || tok[i] === '/') { const op = tok[i++], b = factor().v; v = op === '*' ? mul(v, b) : mul(v, q(b.d, b.n)); pct = false }
    return { v, pct }
  }
  const sum = (): Q => {
    let v = term().v
    while (tok[i] === '+' || tok[i] === '-') { const op = tok[i++], t = term(), b = t.pct ? mul(v, t.v) : t.v; v = add(v, op === '+' ? b : neg(b)) }
    return v
  }
  try { const v = sum(); return i === tok.length ? v : null } catch { return null }
}
/** Decimal text with at most `dec` places, rounded half up, without trailing zeros. */
export function toText(v: Q, dec = 8): string {
  const p = 10n ** BigInt(dec), a = (abs(v.n) * p * 2n + v.d) / (v.d * 2n)
  const f = (a % p).toString().padStart(dec, '0').replace(/0+$/, '')
  return (v.n < 0n && a ? '-' : '') + (a / p) + (dec && f ? '.' + f : '')
}
/** The same text with separators and the chosen numerals. */
export function pretty(s: string): string {
  const local = prefs.numerals === 'local' && prefs.language !== 'en'
  const [w, f] = s.replace('-', '').split('.')
  return (s.startsWith('-') ? '−' : '') + digits(w.replace(/\B(?=(\d{3})+(?!\d))/g, local ? '٬' : ',') + (f ? (local ? '٫' : '.') + f : ''))
}
