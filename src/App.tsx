import { Languages, Monitor, Moon, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, StickyNote, Sun, ArrowLeftRight, Bell, BookOpen, Calculator as CalcIcon, CalendarDays, ChartColumn, CheckCheck, Coins, FileText, HandCoins, Landmark, LayoutDashboard, ListChecks, Lock, PiggyBank, Plus, Receipt, Repeat, Search, Settings as Gear, ShieldCheck, Target, UserRound, Wallet, House } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Direction, Popover as P } from 'radix-ui'
import { Calculator } from './components/calculator'
import { FormDialog } from './components/forms'
import { Button, Empty, IconButton, Menu, Modal, Next, cn, type Icon } from './components/ui'
import { call, osNotify, type Row } from './lib/api'
import { fmtDate } from './lib/dates'
import { digits } from './lib/format'
import { loadFont } from './lib/font'
import { checkUpdate, installUpdate, restartUpdate, useUpdate } from './lib/update'
import { errText, t } from './lib/i18n'
import { applyPrefs, isDark, isRtl, langDefaults, onPrefs, prefs, setPrefs, type Prefs } from './lib/prefs'
import { AppProvider, emptyRef, loadRef, refresh, useApp, useData, type Ref } from './lib/store'
import { Dashboard, NotificationItem, noteLevel, noteText } from './pages/dashboard'
import { Accounts, Assets, Commitments, Debts, FinanceCenter, IncomeExpenses, MultiCurrency, periods, Reports, SavingsBudget, Transfers } from './pages/finance'
import { CalendarPage, Documents, GoalsHabits, Notes, pageOf, PersonalLife, Tasks } from './pages/life'
import { APP_NAME, Emblem } from './components/brand'
import { Gate } from './pages/gate'
import { SecurityBackup, Settings } from './pages/system'

const NAV: { id: string; icon: Icon; child?: boolean }[] = [
  { id: 'dashboard', icon: LayoutDashboard },
  { id: 'life', icon: UserRound }, { id: 'tasks', icon: ListChecks, child: true }, { id: 'calendar', icon: CalendarDays, child: true }, { id: 'goals', icon: Target, child: true }, { id: 'notes', icon: BookOpen, child: true },
  { id: 'finance', icon: Landmark }, { id: 'income', icon: Receipt, child: true }, { id: 'accounts', icon: Wallet, child: true }, { id: 'transfers', icon: ArrowLeftRight, child: true }, { id: 'debts', icon: HandCoins, child: true }, { id: 'savings', icon: PiggyBank, child: true }, { id: 'currency', icon: Coins, child: true },
  { id: 'documents', icon: FileText }, { id: 'assets', icon: House }, { id: 'commitments', icon: Repeat }, { id: 'reports', icon: ChartColumn }, { id: 'security', icon: ShieldCheck }, { id: 'settings', icon: Gear },
]
const QICON: Record<string, Icon> = { expense: Receipt, income: Coins, transfer: ArrowLeftRight, debt: HandCoins, payment: CheckCheck, task: ListChecks, note: StickyNote, event: CalendarDays, document: FileText }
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
  const [open, setOpen] = useState(() => prefs.sidebar !== 'closed' && innerWidth >= 1180)
  useEffect(() => { const m = matchMedia('(min-width: 1180px)'); const f = () => setOpen(m.matches && prefs.sidebar !== 'closed'); m.addEventListener('change', f); return () => m.removeEventListener('change', f) }, [])
  const fold = () => { setPrefs({ sidebar: open ? 'closed' : 'open' }); setOpen(!open) }
  const go = useCallback((page: string, focus?: number) => { setAt({ page, focus }); main.current?.scrollTo(0, 0) }, [])
  const openForm = useCallback((name: string, initial: Row = {}) => {
    if (name === 'payment' && !initial.debts) void call('debts').then((debts) => setForm({ name, initial: { ...initial, debts }, n: Date.now() }))
    else setForm({ name, initial, n: Date.now() })
  }, [])
  return (
    <AppProvider value={{ ref, page: at.page, go, focus: at.focus, openForm }}>
      <Background onLock={onLock} />
      <div className="printroot flex h-full">
        <Sidebar page={at.page} go={go} open={open} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar onLock={onLock} open={open} fold={fold} />
          <UpdateBar />
          <main ref={main} className="min-h-0 flex-1 overflow-y-auto p-5 lg:p-7"><div className="mx-auto max-w-[1360px]"><div key={at.page + (at.focus ?? '')}><Page id={at.page} version={version} onReload={onReload} /></div><Footer version={version} /></div></main>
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
        for (const n of r.new.slice(0, 5)) void osNotify(APP_NAME, noteText(n))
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

function Sidebar({ page, go, open }: { page: string; go: (p: string) => void; open: boolean }) {
  return (
    <nav aria-label={t('Main menu')} className={cn('noprint flex shrink-0 flex-col bg-navy text-white transition-[width] duration-200 dark:border-e', open ? 'w-60' : 'w-16')}>
      <div className={cn('flex h-15 shrink-0 items-center gap-3 border-b border-white/10', open ? 'px-5' : 'justify-center')}><Emblem size={32} />{open && <p lang="ar" className="text-[18px] font-semibold tracking-tight">{APP_NAME}</p>}</div>
      <ul className={cn('min-h-0 flex-1 space-y-0.5 overflow-y-auto py-3 [scrollbar-color:#ffffff33_transparent] [scrollbar-width:thin]', open ? 'px-3' : 'px-2')}>
        {NAV.map((n) => { const on = page === n.id, l = t('nav:' + n.id); return (
          <li key={n.id} className={cn(!n.child && 'pt-1')}><button aria-current={on ? 'page' : undefined} aria-label={l} title={open ? undefined : l} onClick={() => go(n.id)}
            className={cn('relative flex w-full items-center gap-3 rounded-md text-[13.5px] transition-colors duration-150 hover:bg-white/8', open ? cn('h-9 pe-3 text-start', n.child ? 'ps-9' : 'ps-3 font-medium') : 'h-9 justify-center', n.child && !on && 'text-white/80',
              on && 'bg-gold/18 font-semibold text-[#ecd9ac] before:absolute before:inset-y-1.5 before:start-0 before:w-[3px] before:rounded-full before:bg-gold hover:bg-gold/22')}>
            <n.icon size={open && n.child ? 16 : 18} strokeWidth={1.8} className="shrink-0" />{open && <span className="truncate">{l}</span>}</button></li>) })}
      </ul>
    </nav>
  )
}

/** Display choices apply at once and are remembered in the encrypted settings. */
const LANGS = [{ v: 'ps', l: 'پښتو' }, { v: 'ar', l: 'العربية' }, { v: 'en', l: 'English' }] as const
const THEMES = [{ v: 'light', icon: Sun }, { v: 'dark', icon: Moon }, { v: 'system', icon: Monitor }] as const
function TopBar({ onLock, open, fold }: { onLock: () => void; open: boolean; fold: () => void }) {
  const { openForm, page, go, run } = useApp()
  const { data: s } = useData('settings')
  const [find, setFind] = useState(false), [calc, setCalc] = useState(false)
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') { e.preventDefault(); setFind(true) } }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [])
  const show = (p: Partial<Prefs>) => { setPrefs(p); void run('settings.set', p).catch(() => {}) }
  const i = NAV.findIndex((n) => n.id === page), parent = NAV[i]?.child ? NAV.slice(0, i).reverse().find((n) => !n.child) : undefined
  const Theme = isDark() ? Moon : Sun
  const icon = 'size-9 [&_svg]:size-4.5'
  return (
    <header className="noprint flex h-15 shrink-0 items-center gap-1.5 border-b bg-surface px-4 lg:px-6">
      <IconButton icon={open ? (isRtl() ? PanelRightClose : PanelLeftClose) : isRtl() ? PanelRightOpen : PanelLeftOpen} label={open ? t('Collapse the menu') : t('Expand the menu')} aria-expanded={open} className={icon} onClick={fold} />
      <p className="hidden min-w-0 items-center gap-2 whitespace-nowrap px-1 text-[13.5px] md:flex">{parent && <span className="hidden items-center gap-2 lg:flex"><button className="text-soft hover:text-ink" onClick={() => go(parent.id)}>{t('nav:' + parent.id)}</button><span className="text-soft [&_svg]:size-3.5"><Next /></span></span>}<span className="truncate font-semibold">{t('nav:' + page)}</span></p>
      <button onClick={() => setFind(true)} className="input ms-auto flex min-w-24 max-w-xs flex-1 items-center gap-2.5 text-soft"><Search size={16} className="shrink-0" /><span className="flex-1 truncate text-[13px]">{t('Search everything')}</span><kbd dir="ltr" className="hidden whitespace-nowrap rounded border px-1.5 font-sans text-[11px] xl:block">Ctrl K</kbd></button>
      <IconButton icon={CalcIcon} label={t('Calculator')} aria-pressed={calc} className={cn(icon, calc && 'bg-raised text-ink')} onClick={() => setCalc(!calc)} />
      <Notifications />
      <Menu trigger={<IconButton icon={Languages} label={t('Language')} className={icon} />} items={LANGS.map((x) => ({ label: x.l, on: prefs.language === x.v, run: () => show({ language: x.v, ...langDefaults[x.v] }) }))} />
      <Menu trigger={<IconButton icon={Theme} label={t('Theme')} className={icon} />} items={THEMES.map((x) => ({ label: t('theme:' + x.v), icon: x.icon, on: prefs.theme === x.v, run: () => show({ theme: x.v }) }))} />
      <Menu trigger={<Button v="gold" className="ms-1"><Plus /><span className="hidden sm:inline">{t('Quick add')}</span><span className="sr-only sm:hidden">{t('Quick add')}</span></Button>} items={QUICK.map((q) => ({ label: t('quick:' + q), icon: QICON[q], run: () => openForm(q) }))} />
      <Menu trigger={<button aria-label={t('Profile')} title={s?.name || t('Profile')} className="ms-1 grid size-9 shrink-0 place-items-center rounded-full border bg-(--head) text-[13px] font-semibold uppercase hover:border-steel">{(s?.name ?? '').trim().slice(0, 1) || <UserRound size={17} />}</button>} items={[{ label: t('nav:settings'), icon: Gear, run: () => go('settings') }, { label: t('nav:security'), icon: ShieldCheck, run: () => go('security') }, { label: t('Lock'), icon: Lock, run: onLock }]} />
      {calc && <Calculator onClose={() => setCalc(false)} />}
      {find && <GlobalSearch onClose={() => setFind(false)} />}
    </header>
  )
}
const Footer = ({ version }: { version: string }) => (
  <footer className="noprint mt-8 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t pt-4 text-small text-soft"><span className="flex items-center gap-2"><ShieldCheck size={15} />{t('Your records are encrypted on this computer.')}</span><span>{APP_NAME} <bdi>{version}</bdi></span></footer>
)
function Notifications() {
  const { go, run } = useApp()
  const { data } = useData<Row[]>('notifications')
  const [open, setOpen] = useState(false)
  const n = data?.filter((x) => !x.read_at).length ?? 0
  // Unread first, then by importance, then newest.
  const list = data && [...data].sort((a, b) => +!!a.read_at - +!!b.read_at || (a.read_at ? 0 : noteLevel(b.kind) - noteLevel(a.kind)) || b.id - a.id)
  return (
    <P.Root open={open} onOpenChange={setOpen}>
      <P.Trigger asChild><button aria-label={n ? t('Notifications, {n} unread', { n }) : t('Notifications')} title={t('Notifications')} className="relative grid size-9 shrink-0 place-items-center rounded-md text-soft hover:bg-raised hover:text-ink"><Bell size={18} />{n > 0 && <span className="absolute end-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10.5px] font-semibold leading-none text-surface">{digits(n > 99 ? 99 : n)}</span>}</button></P.Trigger>
      <P.Portal><P.Content align="end" sideOffset={8} className="pop z-50 w-96 max-w-[94vw] rounded-lg border bg-surface shadow-float">
        <div className="flex h-12 items-center justify-between border-b px-4"><h2 className="text-card font-semibold">{t('Notifications')}</h2>{n > 0 && <Button size="sm" v="ghost" onClick={() => run('notifications.read').catch(() => {})}><CheckCheck />{t('Mark all read')}</Button>}</div>
        {list?.length ? <ul className="max-h-96 overflow-y-auto">{list.map((x) => <li key={x.id} className="border-b last:border-0"><NotificationItem n={x} onClick={() => { setOpen(false); void run('notifications.read', { id: x.id }).catch(() => {}); go(x.link) }} /></li>)}</ul> : <Empty icon={Bell} text={t('No reminders.')} />}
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
