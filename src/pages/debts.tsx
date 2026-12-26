import { CalendarClock, CalendarPlus, CircleAlert, CircleCheck, Circle, CircleDashed, HandCoins, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { PageHead, SearchBox, StatCard } from '../components/data'
import { Button, Card, Empty, IconButton, Loading, Menu, Modal, Money, Progress, Select, StatusBadge, Tabs, cn } from '../components/ui'
import type { Row } from '../lib/api'
import { diffDays, fmtDate, today } from '../lib/dates'
import { digits, plain } from '../lib/format'
import { t } from '../lib/i18n'
import { useApp, useData } from '../lib/store'
import { Also, RateProblem, TxTable } from './finance'

const SOON = 30
const inDays = (iso: string) => { const n = diffDays(today(), iso); return n === 0 ? t('Today') : n < 0 ? t('{n} days late', { n: digits(-n) }) : t('{n} days left', { n: digits(n) }) }
/** Which part of the list a debt belongs to. */
const groupOf = (d: Row) => { if (!d.outstanding_minor) return 'settled'; if (!d.next_due) return 'none'; const n = diffDays(today(), d.next_due); return n < 0 ? 'late' : n <= SOON ? 'soon' : 'later' }
const lastDate = (d: Row): string | null => d.installments.at(-1)?.due_date ?? d.due_date ?? null
const pctOf = (d: Row) => (d.paid_minor / d.principal_minor) * 100

export function Debts() {
  const { openForm, remove, focus } = useApp()
  const { data } = useData<Row[]>('debts')
  const [tab, setTab] = useState('owe')
  const [open, setOpen] = useState<number | null>(null)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState('date')
  const [settled, setSettled] = useState(false)
  const { data: sum, error } = useData('debts.total', { direction: tab })
  // Arriving from search: show the tab and the part of the list that holds the record.
  const target = data?.find((x) => x.id === focus)
  useEffect(() => { if (target) { setTab(target.direction); if (!target.outstanding_minor) setSettled(true) } }, [target?.id])

  const owe = tab === 'owe'
  const all = data?.filter((d) => d.direction === tab)
  const live = all?.filter((d) => d.outstanding_minor) ?? []
  const worth = (d: Row): number => sum?.each.find((e: Row) => e.id === d.id)?.left ?? d.outstanding_minor
  const byDate = (a: Row, b: Row) => (a.next_due ?? '9').localeCompare(b.next_due ?? '9') || worth(b) - worth(a)
  const find = q.trim().toLowerCase()
  const shown = (all ?? []).filter((d) => !find || `${d.counterparty} ${d.notes ?? ''}`.toLowerCase().includes(find))
    .sort(sort === 'size' ? (a, b) => worth(b) - worth(a) : sort === 'name' ? (a, b) => a.counterparty.localeCompare(b.counterparty) : byDate)
  const groups = sort === 'date'
    ? ([['late', t('Overdue')], ['soon', t('Next 30 days')], ['later', t('Due later')], ['none', t('Without a date')]] as const).map(([key, label]) => ({ key, label, rows: shown.filter((d) => groupOf(d) === key) })).filter((g) => g.rows.length)
    : [{ key: 'all', label: '', rows: shown.filter((d) => d.outstanding_minor) }]
  const done = shown.filter((d) => !d.outstanding_minor)

  const coming = live.filter((d) => d.next_due && d.next_due >= today()).sort(byDate), next = coming[0]
  const same = coming.filter((d) => d.next_due === next.next_due).length - 1
  const undated = live.filter((d) => !d.next_due).length
  const end = live.map(lastDate).filter(Boolean).sort().at(-1)
  const pay = (d: Row) => { setOpen(null); openForm('payment', { debts: data, debt_id: d.id, principal: d.next_minor ? plain(d.next_minor, d.currency) : '' }) }
  const edit = (d: Row) => { setOpen(null); openForm('debt', d) }
  const payText = owe ? t('Pay') : t('Mark as received')
  const d = data?.find((x) => x.id === open)

  const line = (x: Row) => {
    const g = groupOf(x), part = x.next_minor && x.next_minor !== x.outstanding_minor
    return (
      <li key={x.id} className={cn('relative flex items-center gap-4 px-5 py-3 transition-colors hover:bg-raised max-sm:gap-2 max-sm:px-4', focus === x.id && 'bg-gold/10')}>
        <div className="min-w-0 flex-1">
          <button className="block max-w-full truncate text-start text-[15px] font-semibold leading-normal after:absolute after:inset-0" onClick={() => setOpen(x.id)}>{x.counterparty}</button>
          <p className="flex flex-wrap items-center gap-x-3 text-small leading-relaxed text-soft">
            {g === 'settled' ? <span className="text-good">{t('Settled')}</span> : g === 'none' ? <button className="relative z-10 inline-flex items-center gap-1 text-goldink underline-offset-4 hover:underline" onClick={() => edit(x)}><CalendarPlus size={13} />{t('Set a date')}</button>
              : <><span className={cn('font-medium', g === 'late' && 'text-bad', g === 'soon' && diffDays(today(), x.next_due) <= 7 && 'text-warn')}>{inDays(x.next_due)}</span><span>{fmtDate(x.next_due)}</span>{part && <span className="max-sm:hidden">{t('Next payment')}: <Money v={x.next_minor} cur={x.currency} code={false} trim /></span>}</>}
          </p>
        </div>
        {g !== 'settled' && x.paid_minor > 0 && <div className="w-32 shrink-0 max-md:hidden"><Progress label={t('Repaid')} pct={pctOf(x)} /><p className="mt-1 text-[11.5px] leading-snug text-soft">{t('{p}% repaid of', { p: digits(Math.floor(pctOf(x))) })} <Money v={x.principal_minor} cur={x.currency} code={false} trim /></p></div>}
        <p className={cn('shrink-0 text-end text-[17px] font-semibold sm:min-w-32', g === 'settled' && 'text-[15px] font-medium text-soft')}><Money v={g === 'settled' ? x.principal_minor : x.outstanding_minor} cur={x.currency} trim /></p>
        <div className="relative z-10 flex shrink-0 items-center gap-1">
          {g !== 'settled' && <Button size="sm" className="max-sm:hidden" aria-label={`${payText}: ${x.counterparty}`} onClick={() => pay(x)}>{payText}</Button>}
          <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Record a repayment'), icon: HandCoins, hidden: !x.outstanding_minor, run: () => pay(x) }, { label: t('Edit'), icon: Pencil, run: () => edit(x) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('debts', x.id, x.counterparty, t('Its ledger postings and repayments are removed too, so account balances will change. You can restore it from Recently deleted.')) }]} />
        </div>
      </li>
    )
  }
  return (
    <>
      <PageHead title={t('nav:debts')}><Button v="primary" onClick={() => openForm('debt', { direction: tab })}><Plus size={16} />{t('New debt or loan')}</Button></PageHead>
      <div className="mb-4"><Tabs value={tab} onChange={(v) => { setTab(v); setQ(''); setSettled(false) }} items={[{ value: 'owe', label: t('dir:owe') }, { value: 'lent', label: t('dir:lent') }]} /></div>
      {error && <RateProblem error={error} />}
      {!all && <Loading />}
      {all && !all.length && <Card><Empty icon={HandCoins} text={owe ? t('You have no recorded debts.') : t('You have not recorded any money lent.')} action={t('New debt or loan')} onAction={() => openForm('debt', { direction: tab })} /></Card>}
      {sum && !!all?.length && (
        <section aria-label={t('All debts together')} className="mb-5 grid gap-5 max-sm:gap-3 lg:grid-cols-3">
          <StatCard lead tone="gold" icon={HandCoins} title={owe ? t('Still to pay') : t('Still to receive')} note={t('Debts: {n}', { n: digits(sum.open) })}
            value={<><p className="text-figure font-semibold leading-tight"><Money v={sum.left} cur={sum.currency} trim /></p><Also items={sum.also} k="left" trim /></>}>
            {sum.paid > 0 && <><Progress label={t('Repaid')} pct={(sum.paid / sum.total) * 100} /><p className="mt-1.5 text-small text-soft">{t('{p}% repaid of', { p: digits(Math.floor((sum.paid / sum.total) * 100)) })} <Money v={sum.total} cur={sum.currency} trim /></p></>}
          </StatCard>
          <StatCard tone="warn" icon={CalendarClock} title={t('Next 30 days')} note={t('Debts: {n}', { n: digits(sum.soon_n) })} none={t('Nothing is due in these 30 days.')}
            value={sum.soon > 0 && <><p className="text-figure font-semibold leading-tight"><Money v={sum.soon} cur={sum.currency} trim /></p><div className="max-sm:hidden"><Also items={sum.also} k="soon" trim /></div></>} />
          {sum.overdue > 0
            ? <StatCard tone="bad" icon={CircleAlert} title={t('Overdue')} note={t('Debts: {n}', { n: digits(live.filter((x) => groupOf(x) === 'late').length) })} value={<><p className="text-figure font-semibold leading-tight text-bad"><Money v={sum.overdue} cur={sum.currency} trim /></p><div className="max-sm:hidden"><Also items={sum.also} k="overdue" trim /></div></>} />
            : <StatCard tone="info" icon={CalendarClock} title={t('Next payment')} note={next && inDays(next.next_due)} none={live.length ? t('No date is set for these debts.') : t('All settled. Nothing is left to pay.')}
                value={next && <><p className="text-figure font-semibold leading-tight"><Money v={next.next_minor} cur={next.currency} trim /></p><p className="mt-3 truncate font-medium">{next.counterparty}</p><p className="text-small text-soft">{fmtDate(next.next_due)}{same > 0 && <span className="block">{t('and {n} more on the same day', { n: digits(same) })}</span>}</p></>} />}
        </section>
      )}
      {!!all?.length && (
        <Card className="overflow-hidden" body="p-0 max-sm:p-0">
          {(all.length > 5 || q) && <div className="noprint flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3 max-sm:px-4"><SearchBox value={q} onChange={setQ} /><div className="w-52 max-sm:w-full"><Select label={t('Sort')} value={sort} onChange={setSort} options={[{ value: 'date', label: t('Nearest date first') }, { value: 'size', label: t('Largest first') }, { value: 'name', label: t('By name') }]} /></div></div>}
          {groups.map((g) => <section key={g.key} aria-label={g.label || t('Debts')} className="border-b last:border-0">
            {g.label && <h2 className={cn('flex items-center gap-2 bg-(--head) px-5 py-1.5 text-[12.5px] font-semibold text-soft max-sm:px-4', g.key === 'late' && 'text-bad')}>{g.label}<span className="font-normal">{digits(g.rows.length)}</span></h2>}
            <ul className="divide-y">{g.rows.map(line)}</ul>
          </section>)}
          {!shown.length && <Empty text={t('Nothing matches these filters.')} />}
          {!!done.length && <section aria-label={t('Settled')}><button aria-expanded={settled || !!find} className="flex w-full items-center gap-2 bg-(--head) px-5 py-2 text-start text-[12.5px] font-semibold text-soft hover:text-ink max-sm:px-4" onClick={() => setSettled(!settled)}><CircleCheck size={14} className="text-good" />{t('Settled')}<span className="font-normal">{digits(done.length)}</span></button>{(settled || !!find) && <ul className="divide-y">{done.map(line)}</ul>}</section>}
        </Card>
      )}
      {end && !find && <p className="mt-3 text-small text-soft">{t('By the schedule, everything is cleared by {date}', { date: fmtDate(end) })}{undated > 0 && ` (${t('{n} without a date', { n: digits(undated) })})`}</p>}
      {d && <DebtDetail d={d} payText={payText} onPay={() => pay(d)} onEdit={() => edit(d)} onClose={() => setOpen(null)} />}
    </>
  )
}

function DebtDetail({ d, payText, onPay, onEdit, onClose }: { d: Row; payText: string; onPay: () => void; onEdit: () => void; onClose: () => void }) {
  const { data: pays } = useData<Row[]>('tx.list', { ref_type: 'debt', ref_id: d.id })
  const open = d.outstanding_minor > 0
  const facts: [string, string][] = [[t('Date'), fmtDate(d.date)], ...(open && d.next_due ? [[t('Next payment'), `${fmtDate(d.next_due)} (${inDays(d.next_due)})`] as [string, string]] : [])]
  return (
    <Modal open onClose={onClose} title={d.counterparty} footer={<><Button onClick={onEdit}><Pencil />{t('Edit')}</Button>{open && <Button v="primary" onClick={onPay}><HandCoins />{payText}</Button>}</>}>
      <div className="flex items-end justify-between gap-4"><div><p className="text-small text-soft">{t('Outstanding')}</p><p className="text-figure font-semibold leading-tight"><Money v={d.outstanding_minor} cur={d.currency} trim /></p></div>{!open && <StatusBadge status="paid">{t('Settled')}</StatusBadge>}</div>
      <div className="mt-3"><Progress label={t('Repaid')} pct={pctOf(d)} /><p className="mt-1.5 text-small text-soft">{t('{p}% repaid of', { p: digits(Math.floor(pctOf(d))) })} <Money v={d.principal_minor} cur={d.currency} trim /></p></div>
      <dl className="mt-4 flex flex-wrap gap-x-10 gap-y-2">{facts.map(([k, v]) => <div key={k}><dt className="text-small text-soft">{k}</dt><dd className="font-medium">{v}</dd></div>)}{d.interest_minor > 0 && <div><dt className="text-small text-soft">{t('Interest so far')}</dt><dd className="font-medium"><Money v={d.interest_minor} cur={d.currency} trim /></dd></div>}</dl>
      {d.notes && <p dir="auto" className="mt-3 whitespace-pre-wrap rounded-md bg-raised px-3 py-2 text-[13.5px]">{d.notes}</p>}
      {!!d.installments.length && <><h3 className="mb-1 mt-5 font-semibold">{t('Installments')}</h3><ul aria-label={t('Installments')} className="divide-y">{d.installments.map((i: Row) => {
        const I = i.status === 'paid' ? CircleCheck : i.status === 'overdue' ? CircleAlert : i.status === 'partial' ? CircleDashed : Circle
        return <li key={i.seq} className="flex items-center gap-3 py-2"><I size={17} className={cn('shrink-0 text-steel', i.status === 'paid' && 'text-good', i.status === 'overdue' && 'text-bad', i.status === 'partial' && 'text-warn')} /><span className="min-w-0 flex-1"><span className="block leading-snug">{fmtDate(i.due_date)}</span><span className="text-small leading-snug text-soft">{t('Installment {a} of {b}', { a: digits(i.seq), b: digits(d.installments.length) })}<span className="ms-3">{t('st:' + i.status)}</span></span></span><Money v={i.amount_minor} cur={d.currency} trim className={cn('font-medium', i.status === 'paid' && 'text-soft')} /></li>
      })}</ul></>}
      {!!pays?.length && <><h3 className="mb-1 mt-5 font-semibold">{t('History')}</h3><TxTable rows={pays} compactView empty="" /></>}
    </Modal>
  )
}
