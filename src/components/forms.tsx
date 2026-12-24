import { useMemo, useState } from 'react'
import { z } from 'zod'
import { call, type Row } from '../lib/api'
import { today } from '../lib/dates'
import { cleanNumber, plain, rateText } from '../lib/format'
import { errText, t } from '../lib/i18n'
import { refresh, useApp, type Ref } from '../lib/store'
import { Button, DateInput, Modal, Select, Toggle, cn, type Opt } from './ui'

export type Field = {
  name: string
  label: string
  type?: 'text' | 'textarea' | 'money' | 'number' | 'date' | 'time' | 'select' | 'switch' | 'suggest'
  options?: Opt[] | ((v: Row) => Opt[])
  required?: boolean
  show?: (v: Row) => boolean
  full?: boolean
  hint?: string | ((v: Row) => string)
  suffix?: (v: Row) => string
}
type FormDef = { title: string; fields: Field[]; initial: Row; submit: (v: Row) => Promise<unknown>; done?: string; empty?: string }

const amount = z.string().transform(cleanNumber).refine((s) => s === '' || /^-?\d*\.?\d*$/.test(s) && /\d/.test(s), 'err:INVALID_AMOUNT')
/** Zod schema for the fields currently on screen. */
export function schemaFor(fields: Field[]) {
  const shape: Record<string, z.ZodType> = {}
  for (const f of fields) {
    let s: z.ZodType = f.type === 'switch' ? z.boolean() : f.type === 'money' ? amount
      : f.type === 'number' ? z.string().transform(cleanNumber).refine((x) => x === '' || /^\d+$/.test(x), 'err:INVALID_NUMBER')
      : f.type === 'date' ? z.string().refine((x) => x === '' || /^\d{4}-\d\d-\d\d$/.test(x), 'err:INVALID_DATE') : z.string().trim()
    if (f.required && f.type !== 'switch') s = s.refine((x) => String(x) !== '', 'This field is required')
    shape[f.name] = s
  }
  return z.object(shape)
}

const opts = (l: string[], p: string): Opt[] => l.map((v) => ({ value: v, label: t(p + v) }))
export const freqs = () => opts(['daily', 'weekly', 'monthly', 'yearly'], 'freq:')
export const catName = (c?: Row) => (c ? (c.system_key ? t(c.name) : c.name) : '')

function build(name: string, i: Row, r: Ref): FormDef {
  const acct = r.accounts.filter((a) => !a.archived || a.id === i.account_id).map((a) => ({ value: String(a.id), label: `${a.name} (${a.currency})` }))
  const curOf = (id: any) => r.accounts.find((a) => String(a.id) === String(id))?.currency ?? ''
  const curs = r.currencies.filter((c) => c.active).map((c) => ({ value: c.code, label: `${c.code} | ${t(c.name)}` }))
  const cats = (k: string) => r.categories.filter((c) => c.kind === k).map((c) => ({ value: String(c.id), label: catName(c) }))
  const rateKnown = (c: string) => r.currencies.find((x) => x.code === c)?.rate_e12
  const save = (entity: string, extra: Row = {}) => (v: Row) => call('save', { entity, ...(i.id ? { id: i.id } : {}), ...v, ...extra })
  const first = r.accounts.find((a) => !a.archived)
  const edit = !!i.id
  const T = (a: string, b: string) => (edit ? b : a)
  /** Shown whenever a posting needs a rate for a non-book currency. */
  const rate = (cur: (v: Row) => string, when: (v: Row) => boolean = () => true): Field => ({
    name: 'rate', label: t('Exchange rate'), type: 'money', show: (v) => !!cur(v) && cur(v) !== r.book && when(v),
    suffix: () => r.book,
    hint: (v) => (rateKnown(cur(v)) ? t('1 {a} = {r} {b}. Leave empty to use this rate.', { a: cur(v), r: rateText(rateKnown(cur(v))), b: r.book }) : t('No rate saved yet. How many {b} is 1 {a}?', { a: cur(v), b: r.book })),
  })
  /** The amount that really moved in the account when currencies differ. */
  const actual = (cur: (v: Row) => string, nm = 'account_amount', acc = 'account_id', label = t('Amount in the account')): Field => ({
    name: nm, label, type: 'money', show: (v) => !!v[acc] && !!cur(v) && curOf(v[acc]) !== cur(v), suffix: (v) => curOf(v[acc]), hint: t('Leave empty to convert at the saved rate.'),
  })
  const desc: Field = { name: 'description', label: t('Description'), full: true }
  const notes: Field = { name: 'notes', label: t('Notes'), type: 'textarea', full: true }
  const date: Field = { name: 'date', label: t('Date'), type: 'date', required: true }
  const account: Field = { name: 'account_id', label: t('Account'), type: 'select', options: acct, required: true }
  const needAcct = r.accounts.length ? undefined : t('Add an account or wallet first. Money has to come from or go to somewhere.')
  const acc0 = first ? String(first.id) : ''

  switch (name) {
    case 'income':
    case 'expense': {
      const cur = (v: Row) => v.currency || curOf(v.account_id)
      return {
        title: name === 'income' ? T(t('New income'), t('Edit income')) : T(t('New expense'), t('Edit expense')), empty: needAcct,
        initial: { date: today(), account_id: acc0, currency: '', amount: '', category_id: '', description: '', payee: '', notes: '', account_amount: '', rate: '' },
        fields: [
          { name: 'amount', label: t('Amount'), type: 'money', required: true, suffix: cur }, date,
          { name: 'category_id', label: t('Category'), type: 'select', options: cats(name), required: true }, account,
          { name: 'currency', label: t('Currency'), type: 'select', options: [{ value: '', label: t('Same as the account') }, ...curs] },
          actual(cur), rate((v) => curOf(v.account_id), (v) => cur(v) === curOf(v.account_id) || cur(v) !== r.book),
          { name: 'payee', label: name === 'income' ? t('Received from') : t('Paid to') }, desc, notes,
        ],
        submit: save('transactions', { kind: name }), done: t('Saved'),
      }
    }
    case 'transfer':
      return {
        title: T(t('New transfer'), t('Edit transfer')), empty: r.accounts.length < 2 ? t('A transfer needs two accounts. Add another account or wallet first.') : undefined,
        initial: { date: today(), account_id: acc0, to_account_id: '', amount: '', to_amount: '', fee: '', description: '', notes: '' },
        fields: [
          { ...account, label: t('From account') }, { ...account, name: 'to_account_id', label: t('To account'), options: (v) => acct.filter((a) => a.value !== v.account_id) },
          { name: 'amount', label: t('Amount'), type: 'money', required: true, suffix: (v) => curOf(v.account_id) }, date,
          actual((v) => curOf(v.account_id), 'to_amount', 'to_account_id', t('Amount received')),
          { name: 'fee', label: t('Transfer fee'), type: 'money', suffix: (v) => curOf(v.account_id), hint: t('Recorded as an expense under Bank fees.') }, desc,
        ],
        submit: save('transactions', { kind: 'transfer' }), done: t('Saved'),
      }
    case 'account':
      return {
        title: T(t('New account or wallet'), t('Edit account')),
        initial: { name: '', type: 'bank', currency: r.reporting, opening: '', date: today(), institution: '', number: '', notes: '', rate: '', archived: false },
        fields: [
          { name: 'name', label: t('Name'), required: true }, { name: 'type', label: t('Type'), type: 'select', options: opts(['bank', 'cash', 'wallet', 'savings', 'card', 'other'], 'acc:'), required: true },
          ...(edit ? [] : [{ name: 'currency', label: t('Currency'), type: 'select', options: curs, required: true, hint: t('Cannot be changed later.') },
            { name: 'opening', label: t('Current balance'), type: 'money', suffix: (v: Row) => v.currency }, { ...date, label: t('Balance date') }, rate((v) => v.currency, (v) => !!v.opening)] as Field[]),
          { name: 'institution', label: t('Bank or provider') }, { name: 'number', label: t('Account number') }, notes,
          ...(edit ? [{ name: 'archived', label: t('Archived'), type: 'switch', hint: t('Hidden from lists; history is kept.') } as Field] : []),
        ],
        submit: save('accounts'), done: t('Saved'),
      }
    case 'balance':
      return { title: `${t('Current balance')}: ${i.name}`, initial: { balance: '', rate: '' }, fields: [{ name: 'balance', label: t('How much is in it now?'), type: 'money', required: true, full: true, suffix: () => i.currency, hint: t('Write the real amount today. Your recorded expenses stay, and the difference is not counted as income.') }, rate(() => i.currency)], submit: (v) => call('accounts.balance', { account_id: i.account_id, ...v }), done: t('Saved') }
    case 'category':
      return { title: T(t('New category'), t('Edit category')), initial: { kind: 'expense', name: '' }, fields: [...(edit ? [] : [{ name: 'kind', label: t('Type'), type: 'select', options: opts(['income', 'expense'], 'kind:'), required: true } as Field]), { name: 'name', label: t('Name'), required: true }], submit: save('categories'), done: t('Saved') }
    case 'debt':
      return {
        title: T(t('New debt or loan'), t('Edit debt')),
        initial: { direction: 'owe', counterparty: '', currency: r.reporting, principal: '', date: today(), due_date: '', account_id: '', account_amount: '', installments: '', first_due: '', installment_freq: 'monthly', notes: '', rate: '' },
        fields: edit ? [{ name: 'counterparty', label: t('Person or lender'), required: true }, { name: 'due_date', label: t('Due date'), type: 'date' }, notes] : [
          { name: 'direction', label: t('Type'), type: 'select', options: opts(['owe', 'lent'], 'dir:'), required: true }, { name: 'counterparty', label: t('Person or lender'), required: true },
          { name: 'principal', label: t('Amount'), type: 'money', required: true, suffix: (v) => v.currency }, { name: 'currency', label: t('Currency'), type: 'select', options: curs, required: true },
          date, { name: 'due_date', label: t('Due date'), type: 'date' },
          { name: 'account_id', label: t('Account'), type: 'select', options: [{ value: '', label: t('None, it already existed') }, ...acct], hint: t('Choose the account if the money moved now.'), full: true },
          actual((v) => v.currency), rate((v) => v.currency, (v) => !v.account_id || curOf(v.account_id) === v.currency),
          { name: 'installments', label: t('Number of installments'), type: 'number', hint: t('Leave empty if paid at once.') },
          { name: 'first_due', label: t('First installment'), type: 'date', show: (v) => +cleanNumber(v.installments || '0') > 0 },
          { name: 'installment_freq', label: t('Repeats'), type: 'select', options: freqs(), show: (v) => +cleanNumber(v.installments || '0') > 0 }, notes,
        ],
        submit: save('debts'), done: t('Saved'),
      }
    case 'payment': {
      const list = (i.debts as Row[] ?? []).filter((d) => d.outstanding_minor > 0)
      const d = (v: Row) => list.find((x) => String(x.id) === String(v.debt_id))
      const cur = (v: Row) => d(v)?.currency ?? ''
      return {
        title: t('Record a repayment'), empty: list.length ? needAcct : t('There are no open debts to repay.'),
        initial: { debt_id: list.length === 1 ? String(list[0].id) : '', principal: '', interest: '', date: today(), account_id: acc0, account_amount: '', notes: '' },
        fields: [
          { name: 'debt_id', label: t('Debt'), type: 'select', required: true, full: true, options: list.map((x) => ({ value: String(x.id), label: `${x.counterparty} | ${t('dir:' + x.direction)} | ${plain(x.outstanding_minor, x.currency)} ${x.currency}` })) },
          { name: 'principal', label: t('Principal'), type: 'money', required: true, suffix: cur, hint: t('Reduces the debt. Not counted as an expense.') },
          { name: 'interest', label: t('Interest'), type: 'money', suffix: cur, hint: t('Only the interest counts as income or expense.') },
          account, date, actual(cur), notes,
        ],
        submit: (v) => call('debts.pay', v), done: t('Repayment recorded'),
      }
    }
    case 'savings':
      return { title: T(t('New savings goal'), t('Edit savings goal')), initial: { name: '', currency: r.reporting, target: '', target_date: '', notes: '' }, fields: [
        { name: 'name', label: t('Name'), required: true }, { name: 'target', label: t('Target amount'), type: 'money', required: true, suffix: (v) => v.currency },
        ...(edit ? [] : [{ name: 'currency', label: t('Currency'), type: 'select', options: curs, required: true } as Field]), { name: 'target_date', label: t('Target date'), type: 'date' }, notes], submit: save('savings_goals', edit ? { currency: i.currency } : {}), done: t('Saved') }
    case 'savings_move': {
      const cur = () => i.currency
      return { title: `${i.direction === 'withdraw' ? t('Withdraw from savings') : t('Add to savings')}: ${i.name}`, empty: needAcct, initial: { amount: '', date: today(), account_id: acc0, account_amount: '', notes: '' }, fields: [
        { name: 'amount', label: t('Amount'), type: 'money', required: true, suffix: cur }, date, { ...account, label: i.direction === 'withdraw' ? t('To account') : t('From account') }, actual(cur), notes],
        submit: (v) => call('savings.move', { goal_id: i.goal_id, direction: i.direction, ...v }), done: t('Saved') }
    }
    case 'budget':
      return { title: T(t('New budget'), t('Edit budget')), initial: { category_id: '', period: 'monthly', amount: '', currency: r.reporting, notes: '' }, fields: [
        { name: 'category_id', label: t('Category'), type: 'select', options: cats('expense'), required: true }, { name: 'period', label: t('Period'), type: 'select', options: opts(['monthly', 'annual'], 'period:'), required: true },
        { name: 'amount', label: t('Limit'), type: 'money', required: true, suffix: (v) => v.currency }, { name: 'currency', label: t('Currency'), type: 'select', options: curs, required: true }], submit: save('budgets'), done: t('Saved') }
    case 'recurring':
      return { title: T(t('New commitment'), t('Edit commitment')), empty: needAcct,
        initial: { kind: 'expense', name: '', amount: '', account_id: acc0, category_id: '', freq: 'monthly', interval: '1', start_date: today(), end_date: '', auto_post: false, notes: '' },
        fields: [
          { name: 'name', label: t('Name'), required: true }, { name: 'kind', label: t('Type'), type: 'select', options: opts(['expense', 'income'], 'kind:'), required: true },
          { name: 'amount', label: t('Amount'), type: 'money', required: true, suffix: (v) => curOf(v.account_id) }, account,
          { name: 'category_id', label: t('Category'), type: 'select', options: (v) => cats(v.kind), required: true }, { name: 'freq', label: t('Repeats'), type: 'select', options: freqs(), required: true },
          { name: 'interval', label: t('Every how many periods'), type: 'number', required: true }, { name: 'start_date', label: t('First date'), type: 'date', required: true }, { name: 'end_date', label: t('Last date'), type: 'date' },
          { name: 'auto_post', label: t('Record automatically'), type: 'switch', hint: t('When off, you confirm each payment yourself.') }, notes],
        submit: (v) => save('recurring_items', { currency: curOf(v.account_id) })(v), done: t('Saved') }
    case 'asset':
      return { title: T(t('New asset'), t('Edit asset')), initial: { name: '', type: 'property', currency: r.reporting, value: '', date: today(), account_id: '', account_amount: '', location: '', serial: '', notes: '', rate: '' }, fields: [
        { name: 'name', label: t('Name'), required: true }, { name: 'type', label: t('Type'), type: 'select', options: opts(['property', 'vehicle', 'electronics', 'jewelry', 'investment', 'furniture', 'other'], 'asset:'), required: true },
        ...(edit ? [] : [{ name: 'value', label: t('Value'), type: 'money', required: true, suffix: (v: Row) => v.currency }, { name: 'currency', label: t('Currency'), type: 'select', options: curs, required: true }, date,
          { name: 'account_id', label: t('Paid from'), type: 'select', options: [{ value: '', label: t('None, I already owned it') }, ...acct] }, actual((v) => v.currency), rate((v) => v.currency, (v) => !v.account_id || curOf(v.account_id) === v.currency)] as Field[]),
        { name: 'location', label: t('Location') }, { name: 'serial', label: t('Serial or plate number') }, notes], submit: save('assets'), done: t('Saved') }
    case 'revalue':
      return { title: `${t('Update value')}: ${i.name}`, initial: { value: '', date: today() }, fields: [{ name: 'value', label: t('Current value'), type: 'money', required: true, suffix: () => i.currency, hint: t('The change adjusts net worth only, never income or expenses.') }, date], submit: (v) => call('assets.revalue', { asset_id: i.asset_id, ...v }), done: t('Saved') }
    case 'sell':
      return { title: `${t('Sell')}: ${i.name}`, empty: needAcct, initial: { value: '', date: today(), account_id: acc0, account_amount: '' }, fields: [{ name: 'value', label: t('Sale price'), type: 'money', required: true, suffix: () => i.currency }, date, { ...account, label: t('To account') }, actual(() => i.currency)], submit: (v) => call('assets.sell', { asset_id: i.asset_id, ...v }), done: t('Saved') }
    case 'rate':
      return { title: t('Add exchange rate'), initial: { currency: '', date: today(), rate: '', inverse: false }, fields: [
        { name: 'currency', label: t('Currency'), type: 'select', options: curs.filter((c) => c.value !== r.book), required: true }, date,
        { name: 'rate', label: t('Rate'), type: 'money', required: true, full: true, hint: (v) => (v.currency ? (v.inverse ? t('How many {b} is 1 {a}?', { a: r.book, b: v.currency }) : t('How many {b} is 1 {a}?', { a: v.currency, b: r.book })) : '') },
        { name: 'inverse', label: t('Enter it the other way round'), type: 'switch', full: true }], submit: (v) => call('rates.save', v), done: t('Saved') }
    case 'currency':
      return { title: i.code ? t('Edit currency') : t('New currency'), initial: { code: '', name: '', symbol: '', decimals: '2', active: true }, fields: [
        ...(i.code ? [] : [{ name: 'code', label: t('Code'), required: true, hint: t('For example USD') } as Field]), { name: 'name', label: t('Name'), required: true }, { name: 'symbol', label: t('Symbol') },
        { name: 'decimals', label: t('Decimal places'), type: 'number', required: true }, { name: 'active', label: t('Active'), type: 'switch' }], submit: (v) => call('currencies.save', { code: i.code, ...v }), done: t('Saved') }
    case 'task':
      return { title: T(t('New task'), t('Edit task')), initial: { title: '', due_date: today(), priority: '2', category: '', freq: '', notes: '' }, fields: [
        { name: 'title', label: t('Title'), required: true, full: true }, { name: 'due_date', label: t('Due date'), type: 'date' }, { name: 'priority', label: t('Priority'), type: 'select', options: opts(['1', '2', '3', '4'], 'prio:') },
        { name: 'category', label: t('Category'), type: 'suggest', options: (i.suggest ?? []).map((x: string) => ({ value: x, label: x })) }, { name: 'freq', label: t('Repeats'), type: 'select', options: [{ value: '', label: t('Does not repeat') }, ...freqs()] }, notes], submit: save('tasks'), done: t('Saved') }
    case 'event':
      return { title: T(t('New appointment'), t('Edit appointment')), initial: { title: '', type: 'appointment', date: today(), end_date: '', start_time: '', end_time: '', location: '', freq: '', remind_minutes: '', notes: '' }, fields: [
        { name: 'title', label: t('Title'), required: true, full: true }, { name: 'type', label: t('Type'), type: 'select', options: opts(['appointment', 'meeting', 'event', 'reminder', 'important'], 'ev:') }, date,
        { name: 'start_time', label: t('Starts'), type: 'time' }, { name: 'end_time', label: t('Ends'), type: 'time' }, { name: 'freq', label: t('Repeats'), type: 'select', options: [{ value: '', label: t('Does not repeat') }, ...freqs()] },
        { name: 'end_date', label: t('Last day'), type: 'date', show: (v) => !v.freq }, { name: 'remind_minutes', label: t('Remind me'), type: 'select', options: [{ value: '', label: t('No reminder') }, ...opts(['0', '15', '60', '1440', '10080'], 'rem:')] }, { name: 'location', label: t('Location') }, notes], submit: save('calendar_events'), done: t('Saved') }
    case 'goal':
      return { title: T(t('New goal'), t('Edit goal')), initial: { title: '', area: 'personal', horizon: 'short', target_date: '', progress: '0', notes: '' }, fields: [
        { name: 'title', label: t('Title'), required: true, full: true }, { name: 'area', label: t('Area'), type: 'select', options: opts(['personal', 'professional'], 'area:') }, { name: 'horizon', label: t('Horizon'), type: 'select', options: opts(['short', 'long'], 'hor:') },
        { name: 'target_date', label: t('Target date'), type: 'date' }, { name: 'progress', label: t('Progress %'), type: 'number', hint: t('Calculated from milestones when there are any.') }, notes], submit: save('goals'), done: t('Saved') }
    case 'habit':
      return { title: T(t('New habit'), t('Edit habit')), initial: { name: '', target_per_week: '7', notes: '' }, fields: [{ name: 'name', label: t('Name'), required: true }, { name: 'target_per_week', label: t('Days per week'), type: 'select', options: '1234567'.split('').map((x) => ({ value: x, label: t('{n} days', { n: +x }) })) }, notes], submit: save('habits'), done: t('Saved') }
    case 'note':
      return { title: t('New note'), initial: { title: '', category: '', tags: '', body_text: '' }, fields: [{ name: 'title', label: t('Title'), required: true, full: true }, { name: 'category', label: t('Category') }, { name: 'tags', label: t('Tags'), hint: t('Separate with commas') }, { name: 'body_text', label: t('Note'), type: 'textarea', full: true }],
        submit: (v) => { const e = document.createElement('p'); return call('save', { entity: 'notes', ...v, body: v.body_text.split('\n').map((l: string) => { e.textContent = l; return `<p>${e.innerHTML}</p>` }).join('') }) }, done: t('Saved') }
    case 'document':
      return { title: T(t('New document'), t('Edit document')), initial: { title: '', type: 'personal', number: '', issuer: '', issue_date: '', expiry_date: '', notes: '' }, fields: [
        { name: 'title', label: t('Title'), required: true, full: true }, { name: 'type', label: t('Type'), type: 'select', options: opts(['personal', 'official', 'contract', 'certificate', 'identification', 'vehicle', 'insurance', 'other'], 'doc:') }, { name: 'number', label: t('Document number') },
        { name: 'issuer', label: t('Issued by') }, { name: 'issue_date', label: t('Issue date'), type: 'date' }, { name: 'expiry_date', label: t('Expiry date'), type: 'date' }, notes], submit: save('documents'), done: t('Saved') }
  }
  throw new Error(name)
}

/** One dialog serves every module and Quick Add. Editing passes the record itself as `initial`. */
export function FormDialog({ name, initial, onClose, onSaved }: { name: string; initial: Row; onClose: () => void; onSaved?: (r: any) => void }) {
  const { ref, openForm, toast } = useApp()
  const def = useMemo(() => build(name, initial, ref), [name, initial, ref])
  const [v, setV] = useState<Row>(() => {
    const o: Row = {}
    for (const k in def.initial) {
      const x = initial[k]
      o[k] = x === undefined || x === null ? def.initial[k] : typeof def.initial[k] === 'boolean' ? !!x : String(x)
    }
    return o
  })
  const [errs, setErrs] = useState<Row>({})
  const [fixed, setFixed] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const shown = def.fields.filter((f) => !f.show || f.show(v))
  const submit = async () => {
    const r = schemaFor(shown).safeParse(v)
    if (!r.success) {
      const e: Row = {}
      for (const i of r.error.issues) e[String(i.path[0])] ??= t(i.message)
      setErrs(e)
      setFixed(Object.keys(e))
      document.getElementById('f-' + Object.keys(e)[0])?.focus()
      return
    }
    setBusy(true)
    try {
      // Hidden fields are sent blank so stale input can never affect a posting.
      const out: Row = {}
      for (const f of def.fields) if (!(f.name in out) || shown.includes(f)) out[f.name] = shown.includes(f) ? (r.data as Row)[f.name] : ''
      const res = await def.submit(out)
      refresh()
      toast(def.done ?? t('Saved'))
      onSaved?.(res)
      onClose()
    } catch (x: any) {
      const f = def.fields.find((y) => y.name === x.detail)
      setErrs(x.code === 'NO_RATE' && shown.some((y) => ['rate', 'account_amount', 'to_amount'].includes(y.name)) ? { [shown.find((y) => ['account_amount', 'to_amount', 'rate'].includes(y.name))!.name]: errText(x) } : f ? { [f.name]: errText(x) } : { _: errText(x) })
    } finally { setBusy(false) }
  }
  const set = (k: string, x: any) => { setV((o) => ({ ...o, [k]: x, ...(k === 'kind' && 'category_id' in o ? { category_id: '' } : {}) })); setErrs((e) => ({ ...e, [k]: undefined, _: undefined })) }
  if (def.empty) return (
    <Modal open onClose={onClose} title={def.title} footer={<><Button onClick={onClose}>{t('Close')}</Button><Button v="primary" onClick={() => openForm(name === 'payment' && ref.accounts.length ? 'debt' : 'account')}>{name === 'payment' && ref.accounts.length ? t('New debt or loan') : t('New account or wallet')}</Button></>}>
      <p>{def.empty}</p>
    </Modal>
  )
  return (
    <Modal open onClose={onClose} title={def.title} footer={<>
      {errs._ && <p role="alert" className="me-auto text-sm text-bad">{errs._}</p>}
      <Button onClick={onClose}>{t('Cancel')}</Button><Button v="primary" disabled={busy} onClick={submit}>{t('Save')}</Button></>}>
      <form className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        {shown.map((f) => {
          const id = 'f-' + f.name, bad = !!errs[f.name], hint = typeof f.hint === 'function' ? f.hint(v) : f.hint
          const o = typeof f.options === 'function' ? f.options(v) : (f.options ?? [])
          return (
            <div key={f.name} className={cn('min-w-0', (f.full || f.type === 'textarea') && 'sm:col-span-2', f.type === 'switch' && 'flex flex-wrap items-center justify-between gap-x-3 self-center')}>
              <label htmlFor={id} className="mb-1 block text-sm font-medium text-soft">{f.label}{f.required && <span className="text-bad" aria-hidden> *</span>}</label>
              {f.type === 'select' ? <Select id={id} value={v[f.name]} onChange={(x) => set(f.name, x)} options={o} invalid={bad} placeholder={o.find((x) => x.value === '')?.label} />
                : f.type === 'date' ? <DateInput id={id} value={v[f.name]} onChange={(x) => set(f.name, x)} clearable={!f.required} invalid={bad} />
                : f.type === 'switch' ? <Toggle id={id} label={f.label} checked={v[f.name]} onChange={(x) => set(f.name, x)} />
                : f.type === 'textarea' ? <textarea id={id} rows={3} dir="auto" className="input" value={v[f.name]} onChange={(e) => set(f.name, e.target.value)} />
                : (
                  <div className="relative">
                    <input id={id} aria-invalid={bad} aria-describedby={bad || hint ? id + '-n' : undefined} data-ok={!bad && fixed.includes(f.name) && !!v[f.name] && schemaFor([f]).safeParse(v).success} autoFocus={f === shown[0]} type={f.type === 'time' ? 'time' : 'text'} dir={f.type === 'money' || f.type === 'number' || f.type === 'time' ? 'ltr' : 'auto'} inputMode={f.type === 'money' ? 'decimal' : f.type === 'number' ? 'numeric' : undefined}
                      list={f.type === 'suggest' ? id + 'l' : undefined} className={cn('input', f.type === 'money' && 'num block pe-14 text-base')} value={v[f.name]} onChange={(e) => set(f.name, e.target.value)} />
                    {f.type === 'suggest' && <datalist id={id + 'l'}>{o.map((x) => <option key={x.value} value={x.value} />)}</datalist>}
                    {f.suffix && <span dir="ltr" className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-soft">{f.suffix(v)}</span>}
                  </div>
                )}
              {bad ? <p id={id + '-n'} role="alert" className="mt-1 text-sm text-bad">{errs[f.name]}</p>   : hint ? <p id={id + '-n'} className="mt-1 text-xs text-soft">{hint}</p> : null}
            </div>
          )
        })}
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}
