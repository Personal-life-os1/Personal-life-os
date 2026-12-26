import { Link2, RefreshCw, Smartphone, TriangleAlert, Unlink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, Card, IconButton, Modal, StatusBadge } from '../components/ui'
import { call, isTauri, type Row } from '../lib/api'
import { fmtStamp } from '../lib/dates'
import { loadFont } from '../lib/font'
import { digits } from '../lib/format'
import { errText, t } from '../lib/i18n'
import { clearProblems, look, meet, useLink } from '../lib/link'
import { isIos, usePhone } from '../lib/phone'
import { refresh, useApp } from '../lib/store'

const stamp = (s: number) => { const d = new Date(s * 1000), p = (n: number) => String(n).padStart(2, '0'); return fmtStamp(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`) }
const groups = (s: string) => (digitsOnly(s).match(/.{1,4}/g) ?? []).join(' ')
const digitsOnly = (s: string) => [...s].map((c) => { const i = Math.max('۰۱۲۳۴۵۶۷۸۹'.indexOf(c), '٠١٢٣٤٥٦٧٨٩'.indexOf(c)); return i >= 0 ? String(i) : c }).join('').replace(/\D/g, '').slice(0, 16)

export function LinkCard() {
  const narrow = usePhone(), { status: s } = useLink()
  useEffect(() => { void look().catch(() => {}) }, [])
  if (!s) return null
  return s.phone || isIos() || (!isTauri() && narrow && !s.peers.length) ? <OnPhone s={s} /> : <OnComputer s={s} />
}

function OnComputer({ s }: { s: Row }) {
  const { confirm, toast } = useApp()
  const act = async (cmd: string, a: Row = {}) => { try { await call(cmd, a); await look() } catch (x) { toast(errText(x), true) } }
  // While the code is on screen, notice at once that the phone has used it.
  useEffect(() => { if (!s.code) return; const i = setInterval(() => void look().catch(() => {}), 1200); return () => clearInterval(i) }, [s.code])
  const drop = async (p: Row) => { if (await confirm({ title: t('Disconnect “{name}”?', { name: p.name }), text: t('Both devices keep what they have, but changes no longer pass between them.'), action: t('Disconnect'), danger: true })) await act('link.unpair', { id: p.id }) }
  return (
    <Card title={t('Computer and iPhone together')} action={s.peers.length > 0 && <StatusBadge status="active">{t('Connected')}</StatusBadge>}>
      <p className="mb-4 text-[13.5px] text-soft">{t('What you write on one appears on the other. They talk directly over your home Wi-Fi, encrypted; nothing goes through the internet.')}</p>
      {s.peers.length > 0 && <ul className="mb-4 divide-y rounded-md border">{s.peers.map((p: Row) => <li key={p.id} className="flex items-center gap-3 px-4 py-2.5"><Smartphone size={18} className="shrink-0 text-soft" /><span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.name}</span><span className="text-small text-soft">{t('Last together: {time}', { time: stamp(p.last) })}</span></span><IconButton icon={Unlink} label={t('Disconnect')} onClick={() => drop(p)} /></li>)}</ul>}
      <Button v={s.peers.length ? 'outline' : 'primary'} onClick={() => act('link.code')}><Link2 size={16} />{s.peers.length ? t('Connect another iPhone') : t('Connect an iPhone')}</Button>
      {s.peers.length > 0 && <p className="mt-3 text-small text-soft">{t('Keep this application open and unlocked, so that the iPhone can reach it.')}</p>}
      {s.code && <Modal open onClose={() => act('link.cancel')} title={t('Connect an iPhone')} footer={<Button onClick={() => act('link.cancel')}>{t('Cancel')}</Button>}>
        <p>{t('On the iPhone open this application, go to Settings, and write this code under “Connect to the computer”.')}</p>
        <p dir="ltr" data-testid="link-code" className="num my-5 block w-full select-all rounded-md border border-gold bg-raised p-4 text-center text-[26px] font-semibold tracking-wide max-sm:text-xl">{digits(s.code)}</p>
        <p className="text-small text-soft">{t('It works once, for 10 minutes. Both devices must be on the same Wi-Fi. If the Mac asks about incoming connections, press Allow.')}</p>
      </Modal>}
    </Card>
  )
}

function OnPhone({ s }: { s: Row }) {
  const { confirm, toast } = useApp()
  const { busy, problems } = useLink()
  const [code, setCode] = useState(''), [pw, setPw] = useState(''), [err, setErr] = useState(''), [work, setWork] = useState(false)
  const join = async () => {
    setErr('')
    if (digitsOnly(code).length !== 16) return setErr(t('err:LINK_CODE'))
    if (!pw) return setErr(t('err:WRONG_PASSWORD'))
    if (!(await confirm({ title: t('Connect to the computer?'), text: t('Everything on the computer comes to this iPhone and takes the place of what is here now. What is here is first saved as a backup.'), action: t('Connect') }))) return
    setWork(true)
    try {
      const r = await call('link.join', { code: digitsOnly(code), password: pw, name: 'iPhone', ...(import.meta.env.DEV && localStorage.getItem('plos-link-host') ? { host: localStorage.getItem('plos-link-host') } : {}) })
      setCode(''); setPw('')
      if (r.font) await loadFont().catch(() => {})
      await look()
      refresh()
      toast(t('Connected'))
    } catch (x) { setErr(errText(x)) } finally { setWork(false) }
  }
  if (!s.phone) return (
    <Card title={t('Connect to the computer')}>
      <p className="mb-4 text-[13.5px] text-soft">{t('On the computer: Settings, Computer and iPhone together, Connect an iPhone. Write the code you see there.')}</p>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void join() }}>
        <label className="block text-sm font-medium text-soft">{t('Code from the computer')}<input dir="ltr" inputMode="numeric" autoComplete="off" className="input num mt-1 text-center tracking-wide" placeholder="0000 0000 0000 0000" value={digits(groups(code))} onChange={(e) => { setCode(e.target.value); setErr('') }} /></label>
        <label className="block text-sm font-medium text-soft">{t('Password of this iPhone')}<input type="password" className="input mt-1" value={pw} onChange={(e) => { setPw(e.target.value); setErr('') }} /></label>
        {err && <p role="alert" className="text-bad">{err}</p>}
        <Button type="submit" v="primary" disabled={work}><Link2 size={16} />{work ? t('Connecting…') : t('Connect')}</Button>
        <p className="text-small text-soft">{t('If the iPhone asks about devices on your local network, press Allow.')}</p>
      </form>
    </Card>
  )
  const p = s.peers[0] ?? {}
  const now = async () => { try { if (await meet(true)) toast(t('Both are the same now')) } catch (x) { toast(errText(x), true) } }
  const drop = async () => { if (await confirm({ title: t('Disconnect “{name}”?', { name: p.name }), text: t('Both devices keep what they have, but changes no longer pass between them.'), action: t('Disconnect'), danger: true })) { try { await call('link.unpair'); await look() } catch (x) { toast(errText(x), true) } } }
  return (
    <Card title={t('Computer and iPhone together')} action={<StatusBadge status={s.error ? 'attention' : 'active'}>{s.error ? t('Waiting for the computer') : t('Connected')}</StatusBadge>}>
      <p className="font-medium"><bdi>{p.name}</bdi></p>
      <p className="text-small text-soft">{t('Last together: {time}', { time: stamp(p.last ?? 0) })}</p>
      {s.waiting > 0 && <p className="mt-2 text-[13.5px]">{t('{n} changes here are waiting for the computer.', { n: s.waiting })}</p>}
      {s.error && <p className="mt-2 text-[13.5px] text-warn">{t('err:' + s.error)}</p>}
      {problems.length > 0 && <div className="mt-3 rounded-md border border-warn/40 bg-warn/5 px-3 py-2 text-[13.5px]"><p className="flex items-center gap-2 font-medium text-warn"><TriangleAlert size={16} className="shrink-0" />{t('These changes could not be recorded on the computer:')}</p><ul className="my-1.5 list-disc ps-5">{problems.map((x, i) => <li key={i}><bdi>{x.name || t('ent:' + (x.entity ?? 'settings'))}</bdi>: <span className="text-soft">{errText(x)}</span></li>)}</ul><p className="mb-2 text-small text-soft">{t('The data of this iPhone from before is saved under Security & Backup.')}</p><Button size="sm" onClick={clearProblems}>{t('I have seen it')}</Button></div>}
      <div className="mt-4 flex flex-wrap gap-2"><Button v="primary" disabled={busy} onClick={now}><RefreshCw size={16} className={busy ? 'animate-spin' : ''} />{busy ? t('Working…') : t('Bring together now')}</Button><Button onClick={drop}>{t('Disconnect')}</Button></div>
      <p className="mt-3 text-small text-soft">{t('This happens by itself when both are on the same Wi-Fi and the application is open and unlocked on the computer.')}</p>
    </Card>
  )
}
