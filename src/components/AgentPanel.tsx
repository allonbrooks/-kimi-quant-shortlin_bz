// AI · 量化超短线自动交易（模拟）面板
// 嵌入主 App 的通栏板块，复用 App 的 showToast / 自定义弹窗 / 走势图弹窗机制
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot, Play, Pause, Settings2, RotateCcw, PlusCircle, MinusCircle,
  ChevronDown, ChevronUp, ScanLine, X, Eraser, Trash2,
} from 'lucide-react'
import {
  loadAgentAccount, saveAgentAccount, resetAgentAccount,
  loadAgentConfig, saveAgentConfig, loadAgentRunning, saveAgentRunning,
  openAgentAccount, adjustAgentCash, runAgentScan, valueAgent, agentFmtTime,
  inTradingSession, MIN_SCAN_MS,
} from '../lib/agent'
import type { AgentAccount, AgentConfig, AgentVal, AgentTrade } from '../lib/agent'
import { fetchMoversAuto, fetchUlistQuotes } from '../lib/fundflow'
import type { MoverRow } from '../lib/fundflow'
import { fetchBatchQuotes } from '../lib/watchlist'
import { MarketCloseSummary, NextDaySignals } from './MarketAnalysis'
import ReviewPanel from './ReviewPanel'
import { recordSnap } from '../lib/snapshot'
import rawStocks from '../stocks.json'

const STOCKS = rawStocks as { code: string; name: string }[]

const money = (v: number) => `¥${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pct = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}%`
const pnlCls = (v: number) => v >= 0 ? 'text-red-400' : 'text-emerald-400'
const fmtInterval = (ms: number) => ms >= 1000 ? `每 ${ms % 1000 === 0 ? ms / 1000 : (ms / 1000).toFixed(1)} 秒` : `每 ${ms} 毫秒`

interface Props {
  user: string
  openChart: (code: string, name: string) => void
  showToast: (msg: string, type?: 'info' | 'success') => void
  setDlg: (d: any) => void
  dlgInput: string
  setDlgInput: (s: string) => void
  dlgInput2: string
  setDlgInput2: (s: string) => void
}

export default function AgentPanel({ user, openChart, showToast, setDlg, setDlgInput }: Props) {
  const [account, setAccount] = useState<AgentAccount | null>(() => loadAgentAccount(user))
  const [cfg, setCfg] = useState<AgentConfig>(() => loadAgentConfig(user))
  const [running, setRunning] = useState(() => loadAgentRunning(user))
  const [quotes, setQuotes] = useState<Record<string, { price: number; prevClose?: number }>>({})
  const [tab, setTab] = useState<'trades' | 'logs' | 'close' | 'outlook' | 'review'>('trades')
  // tab 懒渲染 + 挂载后保持：切过的 tab 不再卸载，避免每次切换重建大列表/子面板导致卡顿
  const [visited, setVisited] = useState<Record<string, boolean>>({ trades: true })
  useEffect(() => { setVisited(v => (v[tab] ? v : { ...v, [tab]: true })) }, [tab])
  const [logOpen, setLogOpen] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [lastScan, setLastScan] = useState('')
  const [capitalInput, setCapitalInput] = useState('100000')
  const [showSettings, setShowSettings] = useState(false)
  const [statDetail, setStatDetail] = useState<null | 'pnl' | 'dayPnl' | 't0' | 'trades'>(null)
  const stateRef = useRef({ account, cfg, running })
  stateRef.current = { account, cfg, running }
  const scanBusy = useRef(false) // 高频模式下用 ref 防重入（state 更新有延迟）
  const moversRef = useRef<{ time: number; movers: MoverRow[]; source: string }>({ time: 0, movers: [], source: '' })
  const lastScanLogRef = useRef(0) // 扫描日志稀疏化：无事件时 15 秒只留一条

  // 大列表倒序结果缓存：避免每次渲染都复制+反转
  const revTrades = useMemo(() => (account ? [...account.trades].reverse() : []), [account])
  const revLogs = useMemo(() => (account ? [...account.logs].reverse() : []), [account])

  const persist = useCallback((a: AgentAccount | null) => {
    setAccount(a)
    if (a) saveAgentAccount(user, a)
  }, [user])

  // —— 一轮扫描（报价每轮必拉；异动榜缓存 30 秒，行情源本身秒级更新）——
  const scan = useCallback(async (manual = false) => {
    const st = stateRef.current
    if (!st.account || scanBusy.current) return
    // 非交易时段（夜间/周末/午休/盘后）：自动扫描直接跳过——不拉行情、不产生交易，
    // 防止过 0 点被误判为「次日可卖」以及用静止报价成交
    if (!manual && !inTradingSession(new Date())) {
      setLastScan(agentFmtTime(new Date()).slice(11) + ' 非交易时段')
      return
    }
    scanBusy.current = true
    setScanning(true)
    try {
      // 异动榜：30 秒刷新一次（候选池变化以秒计，更高频无意义且避免压垮数据源）
      let { movers, source } = moversRef.current
      if (Date.now() - moversRef.current.time >= 30000 || !movers.length || manual) {
        const r = await fetchMoversAuto(STOCKS, 100).catch(() => ({ movers: [] as MoverRow[], source: '' }))
        movers = r.movers; source = r.source
        moversRef.current = { time: Date.now(), movers, source }
      }
      // 报价：持仓 + 异动榜前 30（止盈/止损/做T 需要每轮最新价）
      const codes = Array.from(new Set([
        ...st.account.positions.map(p => p.code),
        ...movers.slice(0, 30).map(m => m.code),
      ]))
      let uq: Record<string, { price: number; prevClose?: number }> = {}
      if (codes.length) {
        uq = await fetchUlistQuotes(codes).then(async r => {
          if (Object.keys(r).length) return r
          const tq = await fetchBatchQuotes(codes)
          const out: Record<string, { price: number }> = {}
          for (const [c, px] of Object.entries(tq)) out[c] = { price: px }
          return out
        }).catch(() => ({}))
      }
      const q: Record<string, { price: number; prevClose?: number }> = { ...uq }
      for (const m of movers) if (!q[m.code] && m.price > 0) q[m.code] = { price: m.price }
      setQuotes(prev => ({ ...prev, ...q }))
      const now = new Date()
      if (st.running && (movers.length || st.account.positions.length)) {
        const { acc, events } = runAgentScan(st.account, movers, q, st.cfg, now)
        const last = acc.logs[acc.logs.length - 1]
        if (last?.type === 'scan' && source) last.text = `${last.text}（扫描池：${source}）`
        // 高频下扫描日志稀疏化：无交易事件时 15 秒内只留一条，防止扫描流水挤掉买卖/做T记录
        let out = acc
        if (!events.length) {
          const nowMs = now.getTime()
          if (nowMs - lastScanLogRef.current < 15000 && last?.type === 'scan') {
            out = { ...acc, logs: acc.logs.slice(0, -1) }
          } else lastScanLogRef.current = nowMs
        } else lastScanLogRef.current = now.getTime()
        persist(out)
        for (const e of events) showToast(e.text, e.kind === 'buy' ? 'info' : 'success')
        if (manual && !events.length) {
          showToast(inTradingSession(now) ? '本轮扫描无交易触发，详见AI日志' : '已刷新行情（非交易时段，AI 不会买卖，待下一交易日开盘恢复）')
        }
      } else if (manual) {
        showToast('已手动刷新行情（AI暂停中，不会自动交易）')
      }
      setLastScan(agentFmtTime(now).slice(11))
    } finally { scanBusy.current = false; setScanning(false) }
  }, [persist, showToast])

  // 按设定的决策频率自动扫描（最低 500 毫秒）——仅在运行状态下；暂停即完全停止自动扫描
  useEffect(() => {
    if (!account || !running) return
    scan()
    const ms = Math.max(cfg.scanIntervalMs, MIN_SCAN_MS)
    const t = setInterval(() => scan(), ms)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account == null, running, cfg.scanIntervalMs])

  const toggleRunning = () => {
    const next = !running
    setRunning(next)
    saveAgentRunning(user, next)
    if (next) {
      showToast(`AI已启动：${fmtInterval(Math.max(cfg.scanIntervalMs, MIN_SCAN_MS))}自动扫描市场信号并模拟交易`, 'success')
      setTimeout(() => scan(), 300)
    } else {
      showToast('AI已暂停：持仓保留，不再自动买卖')
    }
  }

  const createAccount = () => {
    const v = Math.floor(Number(capitalInput))
    if (!v || v < 1000) { showToast('初始模拟资金至少 ¥1,000'); return }
    persist(openAgentAccount(v, new Date()))
    showToast(`AI账户已创建，模拟资金 ¥${v.toLocaleString()}`, 'success')
  }

  const doReset = () => {
    resetAgentAccount(user)
    saveAgentRunning(user, false)
    setRunning(false)
    persist(null)
    setQuotes({})
    showToast('AI账户已重置，操作记录已清空')
  }

  const openCashDlg = (dir: 'in' | 'out') => {
    setDlgInput('10000')
    setDlg({
      title: dir === 'in' ? 'AI账户入金' : 'AI账户出金',
      input: { placeholder: '金额（元），如 10000' },
      okText: '确定',
      onOk: (val: string) => {
        const amount = Math.floor(Number(val))
        if (!amount || amount <= 0) { showToast('请输入有效金额'); return }
        const r = adjustAgentCash(stateRef.current.account!, dir === 'in' ? amount : -amount, new Date())
        if ('error' in r) showToast(r.error)
        else { persist(r); showToast(`已${dir === 'in' ? '入' : '出'}金 ¥${amount.toLocaleString()}`, 'success') }
      },
    })
  }

  // —— 一键清除记录与日志：只清流水，不动持仓与资金；做T统计按剩余流水重算 ——
  const clearRecords = (scope: 'today' | 'all') => {
    const a = stateRef.current.account
    if (!a) return
    const today = agentFmtTime(new Date()).slice(0, 10)
    const nTrades = scope === 'all' ? a.trades.length : a.trades.filter(x => x.time.slice(0, 10) === today).length
    const nLogs = scope === 'all' ? a.logs.length : a.logs.filter(x => x.time.slice(0, 10) === today).length
    if (!nTrades && !nLogs) { showToast(scope === 'today' ? '今天还没有记录与日志' : '当前没有记录与日志'); return }
    setDlg({
      title: scope === 'today' ? '清除当天记录与日志' : '清除全部记录与日志',
      body: `将删除${scope === 'today' ? '今天' : '全部'}操作记录 ${nTrades} 条、AI日志 ${nLogs} 条（仅清空流水，不影响持仓、资金与收益）。确定吗？`,
      danger: true, okText: '确定清除',
      onOk: () => {
        const cur = stateRef.current.account!
        const mark = { time: agentFmtTime(new Date()), type: 'info' as const, text: `已手动清除${scope === 'today' ? '当天' : '全部'}操作记录与日志（持仓与资金未受影响）` }
        const trades = scope === 'all' ? [] : cur.trades.filter(x => x.time.slice(0, 10) !== today)
        const logs = scope === 'all' ? [mark] : [...cur.logs.filter(x => x.time.slice(0, 10) !== today), mark]
        const t0s = trades.filter(x => x.action === '买入' && x.pnl != null) // 做T统计随剩余流水重算
        persist({
          ...cur, trades, logs,
          t0Profit: +t0s.reduce((s, x) => s + (x.pnl ?? 0), 0).toFixed(2),
          t0Count: t0s.length,
          t0Wins: t0s.filter(x => (x.pnl ?? 0) > 0).length,
        })
        showToast(`已清除${scope === 'today' ? '当天' : '全部'}记录与日志`, 'success')
      },
    })
  }

  const v = account ? valueAgent(account, quotes, cfg, new Date()) : null

  // 权益快照：估值变化时按交易日记录总权益（供「策略表现对比」净值曲线使用）
  useEffect(() => {
    if (v) recordSnap(`agent_equity_snap_v1_${user}`, v.total)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v?.total, user])

  return (
    <div>
      {/* 头部 */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="flex items-center gap-2 font-semibold text-blue-300">
          <Bot size={18} /> AI · 量化超短线
          <span className="rounded bg-blue-500/20 px-2 py-0.5 text-xs">模拟自动交易</span>
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
            running ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-600/40 text-slate-400'}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${running ? 'animate-pulse bg-emerald-400' : 'bg-slate-500'}`} />
            {running ? (scanning ? '扫描中…' : '运行中') : '已暂停'}
          </span>
        </h2>
        {account && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            {lastScan && <span>最近扫描 {lastScan}</span>}
            {running
              ? <span className="text-blue-300">{fmtInterval(Math.max(cfg.scanIntervalMs, MIN_SCAN_MS))}自动扫描</span>
              : <span>已暂停：不自动扫描，可点「立即扫描」手动刷新行情</span>}
          </div>
        )}
      </div>

      {!account ? (
        /* —— 未创建账户：资金设置引导 —— */
        <div className="rounded-xl border border-dashed border-blue-500/50 bg-slate-800/60 p-6 text-center">
          <Bot size={36} className="mx-auto mb-3 text-blue-400" />
          <p className="mb-1 text-sm font-medium text-slate-200">创建AI模拟账户</p>
          <p className="mx-auto mb-4 max-w-md text-xs leading-relaxed text-slate-400">
            设置一笔独立的模拟资金。启动后，AI将按你设定的决策频率（{fmtInterval(cfg.scanIntervalMs)}，可在参数设置中调整，最低 500 毫秒）
            自动扫描全市场异动信号，模拟执行超短线快进快出与底仓 T+0 做T操作，你可以随时查看它的每一笔操作记录与决策理由。
          </p>
          <div className="mx-auto flex max-w-xs items-center justify-center gap-2">
            <div className="flex items-center rounded-lg border border-slate-600 bg-slate-800 px-2">
              <span className="text-slate-400">¥</span>
              <input value={capitalInput} onChange={e => setCapitalInput(e.target.value.replace(/[^\d]/g, ''))}
                inputMode="numeric" placeholder="初始模拟资金"
                className="w-28 bg-transparent px-1 py-2 text-sm outline-none" />
            </div>
            <button onClick={createAccount}
              className="whitespace-nowrap rounded-lg bg-blue-500 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-600">
              创建账户
            </button>
          </div>
          <p className="mt-3 text-[11px] text-slate-500">模拟资金独立于上方的手动模拟盘，互不影响</p>
        </div>
      ) : (
        <>
          {/* 控制条 */}
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <button onClick={toggleRunning}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold text-white ${
                running ? 'bg-amber-500 hover:bg-amber-600' : 'bg-blue-500 hover:bg-blue-600'}`}>
              {running ? <><Pause size={14} /> 暂停AI</> : <><Play size={14} /> 启动AI</>}
            </button>
            <button onClick={() => scan(true)} disabled={scanning}
              className="flex items-center gap-1.5 rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-300 hover:bg-slate-700/60 disabled:opacity-50">
              <ScanLine size={14} className={scanning ? 'animate-spin' : ''} /> 立即扫描
            </button>
            <button onClick={() => setShowSettings(true)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-300 hover:bg-slate-700/60">
              <Settings2 size={14} /> 参数设置
            </button>
            <div className="flex items-center gap-1.5">
              <button onClick={() => openCashDlg('in')}
                className="flex items-center gap-1 rounded-lg border border-slate-600 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-700/60">
                <PlusCircle size={13} /> 入金
              </button>
              <button onClick={() => openCashDlg('out')}
                className="flex items-center gap-1 rounded-lg border border-slate-600 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-700/60">
                <MinusCircle size={13} /> 出金
              </button>
              <button onClick={() => setDlg({
                title: '重置AI账户',
                body: '将清空全部持仓、操作记录与日志，且不可恢复。确定重置吗？',
                danger: true, okText: '确定重置',
                onOk: () => doReset(),
              })} className="flex items-center gap-1 rounded-lg border border-slate-600 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-700/60">
                <RotateCcw size={13} /> 重置
              </button>
            </div>
          </div>

          {/* 账户概览 */}
          {v && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-7 mb-3">
              {[
                { label: '总资产', value: money(v.total), title: `初始资金 ¥${account.initial.toLocaleString()}` },
                { label: '可用余额', value: money(v.cash) },
                { label: '累计收益', value: `${v.pnl >= 0 ? '+' : ''}${money(v.pnl)}`, sub: pct(v.pnlPct), cls: pnlCls(v.pnl), detail: 'pnl' as const },
                { label: '今日盈亏', value: `${v.dayPnl >= 0 ? '+' : ''}${money(v.dayPnl)}`, cls: pnlCls(v.dayPnl), detail: 'dayPnl' as const },
                { label: '做T收益', value: v.t0Count ? `${v.t0Profit >= 0 ? '+' : ''}${money(v.t0Profit)}` : '--', sub: v.t0Count ? `${v.t0Count} 回合 / 胜 ${v.t0Wins}` : '底仓T+0', cls: v.t0Count ? pnlCls(v.t0Profit) : 'text-slate-500', detail: 't0' as const },
                { label: '胜率', value: v.sellCount ? `${(v.winRate * 100).toFixed(0)}%` : '--', sub: v.sellCount ? `${v.winCount}胜/${v.sellCount - v.winCount}负` : '暂无平仓' },
                { label: '交易笔数', value: String(v.tradeCount), sub: `均盈 ${money(v.avgWin)} / 均亏 ${money(v.avgLoss)}`, detail: 'trades' as const },
              ].map(s => (
                <div key={s.label} className="relative rounded-lg border border-slate-700 bg-slate-800/70 p-3" title={s.title ?? `${s.label} ${s.value}`}>
                  <div className="text-[11px] text-slate-400">{s.label}</div>
                  <div className={`truncate text-base font-bold ${s.cls ?? 'text-slate-100'}`}>{s.value}</div>
                  {s.sub && <div className="truncate text-[10px] text-slate-500">{s.sub}</div>}
                  {s.detail && (
                    <button onClick={() => setStatDetail(s.detail)}
                      className="absolute right-1.5 top-1.5 rounded border border-slate-600 px-1.5 py-0.5 text-[10px] text-blue-400 hover:border-blue-500 hover:text-blue-300">
                      明细
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 当前持仓 */}
          <div className="mb-3 overflow-hidden rounded-lg border border-slate-700">
            <div className="flex items-center justify-between bg-slate-800/70 px-3 py-2">
              <span className="text-xs font-medium text-slate-300">
                AI持仓（{v?.holdings.length ?? 0}/{cfg.maxPositions}）
              </span>
              <span className="text-[11px] text-slate-500">点击行可查看该股走势图</span>
            </div>
            {v && v.holdings.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="text-left text-xs text-slate-400">
                      <th className="px-3 py-2 font-normal">股票</th>
                      <th className="px-2 py-2 font-normal">股数</th>
                      <th className="px-2 py-2 font-normal">成本价</th>
                      <th className="px-2 py-2 font-normal">现价</th>
                      <th className="px-2 py-2 font-normal">浮动盈亏</th>
                      <th className="px-2 py-2 font-normal">持仓</th>
                      <th className="px-3 py-2 font-normal">买入信号</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.holdings.map(h => (
                      <tr key={h.code} onClick={() => openChart(h.code, h.name)}
                        className="cursor-pointer border-t border-slate-700/60 hover:bg-slate-700/30">
                        <td className="px-3 py-2">
                          <span className="text-slate-200">{h.name}</span>
                          <span className="ml-1 font-mono text-[10px] text-slate-500">{h.code}</span>
                        </td>
                        <td className="px-2 py-2 text-slate-300">{h.shares}</td>
                        <td className="px-2 py-2 text-slate-300">¥{h.cost.toFixed(2)}</td>
                        <td className="px-2 py-2 text-slate-300">¥{h.price.toFixed(2)}</td>
                        <td className={`px-2 py-2 font-medium ${pnlCls(h.pnl)}`}>
                          {h.pnl >= 0 ? '+' : ''}{money(h.pnl)} ({pct(h.pnlPct)})
                        </td>
                        <td className="px-2 py-2 text-slate-300">
                          {h.holdDays}天
                          {!h.sellable && <span className="ml-1 text-[10px] text-amber-400" title="当日买入，T+1 锁仓，明日可卖">T+1</span>}
                          {h.sellable && h.sellableShares < h.shares && (
                            <span className="ml-1 text-[10px] text-amber-400"
                              title={`当日买入 ${h.shares - h.sellableShares} 股 T+1 锁仓（明日可卖），当前可卖 ${h.sellableShares} 股`}>
                              锁{h.shares - h.sellableShares}股
                            </span>
                          )}
                          {h.t0 && h.t0.soldShares > 0 && (
                            <span className="ml-1 rounded bg-cyan-500/20 px-1 text-[10px] text-cyan-300"
                              title={`做T高抛 ${h.t0.soldShares} 股 @ ¥${h.t0.soldPrice.toFixed(2)}，待回落或尾盘回补`}>
                              做T待回补
                            </span>
                          )}
                        </td>
                        <td className="max-w-[200px] truncate px-3 py-2 text-xs text-slate-400" title={h.signals.join('；')}>
                          <span className="mr-1 rounded bg-blue-500/20 px-1 text-blue-300">{h.score}</span>
                          {h.signals[0] ?? ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-3 py-4 text-center text-xs text-slate-500 bg-slate-800/40">
                {running ? '当前空仓观望中，等待达标信号出现……' : '当前无持仓，点击「启动AI」开始自动交易'}
              </p>
            )}
          </div>

          {/* 操作记录 / 日志 */}
          <div className="overflow-hidden rounded-lg border border-slate-700">
            <div className="flex items-center gap-1 bg-slate-800/70 px-3 py-2">
              {([['trades', '操作记录'], ['logs', 'AI日志'], ['close', '今日大盘收盘总结'], ['outlook', '明日大盘信号'], ['review', '每日复盘']] as const).map(([k, label]) => (
                <button key={k} onClick={() => setTab(k)}
                  className={`rounded-md px-3 py-1 text-xs ${tab === k ? 'bg-blue-500 text-white' : 'text-slate-400 hover:text-slate-200'}`}>
                  {label}{k === 'trades' ? `（${account.trades.length}）` : k === 'logs' ? `（${account.logs.length}）` : ''}
                </button>
              ))}
              <div className="ml-auto flex items-center gap-1.5">
                {tab === 'logs' && (
                  <button onClick={() => setLogOpen(o => !o)}
                    className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-300">
                    {logOpen ? '收起' : '展开全部'} {logOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>
                )}
                {(tab === 'trades' || tab === 'logs') && (<>
                <button onClick={() => clearRecords('today')} title="删除今天的全部操作记录与日志（不影响持仓与资金）"
                  className="flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-700/60 hover:text-slate-200">
                  <Eraser size={11} /> 清今天
                </button>
                <button onClick={() => clearRecords('all')} title="删除全部操作记录与日志（不影响持仓与资金）"
                  className="flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-400 hover:bg-red-900/40 hover:text-red-300">
                  <Trash2 size={11} /> 清全部
                </button>
                </>)}
              </div>
            </div>
            {visited.trades && (
              <div style={{ display: tab === 'trades' ? undefined : 'none' }}>
              <div className="max-h-72 overflow-y-auto">
                {account.trades.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-slate-500">暂无操作记录，启动AI后它将自动记录每一笔模拟买卖</p>
                ) : (
                  <table className="w-full min-w-[640px] text-sm">
                    <thead className="sticky top-0 bg-slate-800">
                      <tr className="text-left text-xs text-slate-400">
                        <th className="px-3 py-2 font-normal">时间</th>
                        <th className="px-2 py-2 font-normal">方向</th>
                        <th className="px-2 py-2 font-normal">股票</th>
                        <th className="px-2 py-2 font-normal">价格/股数</th>
                        <th className="px-2 py-2 font-normal">决策理由</th>
                        <th className="px-3 py-2 font-normal">盈亏</th>
                      </tr>
                    </thead>
                    <tbody>
                      {revTrades.map((tr, i) => (
                        <tr key={i} className="border-t border-slate-700/60">
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-slate-400">{tr.time.slice(5, 16)}</td>
                          <td className="px-2 py-2">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${tr.action === '买入' ? 'bg-red-500/20 text-red-300' : 'bg-emerald-500/20 text-emerald-300'}`}>
                              {tr.action}
                            </span>
                          </td>
                          <td className="px-2 py-2">
                            <span className="text-slate-200">{tr.name}</span>
                            <span className="ml-1 font-mono text-[10px] text-slate-500">{tr.code}</span>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-slate-300 text-xs">¥{tr.price.toFixed(2)} / {tr.shares}股</td>
                          <td className="max-w-[240px] px-2 py-2 text-xs text-slate-400" title={tr.reason}>
                            <span className="line-clamp-2">{tr.reason}</span>
                          </td>
                          <td className={`px-3 py-2 text-xs font-medium ${tr.pnl != null ? pnlCls(tr.pnl) : 'text-slate-500'}`}>
                            {tr.pnl != null ? `${tr.pnl >= 0 ? '+' : ''}${money(tr.pnl)}` : '--'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              </div>
            )}
            {visited.logs && (
              <div style={{ display: tab === 'logs' ? undefined : 'none' }}>
              <div className="max-h-72 overflow-y-auto px-3 py-2">
                {(logOpen ? revLogs : revLogs.slice(0, 30)).map((lg, i) => (
                  <div key={i} className="flex gap-2 border-b border-slate-700/40 py-1.5 text-xs last:border-0">
                    <span className="shrink-0 font-mono text-[11px] text-slate-500">{lg.time.slice(5, 16)}</span>
                    <span className={`shrink-0 rounded px-1 text-[10px] leading-4 ${
                      lg.type === 'buy' ? 'bg-red-500/20 text-red-300'
                      : lg.type === 'sell' ? 'bg-emerald-500/20 text-emerald-300'
                      : lg.type === 'risk' ? 'bg-amber-500/20 text-amber-300'
                      : lg.type === 'scan' ? 'bg-sky-500/15 text-sky-300'
                      : 'bg-slate-600/30 text-slate-400'}`}>
                      {lg.type === 'buy' ? '买入' : lg.type === 'sell' ? '卖出' : lg.type === 'risk' ? '风控' : lg.type === 'scan' ? '扫描' : '信息'}
                    </span>
                    <span className="text-slate-300">{lg.text}</span>
                  </div>
                ))}
              </div>
              </div>
            )}
            {visited.close && (
              <div style={{ display: tab === 'close' ? undefined : 'none' }}>
                <MarketCloseSummary account={account} val={v} />
              </div>
            )}
            {visited.outlook && (
              <div style={{ display: tab === 'outlook' ? undefined : 'none' }}>
                <NextDaySignals account={account} cfg={cfg} val={v} />
              </div>
            )}
            {visited.review && (
              <div style={{ display: tab === 'review' ? undefined : 'none' }}>
                <ReviewPanel user={user} account={account} val={v} cfg={cfg} />
              </div>
            )}
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
            AI基于公开行情信号（涨幅、量比、主力资金、换手率等）自动决策：合成 0-1 信号分，达标自动建仓；触发止盈/止损/持仓超时自动离场；对隔夜底仓可做 T+0 日内做T（现价较昨收涨幅达标高抛旧股，回落或尾盘 14:55 强制回补，卖旧买新不违反 T+1，做T盈亏摊薄成本价）。成交价已计入滑点与冲击成本（{cfg.slippageBps}bp + {cfg.impactBpsPerMillion}bp/百万元）及佣金万 2.5、卖出印花税 0.05%；决策频率 {fmtInterval(Math.max(cfg.scanIntervalMs, MIN_SCAN_MS))}（行情数据源约 3 秒刷新一次，毫秒级频率下以最新可得报价决策）。操作记录与日志保存在你的浏览器本地（localStorage，按账号隔离）：记录≤500 条、日志≤300 条自动截断，高频扫描日志自动稀疏化，可用「清今天 / 清全部」一键清除。自动交易严格限定在 A股交易时段（工作日 9:30–11:30、13:00–15:00），夜间/周末/盘后绝不成交（T+1 以「下一交易日开市」为界，而非过凌晨 0 点）。全部使用虚拟资金，仅为量化研究模拟，不构成投资建议。
          </p>
        </>
      )}

      {showSettings && (
        <SettingsModal cfg={cfg} onClose={() => setShowSettings(false)}
          onSave={(c) => { setCfg(c); saveAgentConfig(user, c); setShowSettings(false); showToast('AI参数已保存，下一轮扫描生效', 'success') }} />
      )}
      {statDetail && account && v && (
        <StatDetailModal kind={statDetail} account={account} v={v} onClose={() => setStatDetail(null)} />
      )}
    </div>
  )
}

// —— 参数设置弹窗（与 App 弹窗同风格）——
function SettingsModal({ cfg, onSave, onClose }: {
  cfg: AgentConfig
  onSave: (c: AgentConfig) => void
  onClose: () => void
}) {
  const [c, setC] = useState<AgentConfig>({ ...cfg })
  const num = (v: string, fb: number) => { const n = Number(v); return isNaN(n) ? fb : n }
  const inp = 'w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500'
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-md max-h-[88vh] overflow-y-auto rounded-xl border border-slate-600 bg-slate-800 p-5 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-semibold text-slate-100">
            <Settings2 size={16} className="text-blue-400" /> AI参数设置
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200"><X size={18} /></button>
        </div>

        {/* 决策频率 */}
        <div className="mb-3 rounded-lg border border-slate-700 bg-slate-900/60 p-3">
          <label className="mb-1 block text-xs text-slate-300">
            决策频率（毫秒，最低 {MIN_SCAN_MS}）
            <span className="ml-1 text-slate-500">— 每隔多久扫描一次信号并决策</span>
          </label>
          <div className="flex items-center gap-2">
            <input className={inp} type="number" min={MIN_SCAN_MS} step={100} value={c.scanIntervalMs}
              onChange={e => setC({ ...c, scanIntervalMs: Math.max(MIN_SCAN_MS, Math.floor(num(e.target.value, 60000))) })} />
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[{ l: '500毫秒', v: 500 }, { l: '1秒', v: 1000 }, { l: '3秒', v: 3000 }, { l: '10秒', v: 10000 }, { l: '30秒', v: 30000 }, { l: '60秒', v: 60000 }].map(p => (
              <button key={p.v} type="button" onClick={() => setC({ ...c, scanIntervalMs: p.v })}
                className={`rounded-md px-2 py-1 text-[11px] ${c.scanIntervalMs === p.v ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-400 hover:text-slate-200'}`}>
                {p.l}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
            行情数据源约每 3 秒刷新一次；低于 3 秒的频率下，止盈/止损/做T 仍按最新可得报价高频决策（可观察引擎 tick 级行为）。
          </p>
        </div>

        {/* 基本参数 */}
        <div className="grid grid-cols-2 gap-3">
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="最大持仓数（1-5 只）">最大持仓数（1-5 只）</label>
            <input className={inp} type="number" min={1} max={5} value={c.maxPositions}
              onChange={e => setC({ ...c, maxPositions: Math.min(5, Math.max(1, num(e.target.value, 3))) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="单仓资金占比（%）">单仓资金占比（%）</label>
            <input className={inp} type="number" min={10} max={100} value={Math.round(c.positionPct * 100)}
              onChange={e => setC({ ...c, positionPct: Math.min(100, Math.max(10, num(e.target.value, 33))) / 100 })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="止盈线（%）">止盈线（%）</label>
            <input className={inp} type="number" step={0.1} value={c.takeProfit}
              onChange={e => setC({ ...c, takeProfit: Math.max(0.5, num(e.target.value, 2.5)) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="止损线（%）">止损线（%）</label>
            <input className={inp} type="number" step={0.1} value={c.stopLoss}
              onChange={e => setC({ ...c, stopLoss: Math.min(-0.5, num(e.target.value, -1.5)) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="最长持仓（天）">最长持仓（天）</label>
            <input className={inp} type="number" min={1} max={10} value={c.maxHoldDays}
              onChange={e => setC({ ...c, maxHoldDays: Math.min(10, Math.max(1, num(e.target.value, 2))) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="信号分阈值（0-1）">信号分阈值（0-1）</label>
            <input className={inp} type="number" step={0.05} min={0.3} max={0.95} value={c.minScore}
              onChange={e => setC({ ...c, minScore: Math.min(0.95, Math.max(0.3, num(e.target.value, 0.6))) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="滑点（基点，双边各计）">滑点（基点，双边各计）</label>
            <input className={inp} type="number" min={0} max={100} value={c.slippageBps}
              onChange={e => setC({ ...c, slippageBps: Math.min(100, Math.max(0, num(e.target.value, 10))) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="冲击成本（基点/百万元）">冲击成本（基点/百万元）</label>
            <input className={inp} type="number" min={0} max={50} value={c.impactBpsPerMillion}
              onChange={e => setC({ ...c, impactBpsPerMillion: Math.min(50, Math.max(0, num(e.target.value, 5))) })} /></div>
        </div>
        <p className="mt-1.5 text-[11px] text-slate-500">成交价 = 市价 ×（1 ± (滑点 + 冲击成本×订单额/百万元) / 10000），买入加价、卖出减价。</p>

        <label className="mt-3 flex cursor-pointer items-center justify-between rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2">
          <span className="text-xs text-slate-300">
            遵守 A股 T+1 规则
            <span className="ml-1 text-slate-500">（当日买入次日才可卖出，更贴近实盘）</span>
          </span>
          <input type="checkbox" checked={c.respectT1} onChange={e => setC({ ...c, respectT1: e.target.checked })}
            className="h-4 w-4 accent-blue-500" />
        </label>

        {/* 底仓 T+0 做T */}
        <div className="mt-3 rounded-lg border border-slate-700 bg-slate-900/60 p-3">
          <label className="flex cursor-pointer items-center justify-between">
            <span className="text-xs font-medium text-slate-200">
              底仓 T+0 日内做T
              <span className="ml-1 font-normal text-slate-500">（卖旧股买新股，不违反 T+1）</span>
            </span>
            <input type="checkbox" checked={c.enableT0} onChange={e => setC({ ...c, enableT0: e.target.checked })}
              className="h-4 w-4 accent-blue-500" />
          </label>
          {c.enableT0 && (
            <>
              <div className="mt-2 grid grid-cols-3 gap-2">
                <div><label className="mb-1 block truncate whitespace-nowrap text-[11px] text-slate-400" title="触发涨幅%（较昨收）">触发涨幅%（较昨收）</label>
                  <input className={inp} type="number" step={0.1} min={0.3} max={9} value={c.t0TriggerPct}
                    onChange={e => setC({ ...c, t0TriggerPct: Math.min(9, Math.max(0.3, num(e.target.value, 1.5))) })} /></div>
                <div><label className="mb-1 block truncate whitespace-nowrap text-[11px] text-slate-400" title="回落回补%（较高抛价）">回落回补%（较高抛价）</label>
                  <input className={inp} type="number" step={0.1} min={0.1} max={5} value={c.t0BackPct}
                    onChange={e => setC({ ...c, t0BackPct: Math.min(5, Math.max(0.1, num(e.target.value, 0.8))) })} /></div>
                <div><label className="mb-1 block truncate whitespace-nowrap text-[11px] text-slate-400" title="做T仓位占比%">做T仓位占比%</label>
                  <input className={inp} type="number" min={10} max={100} step={10} value={Math.round(c.t0Fraction * 100)}
                    onChange={e => setC({ ...c, t0Fraction: Math.min(100, Math.max(10, num(e.target.value, 50))) / 100 })} /></div>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                对隔夜持仓：现价较昨收涨幅达标 → 高抛部分旧股；回落到线或尾盘 14:55 强制回补。做T净损益计入「做T收益」并摊薄持仓成本价。
              </p>
            </>
          )}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose}
            className="rounded-lg border border-slate-600 px-4 py-1.5 text-sm text-slate-300 hover:bg-slate-700">取消</button>
          <button onClick={() => onSave({ ...c, scanIntervalMs: Math.max(MIN_SCAN_MS, Math.floor(c.scanIntervalMs || 60000)) })}
            className="rounded-lg bg-blue-500 px-4 py-1.5 text-sm font-semibold text-white hover:bg-blue-600">保存</button>
        </div>
      </div>
    </div>
  )
}

// —— 统计卡明细弹窗：累计收益 / 今日盈亏 / 做T收益 / 交易笔数 ——
// 注意：SumRow / TradeTable 必须在模块级定义——若定义在组件内部，每次行情刷新重渲染都会
// 产生新组件类型，导致 React 卸载重建滚动容器，滚动条被重置回顶部
function SumRow({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between px-3 py-1.5 ${strong ? 'bg-slate-700/50 font-semibold' : ''}`}>
      <span className="text-xs text-slate-400">{label}</span>
      <span className={`text-sm ${pnlCls(value)}`}>{value >= 0 ? '+' : ''}{money(value)}</span>
    </div>
  )
}

function TradeTable({ rows, showPnl }: { rows: AgentTrade[]; showPnl?: boolean }) {
  return (
    <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-700">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-slate-800">
          <tr className="text-left text-slate-400">
            <th className="px-2 py-1.5 font-normal">时间</th>
            <th className="px-2 py-1.5 font-normal">方向</th>
            <th className="px-2 py-1.5 font-normal">股票</th>
            <th className="px-2 py-1.5 font-normal">价格/股数</th>
            <th className="px-2 py-1.5 font-normal">费用</th>
            {showPnl && <th className="px-2 py-1.5 font-normal">盈亏</th>}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={6} className="px-2 py-3 text-center text-slate-500">暂无记录</td></tr>}
          {[...rows].reverse().map((x, i) => (
            <tr key={i} className="border-t border-slate-700/60">
              <td className="whitespace-nowrap px-2 py-1.5 font-mono text-slate-400">{x.time.slice(5, 16)}</td>
              <td className={`px-2 py-1.5 ${x.action === '买入' ? 'text-red-400' : 'text-emerald-400'}`}>{x.action}</td>
              <td className="px-2 py-1.5 text-slate-200">{x.name}<span className="ml-1 font-mono text-[10px] text-slate-500">{x.code}</span></td>
              <td className="whitespace-nowrap px-2 py-1.5 text-slate-300">¥{x.price.toFixed(2)} / {x.shares}股</td>
              <td className="px-2 py-1.5 text-slate-400">{money(x.fee)}</td>
              {showPnl && <td className={`px-2 py-1.5 ${x.pnl == null ? 'text-slate-600' : pnlCls(x.pnl)}`}>{x.pnl == null ? '--' : `${x.pnl >= 0 ? '+' : ''}${money(x.pnl)}`}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function StatDetailModal({ kind, account, v, onClose }: {
  kind: 'pnl' | 'dayPnl' | 't0' | 'trades'
  account: AgentAccount
  v: AgentVal
  onClose: () => void
}) {
  const today = new Date()
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const sells = account.trades.filter(x => x.action === '卖出' && x.pnl != null)
  const todaySells = sells.filter(x => x.time.slice(0, 10) === todayStr)
  const todayT0 = account.trades.filter(x => x.action === '买入' && x.pnl != null && x.time.slice(0, 10) === todayStr)
  const t0Trades = account.trades.filter(x => x.reason.includes('做T'))
  const totalFees = account.trades.reduce((s, x) => s + x.fee, 0)
  const floatSum = v.holdings.reduce((s, h) => s + h.pnl, 0)
  const realizedSum = sells.reduce((s, x) => s + (x.pnl ?? 0), 0)
  const dayFloatSum = v.holdings.reduce((s, h) => s + h.dayPnl, 0)
  const todayRealizedSum = todaySells.reduce((s, x) => s + (x.pnl ?? 0), 0)
  const todayT0Sum = todayT0.reduce((s, x) => s + (x.pnl ?? 0), 0)

  const titles: Record<string, string> = { pnl: '累计收益明细', dayPnl: '今日盈亏明细', t0: '做T收益明细', trades: '交易笔数明细' }

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-xl border border-slate-600 bg-slate-800 p-5 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="font-semibold text-slate-100">{titles[kind]}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200"><X size={18} /></button>
        </div>

        {kind === 'pnl' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">初始资金</div><div className="text-sm text-slate-200">{money(account.initial)}</div></div>
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">当前总资产</div><div className="text-sm text-slate-200">{money(v.total)}</div></div>
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">累计收益</div><div className={`text-sm font-bold ${pnlCls(v.pnl)}`}>{v.pnl >= 0 ? '+' : ''}{money(v.pnl)}</div></div>
            </div>
            <div className="overflow-hidden rounded-lg border border-slate-700 divide-y divide-slate-700/60">
              <SumRow label="① 持仓浮动盈亏（现价较成本，做T盈亏已摊薄进成本）" value={floatSum} />
              <SumRow label="② 已实现平仓盈亏（卖出，已扣费用）" value={realizedSum} />
              <SumRow label="① + ② = 累计收益（尾差为四舍五入）" value={floatSum + realizedSum} strong />
            </div>
            <p className="text-[11px] leading-relaxed text-slate-500">
              备注：做T累计净收益 {v.t0Profit >= 0 ? '+' : ''}{money(v.t0Profit)} 已通过摊薄成本体现在①②中，不重复相加；累计交易费用 {money(totalFees)} 已计入成本与卖出盈亏。
            </p>
            <div className="text-xs font-medium text-slate-300">当前持仓浮动明细</div>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-700">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-800"><tr className="text-left text-slate-400">
                  <th className="px-2 py-1.5 font-normal">股票</th><th className="px-2 py-1.5 font-normal">成本</th><th className="px-2 py-1.5 font-normal">现价</th><th className="px-2 py-1.5 font-normal">浮动盈亏</th>
                </tr></thead>
                <tbody>
                  {v.holdings.length === 0 && <tr><td colSpan={4} className="px-2 py-3 text-center text-slate-500">当前无持仓</td></tr>}
                  {v.holdings.map(h => (
                    <tr key={h.code} className="border-t border-slate-700/60">
                      <td className="px-2 py-1.5 text-slate-200">{h.name}</td>
                      <td className="px-2 py-1.5 text-slate-300">¥{h.cost.toFixed(2)}</td>
                      <td className="px-2 py-1.5 text-slate-300">¥{h.price.toFixed(2)}</td>
                      <td className={`px-2 py-1.5 ${pnlCls(h.pnl)}`}>{h.pnl >= 0 ? '+' : ''}{money(h.pnl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-xs font-medium text-slate-300">已实现平仓明细（{sells.length} 笔）</div>
            <TradeTable rows={sells} showPnl />
          </div>
        )}

        {kind === 'dayPnl' && (
          <div className="space-y-3">
            <p className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-[11px] leading-relaxed text-blue-300">
              今日盈亏 = ① 持仓今日浮动（现价较<b>昨收</b>）+ ② 今日已实现卖出盈亏 + ③ 今日做T回补净损益。
              持仓列表里的「浮动盈亏」是较<b>成本</b>计算的，口径不同：今日新买入的股票在买入前已经涨跌的部分也计入①，所以两边对不上属正常。
            </p>
            <div className="overflow-hidden rounded-lg border border-slate-700 divide-y divide-slate-700/60">
              <SumRow label="① 持仓今日浮动（较昨收）" value={dayFloatSum} />
              <SumRow label="② 今日已实现卖出盈亏" value={todayRealizedSum} />
              <SumRow label="③ 今日做T回补净损益" value={todayT0Sum} />
              <SumRow label="① + ② + ③ = 今日盈亏" value={v.dayPnl} strong />
            </div>
            <div className="text-xs font-medium text-slate-300">持仓今日浮动明细（较昨收）</div>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-700">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-800"><tr className="text-left text-slate-400">
                  <th className="px-2 py-1.5 font-normal">股票</th><th className="px-2 py-1.5 font-normal">昨收</th><th className="px-2 py-1.5 font-normal">现价</th><th className="px-2 py-1.5 font-normal">今日浮动</th>
                </tr></thead>
                <tbody>
                  {v.holdings.length === 0 && <tr><td colSpan={4} className="px-2 py-3 text-center text-slate-500">当前无持仓</td></tr>}
                  {v.holdings.map(h => {
                    const pc = h.shares > 0 ? h.price - h.dayPnl / h.shares : h.price
                    return (
                      <tr key={h.code} className="border-t border-slate-700/60">
                        <td className="px-2 py-1.5 text-slate-200">{h.name}{h.buyDate === todayStr && <span className="ml-1 rounded bg-blue-500/20 px-1 text-[10px] text-blue-300">今日买入</span>}</td>
                        <td className="px-2 py-1.5 text-slate-300">¥{pc.toFixed(2)}</td>
                        <td className="px-2 py-1.5 text-slate-300">¥{h.price.toFixed(2)}</td>
                        <td className={`px-2 py-1.5 ${pnlCls(h.dayPnl)}`}>{h.dayPnl >= 0 ? '+' : ''}{money(h.dayPnl)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="text-xs font-medium text-slate-300">今日已实现卖出（{todaySells.length} 笔）</div>
            <TradeTable rows={todaySells} showPnl />
            <div className="text-xs font-medium text-slate-300">今日做T回补（{todayT0.length} 笔）</div>
            <TradeTable rows={todayT0} showPnl />
          </div>
        )}

        {kind === 't0' && (
          <div className="space-y-3">
            <div className="grid grid-cols-4 gap-2 text-center">
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">累计净收益</div><div className={`text-sm font-bold ${pnlCls(v.t0Profit)}`}>{v.t0Count ? `${v.t0Profit >= 0 ? '+' : ''}${money(v.t0Profit)}` : '--'}</div></div>
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">完成回合</div><div className="text-sm text-slate-200">{v.t0Count}</div></div>
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">盈利回合</div><div className="text-sm text-slate-200">{v.t0Wins}</div></div>
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">回合胜率</div><div className="text-sm text-slate-200">{v.t0Count ? `${(v.t0Wins / v.t0Count * 100).toFixed(0)}%` : '--'}</div></div>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-500">
              一个回合 = 一次做T高抛（卖出旧股）+ 一次回补（买回）。净损益在回补时结算（已扣双边费用），并摊薄持仓成本。
            </p>
            <TradeTable rows={t0Trades} showPnl />
          </div>
        )}

        {kind === 'trades' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">总笔数</div><div className="text-sm text-slate-200">{account.trades.length}</div></div>
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">买入</div><div className="text-sm text-red-400">{account.trades.filter(x => x.action === '买入').length}</div></div>
              <div className="rounded-lg bg-slate-900/60 p-2"><div className="text-[10px] text-slate-500">卖出</div><div className="text-sm text-emerald-400">{account.trades.filter(x => x.action === '卖出').length}</div></div>
            </div>
            <TradeTable rows={account.trades} showPnl />
          </div>
        )}
      </div>
    </div>
  )
}
