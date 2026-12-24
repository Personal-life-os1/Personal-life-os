import { Copy, Delete, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { calculate, pretty, toText } from '../lib/calc'
import { digits } from '../lib/format'
import { t } from '../lib/i18n'
import { useApp } from '../lib/store'
import { Button, IconButton, cn } from './ui'

const KEYS = ['C', '(', ')', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '%', '0', '.', '=']
/** Floats over the page without blocking it, so figures can be read while calculating. */
export function Calculator({ onClose }: { onClose: () => void }) {
  const { openForm, toast } = useApp()
  const [x, setX] = useState(''), [past, setPast] = useState<{ x: string; r: string }[]>([])
  const box = useRef<HTMLInputElement>(null)
  const v = calculate(x), r = v && toText(v), bad = !!x && !v
  const equals = () => { if (r === null || r === x) return; setPast((p) => [{ x, r }, ...p].slice(0, 20)); setX(r) }
  const press = (k: string) => {
    const el = box.current!
    if (k === 'C') setX('')
    else if (k === '=') equals()
    else { const a = el.selectionStart ?? x.length, b = el.selectionEnd ?? a; setX(x.slice(0, a) + k + x.slice(b)); requestAnimationFrame(() => el.setSelectionRange(a + 1, a + 1)) }
    el.focus()
  }
  const back = () => { const el = box.current!, a = el.selectionStart ?? x.length, b = el.selectionEnd ?? a, s = a === b ? Math.max(0, a - 1) : a; setX(x.slice(0, s) + x.slice(b)); requestAnimationFrame(() => el.setSelectionRange(s, s)); el.focus() }
  const amount = v && v.n > 0n ? toText(v, 2) : ''
  const record = (kind: string) => { openForm(kind, { amount }); onClose() }
  return (
    <section role="dialog" aria-label={t('Calculator')} className="pop noprint fixed end-6 top-16 z-30 w-68 rounded-lg border bg-surface p-3 shadow-2xl" onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <header className="mb-2 flex items-center justify-between"><h2 className="font-display text-base font-semibold">{t('Calculator')}</h2><IconButton icon={X} label={t('Close')} onClick={onClose} /></header>
      {!!past.length && <ul className="mb-2 max-h-24 overflow-y-auto text-[13px]">{past.map((p, i) => <li key={i}><button dir="ltr" className="flex w-full justify-between gap-3 rounded px-1.5 py-0.5 text-soft hover:bg-raised hover:text-ink" onClick={() => { setX(p.r); box.current?.focus() }}><span className="truncate">{digits(p.x)}</span><span className="font-medium">= {pretty(p.r)}</span></button></li>)}</ul>}
      <div className="rounded-md border bg-raised px-3 py-2" dir="ltr">
        <input ref={box} autoFocus dir="ltr" inputMode="decimal" autoComplete="off" aria-label={t('Calculation')} value={x} onChange={(e) => setX(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === '=') { e.preventDefault(); equals() } }} className="w-full bg-transparent text-right text-[15px] text-soft outline-none" />
        <div className="flex items-center justify-between gap-2"><IconButton icon={Copy} label={t('Copy')} disabled={!r} onClick={() => navigator.clipboard.writeText(r!).then(() => toast(t('Copied')), () => {})} /><output aria-label={t('Result')} className={cn('truncate text-right text-[1.4rem] font-semibold leading-snug', bad && 'opacity-40')}>{r ? pretty(r) : digits(0)}</output></div>
      </div>
      <div dir="ltr" className="mt-2 grid grid-cols-4 gap-1.5">
        {KEYS.map((k) => <Button key={k} v={k === '=' ? 'primary' : 'outline'} aria-label={k === 'C' ? t('Clear') : k} className={cn('h-8.5 px-0 text-[15px]', '÷×−+=%()C'.includes(k) && k !== '=' && 'bg-raised text-goldink')} onClick={() => press(k)}>{k === '.' ? (digits(1) === '1' ? '.' : '٫') : /\d/.test(k) ? digits(k) : k}</Button>)}
      </div>
      <div className="mt-2 flex items-center justify-between gap-1.5"><span className="flex gap-1.5"><Button size="sm" disabled={!amount} onClick={() => record('expense')}>{t('Record as expense')}</Button><Button size="sm" disabled={!amount} onClick={() => record('income')}>{t('Record as income')}</Button></span><IconButton icon={Delete} label={t('Delete last')} onClick={back} /></div>
    </section>
  )
}
