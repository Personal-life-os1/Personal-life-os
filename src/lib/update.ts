import { useEffect, useState } from 'react'
import { EngineError, isTauri } from './api'

export type UpdateState = { version?: string; notes?: string; busy?: boolean; off?: boolean; checked?: boolean }
let state: UpdateState = {}
const subs = new Set<(s: UpdateState) => void>()
const set = (p: Partial<UpdateState>) => { state = { ...state, ...p }; subs.forEach((f) => f(state)) }
export function useUpdate() {
  const [s, f] = useState(state)
  useEffect(() => { subs.add(f); f(state); return () => void subs.delete(f) }, [])
  return s
}
async function shell<T>(cmd: string): Promise<T> {
  if (!isTauri()) throw new EngineError('UPDATE_OFF')
  const { invoke } = await import('@tauri-apps/api/core')
  try { return await invoke<T>(cmd) } catch (x: any) { throw new EngineError(x?.code ?? 'UPDATE_FAILED', x?.detail) }
}
export async function checkUpdate(): Promise<UpdateState> {
  try {
    const u = await shell<{ version: string; notes?: string } | null>('update_check')
    set({ version: u?.version, notes: u?.notes, off: false, checked: true })
  } catch (x: any) { if (x.code === 'UPDATE_OFF') set({ off: true }); throw x }
  return state
}
/** Restarts the application when it succeeds. */
export async function installUpdate() {
  set({ busy: true })
  try { await shell('update_install') } finally { set({ busy: false }) }
}
