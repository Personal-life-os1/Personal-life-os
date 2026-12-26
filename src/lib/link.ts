import { useSyncExternalStore } from 'react'
import { call, type Row } from './api'
import { loadFont } from './font'
import { refresh } from './store'

/** The connection between the computer and the phone. The engine does the work; this decides when. */
export type Link = { status?: Row; busy: boolean; problems: Row[] }
let link: Link = { busy: false, problems: [] }
const subs = new Set<() => void>()
const put = (p: Partial<Link>) => { link = { ...link, ...p }; subs.forEach((f) => f()) }
export const useLink = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => link)
export const clearProblems = () => put({ problems: [] })

export async function look(): Promise<Row> {
  const old = link.status, status = await call('link.status')
  if (JSON.stringify(status) !== JSON.stringify(old)) put({ status })
  // The phone has added something on this computer.
  if (old && status.changes > old.changes) refresh()
  return status
}
/** Records may get other numbers when the two meet, so never while something is being written or can be undone. */
const writing = () => !!document.querySelector('[role=dialog], [data-undo]')

/** Phone: meet the computer now. Returns false when it was not the moment. */
export async function meet(force = false): Promise<boolean> {
  if (link.busy || (!force && writing())) return false
  put({ busy: true })
  try {
    const r = await call('link.sync', { force })
    if (r.busy) return false
    if (r.problems?.length) put({ problems: r.problems })
    if (r.font) await loadFont().catch(() => {})
    if (r.changed) refresh()
    return true
  } finally {
    put({ busy: false })
    await look().catch(() => {})
  }
}
/** Runs while the application is unlocked. */
export function keepLinked(): () => void {
  let on = true, timer = 0, last = 0
  const next = (ms: number) => { clearTimeout(timer); if (on) timer = window.setTimeout(beat, ms) }
  const beat = async () => {
    try {
      const s = await look()
      if (!on) return
      if (!s.phone) return next(s.peers.length ? 3000 : 15000)
      if (document.visibilityState === 'visible' && (s.waiting > 0 || Date.now() - last > 20000)) { if (await meet()) last = Date.now() }
    } catch { last = Date.now() /* the computer is off, asleep or locked; try again later */ }
    next(link.status?.waiting && Date.now() - last > 15000 ? 3000 : 5000)
  }
  const seen = () => { if (document.visibilityState === 'visible') { last = 0; next(300) } }
  document.addEventListener('visibilitychange', seen)
  void beat()
  return () => { on = false; clearTimeout(timer); document.removeEventListener('visibilitychange', seen) }
}
