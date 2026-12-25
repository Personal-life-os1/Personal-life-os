import { ArrowDown, ArrowUp, ArrowUpDown, ChartPie, Columns3, FileSpreadsheet, FileText, Paperclip, Search, Table2, ChartNoAxesCombined, Trash2, Download } from 'lucide-react'
import { DropdownMenu as M } from 'radix-ui'
import { useMemo, useState, type ReactNode } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { browserDownload, call, fileToB64, isTauri, pickSave, type Row } from '../lib/api'
import { fmtDay, fmtLong, monthShort, monthStart, monthTitle, parts } from '../lib/dates'
import { compact, decimals, digits, fileSize, num } from '../lib/format'
import { errText, t } from '../lib/i18n'
import { isRtl } from '../lib/prefs'
import { usePhone } from '../lib/phone'
import { refresh, useApp, useData } from '../lib/store'
import { Button, Card, Empty, IconButton, Loading, Modal, Money, Next, Prev, Tabs, cn, type Icon } from './ui'

/** `money` gives [minor units, currency]; it lets the Excel export write a real number and its currency. */
export type Col = { key: string; label: string; render?: (r: Row) => ReactNode; sort?: (r: Row) => string | number | null; text?: (r: Row) => string | number | null | undefined; money?: (r: Row) => [number, string]; end?: boolean; hide?: boolean }
const PAGE = 25
const hiddenCols = (name?: string): string[] => { try { return name ? JSON.parse(localStorage.getItem('plos-cols-' + name) ?? '[]') : [] } catch { return [] } }
/** `name` marks a main table: it gets column visibility and export. */
/** The same rows for a narrow screen: a name and a figure on the first line, everything else beneath it. */
function PhoneRows({ rows, cols, title, onRow, actions }: { rows: Row[]; cols: Col[]; title?: string; onRow?: (r: Row) => void; actions?: (r: Row) => ReactNode }) {
  const show = (c: Col, r: Row): ReactNode => (c.render ? c.render(r) : r[c.key])
  const name = cols.find((c) => c.key === 'description' || c.key === 'name') ?? cols[0], value = cols.find((c) => c.end && c !== name)
  const rest = cols.filter((c) => c !== name && c !== value)
  return (
    <ul aria-label={title ?? t('Table')} className="-mx-4 [&:not(:first-child)]:border-t">{rows.map((r, i) => (
      <li key={r.id ?? r.code ?? i} className="flex items-center gap-1 border-b px-4 py-3 last:border-0">
        <div className="min-w-0 flex-1" role={onRow && 'button'} tabIndex={onRow ? 0 : undefined} onClick={() => onRow?.(r)} onKeyDown={(e) => { if (onRow && e.key === 'Enter') onRow(r) }}>
          <div className="flex items-start justify-between gap-3"><span className="min-w-0 break-words font-medium">{show(name, r)}</span>{value && <span className="shrink-0">{show(value, r)}</span>}</div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-soft">{rest.map((c) => { const x = show(c, r); return x === '' || x == null || x === false ? null : c.end ? <span key={c.key}>{c.label}: {x}</span> : <span key={c.key} className={cn(c.key === 'share' && 'w-full')}>{x}</span> })}</div>
        </div>
        {actions && <span className="shrink-0">{actions(r)}</span>}
      </li>
    ))}</ul>
  )
}
export function DataTable({ rows, cols, empty, onRow, actions, name, title }: { rows?: Row[]; cols: Col[]; empty: ReactNode; onRow?: (r: Row) => void; actions?: (r: Row) => ReactNode; name?: string; title?: string }) {
  const { toast } = useApp()
  const phone = usePhone()
  const [s, setS] = useState<{ k: string; d: number } | null>(null)
  const [at, setAt] = useState(0)
  const [off, setOff] = useState(() => hiddenCols(name))
  const all = cols.filter((c) => !c.hide), vis = all.filter((c) => !off.includes(c.key))
  const list = useMemo(() => {
    const c = s && cols.find((x) => x.key === s.k)
    if (!c || !rows) return rows
    const f = c.sort ?? ((r: Row) => (c.money ? c.money(r)[0] : r[c.key]))
    return [...rows].sort((a, b) => { const x = f(a) ?? '', y = f(b) ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * s!.d })
  }, [rows, cols, s])
  if (!list) return <Loading />
  if (!list.length) return <>{empty}</>
  const pages = Math.ceil(list.length / PAGE), page = Math.min(at, pages - 1)
  const toggle = (k: string) => { const o = off.includes(k) ? off.filter((x) => x !== k) : [...off, k]; if (o.length < all.length) { setOff(o); try { localStorage.setItem('plos-cols-' + name, JSON.stringify(o)) } catch { /* display only */ } } }
  const excel = async () => {
    const file = `PLOS-${name}.xlsx`
    const args = {
      title: title ?? name, rtl: isRtl(), heads: vis.flatMap((c) => (c.money ? [c.label, t('Currency')] : [c.label])),
      rows: list.map((r) => vis.flatMap((c) => { if (c.money) { const [v, cur] = c.money(r); return [v / 10 ** decimals(cur), cur] } const shown = c.text ? c.text(r) : c.render?.(r); return [typeof shown === 'string' || typeof shown === 'number' ? shown : (r[c.key] ?? '')] })),
    }
    try {
      if (!isTauri()) return browserDownload(file, (await call('table.xlsx', args)).data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      const path = await pickSave(file, 'xlsx')
      if (path) { await call('table.xlsx', { ...args, path }); toast(t('Saved')) }
    } catch (x) { toast(errText(x), true) }
  }
  return (
    <div>
      {name && !phone && <div className="noprint -mt-1 mb-2 flex items-center justify-end gap-1.5">
        <M.Root><M.Trigger asChild><Button size="sm" v="ghost"><Columns3 />{t('Columns')}</Button></M.Trigger><M.Portal><M.Content align="end" sideOffset={6} className="pop z-50 min-w-44 rounded-md border bg-surface p-1 shadow-float">
          {all.map((c) => <M.CheckboxItem key={c.key} checked={!off.includes(c.key)} onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggle(c.key)} className="flex cursor-pointer items-center gap-2.5 rounded-sm px-3 py-1.5 text-[13.5px] outline-none data-[highlighted]:bg-raised"><i className={cn('grid size-4 place-items-center rounded border not-italic', !off.includes(c.key) && 'border-primary bg-primary text-onprimary')}>{!off.includes(c.key) && '✓'}</i>{c.label}</M.CheckboxItem>)}
        </M.Content></M.Portal></M.Root>
        <Button size="sm" v="ghost" onClick={excel}><FileSpreadsheet />{t('Export')}</Button>
      </div>}
      {phone ? <PhoneRows rows={list.slice(page * PAGE, (page + 1) * PAGE)} cols={vis} title={title} onRow={onRow} actions={actions} /> : <div className="relative overflow-x-auto rounded-md border" tabIndex={0} role="region" aria-label={title ?? t('Table')}>
        <table className="w-full text-[13.5px]">
          <thead><tr className="border-b bg-(--head) text-[12.5px] text-soft">
            {vis.map((c) => (
              <th key={c.key} scope="col" aria-sort={s?.k === c.key ? (s.d > 0 ? 'ascending' : 'descending') : undefined} className={cn('h-10 px-4 font-semibold', c.end ? 'text-end' : 'text-start')}>
                <button className="group inline-flex items-center gap-1 whitespace-nowrap hover:text-ink" onClick={() => setS(s?.k === c.key ? (s.d > 0 ? { k: c.key, d: -1 } : null) : { k: c.key, d: 1 })}>
                  {c.label}{s?.k === c.key ? (s.d > 0 ? <ArrowUp size={13} /> : <ArrowDown size={13} />) : <ArrowUpDown size={12} className="opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60" />}
                </button>
              </th>
            ))}
            {actions && <th className="w-10"><span className="sr-only">{t('Actions')}</span></th>}
          </tr></thead>
          <tbody>
            {list.slice(page * PAGE, (page + 1) * PAGE).map((r, i) => (
              <tr key={r.id ?? r.code ?? i} tabIndex={onRow ? 0 : undefined} className={cn('border-b transition-colors last:border-0 hover:bg-raised', onRow && 'cursor-pointer')} onClick={() => onRow?.(r)} onKeyDown={(e) => { if (onRow && e.key === 'Enter' && e.target === e.currentTarget) onRow(r) }}>
                {vis.map((c) => <td key={c.key} className={cn('h-11 px-4 py-1.5', c.end && 'text-end')}>{c.render ? c.render(r) : r[c.key]}</td>)}
                {actions && <td className="whitespace-nowrap pe-3 text-end" onClick={(e) => e.stopPropagation()}>{actions(r)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
      {pages > 1 && <nav aria-label={t('Pages')} className="noprint mt-3 flex items-center justify-between gap-3 text-[12.5px] text-soft">
        <span>{t('{a} to {b} of {n}', { a: page * PAGE + 1, b: Math.min((page + 1) * PAGE, list.length), n: list.length })}</span>
        <span className="flex items-center gap-1.5"><Button size="icon" className="size-7.5" aria-label={t('Previous')} disabled={!page} onClick={() => setAt(page - 1)}><Prev /></Button><span className="px-1">{digits(page + 1)} / {digits(pages)}</span><Button size="icon" className="size-7.5" aria-label={t('Next')} disabled={page >= pages - 1} onClick={() => setAt(page + 1)}><Next /></Button></span>
      </nav>}
    </div>
  )
}
export const SearchBox = ({ value, onChange, label = t('Search') }: { value: string; onChange: (v: string) => void; label?: string }) => (
  <div className="relative w-60 max-sm:col-span-2 max-sm:w-full"><Search size={16} className="pointer-events-none absolute inset-y-0 start-3 my-auto text-soft" /><input type="search" dir="auto" aria-label={label} placeholder={label} className="input ps-9" value={value} onChange={(e) => onChange(e.target.value)} /></div>
)
export function PageHead({ title, text, children }: { title: string; text?: ReactNode; children?: ReactNode }) {
  const { page } = useApp()
  return <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 max-sm:mb-4"><div className="min-w-0"><h1 className="text-title font-semibold leading-snug max-sm:sr-only">{title}</h1><p className="text-[13.5px] text-soft">{text ?? t('desc:' + page)}</p></div>{children && <div className="noprint flex flex-wrap items-center gap-2">{children}</div>}</div>
}
/** One key figure: heading, value, the same value in other currencies, then details. */
/** Each kind of figure keeps one colour wherever it appears. */
const TONES = { good: 'bg-good/10 text-good', bad: 'bg-bad/10 text-bad', warn: 'bg-warn/10 text-warn', info: 'bg-info/10 text-info', gold: 'bg-gold/18 text-goldink', plain: 'bg-(--head) text-ink' }
export type Tone = keyof typeof TONES
/** Coloured icon, name and a short note beneath it. */
export const CardHead = ({ icon: I, tone = 'plain', title, note }: { icon: Icon; tone?: Tone; title: string; note?: string }) => (
  <><span className={cn('grid size-10 shrink-0 place-items-center rounded-lg', TONES[tone])}><I size={20} strokeWidth={1.8} /></span><span className="min-w-0 text-start"><h2 className="truncate text-card font-semibold leading-snug">{title}</h2>{note && <span className="block truncate text-small leading-snug text-soft">{note}</span>}</span></>
)
/** A key figure. With nothing recorded yet it shows `none` and the one thing to do next (`action`). `lead` is the navy card. */
export function StatCard({ icon, title, note, value, none, add, action, tone = 'plain', lead, onOpen, children }: { icon: Icon; title: string; note?: string; value?: ReactNode; none?: string; add?: ReactNode; action?: ReactNode; tone?: Tone; lead?: boolean; onOpen?: () => void; children?: ReactNode }) {
  const head = <CardHead icon={icon} tone={tone} title={title} note={value ? note : undefined} />
  return (
    <section aria-label={title} className={cn('card flex min-w-0 flex-col rounded-lg border bg-surface p-5 max-sm:p-4 text-ink shadow-card transition-[border-color] duration-200 hover:border-steel', lead && 'lead')}>
      <div className="flex items-center justify-between gap-2">
        {onOpen ? <button className="flex min-w-0 items-center gap-3 rounded-sm text-start hover:text-goldink" onClick={onOpen}>{head}</button> : <div className="flex min-w-0 items-center gap-3">{head}</div>}
        {value ? add : null}
      </div>
      {value ? <div className="mt-4">{value}</div> : <div className="flex flex-1 flex-col items-center justify-center gap-3 px-2 pb-1 pt-5 text-center"><p className="text-[13.5px] leading-relaxed text-soft">{none}</p>{action}</div>}
      {!!value && children && <div className="mt-auto pt-3">{children}</div>}
    </section>
  )
}

// ------------------------------------------------------------------ charts

type Series = { key: string; label: string; color?: 1 | 2 | 3 }
export function TrendChart({ title, data, series, cur, kind = 'line', by = 'month', height = 240, className }: { title?: string; data: Row[]; series: Series[]; cur: string; kind?: 'line' | 'bar' | 'area'; by?: 'month' | 'day'; height?: number; className?: string }) {
  const [table, setTable] = useState(false)
  const rtl = isRtl(), one = by === 'day' && data.length > 7 && monthStart(data[0].key) === monthStart(data[data.length - 1].key), short = one ? (d: string) => digits(parts(d).d) : by === 'day' ? fmtDay : monthShort, long = by === 'day' ? fmtLong : monthTitle
  const has = data.some((d) => series.some((s) => d[s.key]))
  const col = (s: Series) => `var(--c${s.color ?? 1})`
  const axis = { stroke: 'transparent', tick: { fill: 'var(--soft)', fontSize: 12 }, tickLine: false } as const
  const body = (
    <>
      <CartesianGrid vertical={false} stroke={'var(--line)'} />
      <XAxis dataKey="key" reversed={rtl} tickFormatter={short} minTickGap={14} {...axis} />
      <YAxis orientation={rtl ? 'right' : 'left'} width={56} tickFormatter={(v) => compact(v, cur)} tickCount={5} {...axis} />
      <ReferenceLine y={0} stroke={'var(--steel)'} />
      <Tooltip cursor={kind === 'bar' ? { fill: 'var(--raised)' } : { stroke: 'var(--steel)' }} isAnimationActive={false}
        content={({ active, payload, label }) => active && payload?.length ? (
          <div dir={rtl ? 'rtl' : 'ltr'} className="rounded-md border bg-surface px-3 py-2 text-sm text-ink shadow-float">
            <p className="mb-1 font-semibold">{long(String(label))}</p>
            {series.map((s) => <p key={s.key} className="flex items-center justify-between gap-5"><span className="flex items-center gap-2 text-soft"><i className="size-2.5 rounded-sm" style={{ background: col(s) }} />{s.label}</span><Money v={payload[0].payload[s.key]} cur={cur} /></p>)}
          </div>
        ) : null} />
    </>
  )
  const m = { top: 8, right: 4, left: 4, bottom: 0 }
  const line = { strokeWidth: 2, isAnimationActive: false, dot: false, activeDot: { r: 4, stroke: 'var(--surface)', strokeWidth: 2 } }
  const chart = !has ? <Empty text={t('The chart appears once there are records.')} /> : (
    <div dir="ltr" role="img" aria-label={title} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        {kind === 'bar' ? <BarChart data={data} margin={m} barGap={2} barCategoryGap="28%">{body}{series.map((s) => <Bar key={s.key} dataKey={s.key} fill={col(s)} radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />)}</BarChart>
          : kind === 'area' ? <AreaChart data={data} margin={m}>{body}{series.map((s) => <Area key={s.key} type="linear" dataKey={s.key} stroke={col(s)} fill={col(s)} fillOpacity={0.12} {...line} />)}</AreaChart>
          : <LineChart data={data} margin={m}>{body}{series.map((s) => <Line key={s.key} type="linear" dataKey={s.key} stroke={col(s)} {...line} />)}</LineChart>}
      </ResponsiveContainer>
    </div>
  )
  return (
    <Card title={title} className={className} action={has && <IconButton className="noprint" icon={table ? ChartNoAxesCombined : Table2} label={table ? t('Show chart') : t('Show table')} onClick={() => setTable(!table)} />}>
      {series.length > 1 && has && !table && <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-soft">{series.map((s) => <span key={s.key} className="flex items-center gap-2"><i className="size-2.5 rounded-sm" style={{ background: col(s) }} />{s.label}</span>)}</div>}
      {table ? <DataTable rows={data} empty={null} cols={[{ key: 'key', label: by === 'day' ? t('Date') : t('Month'), render: (r) => long(r.key) }, ...series.map((s) => ({ key: s.key, label: s.label, end: true, money: (r: Row) => [r[s.key], cur] as [number, string], render: (r: Row) => <Money v={r[s.key]} cur={cur} /> }))]} /> : chart}
    </Card>
  )
}

type Slice = { label: string; v: number }
const HUES = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)']
/** Share of a whole. The five largest are named, the rest are joined as "Other"; every share is written beside its name. */
export function DonutChart({ title, sets, cur, className }: { title: string; sets: { key: string; label: string; items: Slice[] }[]; cur: string; className?: string }) {
  const [k, setK] = useState(sets[0].key)
  const set = sets.find((x) => x.key === k)!
  const sorted = set.items.filter((x) => x.v > 0).sort((a, b) => b.v - a.v)
  const rest = sorted.slice(5).reduce((n, x) => n + x.v, 0)
  const data = [...sorted.slice(0, 5).map((x, i) => ({ ...x, fill: HUES[i] })), ...(rest ? [{ label: t('Other'), v: rest, fill: 'var(--c0)' }] : [])]
  const sum = data.reduce((n, x) => n + x.v, 0)
  return (
    <Card title={title} className={className} action={<Tabs value={k} onChange={setK} items={sets.map((x) => ({ value: x.key, label: x.label }))} />}>
      {!data.length ? <Empty icon={ChartPie} text={t('The chart appears once there are records.')} /> : (
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-4">
          <div dir="ltr" role="img" aria-label={title} className="relative size-44 shrink-0">
            <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={data} dataKey="v" nameKey="label" innerRadius="68%" outerRadius="100%" startAngle={90} endAngle={-270} stroke="var(--surface)" strokeWidth={2} isAnimationActive={false} />
              <Tooltip isAnimationActive={false} content={({ active, payload }) => active && payload?.length ? <div dir={isRtl() ? 'rtl' : 'ltr'} className="rounded-md border bg-surface px-3 py-2 text-[13px] text-ink shadow-float">{payload[0].payload.label}: <Money v={payload[0].payload.v} cur={cur} /></div> : null} /></PieChart></ResponsiveContainer>
            <p className="pointer-events-none absolute inset-0 grid place-content-center text-center"><span className="text-[17px] font-semibold num">{compact(sum, cur)}</span><span className="text-[11.5px] text-soft">{cur}</span></p>
          </div>
          <ul className="min-w-48 flex-1 space-y-1.5 text-[13px]">{data.map((x) => <li key={x.label} className="flex items-center gap-2.5"><i className="size-2.5 shrink-0 rounded-sm" style={{ background: x.fill }} /><span className="min-w-0 flex-1 truncate">{x.label}</span><Money v={x.v} cur={cur} /><span className="num w-10 text-end text-soft">{num(Math.round((x.v / sum) * 100))}%</span></li>)}</ul>
        </div>
      )}
    </Card>
  )
}

// ------------------------------------------------------------------ attachments

const MAX = 50 * 1024 * 1024
export function Attachments({ type, id, title, onClose }: { type: string; id: number; title: string; onClose: () => void }) {
  const { toast, run } = useApp()
  const { data } = useData<Row[]>('attach.list', { owner_type: type, owner_id: id })
  const [view, setView] = useState<Row | null>(null)
  const add = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) {
      if (f.size > MAX) { toast(t('err:FILE_SIZE'), true); continue }
      try { await call('attach.add', { owner_type: type, owner_id: id, filename: f.name, mime: f.type, data: await fileToB64(f) }) } catch (x) { toast(errText(x), true) }
    }
    refresh()
  }
  const open = async (r: Row) => {
    if (/^image\/(png|jpe?g|gif|webp)$|^application\/pdf$/.test(r.mime)) { try { setView(await call('attach.get', { id: r.id })) } catch (x) { toast(errText(x), true) } } else void save(r)
  }
  const save = async (r: Row) => {
    try {
      if (!isTauri()) { const f = await call('attach.get', { id: r.id }); return browserDownload(f.filename, f.data, f.mime) }
      const p = await pickSave(r.filename, r.filename.split('.').pop() ?? '')
      if (p) await run('attach.export', { id: r.id, path: p }, t('Saved'))
    } catch (x) { toast(errText(x), true) }
  }
  return (
    <Modal open onClose={onClose} title={`${t('Files')}: ${title}`} wide={!!view}>
      {view ? (
        <div className="space-y-3">
          <Button size="sm" onClick={() => setView(null)}>{t('Back to files')}</Button>
          {view.mime === 'application/pdf' ? <PdfView data={view.data} /> : <img alt={view.filename} className="mx-auto max-h-[68vh]" src={`data:${view.mime};base64,${view.data}`} />}
        </div>
      ) : (
        <div className="space-y-4">
          <label className="flex cursor-pointer flex-col items-center gap-1 rounded-md border border-dashed border-steel p-6 text-center hover:bg-raised"
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void add(e.dataTransfer.files) }}>
            <Paperclip size={20} className="text-goldink" /><b className="font-medium">{t('Add files')}</b><span className="text-sm text-soft">{t('Stored encrypted. Up to 50 MB each.')}</span>
            <input type="file" multiple className="sr-only" onChange={(e) => void add(e.target.files)} />
          </label>
          {data?.map((r) => (
            <div key={r.id} className="flex items-center gap-3 border-b pb-3 last:border-0">
              <FileText size={18} className="shrink-0 text-goldink" /><button className="min-w-0 flex-1 truncate text-start hover:underline" dir="auto" onClick={() => open(r)}>{r.filename}</button>
              <span className="num text-sm text-soft">{fileSize(r.size)}</span>
              <IconButton icon={Download} label={t('Save a copy')} onClick={() => save(r)} /><IconButton icon={Trash2} label={t('Delete')} onClick={() => run('attach.delete', { id: r.id }, t('Deleted')).catch(() => {})} />
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}
function PdfView({ data }: { data: string }) {
  const url = useMemo(() => URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'application/pdf' })), [data])
  return <iframe title="PDF" src={url} className="h-[68vh] w-full rounded border" />
}
