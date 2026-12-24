import { ArrowDown, ArrowUp, FileText, Paperclip, Search, Table2, ChartNoAxesCombined, Trash2, Download } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { browserDownload, call, fileToB64, isTauri, pickSave, type Row } from '../lib/api'
import { monthShort, monthTitle } from '../lib/dates'
import { compact, fileSize } from '../lib/format'
import { errText, t } from '../lib/i18n'
import { isRtl } from '../lib/prefs'
import { refresh, useApp, useData } from '../lib/store'
import { Button, Card, Empty, IconButton, Modal, Money, cn } from './ui'

export type Col = { key: string; label: string; render?: (r: Row) => ReactNode; sort?: (r: Row) => string | number | null; end?: boolean; hide?: boolean }
export function DataTable({ rows, cols, empty, onRow, actions, foot }: { rows?: Row[]; cols: Col[]; empty: ReactNode; onRow?: (r: Row) => void; actions?: (r: Row) => ReactNode; foot?: ReactNode }) {
  const [s, setS] = useState<{ k: string; d: number } | null>(null)
  const [max, setMax] = useState(100)
  const vis = cols.filter((c) => !c.hide)
  const list = useMemo(() => {
    const c = s && cols.find((x) => x.key === s.k)
    if (!c || !rows) return rows
    const f = c.sort ?? ((r: Row) => r[c.key])
    return [...rows].sort((a, b) => { const x = f(a) ?? '', y = f(b) ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * s!.d })
  }, [rows, cols, s])
  if (!list) return <div className="h-40" aria-busy="true" />
  if (!list.length) return <>{empty}</>
  return (
    <div className="overflow-x-auto">
      <table className="w-full">
        <thead><tr className="border-b text-sm text-soft">
          {vis.map((c) => (
            <th key={c.key} scope="col" aria-sort={s?.k === c.key ? (s.d > 0 ? 'ascending' : 'descending') : undefined} className={cn('px-3 py-2 font-medium first:ps-0', c.end ? 'text-end' : 'text-start')}>
              <button className="inline-flex items-center gap-1 whitespace-nowrap hover:text-ink" onClick={() => setS(s?.k === c.key ? (s.d > 0 ? { k: c.key, d: -1 } : null) : { k: c.key, d: 1 })}>
                {c.label}{s?.k === c.key && (s.d > 0 ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}
              </button>
            </th>
          ))}
          {actions && <th className="w-10" aria-label={t('Actions')} />}
        </tr></thead>
        <tbody>
          {list.slice(0, max).map((r, i) => (
            <tr key={r.id ?? r.code ?? i} className={cn('border-b last:border-0 hover:bg-raised', onRow && 'cursor-pointer')} onClick={() => onRow?.(r)}>
              {vis.map((c) => <td key={c.key} className={cn('px-3 py-2.5 first:ps-0', c.end && 'text-end')}>{c.render ? c.render(r) : r[c.key]}</td>)}
              {actions && <td className="whitespace-nowrap py-1 text-end" onClick={(e) => e.stopPropagation()}>{actions(r)}</td>}
            </tr>
          ))}
        </tbody>
        {foot && <tfoot>{foot}</tfoot>}
      </table>
      {list.length > max && <Button size="sm" className="mt-3" onClick={() => setMax(max + 200)}>{t('Show more')}</Button>}
    </div>
  )
}
export const SearchBox = ({ value, onChange, label = t('Search') }: { value: string; onChange: (v: string) => void; label?: string }) => (
  <div className="relative w-60"><Search size={16} className="pointer-events-none absolute inset-y-0 start-3 my-auto text-soft" /><input type="search" dir="auto" aria-label={label} placeholder={label} className="input ps-9" value={value} onChange={(e) => onChange(e.target.value)} /></div>
)
export const PageHead = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><h1 className="font-display text-[1.5rem] font-semibold leading-tight">{title}</h1><div className="noprint flex flex-wrap items-center gap-2">{children}</div></div>
)
export const Stat = ({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) => (
  <div className="card min-w-0 rounded-lg border bg-surface px-4.5 py-3 shadow-card"><p className="text-sm text-soft">{label}</p><p className="mt-0.5 text-[1.3rem] font-semibold leading-snug">{children}</p>{sub && <div className="text-sm text-soft">{sub}</div>}</div>
)

// ------------------------------------------------------------------ charts

type Series = { key: string; label: string; color?: 1 | 2 }
export function TrendChart({ title, data, series, cur, kind = 'line', height = 220, className, bare }: { title?: string; data: Row[]; series: Series[]; cur: string; kind?: 'line' | 'bar' | 'area'; height?: number; className?: string; bare?: boolean }) {
  const [table, setTable] = useState(false)
  const rtl = isRtl()
  const has = data.some((d) => series.some((s) => d[s.key]))
  const col = (s: Series) => (bare ? '#c6a45c' : `var(--c${s.color ?? 1})`)
  const axis = { stroke: 'transparent', tick: { fill: bare ? '#aebcc2' : 'var(--soft)', fontSize: 12 }, tickLine: false } as const
  const body = (
    <>
      <CartesianGrid vertical={false} stroke={bare ? '#ffffff1c' : 'var(--line)'} />
      <XAxis dataKey="key" reversed={rtl} tickFormatter={monthShort} minTickGap={14} {...axis} />
      <YAxis orientation={rtl ? 'right' : 'left'} width={56} tickFormatter={(v) => compact(v, cur)} tickCount={5} {...axis} />
      <ReferenceLine y={0} stroke={bare ? '#ffffff40' : 'var(--color-steel)'} />
      <Tooltip cursor={kind === 'bar' ? { fill: 'var(--raised)' } : { stroke: 'var(--color-steel)' }} isAnimationActive={false}
        content={({ active, payload, label }) => active && payload?.length ? (
          <div dir={rtl ? 'rtl' : 'ltr'} className="rounded-md border bg-surface px-3 py-2 text-sm text-ink shadow-xl">
            <p className="mb-1 font-semibold">{monthTitle(String(label))}</p>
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
  if (bare) return chart
  return (
    <Card title={title} className={className} action={has && <IconButton className="noprint" icon={table ? ChartNoAxesCombined : Table2} label={table ? t('Show chart') : t('Show table')} onClick={() => setTable(!table)} />}>
      {series.length > 1 && has && !table && <div className="mb-2 flex gap-4 text-sm text-soft">{series.map((s) => <span key={s.key} className="flex items-center gap-2"><i className="size-2.5 rounded-sm" style={{ background: col(s) }} />{s.label}</span>)}</div>}
      {table ? <DataTable rows={data} empty={null} cols={[{ key: 'key', label: t('Month'), render: (r) => monthTitle(r.key) }, ...series.map((s) => ({ key: s.key, label: s.label, end: true, render: (r: Row) => <Money v={r[s.key]} cur={cur} /> }))]} /> : chart}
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
