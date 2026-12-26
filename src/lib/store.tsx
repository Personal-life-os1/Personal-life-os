import { CircleAlert, CircleCheck } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { call, type Row } from './api'
import { setCurrencies } from './format'
import { errText, t } from './i18n'

/** Every successful change bumps one counter and all visible data reloads from the database. */
let version = 0
const subs = new Set<() => void>()
export function refresh() { version++; subs.forEach((f) => f()) }
function useVersion() {
  const [v, set] = useState(version)
  useEffect(() => { const f = () => set(version); subs.add(f); return () => void subs.delete(f) }, [])
  return v
}
export function useData<T = any>(cmd: string | null, args: Row = {}): { data?: T; error?: any } {
  const v = useVersion()
  const key = JSON.stringify(args)
  const [st, set] = useState<{ data?: T; error?: any }>({})
  const seq = useRef(0)
  useEffect(() => {
    if (!cmd) return
    const n = ++seq.current
    call<T>(cmd, JSON.parse(key)).then((data) => n === seq.current && set({ data }), (error) => n === seq.current && set({ error }))
  }, [cmd, key, v])
  return st
}

export type Ref = { accounts: Row[]; categories: Row[]; currencies: Row[]; book: string; reporting: string }
type Toast = { id: number; text: string; bad?: boolean; undo?: () => void }
type Ctx = {
  ref: Ref
  page: string
  go: (p: string, focus?: number) => void
  focus?: number
  openForm: (name: string, initial?: Row) => void
  run: (cmd: string, args?: Row, ok?: string) => Promise<any>
  toast: (text: string, bad?: boolean, undo?: () => void) => void
  confirm: (o: { title: string; text: string; action: string; danger?: boolean }) => Promise<boolean>
  remove: (entity: string, id: number, name: string, extra?: string) => Promise<void>
}
const C = createContext<Ctx>(null as any)
export const useApp = () => useContext(C)

export const emptyRef: Ref = { accounts: [], categories: [], currencies: [], book: '', reporting: '' }
export async function loadRef(): Promise<Ref> {
  const [accounts, categories, c] = await Promise.all([call('accounts'), call('list', { entity: 'categories' }), call('currencies')])
  setCurrencies(c.items)
  return { accounts, categories, currencies: c.items, book: c.book, reporting: c.reporting }
}
export function AppProvider({ value, children }: { value: Omit<Ctx, 'run' | 'toast' | 'confirm' | 'remove'>; children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const [ask, setAsk] = useState<any>(null)
  const toast = useCallback((text: string, bad?: boolean, undo?: () => void) => {
    const id = Date.now() + Math.random()
    setToasts((x) => [...x.slice(-2), { id, text, bad, undo }])
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), bad || undo ? 8000 : 3500)
  }, [])
  const run = useCallback(async (cmd: string, args: Row = {}, ok?: string) => {
    try {
      const r = await call(cmd, args)
      refresh()
      if (ok) toast(ok)
      return r
    } catch (x) { toast(errText(x), true); throw x }
  }, [toast])
  const confirm = useCallback((o: any) => new Promise<boolean>((ok) => setAsk({ ...o, ok })), [])
  const remove = useCallback(async (entity: string, id: number, name: string, extra?: string) => {
    if (!(await confirm({ title: t('Delete “{name}”?', { name }), text: extra ?? t('It moves to Recently deleted, where you can restore it.'), action: t('Delete'), danger: true }))) return
    try {
      await run('delete', { entity, id })
      toast(t('Deleted'), false, () => void run('restore', { entity, id }, t('Restored')))
    } catch { /* already reported */ }
  }, [confirm, run, toast])
  return (
    <C.Provider value={{ ...value, run, toast, confirm, remove }}>
      {children}
      {ask && <ConfirmBox ask={ask} close={(v) => { ask.ok(v); setAsk(null) }} />}
      <div className="noprint pointer-events-none fixed inset-x-0 bottom-6 z-[70] flex flex-col items-center gap-2" role="status">
        {toasts.map((x) => (
          <div key={x.id} className={`rise pointer-events-auto flex max-w-lg items-center gap-3 rounded-md border bg-surface px-4 py-2.5 text-[13.5px] text-ink shadow-float ${x.bad ? 'border-bad/40' : ''}`}>
            {x.bad ? <CircleAlert size={18} className="shrink-0 text-bad" /> : <CircleCheck size={18} className="shrink-0 text-good" />}
            <span>{x.text}</span>
            {x.undo && <button data-undo className="font-semibold text-goldink hover:underline" onClick={() => { x.undo!(); setToasts((y) => y.filter((z) => z.id !== x.id)) }}>{t('Undo')}</button>}
          </div>
        ))}
      </div>
    </C.Provider>
  )
}
import { Button, Modal } from '../components/ui'
function ConfirmBox({ ask, close }: { ask: any; close: (v: boolean) => void }) {
  return (
    <Modal open onClose={() => close(false)} title={ask.title} footer={<><Button onClick={() => close(false)}>{t('Cancel')}</Button><Button v={ask.danger ? 'danger' : 'primary'} onClick={() => close(true)}>{ask.action}</Button></>}>
      <p>{ask.text}</p>
    </Modal>
  )
}
