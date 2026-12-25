import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Archive, ArchiveRestore, Bold, Check, Flame, Heading2, Italic, List, ListOrdered, MoreHorizontal, Paperclip, Pencil, Pin, Plus, Quote, Redo2, Strikethrough, Trash2, Trophy, Undo2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Attachments, DataTable, PageHead, SearchBox } from '../components/data'
import { StatusBadge, Badge, Button, Card, Empty, IconButton, Menu, Money, Next, Prev, Progress, Select, Tabs, cn, type Icon } from '../components/ui'
import { call, type Row } from '../lib/api'
import { addDays, addMonths, diffDays, fmtDate, fmtDay, fmtLong, monthEnd, monthStart, monthTitle, parts, today, weekday, weekdayName, weekOrder, weekStart } from '../lib/dates'
import { digits, num } from '../lib/format'
import { errText, t } from '../lib/i18n'
import { refresh, useApp, useData } from '../lib/store'

const prio = (p: number) => (p >= 4 ? 'bad' : p === 3 ? 'warn' : 'plain') as 'bad' | 'warn' | 'plain'
export function CheckBox({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return <button type="button" role="checkbox" aria-checked={on} aria-label={label} onClick={onClick} className={cn('grid size-5.5 shrink-0 place-items-center rounded border-2 border-steel transition-colors hover:border-gold', on && 'border-c1 bg-c1 text-white')}>{on && <Check size={14} strokeWidth={3} />}</button>
}
export function TaskRow({ r, simple }: { r: Row; simple?: boolean }) {
  const { run, openForm, remove, focus } = useApp()
  const late = !r.completed_at && r.due_date && r.due_date < today()
  return (
    <div className="flex items-center gap-3 border-b py-2.5 last:border-0">
      <CheckBox on={!!r.completed_at} label={r.title} onClick={() => run('tasks.toggle', { id: r.id }).catch(() => {})} />
      <div className="min-w-0 flex-1"><p dir="auto" className={cn('truncate text-start', r.completed_at && 'text-soft line-through', focus === r.id && 'font-semibold text-goldink')}>{r.title}</p>
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-soft">{r.due_date && <span className={late ? 'text-bad' : ''}>{r.due_date === today() ? t('Today') : fmtDate(r.due_date)}</span>}{r.category && <span>{r.category}</span>}{r.freq && <span>{t('freq:' + r.freq)}</span>}</p></div>
      {r.priority !== 2 && <Badge tone={prio(r.priority)}>{t('prio:' + r.priority)}</Badge>}
      {!simple && <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Edit'), icon: Pencil, run: () => openForm('task', r) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('tasks', r.id, r.title) }]} />}
    </div>
  )
}
export function Tasks() {
  const { openForm } = useApp()
  const [q, setQ] = useState(''), [tab, setTab] = useState('open'), [cat, setCat] = useState(''), [pr, setPr] = useState('')
  const { data } = useData<Row[]>('list', { entity: 'tasks', q })
  const cats = [...new Set((data ?? []).map((r) => r.category).filter(Boolean))] as string[]
  const d = today()
  const list = (data ?? []).filter((r) => (tab === 'done') === !!r.completed_at && (tab !== 'today' || (r.due_date && r.due_date <= d)) && (!cat || r.category === cat) && (!pr || String(r.priority) === pr))
  const group = (r: Row) => (tab === 'done' ? '' : !r.due_date ? t('No date') : r.due_date < d ? t('Overdue') : r.due_date === d ? t('Today') : r.due_date <= addDays(d, 7) ? t('Next 7 days') : t('Later'))
  const gs = [...new Set(list.map(group))]
  return (
    <>
      <PageHead title={t('nav:tasks')}><Button v="primary" onClick={() => openForm('task', { suggest: cats })}><Plus size={16} />{t('New task')}</Button></PageHead>
      <div className="mb-4 flex flex-wrap items-center gap-2"><Tabs value={tab} onChange={setTab} items={[{ value: 'open', label: t('Open') }, { value: 'today', label: t('Today') }, { value: 'done', label: t('Completed') }]} /><SearchBox value={q} onChange={setQ} />
        <div className="w-44"><Select label={t('Priority')} value={pr} onChange={setPr} placeholder={t('All priorities')} options={[{ value: '', label: t('All priorities') }, ...['4', '3', '2', '1'].map((v) => ({ value: v, label: t('prio:' + v) }))]} /></div>
        {!!cats.length && <div className="w-44"><Select label={t('Category')} value={cat} onChange={setCat} placeholder={t('All categories')} options={[{ value: '', label: t('All categories') }, ...cats.map((c) => ({ value: c, label: c }))]} /></div>}</div>
      <Card>{data && !list.length ? <Empty text={q || cat || pr ? t('Nothing matches these filters.') : tab === 'done' ? t('Completed tasks appear here.') : t('Nothing to do here.')} action={tab === 'done' ? undefined : t('New task')} onAction={() => openForm('task')} /> : gs.map((g) => <div key={g} className="mb-4 last:mb-0">{g && <h3 className={cn('mb-1 text-sm font-semibold', g === t('Overdue') ? 'text-bad' : 'text-soft')}>{g}</h3>}{list.filter((r) => group(r) === g).map((r) => <TaskRow key={r.id} r={r} />)}</div>)}</Card>
    </>
  )
}

const dot: Record<string, string> = { calendar_events: 'bg-c1', tasks: 'bg-steel', documents: 'bg-warn', goals: 'bg-good', recurring_items: 'bg-c2', debts: 'bg-bad' }
const pageOf: Record<string, string> = { tasks: 'tasks', documents: 'documents', goals: 'goals', recurring_items: 'commitments', debts: 'debts', calendar_events: 'calendar', transactions: 'income', accounts: 'accounts', savings_goals: 'savings', assets: 'assets', habits: 'goals', notes: 'notes' }
export { pageOf }
export function CalendarPage() {
  const { openForm, remove, go } = useApp()
  const [mode, setMode] = useState('month'), [at, setAt] = useState(today())
  const a = mode === 'month' ? weekStart(monthStart(at)) : mode === 'week' ? weekStart(at) : at
  const b = mode === 'month' ? addDays(weekStart(monthEnd(at)), 6) : mode === 'week' ? addDays(a, 6) : at
  const { data } = useData<Row[]>('calendar', { from: a, to: b })
  const days = Array.from({ length: diffDays(a, b) + 1 }, (_, i) => addDays(a, i))
  const on = (d: string) => (data ?? []).filter((e) => e.date === d)
  const move = (n: number) => setAt(mode === 'month' ? addMonths(at, n) : addDays(at, n * (mode === 'week' ? 7 : 1)))
  const click = (e: Row) => (e.source === 'calendar_events' ? openForm('event', { ...e, date: e.start_date }) : go(pageOf[e.source], e.id))
  const Item = ({ e, big }: { e: Row; big?: boolean }) => (
    <button onClick={(x) => { x.stopPropagation(); click(e) }} title={e.title} className={cn('flex w-full items-center gap-1.5 rounded px-1.5 text-start hover:bg-raised', big ? 'py-2' : 'text-[13px] leading-6', e.completed_at && 'text-soft line-through')}>
      <i className={cn('size-2 shrink-0 rounded-full', dot[e.source])} />{e.start_time && <span className="num text-soft">{digits(e.start_time)}</span>}<span className="truncate" dir="auto">{e.title}</span>{big && <span className="ms-auto text-sm text-soft">{e.source === 'calendar_events' ? t('ev:' + e.type) : t('src:' + e.source)}{e.location ? ` | ${e.location}` : ''}</span>}
    </button>
  )
  return (
    <>
      <PageHead title={t('nav:calendar')}><Button v="primary" onClick={() => openForm('event', { date: mode === 'month' ? today() : at })}><Plus size={16} />{t('New appointment')}</Button></PageHead>
      <div className="mb-4 flex flex-wrap items-center gap-3"><Tabs value={mode} onChange={setMode} items={[{ value: 'day', label: t('Day') }, { value: 'week', label: t('Week') }, { value: 'month', label: t('Month') }]} />
        <span className="flex items-center gap-1"><Button size="icon" aria-label={t('Previous')} onClick={() => move(-1)}><Prev /></Button><Button size="icon" aria-label={t('Next')} onClick={() => move(1)}><Next /></Button><Button onClick={() => setAt(today())}>{t('Today')}</Button></span>
        <h2 className="text-xl font-semibold">{mode === 'day' ? fmtLong(at) : mode === 'week' ? `${fmtDate(a)} – ${fmtDate(b)}` : monthTitle(at)}</h2></div>
      {mode === 'day' ? <Card>{on(at).length ? on(at).map((e, i) => <div key={i} className="flex items-center gap-2 border-b last:border-0"><div className="min-w-0 flex-1"><Item e={e} big /></div>{e.source === 'calendar_events' && <IconButton icon={Trash2} label={t('Delete')} onClick={() => remove('calendar_events', e.id, e.title)} />}</div>) : <Empty text={t('Nothing scheduled.')} />}</Card> : (
        <div className="card overflow-hidden rounded-lg border bg-surface shadow-card">
          <div className="grid grid-cols-7 border-b bg-raised text-center text-sm text-soft">{weekOrder().map((w) => <div key={w} className="truncate py-1.5">{weekdayName(w)}</div>)}</div>
          <div className="grid grid-cols-7">{days.map((d, i) => {
            const ev = on(d), out = mode === 'month' && parts(d).m !== parts(at).m, max = mode === 'month' ? 3 : 30
            return <div key={d} data-cell={d} onClick={() => { setAt(d); setMode('day') }} className={cn('min-w-0 cursor-pointer border-b p-1.5 hover:bg-raised/60', mode === 'month' ? 'min-h-26' : 'min-h-96', i % 7 !== 6 && 'border-e', out && 'bg-raised/70 text-soft')}>
              <span className={cn('mb-0.5 inline-grid h-6.5 min-w-6.5 place-items-center rounded-full px-1 text-sm', d === today() && 'bg-primary font-semibold text-onprimary')}>{digits(parts(d).d)}</span>
              {ev.slice(0, max).map((e, j) => <Item key={j} e={e} />)}{ev.length > max && <span className="px-1.5 text-xs text-soft">{t('{n} more', { n: ev.length - max })}</span>}
            </div>
          })}</div>
        </div>)}
      <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-soft">{Object.entries(dot).map(([k, c]) => <span key={k} className="flex items-center gap-1.5"><i className={cn('size-2 rounded-full', c)} />{t('src:' + k)}</span>)}</p>
    </>
  )
}

export function GoalsHabits() {
  const { openForm, remove, run, focus } = useApp()
  const [tab, setTab] = useState('goals'), [add, setAdd] = useState<Row>({})
  const { data: goals } = useData<Row[]>('goals')
  const { data: habits } = useData<Row[]>('habits')
  const act = (goals ?? []).filter((g) => (tab === 'achieved') === !!g.achieved_at)
  const ms = (a: Row) => run('goals.milestone', a).catch(() => {})
  return (
    <>
      <PageHead title={t('nav:goals')}>{tab === 'habits' ? <Button v="primary" onClick={() => openForm('habit')}><Plus size={16} />{t('New habit')}</Button> : <Button v="primary" onClick={() => openForm('goal')}><Plus size={16} />{t('New goal')}</Button>}</PageHead>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} items={[{ value: 'goals', label: t('Active goals') }, { value: 'achieved', label: t('Achieved') }, { value: 'habits', label: t('Habits') }]} /></div>
      {tab !== 'habits' ? (goals && !act.length ? <Card><Empty text={tab === 'achieved' ? t('Goals you achieve are kept here.') : t('Write down what you are working toward and break it into milestones.')} action={tab === 'goals' ? t('New goal') : undefined} onAction={() => openForm('goal')} /></Card> : <div className="grid gap-4 xl:grid-cols-2">{act.map((g) => (
        <Card key={g.id} className={cn(focus === g.id && 'border-gold')} title={g.title} action={<Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: g.achieved_at ? t('Reopen') : t('Mark as achieved'), icon: Trophy, run: () => ms({ op: 'achieve', goal_id: g.id }) }, { label: t('Edit'), icon: Pencil, run: () => openForm('goal', g) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('goals', g.id, g.title) }]} />}>
          <p className="mb-3 flex flex-wrap gap-2"><Badge>{t('area:' + g.area)}</Badge><Badge>{t('hor:' + g.horizon)}</Badge>{g.achieved_at ? <StatusBadge status="paid">{t('Achieved')} {fmtDate(g.achieved_at)}</StatusBadge> : g.target_date && <Badge tone={g.target_date < today() ? 'bad' : 'plain'}>{fmtDate(g.target_date)}</Badge>}</p>
          <div className="mb-4 flex items-center gap-3"><div className="flex-1"><Progress label={g.title} pct={g.progress} /></div><b className="font-semibold">{num(g.progress)}%</b></div>
          {g.notes && <p className="mb-3 whitespace-pre-wrap text-soft" dir="auto">{g.notes}</p>}
          <ul>{g.milestones.map((m: Row) => <li key={m.id} className="group flex items-center gap-3 py-1"><CheckBox on={!!m.done_at} label={m.title} onClick={() => ms({ op: 'toggle', id: m.id })} /><span className={cn('flex-1', m.done_at && 'text-soft line-through')} dir="auto">{m.title}</span><IconButton icon={X} label={t('Delete')} onClick={() => ms({ op: 'delete', id: m.id })} /></li>)}</ul>
          {!g.achieved_at && <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (add[g.id]?.trim()) { void ms({ op: 'add', goal_id: g.id, title: add[g.id] }); setAdd({ ...add, [g.id]: '' }) } }}><input dir="auto" className="input" aria-label={t('New milestone')} placeholder={t('New milestone')} value={add[g.id] ?? ''} onChange={(e) => setAdd({ ...add, [g.id]: e.target.value })} /><Button type="submit">{t('Add')}</Button></form>}
        </Card>))}</div>) : (
        <Card>{habits && !habits.length ? <Empty text={t('Pick something small to do each day and tick it off.')} action={t('New habit')} onAction={() => openForm('habit')} /> : <HabitGrid habits={habits ?? []} n={14} menu={(h) => <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Edit'), icon: Pencil, run: () => openForm('habit', h) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('habits', h.id, h.name) }]} />} />}</Card>)}
    </>
  )
}
export function HabitGrid({ habits, n, menu }: { habits: Row[]; n: number; menu?: (h: Row) => React.ReactNode }) {
  const { run } = useApp()
  const days = Array.from({ length: n }, (_, i) => addDays(today(), i - n + 1))
  return (
    <div className="overflow-x-auto"><table className="w-full"><thead><tr className="text-xs text-soft"><th className="text-start font-medium">{t('Habit')}</th>{days.map((d) => <th key={d} title={fmtLong(d)} className={cn('px-0.5 pb-1 text-center font-normal', d === today() && 'font-bold text-goldink')}>{digits(parts(d).d)}</th>)}{menu && <><th className="px-3 text-end font-medium">{t('7 days')}</th><th className="px-3 text-end font-medium">{t('30 days')}</th><th className="px-3 text-end font-medium">{t('Streak')}</th><th /></>}</tr></thead>
      <tbody>{habits.map((h) => <tr key={h.id} className="border-t"><td className="py-2 pe-3" dir="auto">{h.name}</td>{days.map((d) => { const on = h.days.includes(d); return <td key={d} className="px-0.5 text-center"><button role="checkbox" aria-checked={on} aria-label={`${h.name}, ${fmtDate(d)}`} onClick={() => run('habits.toggle', { id: h.id, date: d }).catch(() => {})} className={cn('size-6.5 rounded border transition-colors hover:border-gold', on ? 'border-c1 bg-c1 text-white' : 'bg-raised')}>{on && <Check size={14} className="mx-auto" strokeWidth={3} />}</button></td> })}
        {menu && <><td className="px-3 text-end"><span className={cn(h.week >= h.target_per_week && 'font-semibold text-good')}>{digits(h.week)}/{digits(h.target_per_week)}</span></td><td className="px-3 text-end">{num(Math.round((h.month / 30) * 100))}%</td><td className="px-3 text-end"><span className="inline-flex items-center gap-1">{h.streak > 2 && <Flame size={14} className="text-goldink" />}{digits(h.streak)}</span></td><td className="text-end">{menu(h)}</td></>}</tr>)}</tbody></table></div>
  )
}

export function Notes() {
  const { run, remove, toast, focus } = useApp()
  const [q, setQ] = useState(''), [arch, setArch] = useState(false), [cat, setCat] = useState('')
  const { data } = useData<Row[]>('list', { entity: 'notes', q })
  const [id, setId] = useState<number | null>(focus ?? null)
  const cats = [...new Set((data ?? []).map((n) => n.category).filter(Boolean))] as string[]
  const list = (data ?? []).filter((n) => !!n.archived === arch && (!cat || n.category === cat))
  const cur = data?.find((n) => n.id === id)
  const create = async () => { try { const r = await run('save', { entity: 'notes', title: t('Untitled note'), body: '', body_text: '' }); setQ(''); setArch(false); setCat(''); setId(r.id) } catch { /* shown */ } }
  return (
    <>
      <PageHead title={t('nav:notes')}><Button v="primary" onClick={create}><Plus size={16} />{t('New note')}</Button></PageHead>
      <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
        <Card body="p-3"><div className="mb-2 space-y-2 [&>div]:w-full"><SearchBox value={q} onChange={setQ} />{!!cats.length && <Select label={t('Category')} value={cat} onChange={setCat} placeholder={t('All categories')} options={[{ value: '', label: t('All categories') }, ...cats.map((c) => ({ value: c, label: c }))]} />}<Tabs value={arch ? 'a' : 'n'} onChange={(v) => setArch(v === 'a')} items={[{ value: 'n', label: t('Notes') }, { value: 'a', label: t('Archive') }]} /></div>
          {data && !list.length && <div><Empty text={q ? t('Nothing matches these filters.') : t('No notes here.')} /></div>}
          <ul className="max-h-[60vh] overflow-y-auto">{list.map((n) => <li key={n.id}><button onClick={() => setId(n.id)} className={cn('w-full rounded-md px-3 py-2 text-start hover:bg-raised', id === n.id && 'bg-raised ring-1 ring-gold/50')}><span className="flex items-center gap-1.5 font-medium" dir="auto">{!!n.pinned && <Pin size={13} className="shrink-0 text-goldink" />}<span className="truncate">{n.title}</span></span><span className="block truncate text-sm text-soft" dir="auto">{n.body_text || fmtDate(n.updated_at)}</span></button></li>)}</ul></Card>
        <Card>{cur ? <NoteEditor key={cur.id} n={cur} onError={(x) => toast(errText(x), true)} onDelete={() => remove('notes', cur.id, cur.title)} onFlag={(f) => run('save', { entity: 'notes', id: cur.id, ...f }).catch(() => {})} /> : <Empty text={t('Choose a note, or write a new one.')} action={t('New note')} onAction={create} />}</Card>
      </div>
    </>
  )
}
function NoteEditor({ n, onError, onDelete, onFlag }: { n: Row; onError: (x: any) => void; onDelete: () => void; onFlag: (f: Row) => void }) {
  const [f, setF] = useState({ title: n.title, category: n.category ?? '', tags: n.tags ?? '' })
  const [saved, setSaved] = useState(true)
  const dirty = useRef(false), timer = useRef<any>(null), latest = useRef(f)
  latest.current = f
  const ed = useEditor({ extensions: [StarterKit.configure({ link: { openOnClick: false } })], content: n.body, onUpdate: () => touch(), editorProps: { attributes: { class: 'tiptap rich', dir: 'auto', 'aria-label': t('Note') } } })
  const edRef = useRef(ed)
  edRef.current = ed
  const save = async () => {
    clearTimeout(timer.current)
    if (!dirty.current || !edRef.current) return
    dirty.current = false
    try { await call('save', { entity: 'notes', id: n.id, ...latest.current, title: latest.current.title.trim() || t('Untitled note'), body: edRef.current.getHTML(), body_text: edRef.current.getText({ blockSeparator: '\n' }) }); setSaved(true) } catch (x) { dirty.current = true; onError(x) }
  }
  const saveRef = useRef(save)
  saveRef.current = save
  const touch = () => { dirty.current = true; setSaved(false); clearTimeout(timer.current); timer.current = setTimeout(() => void saveRef.current().then(refresh), 700) }
  useEffect(() => () => void saveRef.current(), []) // leaving the note saves the last keystrokes
  const set = (k: string, v: string) => { setF((o) => ({ ...o, [k]: v })); touch() }
  const T = ({ i: I, l, on, run }: { i: Icon; l: string; on?: boolean; run: () => void }) => <button type="button" aria-label={l} title={l} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={run} className={cn('grid size-8 place-items-center rounded text-soft hover:bg-raised hover:text-ink', on && 'bg-raised text-goldink')}><I size={16} /></button>
  if (!ed) return null
  const c = () => ed.chain().focus()
  return (
    <div>
      <div className="flex items-start gap-2"><input dir="auto" aria-label={t('Title')} className="min-w-0 flex-1 bg-transparent text-2xl font-semibold outline-none" value={f.title} onChange={(e) => set('title', e.target.value)} />
        <span className="mt-2 whitespace-nowrap text-sm text-soft" role="status">{saved ? t('Saved') : t('Saving…')}</span><IconButton icon={Pin} label={n.pinned ? t('Unpin') : t('Pin')} className={n.pinned ? 'text-goldink' : ''} onClick={() => onFlag({ pinned: !n.pinned })} /><IconButton icon={n.archived ? ArchiveRestore : Archive} label={n.archived ? t('Move out of archive') : t('Archive')} onClick={() => onFlag({ archived: !n.archived })} /><IconButton icon={Trash2} label={t('Delete')} onClick={onDelete} /></div>
      <div className="my-3 grid grid-cols-2 gap-3"><input dir="auto" className="input" aria-label={t('Category')} placeholder={t('Category')} value={f.category} onChange={(e) => set('category', e.target.value)} /><input dir="auto" className="input" aria-label={t('Tags')} placeholder={t('Tags, separated by commas')} value={f.tags} onChange={(e) => set('tags', e.target.value)} /></div>
      <div className="mb-4 flex flex-wrap gap-0.5 border-y py-1"><T i={Bold} l={t('Bold')} on={ed.isActive('bold')} run={() => c().toggleBold().run()} /><T i={Italic} l={t('Italic')} on={ed.isActive('italic')} run={() => c().toggleItalic().run()} /><T i={Strikethrough} l={t('Strikethrough')} on={ed.isActive('strike')} run={() => c().toggleStrike().run()} /><T i={Heading2} l={t('Heading')} on={ed.isActive('heading')} run={() => c().toggleHeading({ level: 2 }).run()} /><T i={List} l={t('Bulleted list')} on={ed.isActive('bulletList')} run={() => c().toggleBulletList().run()} /><T i={ListOrdered} l={t('Numbered list')} on={ed.isActive('orderedList')} run={() => c().toggleOrderedList().run()} /><T i={Quote} l={t('Quote')} on={ed.isActive('blockquote')} run={() => c().toggleBlockquote().run()} /><T i={Undo2} l={t('Undo')} run={() => c().undo().run()} /><T i={Redo2} l={t('Redo')} run={() => c().redo().run()} /></div>
      <EditorContent editor={ed} />
    </div>
  )
}

export function Documents() {
  const { openForm, remove, focus } = useApp()
  const [q, setQ] = useState(''), [type, setType] = useState(''), [files, setFiles] = useState<Row | null>(null)
  const { data } = useData<Row[]>('list', { entity: 'documents', q })
  const list = data?.filter((d) => !type || d.type === type)
  const types = ['personal', 'official', 'contract', 'certificate', 'identification', 'vehicle', 'insurance', 'other']
  return (
    <>
      <PageHead title={t('nav:documents')}><Button v="primary" onClick={() => openForm('document')}><Plus size={16} />{t('New document')}</Button></PageHead>
      <Card><div className="mb-4 flex flex-wrap gap-2 max-sm:[&>div]:w-full"><SearchBox value={q} onChange={setQ} /><div className="w-52"><Select label={t('Type')} value={type} onChange={setType} placeholder={t('All types')} options={[{ value: '', label: t('All types') }, ...types.map((x) => ({ value: x, label: t('doc:' + x) }))]} /></div></div>
        <DataTable name="documents" title={t('nav:documents')} rows={list} onRow={setFiles} empty={<Empty text={q || type ? t('Nothing matches these filters.') : t('Keep passports, contracts, certificates and insurance here, encrypted, with expiry reminders.')} action={q || type ? undefined : t('New document')} onAction={() => openForm('document')} />} cols={[
          { key: 'title', label: t('Title'), text: (d) => d.title, render: (d) => <span dir="auto" className={cn('font-medium', focus === d.id && 'text-goldink')}>{d.title}</span> }, { key: 'type', label: t('Type'), render: (d) => t('doc:' + d.type) }, { key: 'number', label: t('Number'), render: (d) => <span className="num">{d.number}</span> }, { key: 'issuer', label: t('Issued by') },
          { key: 'expiry_date', label: t('Expiry date'), sort: (d) => d.expiry_date, text: (d) => fmtDate(d.expiry_date), render: (d) => <Expiry d={d.expiry_date} /> }, { key: 'files', label: t('Files'), render: (d) => (d.files ? <span className="inline-flex items-center gap-1"><Paperclip size={14} />{digits(d.files)}</span> : '') }]}
          actions={(d) => <Menu trigger={<IconButton icon={MoreHorizontal} label={t('Actions')} />} items={[{ label: t('Files'), icon: Paperclip, run: () => setFiles(d) }, { label: t('Edit'), icon: Pencil, run: () => openForm('document', d) }, { label: t('Delete'), icon: Trash2, danger: true, run: () => remove('documents', d.id, d.title) }]} />} /></Card>
      {files && <Attachments type="document" id={files.id} title={files.title} onClose={() => setFiles(null)} />}
    </>
  )
}
export function Expiry({ d }: { d?: string }) {
  if (!d) return null
  const n = diffDays(today(), d)
  return <span className="inline-flex flex-wrap items-center gap-2 whitespace-nowrap">{fmtDate(d)}{n < 0 ? <StatusBadge status="overdue">{t('Expired')}</StatusBadge> : n <= 60 ? <StatusBadge status="attention">{t('{n} days left', { n })}</StatusBadge> : null}</span>
}

export function PersonalLife() {
  const { openForm, go } = useApp()
  const { data: tasks } = useData<Row[]>('list', { entity: 'tasks' })
  const { data: ev } = useData<Row[]>('calendar', { from: today(), to: addDays(today(), 6) })
  const { data: habits } = useData<Row[]>('habits')
  const { data: goals } = useData<Row[]>('goals')
  const due = (tasks ?? []).filter((x) => !x.completed_at && x.due_date && x.due_date <= today())
  const week = Array.from({ length: 7 }, (_, i) => addDays(today(), i))
  return (
    <>
      <PageHead title={t('nav:life')}><Button onClick={() => openForm('task')}><Plus size={16} />{t('New task')}</Button><Button onClick={() => openForm('event')}><Plus size={16} />{t('New appointment')}</Button></PageHead>
      <div className="grid gap-5 xl:grid-cols-2">
        <Card title={t("Today's tasks")} action={<Button v="ghost" size="sm" onClick={() => go('tasks')}>{t('See all')}</Button>}>{due.length ? due.map((r) => <TaskRow key={r.id} r={r} />) : <Empty text={t('Nothing due today.')} />}</Card>
        <Card title={t('The week ahead')} action={<Button v="ghost" size="sm" onClick={() => go('calendar')}>{t('nav:calendar')}</Button>}><ul>{week.map((d) => { const l = (ev ?? []).filter((e) => e.date === d); return <li key={d} className="flex gap-4 border-b py-2 last:border-0"><span className={cn('w-28 shrink-0 text-sm', d === today() ? 'font-semibold text-goldink' : 'text-soft')}>{weekdayName(weekday(d))}<br />{fmtDay(d)}</span><span className="min-w-0 flex-1">{l.map((e, i) => <button key={i} className="flex w-full items-center gap-2 text-start hover:underline" onClick={() => go(pageOf[e.source], e.id)}><i className={cn('size-2 shrink-0 rounded-full', dot[e.source])} /><span className="truncate" dir="auto">{e.title}</span>{e.start_time && <span className="num text-sm text-soft">{digits(e.start_time)}</span>}{e.amount_minor && <Money v={e.amount_minor} cur={e.currency} className="text-sm text-soft" />}</button>)}</span></li> })}</ul></Card>
        <Card title={t('Habits')} action={<Button v="ghost" size="sm" onClick={() => go('goals')}>{t('See all')}</Button>}>{habits?.length ? <HabitGrid habits={habits} n={7} /> : <Empty text={t('Pick something small to do each day and tick it off.')} action={t('New habit')} onAction={() => openForm('habit')} />}</Card>
        <Card title={t('Active goals')} action={<Button v="ghost" size="sm" onClick={() => go('goals')}>{t('See all')}</Button>}>{goals?.some((g) => !g.achieved_at) ? <ul className="space-y-4">{goals.filter((g) => !g.achieved_at).map((g) => <li key={g.id}><div className="mb-1 flex justify-between gap-3"><span className="truncate" dir="auto">{g.title}</span><span className="text-soft">{num(g.progress)}%</span></div><Progress label={g.title} pct={g.progress} /></li>)}</ul> : <Empty text={t('No active goals.')} action={t('New goal')} onAction={() => openForm('goal')} />}</Card>
      </div>
    </>
  )
}
