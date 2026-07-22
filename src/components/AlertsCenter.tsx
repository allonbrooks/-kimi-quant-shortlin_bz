// 盯盘提醒中心：规则管理（新增/启停/删除）+ 触发历史 + 通知授权状态
import { useEffect, useState } from 'react'
import { Bell, BellOff, X, Trash2, Plus, History } from 'lucide-react'
import {
  loadAlerts, saveAlerts, addAlert, loadAlertHist, markAlertsSeen,
  notifPermission, requestNotif, ALERT_KINDS, ruleDesc,
} from '../lib/alerts'
import type { AlertRule, AlertKind } from '../lib/alerts'
import { fetchQuote } from '../lib/watchlist'

interface Props {
  user: string
  prefill?: { code: string; name: string } | null
  onClose: () => void
  showToast: (msg: string, type?: 'info' | 'success') => void
}

export default function AlertsCenter({ user, prefill, onClose, showToast }: Props) {
  const [rules, setRules] = useState<AlertRule[]>(() => loadAlerts(user))
  const [hist] = useState(() => loadAlertHist(user))
  const [perm, setPerm] = useState(notifPermission())
  const [tab, setTab] = useState<'rules' | 'hist'>('rules')
  // 新增表单
  const [code, setCode] = useState(prefill?.code ?? '')
  const [name, setName] = useState(prefill?.name ?? '')
  const [kind, setKind] = useState<AlertKind>('price_gte')
  const [value, setValue] = useState('')

  // 打开即标记已读（清红点）
  useEffect(() => { markAlertsSeen(user) }, [user])

  const persist = (r: AlertRule[]) => { setRules(r); saveAlerts(user, r) }

  const submit = async () => {
    const c = code.trim()
    if (!/^\d{6}$/.test(c)) { showToast('请输入6位股票代码'); return }
    const v = Number(value)
    if (!isFinite(v) || value.trim() === '') { showToast('请输入有效的触发值'); return }
    let n = name.trim()
    if (!n) {
      const q = await fetchQuote(c)
      if (!q) { showToast('未找到该股票，请检查代码'); return }
      n = q.name
    }
    addAlert(user, { code: c, name: n, kind, value: v })
    setRules(loadAlerts(user))
    setCode(''); setName(''); setValue('')
    showToast(`已添加提醒：${n}`, 'success')
    if (notifPermission() === 'default') {
      const p = await requestNotif()
      setPerm(p)
      if (p === 'granted') showToast('系统通知已开启，触发时将推送浏览器通知', 'success')
    }
  }

  const permText = { granted: '系统通知已开启', denied: '系统通知被拒绝（触发时以页面内提示代替）', default: '系统通知未授权', unsupported: '当前环境不支持系统通知' }[perm]

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-600 bg-slate-800 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-700 px-5 py-3">
          <h3 className="flex items-center gap-2 font-semibold text-slate-100">
            <Bell size={16} className="text-blue-400" /> 盯盘提醒
            <span className="rounded bg-blue-500/20 px-1.5 py-px text-[10px] text-blue-300">{permText}</span>
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200"><X size={18} /></button>
        </div>

        <div className="overflow-y-auto px-5 py-4">
          {/* 新增规则 */}
          <div className="mb-4 rounded-lg border border-slate-700 bg-slate-900/60 p-3">
            <div className="mb-2 text-xs font-medium text-slate-300">新增提醒</div>
            <div className="flex flex-wrap items-center gap-2">
              <input value={code} onChange={e => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                placeholder="代码" disabled={!!prefill}
                className="w-20 rounded-lg border border-slate-600 bg-slate-900 px-2 py-1.5 text-sm outline-none focus:border-blue-500 disabled:opacity-60" />
              <input value={name} onChange={e => setName(e.target.value)} placeholder="名称（可留空自动识别）" disabled={!!prefill}
                className="w-36 rounded-lg border border-slate-600 bg-slate-900 px-2 py-1.5 text-sm outline-none focus:border-blue-500 disabled:opacity-60" />
              <select value={kind} onChange={e => setKind(e.target.value as AlertKind)}
                className="rounded-lg border border-slate-600 bg-slate-900 px-2 py-1.5 text-sm outline-none">
                {ALERT_KINDS.map(k => <option key={k.kind} value={k.kind}>{k.label}（{k.unit}）</option>)}
              </select>
              <input value={value} onChange={e => setValue(e.target.value.replace(/[^0-9.\-]/g, ''))}
                placeholder="触发值" className="w-20 rounded-lg border border-slate-600 bg-slate-900 px-2 py-1.5 text-sm outline-none focus:border-blue-500" />
              <button onClick={submit}
                className="flex items-center gap-1 rounded-lg bg-blue-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-600">
                <Plus size={13} /> 添加
              </button>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
              每 60 秒随行情刷新评估一次；同一规则触发后冷却 30 分钟。「信号分」提醒在每次更新信号后评估（多因子综合分，Top15 榜口径）。
            </p>
          </div>

          {/* tabs */}
          <div className="mb-3 flex items-center gap-1.5">
            {([['rules', `规则（${rules.length}）`], ['hist', `触发历史（${hist.length}）`]] as const).map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold ${tab === k ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-300'}`}>
                {label}
              </button>
            ))}
            {perm === 'default' && (
              <button onClick={async () => setPerm(await requestNotif())}
                className="ml-auto rounded-lg border border-blue-500/60 px-2.5 py-1 text-[11px] text-blue-300 hover:bg-blue-500/10">
                开启系统通知
              </button>
            )}
          </div>

          {tab === 'rules' ? (
            !rules.length ? (
              <p className="py-8 text-center text-xs text-slate-500">暂无提醒规则。可用上方表单添加，或在信号榜/持仓/自选股行内点小铃铛快捷创建。</p>
            ) : (
              <div className="space-y-1.5">
                {rules.map(r => (
                  <div key={r.id} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${r.enabled ? 'border-slate-700 bg-slate-900/60' : 'border-slate-700/50 bg-slate-900/30 opacity-60'}`}>
                    <button onClick={() => persist(rules.map(x => x.id === r.id ? { ...x, enabled: !x.enabled } : x))}
                      className={r.enabled ? 'text-blue-400' : 'text-slate-500'} title={r.enabled ? '点击停用' : '点击启用'}>
                      {r.enabled ? <Bell size={14} /> : <BellOff size={14} />}
                    </button>
                    <span className="text-slate-200">{ruleDesc(r)}</span>
                    <button onClick={() => persist(rules.filter(x => x.id !== r.id))}
                      className="ml-auto text-slate-500 hover:text-rose-400" title="删除">
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )
          ) : (
            !hist.length ? (
              <p className="py-8 text-center text-xs text-slate-500">暂无触发记录（保留最近 50 条）。</p>
            ) : (
              <div className="space-y-1">
                {hist.map((h, i) => (
                  <div key={i} className="flex items-start gap-2 rounded-lg bg-slate-900/50 px-3 py-1.5 text-xs">
                    <History size={12} className="mt-0.5 shrink-0 text-amber-400" />
                    <span className="shrink-0 font-mono text-[10px] leading-4 text-slate-500">{h.time.slice(5, 16)}</span>
                    <span className="text-slate-300">{h.text}</span>
                  </div>
                ))}
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}
