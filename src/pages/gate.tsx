import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { APP_NAME, Emblem } from '../components/brand'
import { Button, Select } from '../components/ui'
import { call, pickOpen, type Row } from '../lib/api'
import { digits } from '../lib/format'
import { errText, t } from '../lib/i18n'
import { langDefaults, prefs, setPrefs, type Lang } from '../lib/prefs'
import { verseFor } from '../lib/verses'
import { langs, RecoveryCode } from './system'

const CUR = ['AFN', 'SAR', 'USD', 'EUR', 'GBP', 'AED', 'PKR', 'IRR', 'INR', 'TRY', 'CNY', 'QAR', 'KWD', 'BHD', 'OMR']
const NAMES: Record<string, string> = { AFN: 'Afghan afghani', SAR: 'Saudi riyal', USD: 'US dollar', EUR: 'Euro', GBP: 'British pound', AED: 'UAE dirham', PKR: 'Pakistani rupee', IRR: 'Iranian rial', INR: 'Indian rupee', TRY: 'Turkish lira', CNY: 'Chinese yuan', QAR: 'Qatari riyal', KWD: 'Kuwaiti dinar', BHD: 'Bahraini dinar', OMR: 'Omani rial' }

/** Today's verse or hadith. The Arabic always stays whole on one line: its size follows the width of the panel. */
function Verse() {
  const v = verseFor(), box = useRef<HTMLDivElement>(null), line = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    const fit = () => {
      const b = box.current, p = line.current
      if (!b || !p || !b.clientWidth) return
      p.style.fontSize = '100px'
      p.style.fontSize = `${Math.min(40, Math.floor((b.clientWidth - 4) / p.offsetWidth * 1000) / 10)}px`
    }
    fit()
    addEventListener('resize', fit)
    document.fonts.addEventListener('loadingdone', fit)
    return () => { removeEventListener('resize', fit); document.fonts.removeEventListener('loadingdone', fit) }
  }, [])
  const [ps, ar, en] = v.source
  return (
    <figure ref={box} className="min-w-0">
      <blockquote><p ref={line} lang="ar" dir="rtl" data-verse className="w-max whitespace-nowrap font-arabic font-bold leading-[2] text-white">{v.ar}</p>
        {prefs.language !== 'ar' && <p className="mt-4 text-[1.05rem] leading-[1.9] text-[#d5dce4]">{prefs.language === 'ps' ? v.ps : v.en}</p>}</blockquote>
      <figcaption className="mt-4 text-sm font-medium text-gold">{digits(prefs.language === 'ps' ? ps : prefs.language === 'ar' ? ar : en)}</figcaption>
    </figure>
  )
}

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
    <div className="grid h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <aside className="hidden flex-col min-w-0 justify-between bg-navy p-12 text-ivory lg:flex"><div className="flex items-center gap-4"><Emblem size={64} /><div><p lang="ar" className="font-arabic text-[2.1rem] font-bold leading-[1.35] text-white">{APP_NAME}</p><p className="mt-1 text-gold">{t('Self-accounting, for a good life')}</p></div></div>
        <Verse />
        <p className="max-w-sm text-[#abb8c6]">{t('Everything is stored encrypted on this computer and works without the internet.')}</p></aside>
      <div className="flex flex-col overflow-y-auto p-8 max-sm:px-5 max-sm:pb-[max(20px,var(--bottom))] max-sm:pt-[calc(var(--top)+16px)]"><div className="flex items-center justify-between gap-4 lg:justify-end"><span className="flex min-w-0 items-center gap-3 lg:hidden"><Emblem size={44} /><span lang="ar" className="truncate font-arabic text-[1.55rem] font-bold leading-snug">{APP_NAME}</span></span><div className="w-36"><Select label={t('Language')} value={prefs.language} onChange={(l) => setPrefs({ language: l as Lang, ...langDefaults[l as Lang] })} options={langs} /></div></div>
        <form className="m-auto w-full max-w-sm space-y-4 py-8" onSubmit={(e) => { e.preventDefault(); void go() }}>
          <h1 className="text-2xl font-semibold leading-snug">{title}</h1>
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
