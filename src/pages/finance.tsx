import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CalendarCheck2, CalendarDays, CalendarRange, Sun, FileSpreadsheet, HandCoins, MoreHorizontal, Paperclip, Pencil, Plus, Printer, RefreshCw, Repeat, SkipForward, Trash2, TrendingUp, Landmark, PiggyBank, Scale, Wallet } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { CardHead, DataTable, Attachments, PageHead, SearchBox, StatCard, TrendChart, type Col } from '../components/data'
import { catName, freqs } from '../components/forms'
import { Badge, Button, Card, DateInput, Empty, Loading, StatusBadge, IconButton, Menu, Modal, Money, Progress, Select, Tabs, cn } from '../components/ui'
import { browserDownload, call, isTauri, pickSave, printPage, type Row } from '../lib/api'
import { addDays, addMonths, diffDays, fmtDate, lastMonths, monthOf, monthsIn, monthTitle, today, weekStart, yearOf } from '../lib/dates'
import { digits, num, plain, rateText } from '../lib/format'
import { errText, labels, t } from '../lib/i18n'
import { isRtl } from '../lib/prefs'
import { useApp, useData } from '../lib/store'

export const periods = () => ({ month: monthOf(today()), year: yearOf(today()) })
/** Day, week, month and year around today, following the user's calendar and first day of the week. */
const spans = () => {
  const d = today(), w = weekStart(d)
  return [{ key: 'day', icon: Sun, now: t('Today'), from: d, to: d }, { key: 'week', icon: CalendarRange, now: t('This week'), from: w, to: addDays(w, 6) }, { key: 'month', icon: CalendarDays, now: t('This month'), ...pick(monthOf(d)) }, { key: 'year', icon: CalendarCheck2, now: t('This year'), ...pick(yearOf(d)) }]
}
const pick = ({ from, to }: { from: string; to: string }) => ({ from, to })
const spanText = (s: { from: string; to: string }) => (s.from === s.to ? fmtDate(s.from) : `${fmtDate(s.from)} – ${fmtDate(s.to)}`)
const inflow = (r: Row) => (r.kind === 'income' ? 1 : r.kind === 'expense' ? -1 : 0)
const sysText = (s: string) => t(s)

/** Turn a stored record into editable form values. */
export function txForm(r: Row): Row {
  const c = r.currency
  if (r.kind === 'transfer') return { ...r, account_id: r.from_account_id, amount: plain(r.from_minor, c), fee: r.fee_minor ? plain(r.fee_minor, c) : '', to_amount: r.from_minor === r.to_minor ? '' : plain(r.to_minor, r.to_currency ?? c) }
  return { ...r, amount: plain(r.amount_minor, c), account_amount: '' }
}

export function TxTable({ rows, empty, compactView }: { rows?: Row[]; empty: string; compactView?: boolean }) {
  const { ref, openForm, remove, focus } = useApp()
  const [files, setFiles] = useState<Row | null>(null)
  const [detail, setDetail] = useState<Row | null>(null)
  const curOf = (id: number) => ref.accounts.find((a) => a.id === id)?.currency
  const edit = (r: Row) => {
    const f = txForm({ ...r, to_currency: curOf(r.to_account_id) })
    const ac = curOf(r.account_id)
    if (r.kind !== 'transfer' && ac && ac !== r.currency) f.account_amount = plain(Math.abs(r.account_minor), ac)
    openForm(r.kind, f)
  }
  const cols: Col[] = [
    { key: 'date', label: t('Date'), sort: (r) => r.date, text: (r) => fmtDate(r.date), render: (r) => <span className="whitespace-nowrap">{fmtDate(r.date)}</span> },
    { key: 'description', label: t('Description'), text: (r) => r.description || r.payee || (r.category_name ? sysText(r.category_name) : t('tx:' + r.kind)), render: (r) => <span className={cn(focus === r.id && 'font-semibold text-goldink')} dir="auto">{r.description || r.payee || (r.category_name ? sysText(r.category_name) : t('tx:' + r.kind))}{r.payee && r.description ? <small className="ms-2 text-soft">{r.payee}</small> : null}</span> },
    { key: 'kind', label: t('Type'), sort: (r) => t('tx:' + r.kind), text: (r) => t('tx:' + r.kind), render: (r) => <Badge tone={r.kind === 'income' ? 'good' : r.kind === 'expense' ? 'bad' : 'plain'}>{t('tx:' + r.kind)}</Badge> },
    { key: 'category_name', label: t('Category'), hide: compactView, render: (r) => (r.category_name && r.kind !== 'transfer' ? sysText(r.category_name) : '') },
    { key: 'account_name', label: t('Account'), render: (r) => (r.kind === 'transfer' ? `${r.account_name} ${isRtl() ? '←' : '→'} ${r.to_name}` : r.account_name) },
    { key: 'amount_minor', label: t('Amount'), end: true, money: (r) => [r.amount_minor * (inflow(r) || 1), r.currency], render: (r) => <Money v={r.amount_minor * (inflow(r) || 1)} cur={r.currency} sign={!!inflow(r)} className="font-semibold" /> },
  ]
  return (
    <>
      <DataTable name={compactView ? undefined : 'transactions'} title={t('Transactions')} rows={rows} cols={cols} onRow={setDetail} empty={<Empty text={empty} />} actions={compactView ? undefined : (r) => (
        <>
          {r.files > 0 && <IconButton icon={Paperclip} label={t('Files')} onClick={() => setFiles(r)} />}
          <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[
            { label: t('Edit'), icon: Pencil, hidden: !['income', 'expense', 'transfer'].includes(r.kind), run: () => edit(r) },
            { label: t('Receipts and files'), icon: Paperclip, run: () => setFiles(r) },
            { label: t('Delete'), icon: Trash2, danger: true, hidden: ['debt', 'asset_purchase', 'asset_sale'].includes(r.kind) || (r.kind === 'opening' && r.ref_type !== 'account'), run: () => remove('transactions', r.id, r.description || t('tx:' + r.kind)) },
          ]} />
        </>
      )} />
      {files && <Attachments type="transaction" id={files.id} title={files.description || t('tx:' + files.kind)} onClose={() => setFiles(null)} />}
      {detail && <TxDetail r={detail} onClose={() => setDetail(null)} />}
    </>
  )
}
function TxDetail({ r, onClose }: { r: Row; onClose: () => void }) {
  const { ref } = useApp()
  const { data } = useData<Row[]>('tx.entries', { id: r.id })
  return (
    <Modal open onClose={onClose} title={r.description || t('tx:' + r.kind)}>
      <dl className="mb-5 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
        <dt className="text-soft">{t('Date')}</dt><dd>{fmtDate(r.date)}</dd>
        <dt className="text-soft">{t('Amount')}</dt><dd><Money v={r.amount_minor} cur={r.currency} /></dd>
        {r.payee && <><dt className="text-soft">{t('Payee')}</dt><dd>{r.payee}</dd></>}
        {r.notes && r.kind !== 'opening' && <><dt className="text-soft">{t('Notes')}</dt><dd className="whitespace-pre-wrap">{r.notes}</dd></>}
        {r.currency !== ref.book && r.rate_e12 && <><dt className="text-soft">{t('Exchange rate')}</dt><dd className="num text-start">1 {r.currency} = {rateText(r.rate_e12)} {ref.book}</dd></>}
      </dl>
      <h3 className="mb-1 font-semibold">{t('Ledger entries')}</h3>
      <DataTable rows={data} empty={null} cols={[
        { key: 'name', label: t('Ledger account'), render: (e) => sysText(e.name ?? '') },
        { key: 'debit', label: t('Debit'), end: true, render: (e) => (e.amount_minor > 0 ? <Money v={e.amount_minor} cur={e.currency} /> : '') },
        { key: 'credit', label: t('Credit'), end: true, render: (e) => (e.amount_minor < 0 ? <Money v={-e.amount_minor} cur={e.currency} /> : '') },
      ]} />
    </Modal>
  )
}

function useTx(extra: Row) {
  const [q, setQ] = useState('')
  const [from, setFrom] = useState(''), [to, setTo] = useState('')
  const [account, setAccount] = useState(''), [category, setCategory] = useState('')
  const args = { q, from, to, account_id: account, category_id: category, ...extra }
  const { data } = useData<Row[]>('tx.list', args)
  const { ref } = useApp()
  const bar = (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <SearchBox value={q} onChange={setQ} />
      <div className="w-44"><DateInput label={t('From')} value={from} onChange={setFrom} clearable /></div><span className="text-soft">–</span><div className="w-44"><DateInput label={t('To')} value={to} onChange={setTo} clearable /></div>
      <div className="w-48"><Select label={t('Account')} value={account} onChange={setAccount} placeholder={t('All accounts')} options={[{ value: '', label: t('All accounts') }, ...ref.accounts.map((a) => ({ value: String(a.id), label: a.name }))]} /></div>
      {!extra.kinds?.includes('transfer') && <div className="w-48"><Select label={t('Category')} value={category} onChange={setCategory} placeholder={t('All categories')} options={[{ value: '', label: t('All categories') }, ...ref.categories.map((c) => ({ value: String(c.id), label: catName(c) }))]} /></div>}
    </div>
  )
  return { data, bar, args, range: (f: string, x: string) => { setFrom(f); setTo(x) }, filtered: !!(q || from || to || account || category) }
}

/** The same figure in the user's other chosen currencies, side by side. */
function Also({ items, k }: { items: Row[]; k: string }) {
  const { openForm } = useApp()
  if (!items.length) return null
  return (
    <div className={cn('mt-3 grid divide-x rounded-md bg-raised py-2', items.length > 1 && 'grid-cols-2')}>{items.map((x) => (
      <div key={x.currency} className="min-w-0 px-3"><p className="text-[11px] font-medium leading-snug text-soft">{x.currency}</p>{x.missing
        ? <button className="max-w-full truncate text-[13px] font-medium text-warn underline-offset-4 hover:underline" onClick={() => openForm('rate', { currency: x.missing })}>{t('Enter the {c} rate', { c: x.currency })}</button>
        : <p className="truncate text-[14px] font-semibold leading-snug"><Money v={x[k]} cur={x.currency} code={false} /></p>}</div>
    ))}</div>
  )
}

/** Six key figures, each on its own. Nothing here is subtracted from anything else. */
export function SummaryCards() {
  const { go, openForm } = useApp()
  const { data: p, error } = useData('parts', periods())
  const { data: debts } = useData('debts.total', { direction: 'owe' })
  if (error) return <RateProblem error={error} />
  if (!p) return <div className="mb-5 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">{[1, 2, 3, 4, 5, 6].map((i) => <Loading key={i} className="h-48" />)}</div>
  const c = p.currency, u = p.unset[0]
  const L = ({ k, v, to }: { k: string; v: number; to: string }) => <button className="flex w-full items-baseline justify-between gap-3 rounded-sm text-start text-small hover:text-goldink" onClick={() => go(to)}><span className="text-soft">{k}</span><Money v={v} cur={c} className="font-medium" /></button>
  const fig = (k: string) => <><p className="text-figure font-semibold leading-tight"><Money v={p[k]} cur={c} /></p><Also items={p.also} k={k} /></>
  const acts = (label: string, form: string) => ({
    add: <Button size="icon" aria-label={label} title={label} onClick={() => openForm(form)}><Plus size={16} /></Button>,
    action: <Button size="sm" onClick={() => openForm(form)}><Plus size={15} />{label}</Button>,
  })
  const balance = u && <Button size="sm" v="gold" className="max-w-full" onClick={() => openForm('balance', { account_id: u.id, name: u.name, currency: u.currency })}><span className="truncate leading-normal">{t('Enter the balance of {name}', { name: u.name })}</span></Button>
  const money = acts(t('New account or wallet'), 'account')
  return (
    <div className="mb-5 grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
      <StatCard lead tone="gold" icon={Wallet} title={t('Available balance')} note={t('Money in accounts')} value={(p.money !== 0 || !u) && fig('money')} none={t('Enter how much money you have now.')} add={money.add} action={balance ?? money.action} onOpen={() => go('accounts')}>{balance}</StatCard>
      <StatCard tone="good" icon={ArrowDownLeft} title={t('Income')} note={t('This month')} value={p.has_income && fig('income_month')} none={t('You have not recorded any income yet.')} {...acts(t('New income'), 'income')} onOpen={() => go('income')}><L k={t('This year')} v={p.income_year} to="reports" /></StatCard>
      <ExpenseCard any={p.has_expense} {...acts(t('New expense'), 'expense')} />
      <StatCard tone="gold" icon={Landmark} title={t('Possessions')} note={t('Everything you own')} value={p.own !== 0 && fig('own')} none={u ? t('Enter how much money you have now, and your property.') : t('You have not recorded what you own yet.')} {...acts(t('New asset'), 'asset')} onOpen={() => go('assets')}><L k={t('Property and things')} v={p.things} to="assets" /></StatCard>
      <StatCard tone="warn" icon={HandCoins} title={t('Debts')} note={t('What you still owe')} value={p.has_debt && fig('owed')} none={t('You have no recorded debts.')} {...acts(t('New debt or loan'), 'debt')} onOpen={() => go('debts')}>
        <div className="space-y-2">{!!debts?.total && <><L k={t('Repaid')} v={debts.paid} to="debts" /><Progress label={t('Repaid')} pct={(debts.paid / debts.total) * 100} /></>}{(!debts?.total || p.lent !== 0) && <L k={t('dir:lent')} v={p.lent} to="debts" />}</div>
      </StatCard>
      <StatCard tone="info" icon={PiggyBank} title={t('Savings')} note={t('Set aside so far')} value={p.has_savings && fig('savings')} none={t('You have not set anything aside yet.')} {...acts(t('New savings goal'), 'savings')} onOpen={() => go('savings')} />
    </div>
  )
}

/** Expenses of today, this week, this month or this year, one at a time. */
function ExpenseCard({ any, add, action }: { any: boolean; add: ReactNode; action: ReactNode }) {
  const { go } = useApp()
  const [key, setKey] = useState('month')
  const all = spans(), s = all.find((x) => x.key === key)!
  const { data: v } = useData(any ? 'tx.totals' : null, pick(s))
  return (
    <StatCard tone="bad" icon={ArrowUpRight} title={t('Expenses')} note={s.now} none={t('You have not recorded any expenses yet.')} add={add} action={action} onOpen={() => go('income')}
      value={any && <>
        <div role="tablist" aria-label={t('Expenses by period')} className="mb-3 grid grid-cols-4 gap-1 rounded-md bg-raised p-1">{all.map((x) => <button key={x.key} role="tab" aria-selected={x.key === key} onClick={() => setKey(x.key)} className={cn('truncate rounded-sm py-0.5 text-[12.5px] font-medium transition-colors', x.key === key ? 'bg-primary text-onprimary' : 'text-soft hover:text-ink')}>{t('span:' + x.key)}</button>)}</div>
        {v ? <><p className="text-figure font-semibold leading-tight"><Money v={v.expense} cur={v.currency} /></p><Also items={v.also} k="expense" /></> : <Loading className="h-24" />}
      </>}><p className="text-small text-soft">{spanText(s)}</p></StatCard>
  )
}

export function FinanceCenter() {
  const { ref, go, openForm } = useApp()
  const { data, bar, filtered } = useTx({})
  const { data: v } = useData('verify')
  const links = [['income', t('nav:income')], ['accounts', t('nav:accounts')], ['transfers', t('nav:transfers')], ['debts', t('nav:debts')], ['savings', t('nav:savings')], ['currency', t('nav:currency')]]
  return (
    <>
      <PageHead title={t('nav:finance')}><Button onClick={() => openForm('income')}><Plus size={16} />{t('Income')}</Button><Button onClick={() => openForm('expense')}><Plus size={16} />{t('Expense')}</Button><Button onClick={() => openForm('transfer')}><ArrowLeftRight size={16} />{t('Transfer')}</Button></PageHead>
      <SummaryCards />
      <div className="mb-5 flex flex-wrap gap-2">{links.map(([p, l]) => <Button key={p} size="sm" onClick={() => go(p)}>{l}</Button>)}</div>
      <Card title={t('All transactions')} action={v && <StatusBadge status={v.ok ? 'verified' : 'error'}>{v.ok ? t('Books balance') : t('Books do not balance')}</StatusBadge>}>
        {bar}<TxTable rows={data} empty={filtered ? t('Nothing matches these filters.') : ref.accounts.length ? t('No transactions yet.') : t('Start by adding an account or wallet.')} />
      </Card>
    </>
  )
}
export function RateProblem({ error }: { error: any }) {
  const { openForm } = useApp()
  return <Card className="mb-5 border-warn/50"><div className="flex flex-wrap items-center justify-between gap-3"><p>{errText(error)}</p>{error.code === 'NO_RATE' && <Button v="primary" onClick={() => openForm('rate', { currency: error.detail })}>{t('Add exchange rate')}</Button>}</div></Card>
}

/** What the listed records add up to. Income and expenses stay apart; nothing is subtracted. */
function Totals({ args, tab, filtered }: { args: Row; tab: string; filtered: boolean }) {
  const { data: s, error } = useData('tx.totals', args)
  if (error) return <RateProblem error={error} />
  if (!s) return null
  const card = (k: 'income' | 'expense', title: string, icon: typeof Wallet, tone: 'good' | 'bad') => (
    <StatCard key={k} tone={tone} icon={icon} title={title} note={filtered ? t('Total for the chosen filters') : t('Total of everything recorded')}
      value={<><p className="text-figure font-semibold leading-tight"><Money v={s[k]} cur={s.currency} className={tone === 'good' ? 'text-good' : 'text-bad'} /></p><Also items={s.also} k={k} /></>} />
  )
  return <div className={cn('mb-5 grid gap-5', tab === 'all' && 'sm:grid-cols-2')}>
    {tab !== 'expense' && card('income', t('Total income'), ArrowDownLeft, 'good')}
    {tab !== 'income' && card('expense', t('Total expenses'), ArrowUpRight, 'bad')}
  </div>
}

/** Four totals side by side; choosing one shows its records in the list, choosing it again shows everything. */
function ExpenseSpans({ args, onPick }: { args: Row; onPick: (from: string, to: string) => void }) {
  return <section aria-label={t('Expenses by period')} className="mb-5 grid grid-cols-2 gap-4 xl:grid-cols-4">{spans().map((s) => <SpanTile key={s.key} s={s} args={args} on={args.from === s.from && args.to === s.to} onPick={onPick} />)}</section>
}
function SpanTile({ s, args, on, onPick }: { s: ReturnType<typeof spans>[number]; args: Row; on: boolean; onPick: (from: string, to: string) => void }) {
  const { data: v } = useData('tx.totals', { ...args, ...pick(s) })
  if (!v) return <Loading className="h-44" />
  return (
    <button aria-pressed={on} onClick={() => (on ? onPick('', '') : onPick(s.from, s.to))} className={cn('card flex min-w-0 flex-col rounded-lg border bg-surface p-4 text-start text-ink shadow-card transition-[border-color] duration-200 hover:border-steel', on && 'lead')}>
      <span className="flex min-w-0 items-center gap-3"><CardHead icon={s.icon} tone="bad" title={t('span:' + s.key)} note={s.now} /></span>
      <span className="mt-4 block text-[22px] font-semibold leading-tight"><Money v={v.expense} cur={v.currency} /></span>
      {!!v.also.length && <span className="mt-3 flex flex-wrap gap-x-2 gap-y-1.5 rounded-md bg-raised px-3 py-2">{v.also.map((x: Row) => <span key={x.currency} className="flex-1"><span className="block text-[11px] font-medium leading-snug text-soft">{x.currency}</span><span className="block text-[13.5px] font-semibold leading-snug">{x.missing ? <span className="text-warn">{t('Rate needed')}</span> : <Money v={x.expense} cur={x.currency} code={false} />}</span></span>)}</span>}
    </button>
  )
}

export function IncomeExpenses() {
  const { ref, openForm, remove } = useApp()
  const [tab, setTab] = useState('all')
  const { data, bar, args, range, filtered } = useTx({ kinds: tab === 'all' ? ['income', 'expense', 'debt_payment'] : [tab] })
  const cats = ref.categories
  return (
    <>
      <PageHead title={t('nav:income')}><Button onClick={() => openForm('income')}><Plus size={16} />{t('New income')}</Button><Button v="primary" onClick={() => openForm('expense')}><Plus size={16} />{t('New expense')}</Button></PageHead>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} items={[{ value: 'all', label: t('All') }, { value: 'income', label: t('Income') }, { value: 'expense', label: t('Expenses') }, { value: 'categories', label: t('Categories') }]} /></div>
      {tab === 'categories' ? (
        <div className="grid gap-5 lg:grid-cols-2">{['income', 'expense'].map((k) => (
          <Card key={k} title={t('kind:' + k)} action={<Button size="sm" onClick={() => openForm('category', { kind: k })}><Plus size={14} />{t('New category')}</Button>}>
            <ul>{cats.filter((c) => c.kind === k).map((c) => (
              <li key={c.id} className="flex items-center justify-between border-b py-1 last:border-0">{catName(c)}<span>{!c.system_key && <IconButton icon={Pencil} label={t('Edit')} onClick={() => openForm('category', c)} />}<IconButton icon={Trash2} label={t('Delete')} onClick={() => remove('categories', c.id, catName(c))} /></span></li>
            ))}</ul>
          </Card>
        ))}</div>
      ) : <>{(!!data?.length || filtered) && <><Totals args={args} tab={tab} filtered={filtered} />{tab !== 'income' && <ExpenseSpans args={args} onPick={(f, x) => { range(f, x); if (f) setTab('expense') }} />}</>}<Card>{bar}<TxTable rows={data} empty={filtered ? t('Nothing matches these filters.') : t('No records yet. Add your first income or expense.')} /></Card></>}
    </>
  )
}

export function Accounts() {
  const { ref, openForm, remove, focus } = useApp()
  const [open, setOpen] = useState<Row | null>(null)
  const { data } = useData<Row[]>(open ? 'tx.list' : null, { account_id: open?.id })
  const setBalance = (a: Row) => openForm('balance', { account_id: a.id, name: a.name, currency: a.currency, balance: a.unset ? '' : plain(a.balance_minor, a.currency) })
  const live = ref.accounts.filter((a) => !a.archived), total = live.reduce((s, a) => s + (a.unset ? 0 : (a.report_minor ?? 0)), 0)
  return (
    <>
      <PageHead title={t('nav:accounts')}><Button onClick={() => openForm('transfer')}><ArrowLeftRight size={16} />{t('New transfer')}</Button><Button v="primary" onClick={() => openForm('account')}><Plus size={16} />{t('New account or wallet')}</Button></PageHead>
      {!!live.length && <div className="mb-5 max-w-sm"><StatCard tone="gold" icon={Wallet} title={t('Total balance')} value={<p className="text-figure font-semibold leading-tight"><Money v={total} cur={ref.reporting} /></p>} /></div>}
      <Card><DataTable name="accounts" title={t('Accounts')} rows={ref.accounts} onRow={setOpen} empty={<Empty text={t('Start by adding an account or wallet.')} action={t('New account or wallet')} onAction={() => openForm('account')} />} cols={[
        { key: 'name', label: t('Name'), text: (a) => a.name, render: (a) => <span className={cn('font-medium', focus === a.id && 'text-goldink')}>{a.name} {!!a.archived && <StatusBadge status="inactive">{t('Archived')}</StatusBadge>}</span> }, { key: 'type', label: t('Type'), render: (a) => t('acc:' + a.type) }, { key: 'institution', label: t('Bank or provider') },
        { key: 'balance_minor', label: t('Balance'), end: true, money: (a) => [a.balance_minor, a.currency], render: (a) => (a.unset ? <Button size="sm" v="gold" onClick={(e) => { e.stopPropagation(); setBalance(a) }}>{t('Enter current balance')}</Button> : <Money v={a.balance_minor} cur={a.currency} className={cn('font-semibold', a.balance_minor < 0 && 'text-bad')} />) },
        { key: 'report_minor', label: t('Value in {c}', { c: ref.reporting }), end: true, hide: ref.accounts.every((a) => a.currency === ref.reporting), render: (a) => (a.unset ? '' : a.report_minor == null ? <StatusBadge status="attention">{t('Rate needed')}</StatusBadge> : <Money v={a.report_minor} cur={ref.reporting} />) },
      ]} actions={(a) => <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Correct the balance'), icon: Scale, run: () => setBalance(a) }, { label: t('Edit'), icon: Pencil, run: () => openForm('account', a) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('accounts', a.id, a.name) }]} />} /></Card>
      {open && <Modal open wide onClose={() => setOpen(null)} title={open.name}><TxTable rows={data} compactView empty={t('No transactions yet.')} /></Modal>}
    </>
  )
}

export function Transfers() {
  const { openForm } = useApp()
  const { data, bar } = useTx({ kinds: ['transfer'] })
  return <><PageHead title={t('nav:transfers')}><Button v="primary" onClick={() => openForm('transfer')}><Plus size={16} />{t('New transfer')}</Button></PageHead><Card>{bar}<TxTable rows={data} empty={t('No transfers here. Moving money between your own accounts never counts as an expense.')} /></Card></>
}

export function Debts() {
  const { openForm, remove, focus } = useApp()
  const { data } = useData<Row[]>('debts')
  const [tab, setTab] = useState('owe')
  const [open, setOpen] = useState<number | null>(null)
  const { data: sum, error } = useData('debts.total', { direction: tab })
  const list = data?.filter((d) => d.direction === tab)
  const d = data?.find((x) => x.id === open)
  const { data: pays } = useData<Row[]>(d ? 'tx.list' : null, { ref_type: 'debt', ref_id: d?.id })
  return (
    <>
      <PageHead title={t('nav:debts')}><Button onClick={() => openForm('payment', { debts: data })}><HandCoins size={16} />{t('Record a repayment')}</Button><Button v="primary" onClick={() => openForm('debt', { direction: tab })}><Plus size={16} />{t('New debt or loan')}</Button></PageHead>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} items={[{ value: 'owe', label: t('dir:owe') }, { value: 'lent', label: t('dir:lent') }]} /></div>
      {error && <RateProblem error={error} />}
      {sum && !!list?.length && (
        <section aria-label={t('All debts together')} className="card mb-4 rounded-lg border bg-surface p-4 shadow-card">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
            <div><h2 className="text-[13px] text-soft">{tab === 'owe' ? t('Total still to pay') : t('Total still to receive')}</h2><p className="text-figure font-semibold leading-tight"><Money v={sum.left} cur={sum.currency} /></p><Also items={sum.also} k="left" /></div>
            <dl className="flex flex-wrap gap-x-10 gap-y-2">{([[t('All debts from the start'), sum.total, ''], [t('Repaid'), sum.paid, 'text-good'], ...(sum.overdue ? [[t('Overdue'), sum.overdue, 'text-bad']] : [])] as [string, number, string][]).map(([k, v, c]) => <div key={k}><dt className="text-[13px] text-soft">{k}</dt><dd className={cn('text-base font-semibold', c)}><Money v={v} cur={sum.currency} /></dd></div>)}
              <div><dt className="text-[13px] text-soft">{t('Open debts')}</dt><dd className="text-base font-semibold">{digits(sum.open)}</dd></div></dl>
          </div>
          <Progress label={t('Repaid')} pct={sum.total ? (sum.paid / sum.total) * 100 : 0} />
        </section>
      )}
      {list && !list.length && <Card><Empty text={tab === 'owe' ? t('You have no recorded debts.') : t('You have not recorded any money lent.')} /></Card>}
      <div className="grid gap-5 xl:grid-cols-2">{list?.map((x) => {
        const late = x.next_due && x.next_due < today()
        return (
          <Card key={x.id} className={cn(focus === x.id && 'border-gold')} title={x.counterparty} action={<span className="flex items-center gap-1">{x.outstanding_minor === 0 ? <StatusBadge status="paid">{t('Settled')}</StatusBadge> : late ? <StatusBadge status="overdue">{t('Overdue')}</StatusBadge> : null}
            <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Record a repayment'), icon: HandCoins, hidden: !x.outstanding_minor, run: () => openForm('payment', { debts: data, debt_id: x.id, principal: x.next_minor ? plain(x.next_minor, x.currency) : '' }) }, { label: t('Edit'), icon: Pencil, run: () => openForm('debt', x) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('debts', x.id, x.counterparty, t('Its ledger postings and repayments are removed too, so account balances will change. You can restore it from Recently deleted.')) }]} /></span>}>
            <div className="mb-3 flex items-end justify-between gap-4"><div><p className="text-sm text-soft">{t('Outstanding')}</p><p className="text-2xl font-semibold"><Money v={x.outstanding_minor} cur={x.currency} /></p></div>
              {x.next_due && <p className={cn('text-end text-sm', late ? 'text-bad' : 'text-soft')}>{t('Next payment')}<br /><Money v={x.next_minor} cur={x.currency} className="font-medium" /> | {fmtDate(x.next_due)}</p>}</div>
            <Progress label={t('Repaid')} pct={(x.paid_minor / x.principal_minor) * 100} />
            <div className="mt-2 flex justify-between text-sm text-soft"><span>{t('{p}% repaid of', { p: Math.floor((x.paid_minor / x.principal_minor) * 100) })} <Money v={x.principal_minor} cur={x.currency} /></span><button className="font-medium text-ink underline-offset-4 hover:underline" onClick={() => setOpen(x.id)}>{t('Schedule and history')}</button></div>
          </Card>
        )
      })}</div>
      {d && <Modal open wide onClose={() => setOpen(null)} title={d.counterparty}>
        {!!d.installments.length && <><h3 className="mb-1 font-semibold">{t('Installments')}</h3><DataTable rows={d.installments} empty={null} cols={[
          { key: 'seq', label: '#', render: (i) => digits(i.seq) }, { key: 'due_date', label: t('Due date'), render: (i) => fmtDate(i.due_date) }, { key: 'amount_minor', label: t('Amount'), end: true, render: (i) => <Money v={i.amount_minor} cur={d.currency} /> }, { key: 'paid_minor', label: t('Paid'), end: true, render: (i) => <Money v={i.paid_minor} cur={d.currency} /> },
          { key: 'status', label: t('Status'), render: (i) => <StatusBadge status={i.status}>{t('st:' + i.status)}</StatusBadge> }]} /></>}
        <h3 className="mb-1 mt-5 font-semibold">{t('History')}</h3><TxTable rows={pays} compactView empty={t('No transactions yet.')} />
        {d.interest_minor > 0 && <p className="mt-3 text-soft">{t('Interest so far')}: <Money v={d.interest_minor} cur={d.currency} /></p>}
      </Modal>}
    </>
  )
}

export function SavingsBudget() {
  const { openForm, remove, focus } = useApp()
  const [tab, setTab] = useState('savings')
  const { data: sv } = useData<Row[]>('savings')
  const { data: bu, error } = useData<Row[]>('budgets', periods())
  return (
    <>
      <PageHead title={t('nav:savings')}>{tab === 'savings' ? <Button v="primary" onClick={() => openForm('savings')}><Plus size={16} />{t('New savings goal')}</Button> : <Button v="primary" onClick={() => openForm('budget')}><Plus size={16} />{t('New budget')}</Button>}</PageHead>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} items={[{ value: 'savings', label: t('Savings goals') }, { value: 'budgets', label: t('Budgets') }]} /></div>
      {tab === 'savings' ? (sv && !sv.length ? <Card><Empty text={t('Set a target and move money toward it. Savings are never counted as spending.')} action={t('New savings goal')} onAction={() => openForm('savings')} /></Card> :
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{sv?.map((g) => {
          const pct = (g.saved_minor / g.target_minor) * 100, left = g.target_date ? diffDays(today(), g.target_date) : null
          return <Card key={g.id} className={cn(focus === g.id && 'border-gold')} title={g.name} action={<Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Edit'), icon: Pencil, run: () => openForm('savings', { ...g, target: plain(g.target_minor, g.currency) }) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('savings_goals', g.id, g.name, t('The money returns to the accounts it came from. You can restore it from Recently deleted.')) }]} />}>
            <p className="text-2xl font-semibold"><Money v={g.saved_minor} cur={g.currency} /></p><p className="mb-3 text-sm text-soft">{t('of')} <Money v={g.target_minor} cur={g.currency} /></p>
            <Progress label={g.name} pct={pct} /><div className="mb-4 mt-1.5 flex justify-between text-sm text-soft"><span>{num(Math.floor(pct))}%</span>{left != null && <span>{left < 0 ? t('Target date passed') : t('{n} days left', { n: left })}</span>}</div>
            <div className="flex gap-2"><Button size="sm" onClick={() => openForm('savings_move', { goal_id: g.id, name: g.name, currency: g.currency, direction: 'deposit' })}>{t('Add money')}</Button><Button size="sm" disabled={g.saved_minor <= 0} onClick={() => openForm('savings_move', { goal_id: g.id, name: g.name, currency: g.currency, direction: 'withdraw' })}>{t('Withdraw')}</Button></div>
          </Card>
        })}</div>) : error ? <RateProblem error={error} /> : (
        <Card>{bu && !bu.length ? <Empty text={t('Set a monthly or annual limit for a spending category.')} action={t('New budget')} onAction={() => openForm('budget')} /> : <ul className="divide-y">{bu?.map((b) => <li key={b.id} className="flex items-center gap-5 py-3"><div className="min-w-0 flex-1"><BudgetRow b={b} /></div><Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Edit'), icon: Pencil, run: () => openForm('budget', { ...b, amount: plain(b.amount_minor, b.currency) }) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('budgets', b.id, sysText(b.category)) }]} /></li>)}</ul>}</Card>
      )}
    </>
  )
}
export function BudgetRow({ b }: { b: Row }) {
  const over = b.spent_minor > b.amount_minor
  return <div><div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-4"><span className="font-medium">{sysText(b.category)} <small className="font-normal text-soft">{t('period:' + b.period)}</small></span><span className="text-sm"><Money v={b.spent_minor} cur={b.currency} className={cn('font-semibold', over && 'text-bad')} /> <span className="text-soft">{t('of')} <Money v={b.amount_minor} cur={b.currency} /></span></span></div>
    <Progress label={sysText(b.category)} pct={b.pct} over={over} /><p className={cn('mt-1 text-sm', over ? 'text-bad' : 'text-soft')}>{over ? t('Over by') : t('Remaining')} <Money v={Math.abs(b.amount_minor - b.spent_minor)} cur={b.currency} /> | {digits(b.pct)}%</p></div>
}

export function MultiCurrency() {
  const { ref, openForm, run, go, toast } = useApp()
  const { data: rates } = useData<Row[]>('rates.list')
  const { data: set } = useData('settings')
  const [amt, setAmt] = useState('1'), [a, setA] = useState(''), [b, setB] = useState('')
  const [res, setRes] = useState<any>(null)
  const shown: string[] = (set?.show_currencies ?? 'AFN,SAR,USD').split(',').filter(Boolean)
  const act = ref.currencies.filter((c) => c.active), o = act.map((c) => ({ value: c.code, label: c.code }))
  const conv = async () => { try { setRes(await call('convert', { amount: amt, from: a || ref.book, to: b || ref.reporting })) } catch (x) { setRes({ err: errText(x) }) } }
  const totals = act.map((c) => ({ ...c, total: ref.accounts.filter((x) => x.currency === c.code).reduce((s, x) => s + x.balance_minor, 0), n: ref.accounts.filter((x) => x.currency === c.code).length }))
  return (
    <>
      <PageHead title={t('nav:currency')}>
        {set?.online_rates === '1' ? <Button onClick={() => run('rates.update').then((r) => toast(t('{n} rates updated', { n: r.updated }))).catch(() => {})}><RefreshCw size={16} />{t('Update online')}</Button> : <Button onClick={() => go('settings')}>{t('Turn on online rates')}</Button>}
        <Button onClick={() => openForm('currency')}><Plus size={16} />{t('New currency')}</Button><Button v="primary" onClick={() => openForm('rate')}><Plus size={16} />{t('Add exchange rate')}</Button></PageHead>
      <div className="mb-5 grid gap-5 lg:grid-cols-2">
        <Card title={t('Reporting currency')}><p className="mb-3 text-soft">{t('Totals and reports are shown in this currency. Every transaction keeps its original currency.')}</p><Select label={t('Reporting currency')} value={ref.reporting} onChange={(v) => run('settings.set', { reporting_currency: v }, t('Saved')).catch(() => {})} options={act.map((c) => ({ value: c.code, label: `${c.code} | ${t(c.name)}` }))} /><p className="mt-3 text-sm text-soft">{t('The ledger is kept in {c}, chosen at setup.', { c: ref.book })}</p>
          <div className="mt-4 border-t pt-3"><p className="mb-2 font-medium">{t('Show totals together in (up to 3)')}</p><div className="flex flex-wrap gap-1.5">{act.map((c) => { const on = shown.includes(c.code); return <Button key={c.code} size="sm" v={on ? 'primary' : 'outline'} aria-pressed={on} disabled={!on && shown.length >= 3} onClick={() => run('settings.set', { show_currencies: (on ? shown.filter((x) => x !== c.code) : [...shown, c.code]).join(',') }).catch(() => {})}>{c.code}</Button> })}</div></div></Card>
        <Card title={t('Converter')}><form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void conv() }}><input aria-label={t('Amount')} dir="ltr" className="input num w-32" value={amt} onChange={(e) => setAmt(e.target.value)} /><div className="w-28"><Select label={t('From')} value={a || ref.book} onChange={setA} options={o} /></div><span aria-hidden>{isRtl() ? '←' : '→'}</span><div className="w-28"><Select label={t('To')} value={b || ref.reporting} onChange={setB} options={o} /></div><Button type="submit" v="primary">{t('Convert')}</Button></form>
          {res && <p className="mt-4 text-2xl font-semibold">{res.err ? <span className="text-base text-bad">{res.err}</span> : <Money v={res.amount_minor} cur={res.currency} />}</p>}</Card>
      </div>
      <Card title={t('Currencies')} className="mb-5"><DataTable rows={[...totals, ...ref.currencies.filter((c) => !c.active)]} empty={null} onRow={(c) => openForm('currency', c)} cols={[
        { key: 'code', label: t('Code'), render: (c) => <b className="font-semibold">{c.code}</b> }, { key: 'name', label: t('Name'), render: (c) => <>{t(c.name)} {c.code === ref.book && <Badge tone="gold">{t('Ledger')}</Badge>} {!c.active && <StatusBadge status="inactive">{t('Inactive')}</StatusBadge>}</> },
        { key: 'rate_e12', label: t('Rate'), render: (c) => (c.code === ref.book ? '' : c.rate_e12 ? <span className="num">1 {c.code} = {rateText(c.rate_e12)} {ref.book}</span> : <span className="text-soft">{t('Not set')}</span>) }, { key: 'rate_date', label: t('Rate date'), render: (c) => fmtDate(c.rate_date) },
        { key: 'total', label: t('Balance'), end: true, render: (c) => (c.n ? <Money v={c.total} cur={c.code} className="font-semibold" /> : '') }]} /></Card>
      <Card title={t('Rate history')} action={rates?.some((r) => r.source === 'online') && <a className="text-sm text-soft underline" href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">Rates By Exchange Rate API</a>}><DataTable rows={rates} empty={<Empty text={t('No rates saved. Add one to use another currency.')} />} cols={[{ key: 'date', label: t('Date'), render: (r) => fmtDate(r.date) }, { key: 'currency', label: t('Currency') }, { key: 'rate_e12', label: t('Rate'), render: (r) => <span className="num">1 {r.currency} = {rateText(r.rate_e12)} {ref.book}</span> }, { key: 'source', label: t('Source'), render: (r) => t('src:' + r.source) }]} actions={(r) => <IconButton icon={Trash2} label={t('Delete')} onClick={() => run('rates.delete', { id: r.id }, t('Deleted')).catch(() => {})} />} /></Card>
    </>
  )
}

export function Commitments() {
  const { openForm, remove, run, focus } = useApp()
  const { data } = useData<Row[]>('list', { entity: 'recurring_items' })
  const { data: up } = useData<Row[]>('payments', { from: addDays(today(), -365), to: addDays(today(), 60) })
  const { data: debts } = useData<Row[]>('debts')
  const fl = Object.fromEntries(freqs().map((f) => [f.value, f.label]))
  return (
    <>
      <PageHead title={t('nav:commitments')}><Button v="primary" onClick={() => openForm('recurring')}><Plus size={16} />{t('New commitment')}</Button></PageHead>
      <Card title={t('Due in the next 60 days')} className="mb-5"><DataTable name="due" title={t('Due in the next 60 days')} rows={up?.map((x, i) => ({ ...x, rid: x.id, id: i }))} empty={<Empty text={t('Nothing is due.')} />} cols={[
        { key: 'date', label: t('Due date'), sort: (r) => r.date, text: (r) => fmtDate(r.date), render: (r) => <span className="inline-flex items-center gap-2 whitespace-nowrap">{fmtDate(r.date)}{r.date < today() && <StatusBadge status="overdue">{t('Overdue')}</StatusBadge>}</span> }, { key: 'title', label: t('Name') }, { key: 'kind', label: t('Type'), render: (r) => (r.source === 'debts' ? t('Debt') : t('kind:' + r.kind)) }, { key: 'amount_minor', label: t('Amount'), end: true, money: (r) => [r.amount_minor, r.currency], render: (r) => <Money v={r.amount_minor} cur={r.currency} className="font-semibold" /> }]}
        actions={(r) => r.source === 'debts' ? <Button size="sm" onClick={() => openForm('payment', { debts, debt_id: r.rid, principal: plain(r.amount_minor, r.currency) })}>{t('Record')}</Button> : data?.find((d) => d.id === r.rid)?.next_due === r.date ? <span className="flex justify-end gap-1"><IconButton icon={SkipForward} label={t('Skip this one')} onClick={() => run('recurring.skip', { id: r.rid }, t('Skipped')).catch(() => {})} /><Button size="sm" onClick={() => run('recurring.post', { id: r.rid, date: r.date > today() ? today() : r.date }, t('Recorded')).catch(() => {})}>{t('Record')}</Button></span> : null} /></Card>
      <Card title={t('All commitments')}><DataTable name="commitments" title={t('All commitments')} rows={data} empty={<Empty text={t('Rent, subscriptions, school fees, salary: anything that repeats.')} action={t('New commitment')} onAction={() => openForm('recurring')} />} cols={[
        { key: 'name', label: t('Name'), render: (r) => <span className={cn('font-medium', focus === r.id && 'text-goldink')}>{r.name}</span> }, { key: 'kind', label: t('Type'), render: (r) => t('kind:' + r.kind) }, { key: 'freq', label: t('Repeats'), text: (r) => fl[r.freq], render: (r) => <>{fl[r.freq]}{r.interval > 1 && ` × ${digits(r.interval)}`} {!!r.auto_post && <Badge tone="gold"><Repeat size={11} />{t('Automatic')}</Badge>}</> },
        { key: 'next_due', label: t('Next'), sort: (r) => r.next_due, render: (r) => (r.end_date && r.next_due > r.end_date ? <StatusBadge status="inactive">{t('Finished')}</StatusBadge> : fmtDate(r.next_due)) }, { key: 'amount_minor', label: t('Amount'), end: true, money: (r) => [r.amount_minor, r.currency], render: (r) => <Money v={r.amount_minor} cur={r.currency} className="font-semibold" /> }]}
        actions={(r) => <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Edit'), icon: Pencil, run: () => openForm('recurring', { ...r, amount: plain(r.amount_minor, r.currency) }) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('recurring_items', r.id, r.name) }]} />} /></Card>
    </>
  )
}

export function Assets() {
  const { openForm, remove, focus } = useApp()
  const [q, setQ] = useState('')
  const [files, setFiles] = useState<Row | null>(null)
  const { data } = useData<Row[]>('assets')
  const list = data?.filter((a) => `${a.name} ${a.serial ?? ''} ${a.location ?? ''}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <PageHead title={t('nav:assets')}><SearchBox value={q} onChange={setQ} /><Button v="primary" onClick={() => openForm('asset')}><Plus size={16} />{t('New asset')}</Button></PageHead>
      <Card><DataTable name="assets" title={t('Assets')} rows={list} empty={<Empty text={q ? t('Nothing matches these filters.') : t('Property, vehicles, gold, equipment: what you own counts toward net worth.')} action={q ? undefined : t('New asset')} onAction={() => openForm('asset')} />} cols={[
        { key: 'name', label: t('Name'), render: (a) => <span className={cn('font-medium', focus === a.id && 'text-goldink')}>{a.name} {a.sold_at && <Badge>{t('Sold')}</Badge>}</span> }, { key: 'type', label: t('Type'), render: (a) => t('asset:' + a.type) }, { key: 'date', label: t('Since'), render: (a) => fmtDate(a.date) }, { key: 'location', label: t('Location') },
        { key: 'cost_minor', label: t('Original value'), end: true, money: (a) => [a.cost_minor, a.currency], render: (a) => <Money v={a.cost_minor} cur={a.currency} /> }, { key: 'value_minor', label: t('Current value'), end: true, money: (a) => [a.value_minor, a.currency], render: (a) => <Money v={a.value_minor} cur={a.currency} className="font-semibold" /> }, { key: 'chg', label: t('Change'), end: true, sort: (a) => a.value_minor - a.cost_minor, money: (a) => [a.value_minor - a.cost_minor, a.currency], render: (a) => (a.sold_at ? '' : <Money v={a.value_minor - a.cost_minor} cur={a.currency} sign />) }]}
        actions={(a) => <>{a.files > 0 && <IconButton icon={Paperclip} label={t('Files')} onClick={() => setFiles(a)} />}<Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Update value'), icon: TrendingUp, hidden: !!a.sold_at, run: () => openForm('revalue', { asset_id: a.id, name: a.name, currency: a.currency, value: plain(a.value_minor, a.currency) }) }, { label: t('Sell'), icon: HandCoins, hidden: !!a.sold_at, run: () => openForm('sell', { asset_id: a.id, name: a.name, currency: a.currency, value: plain(a.value_minor, a.currency) }) }, { label: t('Files'), icon: Paperclip, run: () => setFiles(a) }, { label: t('Edit'), icon: Pencil, run: () => openForm('asset', a) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('assets', a.id, a.name, t('Its ledger postings are removed too, so balances may change. To record a sale, use Sell instead.')) }]} /></>} />
      </Card>
      {files && <Attachments type="asset" id={files.id} title={files.name} onClose={() => setFiles(null)} />}
    </>
  )
}

export function Reports() {
  const { toast, run } = useApp()
  const [kind, setKind] = useState('month')
  const [at, setAt] = useState(today())
  const [cf, setCf] = useState(addDays(today(), -30)), [ct, setCt] = useState(today())
  const p = kind === 'month' ? monthOf(at) : kind === 'year' ? yearOf(at) : { from: cf, to: ct < cf ? cf : ct }
  const months = kind === 'month' ? lastMonths(p.from, 6) : monthsIn(p.from, p.to)
  const ofp = { month: monthOf(p.to < today() ? p.to : today()), year: yearOf(p.to < today() ? p.to : today()) }
  const args = { from: p.from, to: p.to, months, ...ofp }
  const { data: r, error } = useData('report', args)
  const title = kind === 'month' ? monthTitle(at) : kind === 'year' ? digits(monthTitle(p.from).split(' ').pop()!) : `${fmtDate(p.from)} – ${fmtDate(p.to)}`
  const excel = async () => {
    const name = `PLOS-${p.from}-${p.to}.xlsx`
    const a = { ...args, labels: labels(), rtl: isRtl(), from_label: fmtDate(p.from), to_label: fmtDate(p.to) }
    try {
      if (!isTauri()) return browserDownload(name, (await call('report.xlsx', a)).data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      const path = await pickSave(name, 'xlsx')
      if (path) await run('report.xlsx', { ...a, path }, t('Report saved'))
    } catch (x: any) { if (x?.code) toast(errText(x), true) }
  }
  const L = ({ k, v, sign, strong }: { k: string; v: number; sign?: boolean; strong?: boolean }) => <div className={cn('flex justify-between gap-4 border-b py-2 last:border-0', strong && 'font-semibold')}><span className={strong ? '' : 'text-soft'}>{k}</span><Money v={v} cur={r.currency} sign={sign} /></div>
  return (
    <>
      <PageHead title={t('nav:reports')}><Button onClick={() => void printPage()}><Printer size={16} />{t('Print or save as PDF')}</Button><Button v="primary" onClick={excel}><FileSpreadsheet size={16} />{t('Export to Excel')}</Button></PageHead>
      <div className="mb-5 flex flex-wrap items-center gap-3"><Tabs value={kind} onChange={setKind} items={[{ value: 'month', label: t('Monthly') }, { value: 'year', label: t('Annual') }, { value: 'custom', label: t('Custom') }]} />
        {kind === 'custom' ? <span className="noprint flex items-center gap-2"><span className="w-44"><DateInput label={t('From')} value={cf} onChange={setCf} /></span>–<span className="w-44"><DateInput label={t('To')} value={ct} onChange={setCt} /></span></span>
          : <span className="noprint flex gap-1"><Button size="sm" onClick={() => setAt(addMonths(at, kind === 'month' ? -1 : -12))}>{t('Previous')}</Button><Button size="sm" onClick={() => setAt(addMonths(at, kind === 'month' ? 1 : 12))}>{t('Next')}</Button></span>}
        <h2 className="text-xl font-semibold">{title}</h2></div>
      {error && <RateProblem error={error} />}
      {r && <div className="grid gap-5 lg:grid-cols-2">
        <Card title={t('Cash flow')}><L k={t('Total income')} v={r.income} /><L k={t('Total expenses')} v={r.expense} /><L k={t('Net cash flow')} v={r.net} sign strong /></Card>
        <Card title={t('Not counted as income or expense')}><L k={t('Transfers between accounts')} v={r.transfers} /><L k={t('Moved to savings')} v={r.saved} sign /><L k={t('Debt repaid')} v={r.repaid} /><L k={t('Asset valuation changes')} v={r.revaluation} sign /></Card>
        <TrendChart title={t('Income and expenses')} data={r.trend} kind="bar" cur={r.currency} series={[{ key: 'income', label: t('Income'), color: 1 }, { key: 'expense', label: t('Expenses'), color: 2 }]} /><TrendChart title={t('Net worth history')} data={r.trend} kind="area" cur={r.currency} series={[{ key: 'net_worth', label: t('Net worth') }]} />
        {['expense', 'income'].map((k) => { const l = r.categories.filter((c: Row) => c.kind === k && c.amount), tot = r[k]; return <Card key={k} title={k === 'expense' ? t('Expenses by category') : t('Income by category')}>{l.length ? <ul className="space-y-3">{l.map((c: Row) => <li key={c.category_id}><div className="mb-1 flex justify-between"><span>{sysText(c.category)}</span><span><Money v={c.amount} cur={r.currency} /> <span className="text-sm text-soft">{num(tot ? Math.round((c.amount / tot) * 100) : 0)}%</span></span></div><div className="h-1.5 rounded-full bg-line"><div className={cn('h-full rounded-full', k === 'expense' ? 'bg-c2' : 'bg-c1')} style={{ width: `${Math.max(0, Math.min(100, (c.amount / tot) * 100))}%` }} /></div></li>)}</ul> : <Empty text={t('Nothing recorded in this period.')} />}</Card> })}
        <Card title={t('Position at the end of the period')}><L k={t('Account balances')} v={r.position.accounts} /><L k={t('Total savings')} v={r.position.savings} /><L k={t('Total assets')} v={r.position.total_assets} /><L k={t('Outstanding debts')} v={r.position.debts} /><L k={t('Net worth')} v={r.position.net_worth} strong /></Card>
        <Card title={t('Budget performance')}>{r.budgets.length ? <div className="space-y-4">{r.budgets.map((b: Row) => <BudgetRow key={b.id} b={b} />)}</div> : <Empty text={t('No budgets set.')} />}</Card>
      </div>}
    </>
  )
}
