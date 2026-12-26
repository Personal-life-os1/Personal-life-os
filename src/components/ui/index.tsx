// shadcn-style primitives on Radix, themed with the Academic Executive tokens in styles.css.
import { clsx, type ClassValue } from 'clsx'
import { Check, ChevronDown, CircleAlert, CircleCheck, CircleSlash, Clock, Inbox, ShieldCheck, TriangleAlert, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CalendarDays, X } from 'lucide-react'
import { Dialog as D, DropdownMenu as M, Popover as P, Select as S, Switch as W } from 'radix-ui'
import { useState, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react'
import { twMerge } from 'tailwind-merge'
import { addMonths, addDays, fmtDate, monthEnd, monthStart, monthTitle, parts, today, weekday, weekdayName, weekOrder } from '../../lib/dates'
import { decimals, digits, money, num } from '../../lib/format'
import { t } from '../../lib/i18n'
import { isRtl } from '../../lib/prefs'

export const cn = (...a: ClassValue[]) => twMerge(clsx(a))
export type Icon = ComponentType<{ size?: number; className?: string; strokeWidth?: number }>

const variants = {
  primary: 'bg-primary text-onprimary hover:bg-(--hover)',
  gold: 'bg-gold text-navy hover:brightness-105',
  outline: 'border-line bg-surface text-ink hover:border-steel hover:bg-raised',
  ghost: 'hover:bg-raised text-soft hover:text-ink',
  danger: 'border-bad/40 text-bad bg-surface hover:bg-bad hover:text-white dark:hover:text-navy',
}
export function Button({ v = 'outline', size = 'md', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { v?: keyof typeof variants; size?: 'sm' | 'md' | 'icon' }) {
  return (
    <button type="button" {...p}
      className={cn('inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md border border-transparent font-medium leading-none transition-[background-color,color,border-color,filter] duration-150 disabled:pointer-events-none disabled:opacity-50',
        variants[v], size === 'sm' ? 'h-7.5 gap-1.5 px-3 text-[12.5px] [&_svg]:size-3.5' : size === 'icon' ? 'size-8 shrink-0' : 'h-9 gap-2 px-3.5 text-[13.5px] [&_svg]:size-4', className)} />
  )
}
export const IconButton = ({ icon: I, label, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: Icon; label: string }) => (
  <Button v="ghost" size="icon" aria-label={label} title={label} className={cn('size-7.5 max-sm:size-9', className)} {...p}><I size={16} /></Button>
)

export function Card({ title, action, children, className, body }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; body?: string }) {
  return (
    <section className={cn('card flex min-w-0 flex-col rounded-lg border bg-surface shadow-card', className)}>
      {title && (
        <header className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-5 py-2 max-sm:px-4">
          <h2 className="font-display text-card font-semibold">{title}</h2>
          {action}
        </header>
      )}
      <div className={cn('min-w-0 flex-1 p-5 max-sm:p-4', body)}>{children}</div>
    </section>
  )
}
/** `trim` leaves out the decimals of a whole amount, for lists that should read calmly. */
export const Money = ({ v, cur, sign, code = true, trim, className }: { v?: number | null; cur: string; sign?: boolean; code?: boolean; trim?: boolean; className?: string }) => (
  <span className={cn('num', sign && v ? (v > 0 ? 'text-good' : 'text-bad') : '', className)}>
    {sign && v && v > 0 ? '+' : ''}{trim && v != null && v % 10 ** decimals(cur) === 0 ? num(v / 10 ** decimals(cur)) : money(v, cur)}{code && <span className="ms-1 text-[max(0.62em,11px)] font-normal text-soft">{cur}</span>}
  </span>
)
export type Tone = 'plain' | 'good' | 'bad' | 'warn' | 'info' | 'gold'
const inks: Record<Tone, string> = { plain: 'text-soft', good: 'text-good', bad: 'text-bad', warn: 'text-warn', info: 'text-info', gold: 'text-goldink' }
/** Soft for ordinary states, outline for neutral labels, solid only for what needs attention. */
export function Badge({ tone = 'plain', kind = tone === 'plain' ? 'outline' : 'soft', icon: I, children }: { tone?: Tone; kind?: 'soft' | 'outline' | 'solid'; icon?: Icon; children: ReactNode }) {
  return (
    <span className={cn('inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-sm border px-2 text-[11.5px] font-medium leading-none', inks[tone],
      kind === 'soft' && 'border-transparent bg-[color-mix(in_srgb,currentColor_9%,transparent)]', kind === 'outline' && (tone === 'plain' ? 'border-line' : 'border-current/35'), kind === 'solid' && 'border-transparent bg-current')}>
      {kind === 'solid' ? <span className="inline-flex items-center gap-1 text-surface">{I && <I size={13} />}{children}</span> : <>{I && <I size={13} className="shrink-0" />}{children}</>}
    </span>
  )
}
/** One fixed look per state across the whole application. The icon carries the meaning without colour. */
const STATUS: Record<string, { tone: Tone; icon: Icon; kind?: 'solid' }> = {
  paid: { tone: 'good', icon: CircleCheck }, active: { tone: 'good', icon: CircleCheck }, pending: { tone: 'warn', icon: Clock }, partial: { tone: 'warn', icon: Clock },
  attention: { tone: 'warn', icon: TriangleAlert }, overdue: { tone: 'bad', icon: CircleAlert, kind: 'solid' }, error: { tone: 'bad', icon: CircleAlert }, verified: { tone: 'info', icon: ShieldCheck }, inactive: { tone: 'plain', icon: CircleSlash },
}
export const StatusBadge = ({ status, children }: { status: keyof typeof STATUS; children: ReactNode }) => <Badge {...STATUS[status]}>{children}</Badge>
export const Progress = ({ pct, over, label }: { pct: number; over?: boolean; label: string }) => (
  <div role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-line">
    <div className={cn('h-full rounded-full transition-[width] duration-500', over ? 'bg-bad' : 'bg-c1')} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
  </div>
)
export const Empty = ({ text, action, onAction, icon: I = Inbox }: { text: string; action?: string; onAction?: () => void; icon?: Icon }) => (
  <div className="flex h-full min-h-32 flex-col items-center justify-center gap-3 py-3 text-center">
    <span className="grid size-11 place-items-center rounded-full bg-(--head) text-soft"><I size={20} strokeWidth={1.6} /></span>
    <p className="max-w-sm text-[13.5px] text-soft">{text}</p>
    {action && <Button size="sm" onClick={onAction}>{action}</Button>}
  </div>
)
export const Loading = ({ className }: { className?: string }) => <div aria-busy="true" className={cn('h-40 animate-pulse rounded-lg bg-(--head)', className)} />

export function Modal({ open, onClose, title, children, wide, footer, must }: { must?: boolean; open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-navy/50 dark:bg-black/60" />
        <D.Content aria-describedby={undefined}
          onOpenAutoFocus={(e) => { const f = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('input:not([type=file], [type=checkbox], [hidden]), textarea'); if (f) { e.preventDefault(); f.focus() } }} className={cn('pop fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[min(94vw,620px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-surface shadow-float', wide && 'w-[min(96vw,980px)]',
            'max-sm:left-0 max-sm:top-auto max-sm:bottom-(--kb) max-sm:max-h-[calc(var(--vvh)-var(--top)-12px)] max-sm:w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:animate-[sheet_0.2s_ease-out] max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0')}>
          <header className="flex shrink-0 items-center justify-between border-b px-6 py-3 max-sm:px-4">
            <D.Title className="font-display text-[17px] font-semibold">{title}</D.Title>
            {!must && <D.Close asChild><IconButton icon={X} label={t('Close')} /></D.Close>}
          </header>
          <div className="min-h-0 flex-auto overflow-y-auto px-6 py-5 max-sm:overscroll-contain max-sm:px-4 max-sm:py-4">{children}</div>
          {footer && <footer className="flex shrink-0 items-center justify-end gap-2 border-t bg-raised px-6 py-3 max-sm:px-4 max-sm:pb-[max(12px,var(--bottom))] max-sm:[&>button]:h-11 max-sm:[&>button]:flex-1">{footer}</footer>}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

export type Opt = { value: string; label: string }
export function Select({ value, onChange, options, placeholder, id, label, className, invalid }: { value: string; onChange: (v: string) => void; options: Opt[]; placeholder?: string; id?: string; label?: string; className?: string; invalid?: boolean }) {
  return (
    // Radix reserves the empty string, so "none" stands in for it.
    <S.Root value={value === '' ? undefined : value} onValueChange={(v) => onChange(v === '__none' ? '' : v)} key={value === '' ? 'empty' : 'set'}>
      <S.Trigger id={id} aria-label={label} aria-invalid={invalid} className={cn('input flex items-center justify-between gap-2 data-[placeholder]:text-soft', className)}>
        <span className="truncate"><S.Value placeholder={placeholder ?? t('Choose')} /></span><ChevronDown size={16} className="shrink-0 text-soft" />
      </S.Trigger>
      <S.Portal>
        <S.Content position="popper" sideOffset={4} className="pop z-[60] max-h-72 min-w-(--radix-select-trigger-width) overflow-hidden rounded-md border bg-surface shadow-float">
          <S.Viewport className="p-1">
            {options.map((o) => (
              <S.Item key={o.value} value={o.value === '' ? '__none' : o.value} className="flex cursor-pointer items-center justify-between gap-3 rounded-sm px-3 py-2 text-[13.5px] outline-none data-[highlighted]:bg-raised">
                <S.ItemText>{o.label}</S.ItemText><S.ItemIndicator><Check size={15} className="text-goldink" /></S.ItemIndicator>
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  )
}
export const Toggle = ({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: string; id?: string }) => (
  <W.Root id={id} checked={checked} onCheckedChange={onChange} aria-label={label} className="flex h-5 w-9 shrink-0 items-center rounded-full border bg-line p-0.5 transition-colors data-[state=checked]:justify-end data-[state=checked]:bg-primary">
    <W.Thumb className="block size-3.5 rounded-full bg-white shadow" />
  </W.Root>
)
export function Tabs({ value, onChange, items }: { value: string; onChange: (v: string) => void; items: Opt[] }) {
  return (
    <div role="tablist" className="noprint inline-flex flex-wrap gap-1 rounded-md border bg-surface p-0.75">
      {items.map((i) => (
        <button key={i.value} role="tab" aria-selected={value === i.value} onClick={() => onChange(i.value)}
          className={cn('rounded-sm px-3 py-0.5 text-[13px] max-sm:py-1.5 font-medium transition-colors', value === i.value ? 'bg-primary text-onprimary' : 'text-soft hover:bg-raised hover:text-ink')}>{i.label}</button>
      ))}
    </div>
  )
}
export function Menu({ trigger, items }: { trigger: ReactNode; items: { label: string; icon?: Icon; danger?: boolean; hidden?: boolean; on?: boolean; run: () => void }[] }) {
  return (
    <M.Root>
      <M.Trigger asChild>{trigger}</M.Trigger>
      <M.Portal>
        <M.Content align="end" sideOffset={6} className="pop z-50 min-w-48 rounded-md border bg-surface p-1 shadow-float">
          {items.filter((i) => !i.hidden).map((i) => (
            <M.Item key={i.label} onSelect={i.run} className={cn('flex cursor-pointer items-center gap-2.5 rounded-sm px-3 py-2 text-[13.5px] outline-none data-[highlighted]:bg-raised', i.danger && 'text-bad')}>
              {i.icon && <i.icon size={16} className={i.danger ? '' : 'text-soft'} />}{i.label}{i.on && <Check size={15} className="ms-auto text-goldink" />}
            </M.Item>
          ))}
        </M.Content>
      </M.Portal>
    </M.Root>
  )
}

export const Prev = () => (isRtl() ? <ChevronRight size={17} /> : <ChevronLeft size={17} />)
export const Next = () => (isRtl() ? <ChevronLeft size={17} /> : <ChevronRight size={17} />)
/** Date field in the user's calendar. The stored value is always an ISO Gregorian date. */
export function DateInput({ value, onChange, id, clearable, invalid, label }: { value: string; onChange: (v: string) => void; id?: string; clearable?: boolean; invalid?: boolean; label?: string }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(value || today())
  const s = monthStart(view)
  const n = parts(monthEnd(view)).d
  const lead = weekOrder().indexOf(weekday(s))
  const nav = (k: number) => setView(addMonths(view, k))
  const B = ({ k, l, children }: { k: number; l: string; children: ReactNode }) => <Button v="ghost" size="icon" className="size-7" aria-label={l} onClick={() => nav(k)}>{children}</Button>
  return (
    <P.Root open={open} onOpenChange={(o) => { setOpen(o); if (o) setView(value || today()) }}>
      <div className="relative">
        <P.Trigger id={id} aria-label={label} aria-invalid={invalid} data-date={value} className={cn('input flex items-center justify-between', !value && 'text-soft', invalid && 'border-bad')}>
          {value ? fmtDate(value) : t('Choose a date')}<CalendarDays size={16} className={cn('text-soft', clearable && value && 'opacity-0')} />
        </P.Trigger>
        {clearable && value && <button type="button" aria-label={t('Clear')} className="absolute inset-y-0 end-2.5 text-soft hover:text-ink" onClick={() => onChange('')}><X size={16} /></button>}
      </div>
      <P.Portal>
        <P.Content align="start" sideOffset={5} className="pop z-[60] w-76 rounded-md border bg-surface p-3 shadow-float">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex"><B k={-12} l={t('Previous year')}>{isRtl() ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}</B><B k={-1} l={t('Previous month')}><Prev /></B></span>
            <b className="font-display font-semibold">{monthTitle(view)}</b>
            <span className="flex"><B k={1} l={t('Next month')}><Next /></B><B k={12} l={t('Next year')}>{isRtl() ? <ChevronsLeft size={16} /> : <ChevronsRight size={16} />}</B></span>
          </div>
          <div className="grid grid-cols-7 text-center">
            {weekOrder().map((w) => <span key={w} className="truncate pb-1 text-[11px] text-soft" title={weekdayName(w)}>{weekdayName(w).slice(0, isRtl() ? 4 : 2)}</span>)}
            {Array.from({ length: lead }, (_, i) => <span key={'x' + i} />)}
            {Array.from({ length: n }, (_, i) => {
              const d = addDays(s, i)
              return <button type="button" key={d} data-day={d} onClick={() => { onChange(d); setOpen(false) }}
                className={cn('h-8 rounded hover:bg-raised', d === today() && 'font-bold text-goldink', d === value && 'bg-primary text-onprimary hover:bg-primary')}>{digits(i + 1)}</button>
            })}
          </div>
          <Button v="ghost" size="sm" className="mt-1 w-full" onClick={() => { onChange(today()); setOpen(false) }}>{t('Today')}</Button>
        </P.Content>
      </P.Portal>
    </P.Root>
  )
}
