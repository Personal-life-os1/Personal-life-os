import { Bell, CalendarDays, CalendarClock, CircleAlert, FileWarning, HandCoins, History, Info, ListChecks, PiggyBank, Repeat, Target, TriangleAlert, Wallet } from 'lucide-react'
import { DonutChart, PageHead, TrendChart } from '../components/data'
import { catName } from '../components/forms'
import { Badge, Button, Card, Empty, Loading, Money, Progress, StatusBadge, cn, type Icon } from '../components/ui'
import type { Row } from '../lib/api'
import { fmtDate, fmtDay, fmtLong, fmtStamp, lastMonths, today, weekday, weekdayName, yearOf } from '../lib/dates'
import { digits, num } from '../lib/format'
import { t } from '../lib/i18n'
import { prefs } from '../lib/prefs'
import { useApp, useData } from '../lib/store'
import { BudgetRow, periods, RateProblem, SummaryCards, TxTable } from './finance'
import { Expiry, HabitGrid, TaskRow } from './life'

export const auditText = (a: Row) => `${t('act:' + a.action)} | ${t('ent:' + a.entity)}`
export const noteText = (n: Row) => t('note:' + n.kind, { name: n.kind === 'budget_exceeded' ? t(n.title) : n.title })
/** 3 error, 2 warning, 1 information */
export const noteLevel = (kind: string) => (/overdue|expired/.test(kind) ? 3 : /exceeded|expiring|payment_due/.test(kind) ? 2 : 1)
const LEVEL: Record<number, { icon: Icon; ink: string }> = { 3: { icon: CircleAlert, ink: 'text-bad' }, 2: { icon: TriangleAlert, ink: 'text-warn' }, 1: { icon: Info, ink: 'text-info' } }
export function NotificationItem({ n, onClick }: { n: Row; onClick: () => void }) {
  const L = LEVEL[noteLevel(n.kind)]
  return (
    <button onClick={onClick} className={cn('flex w-full items-start gap-3 px-4 py-3 text-start text-[13.5px] hover:bg-raised', n.read_at && 'text-soft')}>
      <L.icon size={18} className={cn('mt-0.5 shrink-0', n.read_at ? 'text-soft' : L.ink)} /><span className={cn('min-w-0 flex-1', !n.read_at && 'font-medium')} dir="auto">{noteText(n)}</span>{n.date && <span className="shrink-0 text-small text-soft">{fmtDay(n.date.slice(0, 10))} {digits(n.date.slice(11))}</span>}
    </button>
  )
}
const More = ({ to }: { to: string }) => { const { go } = useApp(); return <Button v="ghost" size="sm" onClick={() => go(to)}>{t('See all')}</Button> }
const List = ({ children }: { children: React.ReactNode }) => <ul className="-my-2 divide-y">{children}</ul>

function DebtOverview() {
  const { openForm } = useApp()
  const { data: a } = useData('debts.total', { direction: 'owe' }), { data: b } = useData('debts.total', { direction: 'lent' })
  if (!a || !b) return null
  return (
    <Card className="lg:col-span-6" title={t('Debts owed and lent')} action={<More to="debts" />}>
      {!a.total && !b.total ? <Empty icon={HandCoins} text={t('You have no recorded debts.')} action={t('New debt or loan')} onAction={() => openForm('debt')} /> : <div className="space-y-5">{[{ k: 'owe', d: a }, { k: 'lent', d: b }].filter((x) => x.d.total).map(({ k, d }) => (
        <div key={k}><div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4"><span className="font-medium">{t('dir:' + k)}</span><span className="flex items-center gap-2.5">{d.overdue > 0 && <StatusBadge status="overdue">{t('Overdue')}</StatusBadge>}<Money v={d.left} cur={d.currency} className="text-[17px] font-semibold" /></span></div>
          <Progress label={t('dir:' + k)} pct={(d.paid / d.total) * 100} /><p className="mt-1.5 flex justify-between text-small text-soft"><span>{t('Repaid')} <Money v={d.paid} cur={d.currency} /></span><span>{t('of')} <Money v={d.total} cur={d.currency} /></span></p></div>))}</div>}
    </Card>
  )
}
function SavingsOverview() {
  const { openForm } = useApp()
  const { data } = useData<Row[]>('savings')
  if (!data) return null
  return <Card className="lg:col-span-6" title={t('Savings goals')} action={<More to="savings" />}>{data.length ? <ul className="space-y-4">{data.slice(0, 4).map((g) => { const pct = (g.saved_minor / g.target_minor) * 100; return <li key={g.id}><div className="mb-1.5 flex flex-wrap justify-between gap-x-3"><span className="truncate font-medium" dir="auto">{g.name}</span><span className="text-small text-soft"><Money v={g.saved_minor} cur={g.currency} className="text-[13.5px] font-semibold text-ink" /> {t('of')} <Money v={g.target_minor} cur={g.currency} /></span></div><Progress label={g.name} pct={pct} /></li> })}</ul> : <Empty icon={PiggyBank} text={t('Set a target and move money toward it. Savings are never counted as spending.')} action={t('New savings goal')} onAction={() => openForm('savings')} />}</Card>
}

export function Dashboard({ name }: { name: string }) {
  const { openForm, go, ref } = useApp()
  const y = yearOf(today())
  const { data: d, error } = useData('dashboard', { ...periods(), months: lastMonths(today(), 12) })
  const { data: r } = useData('report', { from: y.from, to: y.to, months: [], ...periods() })
  const { data: tx } = useData<Row[]>('tx.list', { limit: 8 })
  const others = (['shamsi', 'hijri', 'gregorian'] as const).filter((c) => c !== prefs.calendar)
  const head = <PageHead title={name ? t('Welcome, {name}', { name }) : t('nav:dashboard')} text={<span className="flex flex-wrap items-center gap-x-3"><span className="text-ink">{fmtLong(today())}</span>{others.map((c) => <bdi key={c} className="border-s ps-3">{fmtDate(today(), c)}</bdi>)}</span>} />
  if (error) return <>{head}<RateProblem error={error} /></>
  if (!d) return <>{head}<Loading className="h-96" /></>
  const cur = d.currency
  const slices = (k: string) => (r?.categories ?? []).filter((c: Row) => c.kind === k).map((c: Row) => ({ label: catName(ref.categories.find((x) => x.id === c.category_id)) || t(c.category), v: c.amount }))
  return (
    <>
      {head}
      {!d.accounts.length && <Card className="mb-5"><div className="flex flex-wrap items-center justify-between gap-4"><div><h2 className="text-card font-semibold">{t('Set up your finances')}</h2><p className="text-[13.5px] text-soft">{t('Add your bank accounts, cash and wallets with their current balances. Everything here is then calculated from your own records.')}</p></div><Button v="primary" onClick={() => openForm('account')}>{t('Add first account')}</Button></div></Card>}
      <SummaryCards />
      <div className="grid gap-5 lg:grid-cols-12">
        <TrendChart className="lg:col-span-7" title={t('Income and expenses')} data={d.trend} kind="bar" cur={cur} series={[{ key: 'income', label: t('Income'), color: 1 }, { key: 'expense', label: t('Expenses'), color: 2 }]} />
        <DonutChart className="lg:col-span-5" title={t('Where it goes, this year')} cur={cur} sets={[{ key: 'expense', label: t('Expenses'), items: slices('expense') }, { key: 'income', label: t('Income'), items: slices('income') }]} />
        <TrendChart className="lg:col-span-7" title={t('Possessions, debts and savings')} data={d.trend} cur={cur} series={[{ key: 'own', label: t('Possessions'), color: 1 }, { key: 'debts', label: t('Debts'), color: 2 }, { key: 'savings', label: t('Savings'), color: 3 }]} />
        <Card className="lg:col-span-5" title={t('Account balances')} action={<More to="accounts" />}>{d.accounts.length ? <List>{d.accounts.slice(0, 6).map((a: Row) => <li key={a.id} className="flex items-center justify-between gap-3 py-2.5"><span className="min-w-0"><span className="block truncate font-medium" dir="auto">{a.name}</span><span className="text-small text-soft">{t('acc:' + a.type)}</span></span>{a.unset ? <Button size="sm" onClick={() => openForm('balance', { account_id: a.id, name: a.name, currency: a.currency })}>{t('Enter current balance')}</Button> : <Money v={a.balance_minor} cur={a.currency} className={cn('font-semibold', a.balance_minor < 0 && 'text-bad')} />}</li>)}</List> : <Empty icon={Wallet} text={t('No accounts yet.')} action={t('New account or wallet')} onAction={() => openForm('account')} />}</Card>

        <Card className="lg:col-span-12" title={t('Latest transactions')} action={<More to="finance" />}><TxTable rows={tx} compactView empty={t('No transactions yet.')} /></Card>
        <DebtOverview />
        <SavingsOverview />
        <Card className="lg:col-span-6" title={t('Upcoming payments')} action={<More to="commitments" />}>{d.payments.length ? <List>{d.payments.slice(0, 5).map((p: Row, i: number) => <li key={i} className="flex items-center justify-between gap-3 py-2.5"><span className="min-w-0"><span className="block truncate" dir="auto">{p.title}</span><span className="text-small text-soft">{fmtDate(p.date)}</span></span><span className="flex items-center gap-2.5">{p.date < today() && <StatusBadge status="overdue">{t('Overdue')}</StatusBadge>}<Money v={p.amount_minor} cur={p.currency} className="font-semibold" /></span></li>)}</List> : <Empty icon={Repeat} text={t('No payments due in the next 30 days.')} action={t('New commitment')} onAction={() => openForm('recurring')} />}</Card>
        <Card className="lg:col-span-6" title={t('Budget performance')} action={<More to="savings" />}>{d.budgets.length ? <div className="space-y-4">{d.budgets.slice(0, 4).map((b: Row) => <BudgetRow key={b.id} b={b} />)}</div> : <Empty text={t('No budgets set.')} action={t('New budget')} onAction={() => openForm('budget')} />}</Card>

        <Card className="lg:col-span-6" title={t("Today's tasks")} action={<Badge tone={d.tasks_done ? 'good' : 'plain'}>{t('{n} completed today', { n: d.tasks_done })}</Badge>}>{d.tasks.length ? <>{d.tasks.slice(0, 5).map((x: Row) => <TaskRow key={x.id} r={x} simple />)}{d.tasks.length > 5 && <More to="tasks" />}</> : <Empty icon={ListChecks} text={t('Nothing due today.')} action={t('New task')} onAction={() => openForm('task')} />}</Card>
        <Card className="lg:col-span-6" title={t('Upcoming appointments')} action={<More to="calendar" />}>{d.appointments.length ? <List>{d.appointments.map((e: Row, i: number) => <li key={i} className="flex items-center gap-3 py-2.5"><CalendarDays size={18} className="shrink-0 text-soft" /><span className="min-w-0 flex-1"><span className="block truncate" dir="auto">{e.title}</span><span className="text-small text-soft">{weekdayName(weekday(e.date))} {fmtDay(e.date)}</span></span>{e.start_time && <span className="num font-medium">{digits(e.start_time)}</span>}</li>)}</List> : <Empty icon={CalendarClock} text={t('Nothing in the next two weeks.')} action={t('New appointment')} onAction={() => openForm('event')} />}</Card>
        <Card className="lg:col-span-6" title={t('Active goals')} action={<More to="goals" />}>{d.goals.length ? <ul className="space-y-4">{d.goals.slice(0, 4).map((g: Row) => <li key={g.id}><div className="mb-1.5 flex justify-between gap-3"><span className="truncate" dir="auto">{g.title}</span><span className="text-small text-soft">{num(g.progress)}%{g.target_date && ` | ${fmtDate(g.target_date)}`}</span></div><Progress label={g.title} pct={g.progress} /></li>)}</ul> : <Empty icon={Target} text={t('No active goals.')} action={t('New goal')} onAction={() => openForm('goal')} />}</Card>
        <Card className="lg:col-span-6" title={t('Habit progress')} action={<More to="goals" />}>{d.habits.length ? <HabitGrid habits={d.habits.slice(0, 6)} n={7} /> : <Empty icon={ListChecks} text={t('No habits yet.')} action={t('New habit')} onAction={() => openForm('habit')} />}</Card>

        <Card className="lg:col-span-12" title={t('Expiring documents')} action={<More to="documents" />}>{d.documents.length ? <List>{d.documents.map((x: Row) => <li key={x.id} className="flex items-center gap-3 py-2.5"><FileWarning size={18} className="shrink-0 text-soft" /><span className="min-w-0 flex-1 truncate" dir="auto">{x.title}</span><Expiry d={x.expiry_date} /></li>)}</List> : <Empty icon={FileWarning} text={t('No document expires in the next 90 days.')} action={t('New document')} onAction={() => openForm('document')} />}</Card>
        <Card className="lg:col-span-6" title={t('Important reminders')} body={d.reminders.length ? 'p-0' : undefined}>{d.reminders.length ? <ul className="divide-y">{[...d.reminders].sort((a: Row, b: Row) => noteLevel(b.kind) - noteLevel(a.kind)).map((n: Row) => <li key={n.id}><NotificationItem n={n} onClick={() => go(n.link)} /></li>)}</ul> : <Empty icon={Bell} text={t('No reminders.')} />}</Card>
        <Card className="lg:col-span-6" title={t('Recent activity')}>{d.activity.length ? <List>{d.activity.map((a: Row) => <li key={a.id} className="flex justify-between gap-3 py-2 text-[13px]"><span>{auditText(a)}</span><span className="whitespace-nowrap text-small text-soft">{fmtStamp(a.at)}</span></li>)}</List> : <Empty icon={History} text={t('Nothing yet.')} />}</Card>
      </div>
    </>
  )
}
