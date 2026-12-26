import { call, type Row } from './api'

export type FontInfo = { source: 'chosen' | 'linked' | 'system' | null; names: string[] }
const SAMPLE = 'زما ژوند زما په واک کې دی ښه پښتو ګړنګ ۱۲۳۴'
const width = (family: string) => {
  const c = document.createElement('canvas').getContext('2d')!
  c.font = `400 40px ${family}`
  return c.measureText(SAMPLE).width
}
const face = (items: Row[], adjust: number) => items.map((f) => `@font-face{font-family:'PLOS Script';font-weight:${f.bold ? '600 900' : items.length > 1 ? '100 599' : '400'};size-adjust:${adjust}%;src:url(data:font/ttf;base64,${f.data})}`).join('')

/** Use the user's Bahij Mitra for Pashto and Arabic text. Anything it lacks falls back to the bundled Noto fonts. */
export async function loadFont(): Promise<FontInfo> {
  const r = await call<{ source: FontInfo['source']; items: Row[] }>('font.get')
  let el = document.getElementById('plos-font')
  if (!el) { el = document.createElement('style'); el.id = 'plos-font'; document.head.append(el) }
  el.textContent = face(r.items, 100)
  if (r.items.length) {
    try {
      await Promise.all([document.fonts.load("400 40px 'PLOS Script'", SAMPLE), document.fonts.load("400 40px 'Noto Sans Arabic'", SAMPLE)])
      // Traditional faces are drawn small; bring them to the size the layout was designed for.
      const k = Math.round(Math.min(1.2, Math.max(1, (0.94 * width("'Noto Sans Arabic'")) / width("'PLOS Script'"))) * 100)
      if (k > 100) el.textContent = face(r.items, k)
    } catch { /* shown at its natural size */ }
  }
  return { source: r.source, names: r.items.map((x) => x.name) }
}
