import { CloudDownload, CloudUpload, FolderOpen, HardDriveDownload, RotateCcw, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { APP_NAME, Emblem } from '../components/brand'
import { DataTable, PageHead } from '../components/data'
import { StatusBadge, Button, Card, Empty, IconButton, Modal, Select, Tabs, Toggle, type Opt } from '../components/ui'
import { call, pickOpen, type Row } from '../lib/api'
import { fmtStamp, weekdayName } from '../lib/dates'
import { cleanNumber, digits, fileSize } from '../lib/format'
import { checkUpdate, useUpdate } from '../lib/update'
import { loadFont, type FontInfo } from '../lib/font'
import { errText, t } from '../lib/i18n'
import { langDefaults, prefs, setPrefs, type Lang } from '../lib/prefs'
import { isIos, isMac } from '../lib/phone'
import { refresh, useApp, useData } from '../lib/store'
import { auditText } from './dashboard'
import { LinkCard } from './link'

const Line = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => (
  <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b py-3.5 last:border-0"><div className="min-w-0 flex-1 basis-52"><p className="font-medium">{label}</p>{hint && <p className="text-sm text-soft">{hint}</p>}</div>{children}</div>
)
function PasswordBox({ title, text, fields, action, danger, onDone, onClose }: { title: string; text?: string; fields: { k: string; l: string }[]; action: string; danger?: boolean; onDone: (v: Row) => Promise<void>; onClose: () => void }) {
  const [v, setV] = useState<Row>({}), [err, setErr] = useState('')
  const go = async () => { try { if ('again' in v && v.again !== v.password) return setErr(t('The two passwords are different.')); await onDone(v) } catch (x) { setErr(errText(x)) } }
  return <Modal open onClose={onClose} title={title} footer={<><Button onClick={onClose}>{t('Cancel')}</Button><Button v={danger ? 'danger' : 'primary'} onClick={go}>{action}</Button></>}>
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void go() }}>{text && <p>{text}</p>}{fields.map((f, i) => <label key={f.k} className="block text-sm font-medium text-soft">{f.l}<input autoFocus={!i} type="password" className="input mt-1" value={v[f.k] ?? ''} onChange={(e) => { setV({ ...v, [f.k]: e.target.value }); setErr('') }} /></label>)}{err && <p role="alert" className="text-bad">{err}</p>}<button type="submit" hidden /></form></Modal>
}
export function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  const [ok, setOk] = useState(false)
  return <Modal open must onClose={() => {}} title={t('Your recovery code')} footer={<Button v="primary" disabled={!ok} onClick={onDone}>{t('Continue')}</Button>}>
    <p>{t('Write this down and keep it somewhere safe, away from this computer. It is the only way in if you forget your password, and it opens your backups on a new computer.')}</p>
    <p dir="ltr" data-testid="recovery" className="my-5 select-all rounded-md border border-gold bg-raised p-4 text-center font-mono text-lg font-semibold tracking-wide">{code}</p>
    <p className="mb-4 text-bad">{t('It is shown only once. Without the password and this code, nobody can recover your data.')}</p>
    <label className="flex items-center gap-3 font-medium"><input type="checkbox" className="size-5 accent-(--primary)" checked={ok} onChange={(e) => setOk(e.target.checked)} />{t('I have written it down')}</label>
  </Modal>
}

export function SecurityBackup({ onReload }: { onReload: () => void }) {
  const { run, toast, confirm } = useApp()
  const [tab, setTab] = useState('backup'), [box, setBox] = useState(''), [code, setCode] = useState(''), [busy, setBusy] = useState('')
  const { data: b } = useData('backup.list')
  const { data: s } = useData('settings')
  const { data: log } = useData<Row[]>(tab === 'log' ? 'audit' : null)
  const { data: trash } = useData<Row[]>(tab === 'trash' ? 'trash.list' : null)
  const [cloud, setCloud] = useState<string[] | null>(null)
  const work = async (k: string, f: () => Promise<any>) => { setBusy(k); try { await f() } catch (x: any) { if (x?.code) toast(errText(x), true) } finally { setBusy('') } }
  const set = (k: string, v: any) => run('settings.set', { [k]: v }, t('Saved')).catch(() => {})
  const restore = async (path: string) => {
    if (!(await confirm({ title: t('Restore this backup?'), text: t('It is checked first. Everything recorded since that backup is replaced. Your current data is saved as a separate backup beforehand.'), action: t('Restore'), danger: true }))) return
    await work('restore', async () => { await call('backup.restore', { path, confirm: true }); refresh(); toast(t('Restored')); onReload() })
  }
  const pick = async () => { const p = await pickOpen({ ext: 'plosbackup' }); if (p) await restore(p) }
  const external = async () => { const folder = await pickOpen({ directory: true }); if (folder) await work('create', async () => { await call('backup.create', { folder }); refresh(); toast(t('Backup created')) }) }
  return (
    <>
      <PageHead title={t('nav:security')} />
      <div className="mb-4"><Tabs value={tab} onChange={setTab} items={[{ value: 'backup', label: t('Backup') }, { value: 'security', label: t('Security') }, { value: 'trash', label: t('Recently deleted') }, { value: 'log', label: t('Audit log') }]} /></div>
      {tab === 'backup' && s && <div className="grid gap-5 xl:grid-cols-2">
        <Card title={t('Local backup')}>
          <div className="mb-3 flex flex-wrap gap-2"><Button v="primary" disabled={!!busy} onClick={() => work('create', async () => { await call('backup.create'); refresh(); toast(t('Backup created')) })}><HardDriveDownload size={16} />{busy === 'create' ? t('Working…') : t('Back up now')}</Button>{!isIos() && <Button disabled={!!busy} onClick={external}><FolderOpen size={16} />{t('Back up to a drive or folder')}</Button>}<Button disabled={!!busy} onClick={pick}><RotateCcw size={16} />{t('Restore from a file')}</Button></div>
          <Line label={t('Automatic daily backup')}><Toggle label={t('Automatic daily backup')} checked={s.auto_backup !== '0'} onChange={(v) => set('auto_backup', v ? '1' : '0')} /></Line>
          <Line label={t('Daily backups to keep')}><div className="w-28"><Select label={t('Daily backups to keep')} value={s.backup_keep ?? '14'} onChange={(v) => set('backup_keep', v)} options={['7', '14', '30', '90'].map((x) => ({ value: x, label: digits(x) }))} /></div></Line>
          <Line label={t('Backup folder')} hint={isIos() ? t('In the Files app: On My iPhone, then this application.') : <bdi dir="ltr" className="break-all">{b?.folder}</bdi>}><span className="flex gap-2">{!isIos() && <Button size="sm" onClick={async () => { const f = await pickOpen({ directory: true }); if (f) set('backup_folder', f) }}>{t('Change')}</Button>}{s.backup_folder && <Button size="sm" onClick={() => set('backup_folder', '')}>{t('Use default')}</Button>}</span></Line>
        </Card>
        <CloudCard s={s} busy={busy} onSync={() => work('sync', async () => { const r = await call('cloud.sync', { force: true }); refresh(); if (r.error) throw r.error; toast(t('Cloud is up to date')) })} onList={() => work('list', async () => setCloud(await call('cloud.list')))} />
        <Card className="xl:col-span-2" title={t('Backup history')}><DataTable rows={b?.items.map((x: Row) => ({ ...x, id: x.path }))} empty={<Empty text={t('No backups yet.')} />} cols={[
          { key: 'created', label: t('Created'), render: (x) => fmtStamp(x.created) }, { key: 'kind', label: t('Type'), render: (x) => t('bk:' + x.kind) }, { key: 'size', label: t('Size'), render: (x) => fileSize(x.size) }, { key: 'app_version', label: t('Version'), render: (x) => digits(x.app_version) },
          { key: 'cloud_status', label: t('Cloud'), render: (x) => (x.cloud_status && x.cloud_status !== 'none' ? <StatusBadge status={x.cloud_status === 'uploaded' ? 'paid' : x.cloud_status === 'pending' ? 'pending' : 'error'}>{t('cl:' + x.cloud_status)}</StatusBadge> : '') }]}
          actions={(x) => <><IconButton icon={ShieldCheck} disabled={!!busy} label={t('Check this backup')} onClick={() => work('verify', async () => { const r = await call('backup.verify', { path: x.path }); toast(t('Backup is complete: {a} transactions, {b} files', { a: r.transactions, b: r.files })) })} /><IconButton icon={RotateCcw} disabled={!!busy} label={t('Restore')} onClick={() => restore(x.path)} /></>} /></Card>
      </div>}
      {tab === 'security' && s && <Card>
        <Line label={t('Password')} hint={t('Protects the encrypted database. At least 6 characters; longer is safer.')}><Button onClick={() => setBox('pw')}>{t('Change password')}</Button></Line>
        <Line label={t('Recovery code')} hint={t('A new code replaces the old one for this computer. Older backups still open with the code they were made with.')}><Button onClick={() => setBox('rc')}>{t('Create a new code')}</Button></Line>
        <Line label={t('Lock automatically')} hint={t('When you have not used the application for this long.')}><div className="w-44"><Select label={t('Lock automatically')} value={s.auto_lock ?? '10'} onChange={(v) => set('auto_lock', v)} options={[...['1', '5', '10', '30', '60'].map((x) => ({ value: x, label: t('{n} minutes', { n: +x }) })), { value: '0', label: t('Never') }]} /></div></Line>
        <Line label={t('Check the records')} hint={t('Confirms that every transaction balances and the database is undamaged.')}><Button onClick={() => work('v', async () => { const r = await call('verify'); toast(r.ok ? t('All {n} transactions balance', { n: r.transactions }) : t('Books do not balance'), !r.ok) })}>{t('Check now')}</Button></Line>
        <Line label={t('Erase everything')} hint={t('Destroys the encryption keys and all data on this computer.')}><Button v="danger" onClick={() => setBox('erase')}>{t('Erase everything')}</Button></Line>
      </Card>}
      {tab === 'trash' && <Card title={t('Recently deleted')} action={!!trash?.length && <Button size="sm" v="danger" onClick={async () => { if (await confirm({ title: t('Delete permanently?'), text: t('Deleted tasks, events, goals, habits, notes and documents with their files are erased for good. Financial records stay here so your history remains complete.'), action: t('Delete permanently'), danger: true })) run('trash.purge', {}, t('Deleted')).catch(() => {}) }}><Trash2 size={14} />{t('Delete permanently')}</Button>}>
        <DataTable rows={trash?.map((x) => ({ ...x, rid: x.id, id: x.entity + x.id }))} empty={<Empty text={t('Nothing here.')} />} cols={[{ key: 'name', label: t('Name'), render: (x) => <span dir="auto">{t(x.name) || '—'}</span> }, { key: 'entity', label: t('Type'), render: (x) => t('ent:' + x.entity) }, { key: 'deleted_at', label: t('Deleted'), render: (x) => fmtStamp(x.deleted_at) }]} actions={(x) => <Button size="sm" onClick={() => run('restore', { entity: x.entity, id: x.rid }, t('Restored')).catch(() => {})}>{t('Restore')}</Button>} /></Card>}
      {tab === 'log' && <Card title={t('Audit log')}><p className="mb-3 text-soft">{t('A permanent record of changes. It cannot be edited.')}</p><DataTable name="audit" title={t('Audit log')} rows={log} empty={<Empty text={t('Nothing here.')} />} cols={[{ key: 'at', label: t('Time'), render: (x) => fmtStamp(x.at) }, { key: 'action', label: t('Action'), render: auditText }, { key: 'entity_id', label: '#', render: (x) => (x.entity_id ? digits(x.entity_id) : '') }, { key: 'detail', label: t('Detail'), render: (x) => <span dir="auto" className="text-soft">{t(x.detail)}</span> }]} /></Card>}
      {box === 'pw' && <PasswordBox title={t('Change password')} action={t('Change password')} onClose={() => setBox('')} fields={[{ k: 'current', l: t('Current password') }, { k: 'password', l: t('New password') }, { k: 'again', l: t('New password again') }]} onDone={async (v) => { await call('password.change', v); setBox(''); toast(t('Password changed')) }} />}
      {box === 'rc' && <PasswordBox title={t('Create a new code')} action={t('Continue')} onClose={() => setBox('')} fields={[{ k: 'password', l: t('Password') }]} onDone={async (v) => { const r = await call('recovery.new', v); setBox(''); setCode(r.recovery_code) }} />}
      {box === 'erase' && <PasswordBox danger title={t('Erase everything')} text={t('This cannot be undone. Backup files in the application folder are erased too; copies you saved elsewhere are not.')} action={t('Erase everything')} onClose={() => setBox('')} fields={[{ k: 'password', l: t('Password') }]} onDone={async (v) => { await call('erase', { ...v, backups: true }); onReload() }} />}
      {code && <RecoveryCode code={code} onDone={() => setCode('')} />}
      {cloud && <Modal open onClose={() => setCloud(null)} title={t('Backups in the cloud')}><DataTable rows={cloud.map((n) => ({ id: n, name: n }))} empty={<Empty text={t('No backups yet.')} />} cols={[{ key: 'name', label: t('Name'), render: (x) => <span className="num text-sm">{x.name}</span> }]} actions={(x) => <Button size="sm" disabled={!!busy} onClick={() => work('dl', async () => { const r = await call('cloud.download', { name: x.name }); setCloud(null); refresh(); await restore(r.path) })}><CloudDownload size={14} />{t('Restore')}</Button>} /></Modal>}
    </>
  )
}
function CloudCard({ s, busy, onSync, onList }: { s: Row; busy: string; onSync: () => void; onList: () => void }) {
  const { run } = useApp()
  const [f, setF] = useState<Row>({ cloud_url: s.cloud_url ?? '', cloud_user: s.cloud_user ?? '', cloud_pass: '' })
  const on = s.cloud_enabled === '1'
  const save = (en: string) => run('settings.set', { cloud_url: f.cloud_url.trim(), cloud_user: f.cloud_user.trim(), ...(f.cloud_pass ? { cloud_pass: f.cloud_pass } : {}), cloud_enabled: en }, t('Saved')).catch(() => {})
  return <Card title={t('Cloud backup')} action={<StatusBadge status={on ? 'active' : 'inactive'}>{on ? t('On') : t('Off')}</StatusBadge>}>
    <p className="mb-4 text-soft">{t('Optional. Sends the encrypted backup files to a WebDAV service you choose, such as Nextcloud. Nothing is sent while this is off.')}</p>
    <div className="grid gap-3 sm:grid-cols-2">{[['cloud_url', t('WebDAV folder address'), 'https://'], ['cloud_user', t('User name'), ''], ['cloud_pass', t('App password'), s.cloud_pass === 'set' ? '••••••••' : '']].map(([k, l, p]) => <label key={k} className={`block text-sm font-medium text-soft ${k === 'cloud_url' ? 'sm:col-span-2' : ''}`}>{l}<input dir="ltr" type={k === 'cloud_pass' ? 'password' : 'text'} placeholder={p} className="input mt-1" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}</div>
    <div className="mt-4 flex flex-wrap gap-2"><Button v={on ? 'outline' : 'primary'} disabled={!f.cloud_url.trim()} onClick={() => save('1')}>{on ? t('Save') : t('Turn on')}</Button>{on && <><Button disabled={!!busy} onClick={onSync}><CloudUpload size={16} />{busy === 'sync' ? t('Working…') : t('Send now')}</Button><Button disabled={!!busy} onClick={onList}><CloudDownload size={16} />{t('Backups in the cloud')}</Button><Button onClick={() => save('0')}>{t('Turn off')}</Button></>}</div>
  </Card>
}

/** The iPhone version can only be built on a Mac, with Apple's own tools. */
function IphoneCard() {
  const { toast } = useApp()
  const [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); try { await (await import('@tauri-apps/api/core')).invoke('iphone_install') } catch (x) { toast(errText(x), true) } finally { setBusy(false) } }
  return <Card title={t('On your iPhone')}>
    <ol className="mb-4 list-decimal space-y-1.5 ps-5 text-[13.5px]">{[t('Install Xcode from the App Store and open it once.'), t('In Xcode, open Settings, then Accounts, and sign in with your Apple account.'), t('Connect the iPhone to this Mac with a cable and unlock it.'), t('Press the button below. A window opens and shows each step.')].map((x) => <li key={x}>{x}</li>)}</ol>
    <Button v="primary" disabled={busy} onClick={go}><Smartphone size={16} />{busy ? t('Working…') : t('Install on iPhone')}</Button>
    <p className="mt-3 text-small text-soft">{t('With a free Apple account the application works for 7 days; press this button again to renew it. Your records on the iPhone stay.')}</p>
  </Card>
}
function UpdateLine({ on }: { on: boolean }) {
  const { run, toast } = useApp()
  const u = useUpdate()
  const now = async () => { try { const r = await checkUpdate(); if (!r.version) toast(t('You have the latest version')) } catch (x) { toast(errText(x), true) } }
  return <div className="mb-3 border-b"><Line label={t('Look for new versions')} hint={u.off ? t('err:UPDATE_OFF') : t('Asks GitHub for the latest version number. None of your data is sent.')}><span className="flex items-center gap-3"><Button size="sm" onClick={now}>{t('Check now')}</Button><Toggle label={t('Look for new versions')} checked={on} onChange={(v) => run('settings.set', { auto_update: v ? '1' : '0' }).catch(() => {})} /></span></Line></div>
}
function FontLine() {
  const { toast } = useApp()
  const [f, setF] = useState<FontInfo | null>(null)
  const show = () => loadFont().then(setF)
  useEffect(() => { void show().catch(() => {}) }, [])
  const act = async (cmd: string, a: Row = {}) => { try { await call(cmd, a); await show(); toast(t('Saved')) } catch (x) { toast(errText(x), true) } }
  return <Line label={t('Pashto and Arabic font')} hint={!f ? '' : f.source ? <>{f.source === 'system' ? t('Found on this computer:') : f.source === 'linked' ? t('Brought from your computer:') : t('Chosen by you:')} <bdi dir="ltr">{f.names.join(', ')}</bdi></> : t('Bahij Mitra was not found on this computer. Install it, or choose its file here.')}>
    <span className="flex gap-2"><Button size="sm" onClick={async () => { const path = await pickOpen({ ext: ['ttf', 'otf'] }); if (path) await act('font.set', { path }) }}>{t('Choose a font file')}</Button>{f?.source === 'chosen' && <Button size="sm" onClick={() => act('font.reset')}>{t('Remove')}</Button>}</span></Line>
}

export const langs: Opt[] = [{ value: 'ps', label: 'پښتو' }, { value: 'ar', label: 'العربية' }, { value: 'en', label: 'English' }]
export function Settings({ version }: { version: string }) {
  const { run, ref } = useApp()
  const { data: s } = useData('settings')
  const [name, setName] = useState<string | null>(null)
  const disp = (p: Row) => { setPrefs(p); void run('settings.set', p).catch(() => {}) }
  if (!s) return null
  const Pick = ({ k, l, o, h }: { k: keyof typeof prefs; l: string; o: Opt[]; h?: string }) => <Line label={l} hint={h}><div className="w-56"><Select label={l} value={String(prefs[k])} onChange={(v) => disp(k === 'language' ? { language: v, ...langDefaults[v as Lang] } : { [k]: v })} options={o} /></div></Line>
  return (
    <>
      <PageHead title={t('nav:settings')} />
      <div className="grid gap-5 xl:grid-cols-2">
        <Card title={t('Language and display')}>
          <Pick k="language" l={t('Language')} o={langs} /><FontLine /><Pick k="theme" l={t('Theme')} o={['light', 'dark', 'system'].map((v) => ({ value: v, label: t('theme:' + v) }))} />
          <Pick k="calendar" l={t('Calendar')} h={t('Also sets where months and budgets begin and end.')} o={['shamsi', 'hijri', 'gregorian'].map((v) => ({ value: v, label: t('cal:' + v) }))} />
          <Pick k="numerals" l={t('Numerals')} o={[{ value: 'local', label: prefs.language === 'en' ? t('Follow the language') : digitsSample() }, { value: 'latin', label: '123' }]} /><Pick k="week_start" l={t('Week starts on')} o={[6, 0, 1].map((v) => ({ value: String(v), label: weekdayName(v) }))} />
        </Card>
        <Card title={t('Profile and preferences')}>
          <Line label={t('Your name')}><form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run('settings.set', { name: name ?? s.name }, t('Saved')).catch(() => {}) }}><input dir="auto" aria-label={t('Your name')} className="input w-44" value={name ?? s.name} onChange={(e) => setName(e.target.value)} /><Button type="submit">{t('Save')}</Button></form></Line>
          <Line label={t('Reminders')} hint={t('Tasks, appointments, payments, expiring documents and exceeded budgets.')}><Toggle label={t('Reminders')} checked={s.reminders !== '0'} onChange={(v) => run('settings.set', { reminders: v ? '1' : '0' }).catch(() => {})} /></Line>
          <Line label={t('Online exchange rates')} hint={t('When on, the Update button asks exchangerate-api.com for today’s rates. Only your ledger currency code is sent.')}><Toggle label={t('Online exchange rates')} checked={s.online_rates === '1'} onChange={(v) => run('settings.set', { online_rates: v ? '1' : '0' }).catch(() => {})} /></Line>
          <Line label={t('Ledger currency')} hint={t('Fixed when the application was set up.')}><b>{ref.book}</b></Line>
        </Card>
        <LinkCard />
        {isMac() && <IphoneCard />}
        <Card title={t('About')}>{!isIos() && <UpdateLine on={s.auto_update !== '0'} />}<div className="mt-4 flex items-center gap-4"><Emblem size={52} /><div><p lang="ar" className="font-arabic text-2xl font-bold">{APP_NAME}</p><p className="text-soft">{t('Self-accounting, for a good life')}</p></div></div><p className="mt-2 text-sm text-soft">{t('Version')} {cleanNumber(version)}</p></Card>
      </div>
    </>
  )
}
const digitsSample = () => (prefs.language === 'ps' ? '۱۲۳' : '١٢٣')
