import { digits } from './format'
import { prefs, type Cal } from './prefs'

const M: Record<string, Record<Cal, string[]>> = {
  ps: {
    shamsi: ['وری', 'غویی', 'غبرګولی', 'چنګاښ', 'زمری', 'وږی', 'تله', 'لړم', 'لیندۍ', 'مرغومی', 'سلواغه', 'کب'],
    hijri: ['محرم', 'صفر', 'ربیع الاول', 'ربیع الثاني', 'جمادي الاول', 'جمادي الثاني', 'رجب', 'شعبان', 'رمضان', 'شوال', 'ذوالقعده', 'ذوالحجه'],
    gregorian: ['جنوري', 'فبروري', 'مارچ', 'اپرېل', 'مۍ', 'جون', 'جولای', 'اګست', 'سپټمبر', 'اکتوبر', 'نومبر', 'ډسمبر'],
  },
  ar: {
    shamsi: ['الحمل', 'الثور', 'الجوزاء', 'السرطان', 'الأسد', 'السنبلة', 'الميزان', 'العقرب', 'القوس', 'الجدي', 'الدلو', 'الحوت'],
    hijri: ['محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة', 'رجب', 'شعبان', 'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة'],
    gregorian: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
  },
  en: {
    shamsi: ['Hamal', 'Sawr', 'Jawza', 'Saratan', 'Asad', 'Sonbola', 'Mizan', 'Aqrab', 'Qaws', 'Jadi', 'Dalwa', 'Hut'],
    hijri: ['Muharram', 'Safar', 'Rabi I', 'Rabi II', 'Jumada I', 'Jumada II', 'Rajab', 'Shaban', 'Ramadan', 'Shawwal', 'Dhul-Qadah', 'Dhul-Hijjah'],
    gregorian: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  },
}
const W: Record<string, string[]> = {
  ps: ['یکشنبه', 'دوشنبه', 'درېشنبه', 'څلورشنبه', 'پنجشنبه', 'جمعه', 'شنبه'],
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
}

export type YMD = { y: number; m: number; d: number }
const utc = (iso: string) => new Date(iso + 'T12:00:00Z')
export const today = () => {
  const n = new Date()
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
}
export const addDays = (iso: string, n: number) => new Date(utc(iso).getTime() + n * 864e5).toISOString().slice(0, 10)
export const diffDays = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / 864e5)
export const weekday = (iso: string) => utc(iso).getUTCDay()
export const weekdayName = (i: number) => W[prefs.language][i]
export const weekOrder = () => Array.from({ length: 7 }, (_, i) => (i + Number(prefs.week_start)) % 7)
export const weekStart = (iso: string) => addDays(iso, -((weekday(iso) - Number(prefs.week_start) + 7) % 7))

const fmt = {
  shamsi: new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' }),
  hijri: new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' }),
}
const cache = new Map<string, YMD>()
export function parts(iso: string, cal: Cal = prefs.calendar): YMD {
  if (cal === 'gregorian') return { y: +iso.slice(0, 4), m: +iso.slice(5, 7), d: +iso.slice(8, 10) }
  const k = cal + iso
  let v = cache.get(k)
  if (!v) {
    const p = Object.fromEntries(fmt[cal].formatToParts(utc(iso)).map((x) => [x.type, parseInt(x.value)]))
    cache.set(k, (v = { y: p.year ?? p.relatedYear, m: p.month, d: p.day }))
  }
  return v
}
/** First day of the calendar month containing a date. */
export const monthStart = (iso: string, cal?: Cal) => addDays(iso, 1 - parts(iso, cal).d)
export function monthEnd(iso: string, cal?: Cal): string {
  const s = monthStart(iso, cal)
  return addDays(monthStart(addDays(s, 32), cal), -1)
}
export function addMonths(iso: string, n: number, cal?: Cal): string {
  let s = monthStart(iso, cal)
  for (; n > 0; n--) s = monthStart(addDays(s, 32), cal)
  for (; n < 0; n++) s = monthStart(addDays(s, -1), cal)
  return s
}
export type Period = { key: string; from: string; to: string }
export const monthOf = (iso: string): Period => ({ key: monthStart(iso), from: monthStart(iso), to: monthEnd(iso) })
export function yearOf(iso: string): Period {
  const from = addMonths(iso, 1 - parts(iso).m)
  return { key: from, from, to: addDays(addMonths(from, 12), -1) }
}
export const lastMonths = (iso: string, n: number) => Array.from({ length: n }, (_, i) => monthOf(addMonths(iso, i - n + 1)))
export function monthsIn(from: string, to: string): Period[] {
  const out: Period[] = []
  for (let s = monthStart(from); s <= to && out.length < 36; s = addMonths(s, 1)) out.push(monthOf(s))
  return out
}

export const monthName = (iso: string, cal: Cal = prefs.calendar) => M[prefs.language][cal][parts(iso, cal).m - 1]
/** Axis label: short in English; Pashto and Arabic month names are already short and abbreviating breaks letter joins. */
export const monthShort = (iso: string) => (prefs.language === 'en' ? monthName(iso).slice(0, 3) : monthName(iso))
export const monthTitle = (iso: string, cal: Cal = prefs.calendar) => `${monthName(iso, cal)} ${digits(parts(iso, cal).y)}`
export function fmtDate(iso?: string | null, cal: Cal = prefs.calendar): string {
  if (!iso) return ''
  const p = parts(iso.slice(0, 10), cal)
  return `${digits(p.d)} ${M[prefs.language][cal][p.m - 1]} ${digits(p.y)}`
}
export const fmtDay = (iso: string) => `${digits(parts(iso).d)} ${monthShort(iso)}`
export const fmtLong = (iso: string) => `${W[prefs.language][weekday(iso)]}${prefs.language === 'en' ? ',' : '،'} ${fmtDate(iso)}`
export const fmtStamp = (s?: string | null) => (s ? `${fmtDate(s)} ${digits(s.slice(11, 16))}` : '')
