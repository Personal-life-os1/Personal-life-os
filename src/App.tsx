import { ArrowLeftRight, Bell, BookOpen, Calculator as CalcIcon, CalendarDays, ChartColumn, CheckCheck, Coins, FileText, HandCoins, Landmark, LayoutDashboard, ListChecks, Lock, PiggyBank, Plus, Receipt, Repeat, Search, Settings as Gear, ShieldCheck, Target, UserRound, Wallet, House } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Direction, Popover as P } from 'radix-ui'
import { Calculator } from './components/calculator'
import { FormDialog } from './components/forms'
import { Button, IconButton, Menu, Modal, cn, type Icon } from './components/ui'
import { call, osNotify, type Row } from './lib/api'
import { fmtDate, today } from './lib/dates'
import { digits } from './lib/format'
import { loadFont } from './lib/font'
import { checkUpdate, installUpdate, restartUpdate, useUpdate } from './lib/update'
import { errText, t } from './lib/i18n'
import { applyPrefs, isRtl, onPrefs, prefs, setPrefs, type Prefs } from './lib/prefs'
import { AppProvider, emptyRef, loadRef, refresh, useApp, useData, type Ref } from './lib/store'
import { Dashboard, noteText } from './pages/dashboard'
import { Accounts, Assets, Commitments, Debts, FinanceCenter, IncomeExpenses, MultiCurrency, periods, Reports, SavingsBudget, Transfers } from './pages/finance'
import { CalendarPage, Documents, GoalsHabits, Notes, pageOf, PersonalLife, Tasks } from './pages/life'
import { Gate, Emblem } from './pages/gate'
import { SecurityBackup, Settings } from './pages/system'

const NAV: { id: string; icon: Icon; child?: boolean }[] = [
  { id: 'dashboard', icon: LayoutDashboard },
  { id: 'life', icon: UserRound }, { id: 'tasks', icon: ListChecks, child: true }, { id: 'calendar', icon: CalendarDays, child: true }, { id: 'goals', icon: Target, child: true }, { id: 'notes', icon: BookOpen, child: true },
  { id: 'finance', icon: Landmark }, { id: 'income', icon: Receipt, child: true }, { id: 'accounts', icon: Wallet, child: true }, { id: 'transfers', icon: ArrowLeftRight, child: true }, { id: 'debts', icon: HandCoins, child: true }, { id: 'savings', icon: PiggyBank, child: true }, { id: 'currency', icon: Coins, child: true },
  { id: 'documents', icon: FileText }, { id: 'assets', icon: House }, { id: 'commitments', icon: Repeat }, { id: 'reports', icon: ChartColumn }, { id: 'security', icon: ShieldCheck }, { id: 'settings', icon: Gear },
]
const QUICK = ['expense', 'income', 'transfer', 'debt', 'payment', 'task', 'note', 'event', 'document']

export default function App() {
  const [, tick] = useState(0)
  const [st, setSt] = useState<Row | null>(null)
  const check = useCallback(() => call('status').then(setSt).catch((x) => setSt({ fatal: x })), [])
  useEffect(() => {
    applyPrefs()
    const m = matchMedia('(prefers-color-scheme: dark)')
    m.addEventListener('change', applyPrefs)
    void loadFont().catch(() => {})
    void check()
    const off = onPrefs(() => tick((n) => n + 1))
    return () => { off(); m.removeEventListener('change', applyPrefs) }
  }, [check])
  const lock = useCallback(() => void call('lock').finally(check), [check])
  if (!st) return null
  return <Direction.Provider dir={isRtl() ? 'rtl' : 'ltr'}>{st.unlocked ? <Shell version={st.version} onLock={lock} onReload={check} /> : <Gate status={st} onOpen={check} />}</Direction.Provider>
}

function Shell({ version, onLock, onReload }: { version: string; onLock: () => void; onReload: () => void }) {
  const [at, setAt] = useState<{ page: string; focus?: number }>({ page: 'dashboard' })
  const [form, setForm] = useState<{ name: string; initial: Row; n: number } | null>(null)
  const [ref, setRef] = useState<Ref>(emptyRef)
  const main = useRef<HTMLElement>(null)
  // Accounts, categories and rates back every form, so they reload with any change.
  const { data: live } = useData('currencies')
  useEffect(() => { void loadRef().then(setRef).catch(() => {}) }, [live])
  const go = useCallback((page: string, focus?: number) => { setAt({ page, focus }); main.current?.scrollTo(0, 0) }, [])
  const openForm = useCallback((name: string, initial: Row = {}) => {
    if (name === 'payment' && !initial.debts) void call('debts').then((debts) => setForm({ name, initial: { ...initial, debts }, n: Date.now() }))
    else setForm({ name, initial, n: Date.now() })
  }, [])
  return (
    <AppProvider value={{ ref, page: at.page, go, focus: at.focus, openForm }}>
      <Background onLock={onLock} />
      <div className="printroot flex h-full">
        <Sidebar page={at.page} go={go} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar onLock={onLock} />
          <UpdateBar />
          <main ref={main} className="min-h-0 flex-1 overflow-y-auto p-6 xl:p-8"><div className="mx-auto max-w-[1360px]" key={at.page + (at.focus ?? '')}><Page id={at.page} version={version} onReload={onReload} /></div></main>
        </div>
      </div>
      {form && <FormDialog key={form.n} name={form.name} initial={form.initial} onClose={() => setForm((f) => (f?.n === form.n ? null : f))} />}
    </AppProvider>
  )
}
function Page({ id, version, onReload }: { id: string; version: string; onReload: () => void }) {
  const { data: s } = useData('settings')
  switch (id) {
    case 'life': return <PersonalLife />
    case 'tasks': return <Tasks />
    case 'calendar': return <CalendarPage />
    case 'goals': return <GoalsHabits />
    case 'notes': return <Notes />
    case 'finance': return <FinanceCenter />
    case 'income': return <IncomeExpenses />
    case 'accounts': return <Accounts />
    case 'transfers': return <Transfers />
    case 'debts': return <Debts />
    case 'savings': return <SavingsBudget />
    case 'currency': return <MultiCurrency />
    case 'documents': return <Documents />
    case 'assets': return <Assets />
    case 'commitments': return <Commitments />
    case 'reports': return <Reports />
    case 'security': return <SecurityBackup onReload={onReload} />
    case 'settings': return <Settings version={version} />
    default: return <Dashboard name={s?.name ?? ''} />
  }
}

/** Offers a new version. Nothing is downloaded until the user agrees. */
function UpdateBar() {
  const { toast } = useApp()
  const { data: s } = useData('settings')
  const u = useUpdate()
  const [later, setLater] = useState('')
  const auto = s && s.auto_update !== '0'
  useEffect(() => {
    if (!auto) return
    const look = () => void checkUpdate().catch(() => {}) // being offline is normal
    look()
    const i = setInterval(look, 6 * 3600_000)
    return () => clearInterval(i)
  }, [auto])
  if (!u.version || (later === u.version && !u.busy && !u.ready)) return null
  const text = u.ready ? t('Finish what you are writing, then open it.') : u.busy ? (u.build ? t('It is being prepared in the background, for a few minutes. You can keep working; do not close the application.') : t('Downloading. The application restarts by itself.')) : t('Your data stays as it is and is backed up first.')
  return (
    <div role="status" className="noprint flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b bg-raised px-6 py-2.5">
      <p><b className="font-semibold">{u.busy ? t('Version {v}', { v: digits(u.version) }) : t('Version {v} is ready', { v: digits(u.version) })}</b> <span className="text-soft">{text}</span></p>
      <span className="flex gap-2">{!u.busy && !u.ready && <Button size="sm" onClick={() => setLater(u.version!)}>{t('Later')}</Button>}<Button size="sm" v="gold" disabled={u.busy} onClick={() => (u.ready ? restartUpdate() : installUpdate()).catch((x) => toast(errText(x), true))}>{u.busy ? t('Working…') : u.ready ? t('Open the new version') : t('Update')}</Button></span>
    </div>
  )
}

/** Reminders, recurring items, daily backup, cloud retry and the idle lock. */
function Background({ onLock }: { onLock: () => void }) {
  const { toast } = useApp()
  const { data: s } = useData('settings')
  const last = useRef(Date.now())
  useEffect(() => {
    if (!s) return
    const p: Partial<Prefs> = {}
    for (const k of ['language', 'theme', 'calendar', 'numerals'] as const) if (s[k] && s[k] !== prefs[k]) (p as Row)[k] = s[k]
    if (s.week_start && +s.week_start !== +prefs.week_start) p.week_start = +s.week_start
    if (Object.keys(p).length) setPrefs(p)
  }, [s])
  useEffect(() => {
    let on = true
    const work = async () => {
      try {
        const r = await call('tick', periods())
        if (!on) return
        if (r.posted || r.new.length || r.backup) refresh()
        if (r.posted) toast(t('{n} recurring items recorded', { n: r.posted }))
        if (r.problem) toast(t('Some recurring items could not be recorded. Check exchange rates and accounts.'), true)
        if (r.backup_error) toast(t('The backup folder is not available, so the backup was saved on this computer.'), true)
        for (const n of r.new.slice(0, 5)) void osNotify('Personal Life OS', noteText(n))
        if (r.cloud_pending) void call('cloud.sync').then((x) => x.uploaded && refresh()).catch(() => {})
      } catch { /* locked meanwhile */ }
    }
    void work()
    const i = setInterval(work, 60000)
    return () => { on = false; clearInterval(i) }
  }, [toast])
  const mins = +(s?.auto_lock ?? 10)
  useEffect(() => {
    const f = () => { last.current = Date.now() }
    const ev = ['mousedown', 'mousemove', 'keydown', 'wheel', 'touchstart']
    ev.forEach((e) => window.addEventListener(e, f, { passive: true }))
    const i = setInterval(() => { if (mins > 0 && Date.now() - last.current > mins * 60000) onLock() }, 5000)
    return () => { ev.forEach((e) => window.removeEventListener(e, f)); clearInterval(i) }
  }, [mins, onLock])
  return null
}

function Sidebar({ page, go }: { page: string; go: (p: string) => void }) {
  return (
    <nav aria-label={t('Main menu')} className="noprint flex w-60 shrink-0 flex-col bg-navy text-[#c3ced3] dark:border-e">
      <div className="flex items-center gap-3 px-5 pb-4 pt-5"><Emblem size={34} /><p dir="ltr" className="font-display text-[1.02rem] font-semibold leading-tight text-ivory">Personal<br />Life OS</p></div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-3 pb-5 [scrollbar-color:#82949b55_transparent] [scrollbar-width:thin]">
        {NAV.map((n) => { const on = page === n.id; return (
          <li key={n.id} className={cn(!n.child && 'mt-1.5')}><button aria-current={on ? 'page' : undefined} onClick={() => go(n.id)} className={cn('flex w-full items-center gap-3 rounded-md py-1.5 pe-3 text-start transition-colors hover:bg-white/8 hover:text-white', n.child ? 'ps-9 text-[14px]' : 'ps-3 font-medium text-ivory', on && 'bg-exec font-semibold text-gold hover:text-gold')}>
            <n.icon size={n.child ? 15 : 18} className={cn('shrink-0', !on && 'opacity-75')} /><span className="truncate">{t('nav:' + n.id)}</span></button></li>) })}
      </ul>
    </nav>
  )
}

function TopBar({ onLock }: { onLock: () => void }) {
  const { openForm } = useApp()
  const [find, setFind] = useState(false), [calc, setCalc] = useState(false)
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') { e.preventDefault(); setFind(true) } }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [])
  const others = (['shamsi', 'hijri', 'gregorian'] as const).filter((c) => c !== prefs.calendar)
  return (
    <header className="noprint flex h-14 shrink-0 items-center gap-3 border-b bg-surface px-6">
      <button onClick={() => setFind(true)} className="input flex max-w-md flex-1 items-center gap-3 text-soft"><Search size={16} /><span className="flex-1 truncate">{t('Search everything')}</span><kbd dir="ltr" className="rounded border px-1.5 font-sans text-xs">Ctrl K</kbd></button>
      <div className="ms-auto hidden text-end text-[13px] leading-snug xl:block"><p className="font-medium">{fmtDate(today())}</p><p className="text-soft">{others.map((c, i) => <bdi key={c} className={i ? 'ms-2 border-s ps-2' : ''}>{fmtDate(today(), c)}</bdi>)}</p></div>
      <IconButton icon={CalcIcon} label={t('Calculator')} aria-pressed={calc} className={cn('size-8.5', calc && 'bg-raised text-goldink')} onClick={() => setCalc(!calc)} />
      <Notifications />
      <IconButton icon={Lock} label={t('Lock')} className="size-8.5" onClick={onLock} />
      <Menu trigger={<Button v="gold"><Plus size={16} />{t('Quick add')}</Button>} items={QUICK.map((q) => ({ label: t('quick:' + q), run: () => openForm(q) }))} />
      {calc && <Calculator onClose={() => setCalc(false)} />}
      {find && <GlobalSearch onClose={() => setFind(false)} />}
    </header>
  )
}
function Notifications() {
  const { go, run } = useApp()
  const { data } = useData<Row[]>('notifications')
  const [open, setOpen] = useState(false)
  const n = data?.filter((x) => !x.read_at).length ?? 0
  return (
    <P.Root open={open} onOpenChange={setOpen}>
      <P.Trigger asChild><button aria-label={n ? t('Notifications, {n} unread', { n }) : t('Notifications')} className="relative grid size-8.5 place-items-center rounded-md text-soft hover:bg-raised hover:text-ink"><Bell size={18} />{n > 0 && <span className="absolute end-0.5 top-0.5 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-gold px-1 text-[11px] font-bold leading-none text-navy">{digits(n > 99 ? 99 : n)}</span>}</button></P.Trigger>
      <P.Portal><P.Content align="end" sideOffset={8} className="pop z-50 w-96 rounded-md border bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b px-4 py-2"><b className="font-display font-semibold">{t('Notifications')}</b>{n > 0 && <Button size="sm" v="ghost" onClick={() => run('notifications.read').catch(() => {})}><CheckCheck size={15} />{t('Mark all read')}</Button>}</div>
        <ul className="max-h-96 overflow-y-auto">{data?.length ? data.map((x) => <li key={x.id}><button onClick={() => { setOpen(false); void run('notifications.read', { id: x.id }).catch(() => {}); go(x.link) }} className={cn('flex w-full items-start gap-3 border-b px-4 py-2.5 text-start hover:bg-raised', x.read_at && 'text-soft')}><i className={cn('mt-2.5 size-2 shrink-0 rounded-full', x.read_at ? 'bg-line' : 'bg-gold')} /><span className="flex-1"><span dir="auto">{noteText(x)}</span>{x.date && <small className="block text-soft">{fmtDate(x.date)} {digits(x.date.slice(11))}</small>}</span></button></li>) : <li className="p-8 text-center text-soft">{t('No reminders.')}</li>}</ul>
      </P.Content></P.Portal>
    </P.Root>
  )
}
function GlobalSearch({ onClose }: { onClose: () => void }) {
  const { go } = useApp()
  const [q, setQ] = useState(''), [r, setR] = useState<Row[]>([]), [i, setI] = useState(0)
  useEffect(() => { const h = setTimeout(() => call('search', { q }).then((x) => { setR(x); setI(0) }).catch(() => {}), 120); return () => clearTimeout(h) }, [q])
  const open = (x: Row) => { onClose(); go(x.entity === 'transactions' ? 'finance' : pageOf[x.entity], x.id) }
  return (
    <Modal open onClose={onClose} title={t('Search everything')}>
      <input autoFocus dir="auto" type="search" aria-label={t('Search')} placeholder={t('Transactions, notes, documents, tasks…')} className="input text-lg" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(i + 1, r.length - 1)) } if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(i - 1, 0)) } if (e.key === 'Enter' && r[i]) open(r[i]) }} />
      <ul className="mt-3 min-h-24">{r.map((x, n) => <li key={x.entity + x.id}><button onClick={() => open(x)} onMouseEnter={() => setI(n)} className={cn('flex w-full items-center justify-between gap-4 rounded-md px-3 py-2 text-start', n === i && 'bg-raised')}><span className="truncate" dir="auto">{x.title}</span><span className="shrink-0 text-sm text-soft">{t('ent:' + x.entity)}{x.date && ` | ${fmtDate(x.date)}`}</span></button></li>)}
        {q.trim() && !r.length && <li className="p-6 text-center text-soft">{t('Nothing found.')}</li>}</ul>
    </Modal>
  )
}
