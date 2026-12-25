import { ArrowDownLeft, ArrowDownRight, ArrowUpRight, CalendarDays, ChartNoAxesColumn, ChevronLeft, ChevronRight, CircleDollarSign, FileSpreadsheet, HandCoins, Landmark, Percent, PiggyBank, Printer, Scale, Tag, Wallet, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { APP_NAME, Emblem } from '../components/brand'
import { DataTable, DonutChart, PageHead, StatCard, TrendChart, type Tone } from '../components/data'
import { Button, Card, DateInput, Empty, IconButton, Loading, Money, Tabs, cn } from '../components/ui'
import { browserDownload, call, isTauri, pickSave, printPage, type Row } from '../lib/api'
import { addDays, addMonths, diffDays, fmtDate, fmtLong, lastMonths, monthOf, monthsIn, monthTitle, parts, today, weekStart, yearOf } from '../lib/dates'
import { digits, num } from '../lib/format'
import { errText, labels, t } from '../lib/i18n'
import { isRtl } from '../lib/prefs'
import { isIos } from '../lib/phone'
import { useApp, useData } from '../lib/store'
import { Also, BudgetRow, RateProblem, sysText } from './finance'

type Range = { from: string; to: string }
const range = (from: string, to: string): Range => ({ from, to })
const only = ({ from, to }: Range) => range(from, to)
/** The chosen period and the one before it, which is cut to the same number of days while the chosen one is still running. */
function periodOf(kind: string, at: string, custom: Range): { p: Range; prev: Range; title: string } {
  const week = (d: string) => range(weekStart(d), addDays(weekStart(d), 6))
  const p = kind === 'day' ? range(at, at) : kind === 'week' ? week(at) : kind === 'month' ? only(monthOf(at)) : kind === 'year' ? only(yearOf(at)) : range(custom.from, custom.to < custom.from ? custom.from : custom.to)
  const last = addDays(p.from, -1), long = diffDays(p.from, p.to)
  const prev = kind === 'month' ? only(monthOf(last)) : kind === 'year' ? only(yearOf(last)) : range(addDays(last, -long), last)
  if (p.from <= today() && today() < p.to) { const cut = addDays(prev.from, diffDays(p.from, today())); if (cut < prev.to) prev.to = cut }
  const title = kind === 'day' ? fmtLong(at) : kind === 'month' ? monthTitle(at) : kind === 'year' ? digits(parts(p.from).y) : `${fmtDate(p.from)} – ${fmtDate(p.to)}`
  return { p, prev, title }
}
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0)

/** How a figure compares with the period before. `up` says whether more of it is welcome. */
function Delta({ now, before, up }: { now: number; before: number; up?: boolean }) {
  if (now === before) return <span className="text-soft">{t('No change')}</span>
  const more = now > before, tone = up === undefined ? 'text-info' : more === up ? 'text-good' : 'text-bad', I = more ? ArrowUpRight : ArrowDownRight
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap font-medium', tone)}><I size={14} />{before > 0 ? <span className="num">{num(Math.abs(pct(now - before, before)))}%</span> : null}<span>{more ? t('More') : t('Less')}</span></span>
}

function Fact({ icon: I, label, children, note }: { icon: LucideIcon; label: string; children: ReactNode; note?: ReactNode }) {
  return <li className="flex gap-3 py-3 first:pt-0 last:pb-0"><span className="grid size-8 shrink-0 place-items-center rounded-md bg-raised text-goldink"><I size={16} /></span><div className="min-w-0 flex-1"><p className="text-small text-soft">{label}</p><p className="font-semibold leading-snug">{children}</p>{note && <p className="text-small text-soft">{note}</p>}</div></li>
}

export function Reports() {
  const { toast, run, openForm } = useApp()
  const [kind, setKind] = useState('month')
  const [at, setAt] = useState(today())
  const [custom, setCustom] = useState(range(addDays(today(), -30), today()))
  const [side, setSide] = useState('expense')
  const { p, prev, title } = periodOf(kind, at, custom)
  const end = p.to < today() ? p.to : today(), long = diffDays(p.from, p.to) + 1
  const daily = long <= 62
  const chart = kind === 'day' ? range(addDays(p.from, -6), p.to) : p
  const months = kind === 'year' || !daily ? monthsIn(p.from, p.to) : lastMonths(p.from, 6)
  const args = { ...p, prev, months, days: daily ? chart : undefined, month: only(monthOf(end)), year: only(yearOf(end)) }
  const { data: r, error } = useData('report', args)
  const step = (n: number) => setAt(kind === 'day' ? addDays(at, n) : kind === 'week' ? addDays(at, 7 * n) : addMonths(at, kind === 'month' ? n : 12 * n))
  const excel = async () => {
    const name = `PLOS-${p.from}-${p.to}.xlsx`
    const a = { ...args, labels: labels(), rtl: isRtl(), from_label: fmtDate(p.from), to_label: fmtDate(p.to) }
    try {
      if (!isTauri()) return browserDownload(name, (await call('report.xlsx', a)).data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      const path = await pickSave(name, 'xlsx')
      if (path) await run('report.xlsx', { ...a, path }, t('Report saved'))
    } catch (x: any) { if (x?.code) toast(errText(x), true) }
  }
  const [Back, Fwd] = isRtl() ? [ChevronRight, ChevronLeft] : [ChevronLeft, ChevronRight]
  return (
    <>
      <PageHead title={t('nav:reports')}>{!isIos() && <Button onClick={() => void printPage()}><Printer size={16} />{t('Print or save as PDF')}</Button>}<Button v="primary" onClick={excel}><FileSpreadsheet size={16} />{t('Export to Excel')}</Button></PageHead>
      <div className="mb-4 hidden items-center gap-3 border-b pb-3 print:flex"><Emblem size={40} /><p lang="ar" className="font-arabic text-2xl font-bold">{APP_NAME}</p></div>
      <div className="card mb-5 flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-lg border bg-surface px-4 py-3 shadow-card">
        <Tabs value={kind} onChange={(k) => { setKind(k); setAt(today()) }} items={[...['day', 'week', 'month', 'year'].map((k) => ({ value: k, label: t('span:' + k) })), { value: 'custom', label: t('Custom') }]} />
        <div className="flex flex-wrap items-center gap-2">
          {kind === 'custom'
            ? <span className="noprint flex items-center gap-2"><span className="w-44"><DateInput label={t('From')} value={custom.from} onChange={(from) => setCustom({ ...custom, from })} /></span>–<span className="w-44"><DateInput label={t('To')} value={custom.to} onChange={(to) => setCustom({ ...custom, to })} /></span></span>
            : <><IconButton className="noprint" icon={Back} label={t('Previous')} onClick={() => step(-1)} /><h2 className="min-w-36 text-center text-[17px] font-semibold">{title}</h2><IconButton className="noprint" icon={Fwd} label={t('Next')} disabled={p.to >= today()} onClick={() => step(1)} />
              {p.to < today() && <Button size="sm" className="noprint" onClick={() => setAt(today())}>{t('Today')}</Button>}</>}
          {kind === 'custom' && <h2 className="hidden text-[17px] font-semibold print:block">{title}</h2>}
        </div>
      </div>
      {error && <RateProblem error={error} />}
      {!error && !r && <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">{[1, 2, 3, 4].map((i) => <Loading key={i} className="h-52" />)}</div>}
      {r && <Body r={r} p={p} end={end} kind={kind} daily={daily} prev={prev} side={side} setSide={setSide} onBalance={(u) => openForm('balance', { account_id: u.id, name: u.name, currency: u.currency })} />}
    </>
  )
}

function Body({ r, p, end, kind, daily, prev, side, setSide, onBalance }: { r: Row; p: Range; end: string; kind: string; daily: boolean; prev: Range; side: string; setSide: (s: string) => void; onBalance: (u: Row) => void }) {
  const c = r.currency as string, before = r.prev as Row
  const figure = (k: string, title: string, icon: LucideIcon, tone: Tone, up?: boolean) => (
    <StatCard key={k} icon={icon} tone={tone} title={title} note={t('In this period')} value={<><p className="text-figure font-semibold leading-tight"><Money v={r[k]} cur={c} /></p><Also items={r.also} k={k} /></>}>
      <p className="flex flex-wrap items-center justify-between gap-x-3 text-small"><Delta now={r[k]} before={before[k]} up={up} /><span className="text-soft">{t('Before')} <Money v={before[k]} cur={c} /></span></p>
    </StatCard>
  )
  const cats = (k: string) => (r.categories as Row[]).filter((x) => x.kind === k && x.amount > 0)
  const spent = cats('expense'), earned = cats('income'), top = spent[0]
  const count = Math.max(1, diffDays(p.from, end) + 1), started = p.from <= today()
  const inside = (r.days as Row[]).filter((d) => d.key >= p.from && d.key <= p.to)
  const peak = kind !== 'day' && inside.length ? inside.reduce((a, b) => (b.expense > a.expense ? b : a)) : null
  const old = (id: number, k: string) => (before.categories as Row[]).find((x) => x.category_id === id && x.kind === k)?.amount ?? 0
  const list = side === 'expense' ? spent : earned, total = r[side]
  const pos = r.position as Row
  const Line = ({ k, v, sign }: { k: string; v: number; sign?: boolean }) => <div className="flex justify-between gap-4 border-b py-2.5 last:border-0"><span className="text-soft">{k}</span><Money v={v} cur={c} sign={sign} className="font-medium" /></div>
  const tiles: [string, number, LucideIcon, string][] = [[t('Available balance'), pos.accounts, Wallet, 'text-goldink'], [t('Savings'), pos.savings, PiggyBank, 'text-info'], [t('Property and things'), pos.assets, Landmark, 'text-goldink'], [t('Debts'), pos.debts, HandCoins, 'text-warn'], [t('dir:lent'), pos.lent, HandCoins, 'text-good']]
  return (
    <>
      <p className="-mt-2 mb-3 text-small text-soft">{t('Compared with')} <bdi>{prev.from === prev.to ? fmtDate(prev.from) : `${fmtDate(prev.from)} – ${fmtDate(prev.to)}`}</bdi></p>
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {figure('income', t('Income'), ArrowDownLeft, 'good', true)}{figure('expense', t('Expenses'), ArrowUpRight, 'bad', false)}{figure('repaid', t('Debt repaid'), HandCoins, 'warn', true)}{figure('saved', t('Moved to savings'), PiggyBank, 'info', true)}
      </div>
      <div className="mt-5 grid gap-5 lg:grid-cols-12">
        {daily ? <TrendChart className="lg:col-span-8" title={kind === 'day' ? t('Expenses in the last {n} days', { n: digits(7) }) : t('Expenses day by day')} by="day" data={r.days} kind="bar" cur={c} height={372} series={[{ key: 'expense', label: t('Expenses'), color: 2 }]} />
          : <TrendChart className="lg:col-span-8" title={t('Expenses month by month')} data={r.trend} kind="bar" cur={c} height={372} series={[{ key: 'expense', label: t('Expenses'), color: 2 }]} />}
        <section aria-label={t('At a glance')} className="card lead rounded-lg border bg-surface p-5 text-ink shadow-card lg:col-span-4">
          <h2 className="mb-4 text-card font-semibold">{t('At a glance')}</h2>
          {!r.expense && !r.income ? <Empty icon={ChartNoAxesColumn} text={t('Nothing recorded in this period.')} /> : <ul className="divide-y">
            {top && <Fact icon={Tag} label={t('Most was spent on')} note={<><span className="num">{num(pct(top.amount, r.expense))}%</span> {t('of all expenses')}</>}>{sysText(top.category)}: <Money v={top.amount} cur={c} /></Fact>}
            {started && kind !== 'day' && !!r.expense && <Fact icon={CalendarDays} label={t('Average expense per day')} note={<>{t('Over {n} days', { n: digits(count) })}</>}><Money v={Math.round(r.expense / count)} cur={c} /></Fact>}
            {peak && peak.expense > 0 && <Fact icon={ArrowUpRight} label={t('Day with the most expenses')} note={fmtLong(peak.key)}><Money v={peak.expense} cur={c} /></Fact>}
            {!!r.income && <Fact icon={Percent} label={t('Share of income that was spent')}><span className="num">{num(pct(r.expense, r.income))}%</span></Fact>}
            {!!pos.debts && <Fact icon={HandCoins} label={t('Debt still to pay')}><Money v={pos.debts} cur={c} /></Fact>}
          </ul>}
        </section>
        <DonutChart className="lg:col-span-5" title={t('Where the money went')} cur={c} sets={[{ key: 'expense', label: t('Expenses'), items: spent.map((x) => ({ label: sysText(x.category), v: x.amount })) }, { key: 'income', label: t('Income'), items: earned.map((x) => ({ label: sysText(x.category), v: x.amount })) }]} />
        <Card className="lg:col-span-7" title={t('Largest expenses')}>{r.largest.length ? <ol>{(r.largest as Row[]).map((x, i) => (
          <li key={i} className="flex items-center gap-3 border-b py-2.5 last:border-0"><span className="num grid size-7 shrink-0 place-items-center rounded-md bg-raised text-small font-semibold text-soft">{digits(i + 1)}</span><span className="min-w-0 flex-1"><span className="block truncate font-medium" dir="auto">{x.description || x.payee || sysText(x.category)}</span><span className="block text-small text-soft">{sysText(x.category)}، {fmtDate(x.date)}</span></span><Money v={x.amount} cur={c} className="font-semibold" /></li>
        ))}</ol> : <Empty text={t('Nothing recorded in this period.')} />}</Card>
        <Card className="lg:col-span-12" title={t('Categories compared')} action={<Tabs value={side} onChange={setSide} items={[{ value: 'expense', label: t('Expenses') }, { value: 'income', label: t('Income') }]} />}>
          <DataTable name="report-categories" title={t('Categories compared')} rows={list} empty={<Empty text={t('Nothing recorded in this period.')} />} cols={[
            { key: 'category', label: t('Category'), text: (x) => sysText(x.category), render: (x) => <span className="font-medium">{sysText(x.category)}</span> },
            { key: 'share', label: t('Share'), sort: (x) => x.amount, text: (x) => `${pct(x.amount, total)}%`, render: (x) => <span className="flex min-w-32 items-center gap-3"><span className="h-1.5 flex-1 overflow-hidden rounded-full bg-line"><span className={cn('block h-full rounded-full', side === 'expense' ? 'bg-c2' : 'bg-c1')} style={{ width: `${Math.min(100, pct(x.amount, total))}%` }} /></span><span className="num w-10 text-end">{num(pct(x.amount, total))}%</span></span> },
            { key: 'amount', label: t('This period'), end: true, money: (x) => [x.amount, c], render: (x) => <Money v={x.amount} cur={c} className="font-semibold" /> },
            { key: 'before', label: t('Before'), end: true, sort: (x) => old(x.category_id, side), money: (x) => [old(x.category_id, side), c], render: (x) => <Money v={old(x.category_id, side)} cur={c} className="text-soft" /> },
            { key: 'change', label: t('Change'), sort: (x) => x.amount - old(x.category_id, side), money: (x) => [x.amount - old(x.category_id, side), c], render: (x) => <Delta now={x.amount} before={old(x.category_id, side)} up={side === 'income'} /> },
          ]} />
        </Card>
        <Card className="lg:col-span-12" title={t('Your position at the end of the period')}>
          {r.unset.length > 0 && <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-warn/10 px-4 py-3"><p className="text-[13.5px]">{t('The balance of {name} has not been entered, so this account is not counted here.', { name: r.unset[0].name })}</p><Button size="sm" v="gold" className="noprint" onClick={() => onBalance(r.unset[0])}>{t('Enter current balance')}</Button></div>}
          <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">{tiles.map(([k, v, I, tone]) => <div key={k} className="min-w-0 rounded-md bg-raised px-4 py-3"><dt className="flex items-center gap-2 text-small text-soft"><I size={15} className={cn('shrink-0', tone)} /><span className="truncate">{k}</span></dt><dd className="mt-1 text-[17px] font-semibold"><Money v={v} cur={c} /></dd></div>)}</dl>
          <p className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4"><span className="flex items-center gap-2"><Scale size={16} className="text-goldink" /><span className="font-semibold">{t('Net worth')}</span><span className="text-small text-soft">{t('Everything you own and are owed, less your debts')}</span></span><Money v={pos.net_worth} cur={c} className="text-[17px] font-semibold" /></p>
        </Card>
        <TrendChart className="lg:col-span-6" title={t('Income and expenses by month')} data={r.trend} kind="bar" cur={c} series={[{ key: 'income', label: t('Income'), color: 1 }, { key: 'expense', label: t('Expenses'), color: 2 }]} />
        <TrendChart className="lg:col-span-6" title={t('Possessions, debts and savings')} data={r.trend} kind="line" cur={c} series={[{ key: 'own', label: t('Possessions'), color: 1 }, { key: 'debts', label: t('Debts'), color: 2 }, { key: 'savings', label: t('Savings'), color: 3 }]} />
        <Card className="lg:col-span-6" title={t('Budget performance')}>{r.budgets.length ? <div className="space-y-4">{r.budgets.map((b: Row) => <BudgetRow key={b.id} b={b} />)}</div> : <Empty icon={CircleDollarSign} text={t('No budgets set.')} />}</Card>
        <Card className="lg:col-span-6" title={t('Not counted as income or expense')}><Line k={t('Transfers between accounts')} v={r.transfers} /><Line k={t('Moved to savings')} v={r.saved} sign /><Line k={t('Debt repaid')} v={r.repaid} /><Line k={t('Asset valuation changes')} v={r.revaluation} sign /></Card>
      </div>
    </>
  )
}
