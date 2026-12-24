import { readdirSync, readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { schemaFor } from '../../src/components/forms'
import { calculate, pretty, toText } from '../../src/lib/calc'
import { addMonths, fmtDate, lastMonths, monthEnd, monthOf, monthStart, parts, weekStart, yearOf } from '../../src/lib/dates'
import { codes, dict } from '../../src/lib/dict'
import { cleanNumber, compact, money, num, plain, setCurrencies } from '../../src/lib/format'
import { t } from '../../src/lib/i18n'
import { langDefaults, setPrefs } from '../../src/lib/prefs'

const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(`${d}/${f.name}`) : [`${d}/${f.name}`]))
beforeEach(() => setPrefs({ language: 'en', ...langDefaults.en }))

describe('translations', () => {
  it('every text used in the interface exists in Pashto and Arabic', () => {
    const missing = new Set<string>()
    for (const f of files('src').filter((x) => /\.tsx?$/.test(x) && !x.endsWith('dict.ts')))
      for (const m of readFileSync(f, 'utf8').matchAll(/\bt\(\s*(?:'((?:[^'\\]|\\.)*)'|"([^"]*)")\s*[,)]/g)) { const k = m[1] ?? m[2]; if (!(k in dict) && !(k in codes)) missing.add(k) }
    expect([...missing]).toEqual([])
  })
  it('every engine error, category and currency has a translation', () => {
    const src = files('src-tauri/core/src').map((f) => readFileSync(f, 'utf8')).join('\n')
    const internal = ['CONFIRM', 'NO_VAULT', 'CRYPTO', 'LEDGER_LOCKED', 'AUDIT_LOCKED', 'WAIT', 'UNKNOWN_COMMAND']
    const used = new Set([...src.matchAll(/\bed?\("([A-Z_]{4,})"/g)].map((m) => m[1]).filter((c) => !internal.includes(c)))
    expect([...used].filter((c) => !(`err:${c}` in codes))).toEqual([])
    const db = readFileSync('src-tauri/core/src/db.rs', 'utf8').split('fn seed')[1]
    const names = [...db.matchAll(/"([A-Z][A-Za-z& ]{3,})"/g)].map((m) => m[1]).filter((n) => /[a-z]/.test(n))
    expect(names.length).toBeGreaterThan(30)
    expect(names.filter((n) => !(n in dict))).toEqual([])
  })
  it('placeholders survive translation', () => {
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join()
    for (const [k, v] of Object.entries(dict)) if (!(k in codes)) for (const x of v) expect(ph(x), k).toBe(ph(k))
    for (const [k, v] of Object.entries(codes)) for (const x of v) expect(ph(x), k).toBe(ph(v[0]))
  })
  it('switches at once', () => { setPrefs({ language: 'ps' }); expect(t('Income')).toBe('عاید'); setPrefs({ language: 'ar' }); expect(t('Income')).toBe('الدخل') })
})

describe('calendars', () => {
  it('converts known dates', () => {
    expect(parts('2026-03-21', 'shamsi')).toEqual({ y: 1405, m: 1, d: 1 })
    expect(parts('2025-03-20', 'shamsi')).toEqual({ y: 1403, m: 12, d: 30 }) // leap year
    expect(parts('2026-06-16', 'hijri')).toEqual({ y: 1448, m: 1, d: 1 })
  })
  it('month boundaries follow the chosen calendar', () => {
    setPrefs({ calendar: 'shamsi' })
    expect(monthOf('2026-12-23')).toEqual({ key: '2026-12-22', from: '2026-12-22', to: '2027-01-20' })
    expect(yearOf('2026-12-23')).toMatchObject({ from: '2026-03-21', to: '2027-03-20' })
    setPrefs({ calendar: 'gregorian' })
    expect([monthStart('2028-02-15'), monthEnd('2028-02-15')]).toEqual(['2028-02-01', '2028-02-29'])
  })
  it('months never overlap or leave gaps', () => {
    for (const calendar of ['shamsi', 'hijri', 'gregorian'] as const) {
      setPrefs({ calendar })
      const m = lastMonths('2026-12-23', 36)
      for (let i = 1; i < m.length; i++) expect(new Date(m[i].from).getTime() - new Date(m[i - 1].to).getTime()).toBe(864e5)
      expect(addMonths(addMonths('2026-12-23', 7), -7)).toBe(monthStart('2026-12-23'))
    }
  })
  it('formats in Pashto', () => { setPrefs({ language: 'ps', ...langDefaults.ps }); expect(fmtDate('2026-12-23')).toBe('۲ مرغومی ۱۴۰۵'); expect(weekStart('2026-12-23')).toBe('2026-12-19') })
})

describe('numbers', () => {
  it('formats and parses in every numeral style', () => {
    setCurrencies([{ code: 'KWD', decimals: 3 }, { code: 'IRR', decimals: 0 }])
    expect(money(-123456789, 'USD')).toBe('−1,234,567.89')
    expect(money(1500, 'KWD')).toBe('1.500')
    expect(money(1500, 'IRR')).toBe('1,500')
    setPrefs({ language: 'ps', numerals: 'local' }); expect(num(1234.5, 2)).toBe('۱٬۲۳۴٫۵۰')
    setPrefs({ language: 'ar' }); expect(num(1234.5, 2)).toBe('١٬٢٣٤٫٥٠')
    for (const s of ['۱۲٬۳۴۵٫۵۰', '١٢٬٣٤٥٫٥٠', '12,345.50', ' 12345.50 ']) expect(cleanNumber(s)).toBe('12345.50')
  })
  it('round-trips minor units', () => { for (const v of [0, 5, 100, 1010, 123456, -250]) expect(Math.round(+plain(v, 'USD') * 100)).toBe(v); expect(plain(1000, 'USD')).toBe('10'); expect(plain(1000, 'IRR')).toBe('1000'); expect(compact(1250000, 'USD')).toBe('13K') })
})

describe('calculator', () => {
  const c = (s: string, d?: number) => { const v = calculate(s); return v && toText(v, d) }
  it('is exact and follows the usual order', () => {
    for (const [x, r] of [['0.1+0.2', '0.3'], ['10÷3×3', '10'], ['2+3×4', '14'], ['(2+3)×4', '20'], ['−5+2', '-3'], ['2×-3', '-6'], ['200+10%', '220'], ['200−10%', '180'], ['200×10%', '20'], ['50%', '0.5'], ['100+50×10%', '105'], ['1,250.50×2', '2501'], ['۱۲٫۵+۷٫۵', '20'], ['١٠٪', '0.1'], ['5.', '5'], ['9007199254740993+1', '9007199254740994']]) expect(c(x), x).toBe(r)
    expect(c('10÷3')).toBe('3.33333333'); expect(c('2÷3', 2)).toBe('0.67'); expect(c('0−1÷3', 0)).toBe('0'); expect(c('1000', 0)).toBe('1000')
  })
  it('gives nothing for unfinished or wrong input', () => { for (const x of ['', '1+', '5÷0', '(1', '1)', 'abc', '1..2', '()', '1 a']) expect(c(x), x).toBeNull() })
  it('shows the chosen numerals', () => { expect(pretty('-1234567.5')).toBe('−1,234,567.5'); setPrefs({ language: 'ps', numerals: 'local' }); expect(pretty('1234.5')).toBe('۱٬۲۳۴٫۵') })
})

describe('form validation', () => {
  const s = schemaFor([{ name: 'a', label: '', type: 'money', required: true }, { name: 'n', label: '', type: 'number' }])
  it('accepts local digits and rejects text', () => {
    expect(s.parse({ a: '۱۲٫۵', n: '' })).toEqual({ a: '12.5', n: '' })
    for (const a of ['', 'abc', '1.2.3', '.']) expect(s.safeParse({ a, n: '' }).success, a).toBe(false)
    expect(s.safeParse({ a: '1', n: '1.5' }).success).toBe(false)
  })
})
