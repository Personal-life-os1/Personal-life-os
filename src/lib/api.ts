import { isIos } from './phone'

/** Talks to the Rust engine: through Tauri in the app, through the dev bridge in browser tests. */
export type Row = Record<string, any>
export class EngineError extends Error {
  constructor(public code: string, public detail = '') { super(code) }
}
export const isTauri = () => '__TAURI_INTERNALS__' in window

export async function call<T = any>(cmd: string, args: Row = {}): Promise<T> {
  try {
    if (isTauri()) {
      const { invoke } = await import('@tauri-apps/api/core')
      return await invoke<T>('engine', { cmd, args })
    }
    const r = await fetch('/__engine', { method: 'POST', body: JSON.stringify({ cmd, args }) })
    const j = await r.json()
    if (!r.ok) throw j
    return j
  } catch (x: any) {
    throw x?.code ? new EngineError(x.code, x.detail) : new EngineError('UNEXPECTED', String(x?.message ?? x))
  }
}

/** On an iPhone files are saved in the application's own folder, which the Files app shows. */
export async function pickSave(name: string, ext: string): Promise<string | null> {
  if (isIos()) return (await import('@tauri-apps/api/core')).invoke<string>('phone_save', { name })
  const { save } = await import('@tauri-apps/plugin-dialog')
  return save({ defaultPath: name, filters: [{ name: ext, extensions: [ext] }] })
}
export async function pickOpen(opts: { directory?: boolean; ext?: string | string[] }): Promise<string | null> {
  if (isIos()) return opts.directory ? null : phonePick([opts.ext ?? []].flat())
  if (!isTauri()) return window.prompt('path')
  const { open } = await import('@tauri-apps/plugin-dialog')
  return (await open({ multiple: false, directory: opts.directory, filters: opts.ext ? [{ name: [opts.ext].flat().join(', '), extensions: [opts.ext].flat() }] : undefined })) as string | null
}
/** The iPhone lends a picked file to the page only, so a private copy is made for the engine. */
function phonePick(ext: string[]): Promise<string | null> {
  return new Promise((ok, no) => {
    const i = document.createElement('input')
    i.type = 'file'
    // iOS greys out files of types it does not know, such as backups; those are checked when opened.
    if (ext.length && !ext.includes('plosbackup')) i.accept = ext.map((x) => '.' + x).join(',')
    i.oncancel = () => ok(null)
    i.onchange = async () => {
      const f = i.files?.[0]
      if (!f) return ok(null)
      try { ok(await (await import('@tauri-apps/api/core')).invoke<string>('phone_file', { name: f.name, data: await fileToB64(f) })) } catch (x) { no(x) }
    }
    i.click()
  })
}
export function browserDownload(name: string, b64: string, mime: string) {
  const a = document.createElement('a')
  a.href = `data:${mime};base64,${b64}`
  a.download = name
  a.click()
}
export async function osNotify(title: string, body: string) {
  if (!isTauri()) return
  const n = await import('@tauri-apps/plugin-notification')
  if ((await n.isPermissionGranted()) || (await n.requestPermission()) === 'granted') n.sendNotification({ title, body })
}
export async function printPage() {
  if (isTauri()) return (await import('@tauri-apps/api/core')).invoke('print_page')
  window.print()
}
export const fileToB64 = (f: File) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).split(',')[1] ?? '')
    r.onerror = () => no(r.error)
    r.readAsDataURL(f)
  })
