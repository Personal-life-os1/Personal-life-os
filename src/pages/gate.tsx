import { useEffect, useState } from 'react'
import { Button, Select } from '../components/ui'
import { call, pickOpen, type Row } from '../lib/api'
import { digits } from '../lib/format'
import { errText, t } from '../lib/i18n'
import { langDefaults, prefs, setPrefs, type Lang } from '../lib/prefs'
import { langs, RecoveryCode } from './system'

/** Original mark: a ledger page meeting a compass point. */
export const Emblem = ({ size = 40 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true"><rect x="1" y="1" width="38" height="38" rx="8" fill="#20394d" stroke="#c6a45c" strokeWidth="1.5" /><path d="M20 8 24 20 20 32 16 20Z" fill="#c6a45c" /><path d="M8 20h6M26 20h6" stroke="#f4f1e9" strokeWidth="2" strokeLinecap="round" /></svg>
)
const CUR = ['AFN', 'SAR', 'USD', 'EUR', 'GBP', 'AED', 'PKR', 'IRR', 'INR', 'TRY', 'CNY', 'QAR', 'KWD', 'BHD', 'OMR']
const NAMES: Record<string, string> = { AFN: 'Afghan afghani', SAR: 'Saudi riyal', USD: 'US dollar', EUR: 'Euro', GBP: 'British pound', AED: 'UAE dirham', PKR: 'Pakistani rupee', IRR: 'Iranian rial', INR: 'Indian rupee', TRY: 'Turkish lira', CNY: 'Chinese yuan', QAR: 'Qatari riyal', KWD: 'Kuwaiti dinar', BHD: 'Bahraini dinar', OMR: 'Omani rial' }

export function Gate({ status, onOpen }: { status: Row; onOpen: () => void }) {
  const [mode, setMode] = useState(status.initialized ? 'unlock' : 'setup')
  const [v, setV] = useState<Row>({ name: '', password: '', again: '', currency: '', code: '', path: '' })
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [code, setCode] = useState('')
  const [wait, setWait] = useState<number>(status.wait ?? 0)
  useEffect(() => { if (wait <= 0) return; const h = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(h) }, [wait])
  const set = (k: string, x: string) => { setV((o) => ({ ...o, [k]: x })); setErr('') }
  const go = async () => {
    if (mode !== 'unlock' && v.password !== v.again) return setErr(t('The two passwords are different.'))
    if (mode === 'setup' && !v.currency) return setErr(t('Choose the currency your ledger is kept in.'))
    setBusy(true)
    try {
      if (mode === 'setup') {
        const r = await call('setup', v)
        await call('settings.set', { language: prefs.language, theme: prefs.theme, calendar: prefs.calendar, numerals: prefs.numerals, week_start: String(prefs.week_start) })
        setCode(r.recovery_code)
      } else { await call(mode === 'unlock' ? 'unlock' : mode === 'recover' ? 'recover' : 'restore_new', v); onOpen() }
    } catch (x: any) { if (x.code === 'WAIT') setWait(+x.detail || 30); else setErr(errText(x)); if (mode === 'unlock') setV((o) => ({ ...o, password: '' })) } finally { setBusy(false) }
  }
  const pw = (k: string, l: string, focus?: boolean) => <label className="block text-sm font-medium text-soft">{l}<input id={'g-' + k} autoFocus={focus} type="password" autoComplete="off" className="input mt-1" value={v[k]} onChange={(e) => set(k, e.target.value)} /></label>
  const link = (m: string, l: string) => <button type="button" className="text-sm text-soft underline underline-offset-4 hover:text-ink" onClick={() => { setMode(m); setErr('') }}>{l}</button>
  const title = { unlock: t('Welcome back'), setup: t('Set up your private office'), recover: t('Use your recovery code'), restore: t('Restore from a backup') }[mode]
  if (status.fatal) return <div className="grid h-full place-items-center p-8 text-center"><p className="text-bad">{errText(status.fatal)}</p></div>
  return (
    <div className="grid h-full lg:grid-cols-[5fr_6fr]">
      <aside className="hidden flex-col justify-between bg-navy p-12 text-ivory lg:flex"><div className="flex items-center gap-4"><Emblem size={46} /><p dir="ltr" className="font-display text-xl font-semibold">Personal Life OS</p></div>
        <p className="font-display text-[2.7rem] font-semibold leading-[1.45] text-white">{t('Your data.')}<br />{t('Your control.')}<br /><span className="text-gold">{t('Your life.')}</span></p>
        <p className="max-w-sm text-[#aebcc2]">{t('Everything is stored encrypted on this computer and works without the internet.')}</p></aside>
      <div className="flex flex-col overflow-y-auto p-8"><div className="flex justify-end"><div className="w-36"><Select label={t('Language')} value={prefs.language} onChange={(l) => setPrefs({ language: l as Lang, ...langDefaults[l as Lang] })} options={langs} /></div></div>
        <form className="m-auto w-full max-w-sm space-y-4 py-8" onSubmit={(e) => { e.preventDefault(); void go() }}>
          <h1 className="font-display text-3xl font-semibold leading-snug">{title}</h1>
          {mode === 'setup' && <><label className="block text-sm font-medium text-soft">{t('Your name')}<input id="g-name" dir="auto" autoFocus className="input mt-1" value={v.name} onChange={(e) => set('name', e.target.value)} /></label>
            <div><label htmlFor="g-currency" className="mb-1 block text-sm font-medium text-soft">{t('Main currency')}</label><Select id="g-currency" value={v.currency} onChange={(c) => set('currency', c)} options={CUR.map((c) => ({ value: c, label: `${c} | ${t(NAMES[c])}` }))} /><p className="mt-1 text-xs text-soft">{t('The ledger is kept in this currency and it cannot be changed later. You can use any other currencies too.')}</p></div></>}
          {mode === 'restore' && <div><p className="mb-1 text-sm font-medium text-soft">{t('Backup file')}</p><Button className="w-full" onClick={async () => { const p = await pickOpen({ ext: 'plosbackup' }); if (p) set('path', p) }}><span dir="ltr" className="truncate">{v.path ? v.path.split(/[\\/]/).pop() : t('Choose a file')}</span></Button></div>}
          {(mode === 'recover' || mode === 'restore') && <label className="block text-sm font-medium text-soft">{t('Recovery code')}<input id="g-code" dir="ltr" autoComplete="off" className="input mt-1 font-mono" value={v.code} onChange={(e) => set('code', e.target.value)} /></label>}
          {pw('password', mode === 'unlock' ? t('Password') : t('New password'), mode === 'unlock')}
          {mode !== 'unlock' && pw('again', t('New password again'))}
          {mode === 'setup' && <p className="text-xs text-soft">{t('Protects the encrypted database. At least 6 characters; longer is safer.')}</p>}
          {wait > 0 ? <p role="alert" className="text-bad">{t('Too many attempts. Try again in {n} seconds.', { n: wait })}</p> : err && <p role="alert" className="text-bad">{err}</p>}
          <Button type="submit" v="primary" className="w-full" disabled={busy || wait > 0}>{busy ? t('Working…') : mode === 'unlock' ? t('Unlock') : mode === 'setup' ? t('Create') : t('Continue')}</Button>
          <p className="flex flex-wrap gap-x-6 gap-y-2">{mode === 'unlock' && link('recover', t('Forgot your password?'))}{mode === 'recover' && link('unlock', t('Back'))}{mode === 'setup' && link('restore', t('Restore from a backup'))}{mode === 'restore' && link('setup', t('Back'))}</p>
        </form><p className="text-center text-xs text-soft">{digits(status.version ?? '')}</p></div>
      {code && <RecoveryCode code={code} onDone={onOpen} />}
    </div>
  )
}
