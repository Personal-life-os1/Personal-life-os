import { ArrowDownLeft, ArrowUpRight, Bell, CalendarDays, FileWarning } from 'lucide-react'
import { TrendChart } from '../components/data'
import { Badge, Button, Card, Empty, Money, Progress, cn } from '../components/ui'
import type { Row } from '../lib/api'
import { fmtDate, fmtDay, fmtLong, fmtStamp, lastMonths, monthTitle, today, weekday, weekdayName } from '../lib/dates'
import { digits, num } from '../lib/format'
import { t } from '../lib/i18n'
import { useApp, useData } from '../lib/store'
import { BudgetRow, periods, RateProblem } from './finance'
import { Expiry, HabitGrid, TaskRow } from './life'

export const auditText = (a: Row) => `${t('act:' + a.action)} | ${t('ent:' + a.entity)}`
export const noteText = (n: Row) => t('note:' + n.kind, { name: n.kind === 'budget_exceeded' ? t(n.title) : n.title })
const More = ({ to }: { to: string }) => { const { go } = useApp(); return <Button v="ghost" size="sm" onClick={() => go(to)}>{t('See all')}</Button> }

export function Dashboard({ name }: { name: string }) {
  const { openForm, go } = useApp()
  const { data: d, error } = useData('dashboard', { ...periods(), months: lastMonths(today(), 12) })
  if (error) return <RateProblem error={error} />
  if (!d) return <div aria-busy="true" className="h-96" />
  const f = d.finance, cur = d.currency, top = Math.max(f.income, f.expense, 1)
  const fresh = !d.accounts.length
  return (
    <>
      <div className="mb-5"><h1 className="font-display text-[1.7rem] font-semibold leading-tight">{name ? t('Welcome, {name}', { name }) : t('nav:dashboard')}</h1><p className="text-soft">{fmtLong(today())}</p></div>
      {fresh && <Card className="mb-5 border-gold/60"><div className="flex flex-wrap items-center justify-between gap-4"><div><h2 className="font-display text-lg font-semibold">{t('Set up your finances')}</h2><p className="text-soft">{t('Add your bank accounts, cash and wallets with their current balances. Everything here is then calculated from your own records.')}</p></div><Button v="primary" onClick={() => openForm('account')}>{t('Add first account')}</Button></div></Card>}
      <div className="grid gap-5 lg:grid-cols-12">
        <section className="rounded-lg bg-navy p-6 text-ivory shadow-card lg:col-span-8 dark:border dark:border-line">
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3"><div><p className="text-[#aebcc2]">{t('Net worth')}</p><p className="font-display text-[2.6rem] font-semibold leading-tight text-white"><Money v={f.net_worth} cur={cur} /></p></div>
            <dl className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm sm:grid-cols-4">{[[t('Accounts'), f.accounts, 'accounts'], [t('Total savings'), f.savings, 'savings'], [t('Assets'), f.assets, 'assets'], [t('Outstanding debts'), f.debts, 'debts']].map(([l, v, p]) => <button key={p} className="text-start hover:text-gold" onClick={() => go(p)}><dt className="text-[#aebcc2]">{l}</dt><dd className="text-base font-semibold"><Money v={v} cur={cur} /></dd></button>)}</dl></div>
          <div className="mt-4"><TrendChart bare title={t('Net worth history')} data={d.trend} kind="area" cur={cur} height={178} series={[{ key: 'net_worth', label: t('Net worth') }]} /></div>
        </section>
        <Card className="lg:col-span-4" title={monthTitle(today())} action={<More to="reports" />}>
          {[[t('Income'), f.income, 'bg-c1', ArrowDownLeft], [t('Expenses'), f.expense, 'bg-c2', ArrowUpRight]].map(([l, v, c, I]: any) => <div key={l} className="mb-5"><p className="flex items-center gap-2 text-soft"><I size={16} />{l}</p><p className="text-2xl font-semibold"><Money v={v} cur={cur} /></p><div className="mt-1.5 h-1.5 rounded-full bg-line"><div className={cn('h-full rounded-full', c)} style={{ width: `${Math.max(0, (v / top) * 100)}%` }} /></div></div>)}
          <div className="flex items-baseline justify-between border-t pt-4"><span className="text-soft">{t('Net cash flow')}</span><Money v={f.net} cur={cur} sign className="text-lg font-semibold" /></div>
        </Card>

        <TrendChart className="lg:col-span-8" title={t('Income and expenses')} data={d.trend} kind="bar" cur={cur} series={[{ key: 'income', label: t('Income'), color: 1 }, { key: 'expense', label: t('Expenses'), color: 2 }]} />
        <Card className="lg:col-span-4" title={t('Account balances')} action={<More to="accounts" />}>{d.accounts.length ? <ul>{d.accounts.slice(0, 6).map((a: Row) => <li key={a.id} className="flex items-center justify-between gap-3 border-b py-2 last:border-0"><span className="min-w-0"><span className="block truncate" dir="auto">{a.name}</span><small className="text-soft">{t('acc:' + a.type)}</small></span><Money v={a.balance_minor} cur={a.currency} className={cn('font-semibold', a.balance_minor < 0 && 'text-bad')} /></li>)}</ul> : <Empty text={t('No accounts yet.')} />}</Card>

        <Card className="lg:col-span-4" title={t("Today's tasks")} action={<Badge tone={d.tasks_done ? 'good' : 'plain'}>{t('{n} completed today', { n: d.tasks_done })}</Badge>}>{d.tasks.length ? <>{d.tasks.slice(0, 5).map((r: Row) => <TaskRow key={r.id} r={r} simple />)}{d.tasks.length > 5 && <More to="tasks" />}</> : <Empty text={t('Nothing due today.')} action={t('New task')} onAction={() => openForm('task')} />}</Card>
        <Card className="lg:col-span-4" title={t('Upcoming appointments')} action={<More to="calendar" />}>{d.appointments.length ? <ul>{d.appointments.map((e: Row, i: number) => <li key={i} className="flex items-center gap-3 border-b py-2 last:border-0"><CalendarDays size={17} className="shrink-0 text-goldink" /><span className="min-w-0 flex-1"><span className="block truncate" dir="auto">{e.title}</span><small className="text-soft">{weekdayName(weekday(e.date))} {fmtDay(e.date)}</small></span>{e.start_time && <span className="num font-medium">{digits(e.start_time)}</span>}</li>)}</ul> : <Empty text={t('Nothing in the next two weeks.')} action={t('New appointment')} onAction={() => openForm('event')} />}</Card>
        <Card className="lg:col-span-4" title={t('Upcoming payments')} action={<More to="commitments" />}>{d.payments.length ? <ul>{d.payments.slice(0, 5).map((p: Row, i: number) => <li key={i} className="flex items-center justify-between gap-3 border-b py-2 last:border-0"><span className="min-w-0"><span className="block truncate" dir="auto">{p.title}</span><small className={p.date < today() ? 'text-bad' : 'text-soft'}>{fmtDate(p.date)}</small></span><Money v={p.amount_minor * (p.kind === 'income' ? 1 : -1)} cur={p.currency} sign={p.kind === 'income'} className="font-semibold" /></li>)}</ul> : <Empty text={t('No payments due in the next 30 days.')} />}</Card>

        <TrendChart className="lg:col-span-4" title={t('Monthly net cash flow')} data={d.trend} kind="bar" cur={cur} height={180} series={[{ key: 'net', label: t('Net cash flow') }]} />
        <TrendChart className="lg:col-span-4" title={t('Savings growth')} data={d.trend} cur={cur} height={180} series={[{ key: 'savings', label: t('Total savings') }]} />
        <TrendChart className="lg:col-span-4" title={t('Debt reduction')} data={d.trend} cur={cur} height={180} series={[{ key: 'debts', label: t('Outstanding debts'), color: 2 }]} />

        <Card className="lg:col-span-6" title={t('Budget performance')} action={<More to="savings" />}>{d.budgets.length ? <div className="space-y-4">{d.budgets.slice(0, 5).map((b: Row) => <BudgetRow key={b.id} b={b} />)}</div> : <Empty text={t('No budgets set.')} action={t('New budget')} onAction={() => openForm('budget')} />}</Card>
        <Card className="lg:col-span-6" title={t('Active goals')} action={<More to="goals" />}>{d.goals.length ? <ul className="space-y-4">{d.goals.slice(0, 5).map((g: Row) => <li key={g.id}><div className="mb-1.5 flex justify-between gap-3"><span className="truncate" dir="auto">{g.title}</span><span className="text-sm text-soft">{num(g.progress)}%{g.target_date && ` | ${fmtDate(g.target_date)}`}</span></div><Progress label={g.title} pct={g.progress} /></li>)}</ul> : <Empty text={t('No active goals.')} action={t('New goal')} onAction={() => openForm('goal')} />}</Card>

        <Card className="lg:col-span-6" title={t('Habit progress')} action={<More to="goals" />}>{d.habits.length ? <HabitGrid habits={d.habits.slice(0, 6)} n={7} /> : <Empty text={t('No habits yet.')} action={t('New habit')} onAction={() => openForm('habit')} />}</Card>
        <Card className="lg:col-span-6" title={t('Expiring documents')} action={<More to="documents" />}>{d.documents.length ? <ul>{d.documents.map((x: Row) => <li key={x.id} className="flex items-center gap-3 border-b py-2 last:border-0"><FileWarning size={17} className="shrink-0 text-goldink" /><span className="min-w-0 flex-1 truncate" dir="auto">{x.title}</span><Expiry d={x.expiry_date} /></li>)}</ul> : <Empty text={t('No document expires in the next 90 days.')} />}</Card>

        <Card className="lg:col-span-6" title={t('Important reminders')}>{d.reminders.length ? <ul>{d.reminders.map((n: Row) => <li key={n.id}><button onClick={() => go(n.link)} className="flex w-full items-center gap-3 border-b py-2 text-start hover:text-goldink"><Bell size={16} className="shrink-0 text-goldink" /><span className="flex-1" dir="auto">{noteText(n)}</span>{n.date && <small className="text-soft">{fmtDay(n.date.slice(0, 10))}</small>}</button></li>)}</ul> : <Empty text={t('No reminders.')} />}</Card>
        <Card className="lg:col-span-6" title={t('Recent activity')}>{d.activity.length ? <ul className="text-sm">{d.activity.map((a: Row) => <li key={a.id} className="flex justify-between gap-3 border-b py-1.5 last:border-0"><span>{auditText(a)}</span><span className="whitespace-nowrap text-soft">{fmtStamp(a.at)}</span></li>)}</ul> : <Empty text={t('Nothing yet.')} />}</Card>
      </div>
    </>
  )
}
