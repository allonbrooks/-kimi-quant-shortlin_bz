// 条件单创建表单（小弹窗）：挂在手动模拟盘
import { useState } from 'react'
import { X, ListPlus } from 'lucide-react'
import { addCondOrder, COND_KINDS } from '../lib/condorder'
import type { CondKind } from '../lib/condorder'
import { fetchQuote } from '../lib/watchlist'

interface Props {
  user: string
  prefill?: { code: string; name: string } | null
  hasAccount: boolean
  onClose: () => void
  onCreated: () => void // 创建成功后让父组件刷新条件单列表
  showToast: (msg: string, type?: 'info' | 'success') => void
}

export default function CondOrderForm({ user, prefill, hasAccount, onClose, onCreated, showToast }: Props) {
  const [code, setCode] = useState(prefill?.code ?? '')
  const [name, setName] = useState(prefill?.name ?? '')
  const [kind, setKind] = useState<CondKind>('tp_sell')
  const [value, setValue] = useState('')
  const [shares, setShares] = useState('100')

  const needShares = COND_KINDS.find(k => k.kind === kind)?.needShares

  const submit = async () => {
    if (!hasAccount) { showToast('请先创建模拟盘账户，条件单成交将计入模拟盘'); return }
    const c = code.trim()
    if (!/^\d{6}$/.test(c)) { showToast('请输入6位股票代码'); return }
    const v = Number(value)
    if (!isFinite(v) || value.trim() === '' || v <= 0) { showToast('请输入有效的触发值（正数）'); return }
    let n = name.trim()
    if (!n) {
      const q = await fetchQuote(c)
      if (!q) { showToast('未找到该股票，请检查代码'); return }
      n = q.name
    }
    let sh = 0
    if (needShares) {
      sh = Math.floor(Number(shares))
      if (!sh || sh < 100 || sh % 100 !== 0) { showToast('股数须为100的整数倍'); return }
    }
    // 止损输入正数，存储为负百分比（相对成本）
    const storeValue = kind === 'sl_sell' ? -Math.abs(v) : v
    addCondOrder(user, { code: c, name: n, kind, value: storeValue, shares: sh })
    onCreated()
    onClose()
    showToast(`条件单已创建：${n}（交易时段内到价自动成交）`, 'success')
  }

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-sm rounded-xl border border-slate-600 bg-slate-800 p-5 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-semibold text-slate-100">
            <ListPlus size={16} className="text-sky-400" /> 新建条件单
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200"><X size={18} /></button>
        </div>
        <div className="space-y-3">
          <div className="flex gap-2">
            <input value={code} onChange={e => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
              placeholder="6位代码" disabled={!!prefill}
              className="w-24 rounded-lg border border-slate-600 bg-slate-900 px-2 py-2 text-sm outline-none focus:border-sky-500 disabled:opacity-60" />
            <input value={name} onChange={e => setName(e.target.value)} placeholder="名称（可留空自动识别）" disabled={!!prefill}
              className="flex-1 rounded-lg border border-slate-600 bg-slate-900 px-2 py-2 text-sm outline-none focus:border-sky-500 disabled:opacity-60" />
          </div>
          <select value={kind} onChange={e => setKind(e.target.value as CondKind)}
            className="w-full rounded-lg border border-slate-600 bg-slate-900 px-2 py-2 text-sm outline-none">
            {COND_KINDS.map(k => <option key={k.kind} value={k.kind}>{k.label}</option>)}
          </select>
          <div className="flex gap-2">
            <input value={value} onChange={e => setValue(e.target.value.replace(/[^0-9.]/g, ''))}
              placeholder={kind === 'tp_sell' || kind === 'sl_sell' ? '百分比（如 5，止损填正数即可）' : '目标价（元）'}
              className="flex-1 rounded-lg border border-slate-600 bg-slate-900 px-2 py-2 text-sm outline-none focus:border-sky-500" />
            {needShares && (
              <input value={shares} onChange={e => setShares(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="股数"
                className="w-24 rounded-lg border border-slate-600 bg-slate-900 px-2 py-2 text-sm outline-none focus:border-sky-500" />
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500">
            仅在 A股交易时段（工作日 9:30–11:30、13:00–15:00）触发成交，成交计入手动模拟盘并扣除费用；止盈/止损卖出为该持仓全部股数，止损请输入正数（如 3 表示跌至成本 -3% 卖出）。
          </p>
          <button onClick={submit}
            className="w-full rounded-lg bg-sky-500 py-2 text-sm font-semibold text-white hover:bg-sky-600">
            创建条件单
          </button>
        </div>
      </div>
    </div>
  )
}
