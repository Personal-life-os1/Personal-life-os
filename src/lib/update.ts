import { useEffect, useState } from 'react'
import { EngineError, isTauri } from './api'

export type UpdateState = { version?: string; busy?: boolean; build?: boolean; ready?: boolean; off?: boolean; checked?: boolean }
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
    const u = await shell<{ version: string; build?: boolean } | null>('update_check')
    if (!state.busy && !state.ready) set({ version: u?.version, build: u?.build, off: false, checked: true })
  } catch (x: any) { if (x.code === 'UPDATE_OFF') set({ off: true }); throw x }
  return state
}
/** A signed release restarts the application. One built on this computer waits for `restartUpdate`. */
export async function installUpdate() {
  set({ busy: true })
  try { const r = await shell<{ ready?: boolean } | null>('update_install'); set({ ready: !!r?.ready }) } finally { set({ busy: false }) }
}
export const restartUpdate = () => shell('update_restart')
