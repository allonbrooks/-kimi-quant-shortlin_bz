import { useCallback, useEffect, useRef, useState } from 'react'
import data from './data.json'
import stocks from './stocks.json'
import { fetchLiveSignals, computeSignals, STRATEGY_WEIGHTS, resetKlineCache, type LiveSignal, type LiveData, type FactorBreakdown } from './lib/live'
import { fetchQuote, loadWatchlist, saveWatchlist, fetchBatchQuotes, fetchBatchQuotesEx, type WatchQuote } from './lib/watchlist'
import { POOLS, loadPool, savePool, fetchPoolStocks, type PoolId } from './lib/pools'
import {
  loadMineCfg, saveMineCfg, fetchLiftCodes, fetchPredictCodes, applyMineFilter,
  HOLDER_REDUCE_AVAILABLE, type MineCfg,
} from './lib/minefield'
import { prevTradingDay, tradingDaysBetween, calDateStr } from './lib/calendar'
import { SectorHotspot, NorthPanel, LhbPanel } from './components/FlowTabs'
import {
  loadAccount, saveAccount, resetAccount, openAccount, rebalance, adjustCash, sellPosition, addManualPosition,
  valueAccount, equityCurve, loadPaperT1, savePaperT1, undoTrade, type PaperAccount,
} from './lib/paper'
import { fetchFundFlowAuto, yi, type FundFlowItem } from './lib/fundflow'
import { fetchNews, type NewsItem } from './lib/news'
import { currentUser, logout } from './lib/auth'
import AuthScreen from './components/AuthScreen'
import AgentPanel from './components/AgentPanel'
import StratPanel from './components/StratPanel'
import ComparePanel from './components/ComparePanel'
import StockDetail from './components/StockDetail'
import AlertsCenter from './components/AlertsCenter'
import CondOrderForm from './components/CondOrderForm'
import ErrorBoundary from './components/ErrorBoundary'
import { inTradingSession } from './lib/agent'
import { recordSnap } from './lib/snapshot'
import { loadAlerts, evalAlerts, notifyUser, unreadAlerts } from './lib/alerts'
import { loadCondOrders, saveCondOrders, evalCondOrders, condDesc } from './lib/condorder'
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer,
  BarChart, Bar, CartesianGrid, Legend, ReferenceLine,
} from 'recharts'
import {
  TrendingUp, TrendingDown, AlertTriangle, RefreshCw,
  ShoppingCart, History, Info, Wifi, WifiOff, Wallet, Play, Repeat, Trash2, Radar, Newspaper, Star, X, ShieldAlert, CheckCircle2,
  Bell, ListPlus,
} from 'lucide-react'

type BakedSignal = {
  code: string; name: string; price: number; score: number
  lotCost: number; shares: number; affordable: boolean
}
type StratData = {
  summary: Record<string, number>
  curve: { date: string; nav: number }[]
  yearly: { year: number; strategy: number; bench: number }[]
}
const d = data as {
  asOf: string; capital: number
  benchSummary: Record<string, number>
  benchCurve: { date: string; bench: number }[]
  strategies: Record<string, StratData>
  signals: BakedSignal[]
  history: { date: string; stocks: string[] }[]
}
const STRATS = [
  { key: 'balanced', name: '均衡轮动', desc: '反转+动量+低波+冷门' },
  { key: 'defense', name: '低波防守', desc: '低波动+低成交量为主' },
  { key: 'momentum', name: '动量进攻', desc: '60日动量为主' },
] as const
type StratKey = typeof STRATS[number]['key']
const pct = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`
// 成交记录来源标签：手动（自选买入/手动卖出）/ 条件单 vs 调仓（信号建仓/调仓产生）
const tradeTag = (t: { action: string; detail: string }) => {
  if (t.detail.startsWith('[条件单]') || t.action.startsWith('条件单'))
    return <span title="条件单触发成交" className="shrink-0 rounded border border-violet-500/40 bg-violet-500/10 px-1 py-px text-[10px] text-violet-300">条件单</span>
  if (t.detail.startsWith('[自选]') || t.detail.includes('，回收'))
    return <span title="手动操作产生" className="shrink-0 rounded border border-amber-500/40 bg-amber-500/10 px-1 py-px text-[10px] text-amber-300">手动</span>
  if (t.action === '买入' || t.action.includes('卖出'))
    return <span title="按信号建仓/调仓产生" className="shrink-0 rounded border border-sky-500/40 bg-sky-500/10 px-1 py-px text-[10px] text-sky-300">调仓</span>
  return null
}
const cacheKey = (st: string, pool: PoolId) => `live_signals_v2_${pool}_${st}`
const stratKey = (u: string | null) => `strategy_${u ?? 'guest'}`
const loadStrat = (): StratKey0 => {
  try { return (localStorage.getItem(stratKey(currentUser())) as StratKey0) || 'balanced' } catch { return 'balanced' }
}
type StratKey0 = 'balanced' | 'defense' | 'momentum'

type LiveState =
  | { status: 'idle' }
  | { status: 'loading'; done: number; total: number }
  | { status: 'done'; asOf: string; signals: LiveSignal[]; prices: LiveData['prices']; factors: LiveData['factors'] }
  | { status: 'error'; message: string }

function StatCard({ label, value, sub, up }: { label: string; value: string; sub: string; up?: boolean }) {
  return (
    <div className="rounded-xl border border-slate-700/60 bg-slate-800/60 p-4">
      <div className="text-xs text-slate-400">{label}</div>
      <div className={`mt-1 truncate text-xl font-bold ${up === undefined ? 'text-slate-100' : up ? 'text-red-400' : 'text-emerald-400'}`}>
        {value}
      </div>
      <div className="mt-1 text-xs text-slate-500">{sub}</div>
    </div>
  )
}

// 持仓数量输入：自由输入，失焦/回车时才校验提交（避免受控输入被钳制打断）
function NHoldInput({ value, onCommit }: { value: number; onCommit: (n: number) => void }) {
  const [txt, setTxt] = useState(String(value))
  useEffect(() => setTxt(String(value)), [value])
  const commit = () => {
    const n = parseInt(txt, 10)
    if (isNaN(n) || n < 1) { setTxt(String(value)); return }
    if (n > 10) { onCommit(11); setTxt('10'); return }  // 触发上限提示并钳制到10
    onCommit(n)
  }
  return (
    <input type="number" min={1} max={10} value={txt}
      onChange={e => setTxt(e.target.value)}
      onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
      className="w-12 bg-transparent text-center text-sm outline-none" />
  )
}

export default function App() {
  // 当前登录用户（未登录则显示登录/注册页）
  const [user, setUser] = useState<string | null>(() => currentUser())

  // 股票池（按用户隔离持久化；初始为沪深300内置清单，其他池异步加载成分）
  const [pool, setPool] = useState<PoolId>(() => loadPool(currentUser()))
  const [poolLoading, setPoolLoading] = useState(false)
  const [poolStocks, setPoolStocks] = useState<{ code: string; name: string }[]>(
    () => (loadPool(currentUser()) === 'hs300' ? (stocks as { code: string; name: string }[]) : []))
  const stocksRef = useRef(poolStocks)
  stocksRef.current = poolStocks

  const [live, setLive] = useState<LiveState>(() => {
    try {
      const cached = localStorage.getItem(cacheKey(loadStrat(), loadPool(currentUser())))
      if (cached) {
        const p = JSON.parse(cached)
        if (p?.signals?.length) return { status: 'done', asOf: p.asOf, signals: p.signals, prices: {}, factors: {} }
      }
    } catch { /* ignore */ }
    return { status: 'idle' }
  })

  const [strat, setStrat] = useState<StratKey>(() => loadStrat())

  const refresh = useCallback(async (weights = STRATEGY_WEIGHTS[strat]) => {
    const list = stocksRef.current
    if (!list.length) return
    setLive({ status: 'loading', done: 0, total: list.length })
    try {
      const r = await fetchLiveSignals(
        list,
        (done, total) => setLive(prev => prev.status === 'loading' ? { status: 'loading', done, total } : prev),
        weights,
      )
      localStorage.setItem(cacheKey(strat, pool), JSON.stringify({ asOf: r.asOf, signals: r.signals, cachedAt: Date.now() }))
      setLive({ status: 'done', ...r })
      showToast(`更新完成 ✓ 信号已按「${STRATS.find(x => x.key === strat)?.name}」重算，数据截至 ${r.asOf}`, 'success')
    } catch (e: any) {
      setLive({ status: 'error', message: e?.message ?? '未知错误' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strat, pool])

  // 切换策略：K线已缓存则即时重算信号，无需重新下载
  const switchStrat = (k: StratKey) => {
    setStrat(k)
    try { localStorage.setItem(stratKey(user), k) } catch { /* ignore */ }
    const w = STRATEGY_WEIGHTS[k]
    try {
      const r = computeSignals(stocksRef.current, w)
      localStorage.setItem(cacheKey(k, pool), JSON.stringify({ asOf: r.asOf, signals: r.signals, cachedAt: Date.now() }))
      setLive({ status: 'done', ...r })
    } catch {
      refresh(w)
    }
  }

  // 股票池加载/切换：拉成分 → 清K线缓存 → 重算信号（模拟盘、AI模块随之联动）
  const poolFirstRun = useRef(true)
  useEffect(() => {
    if (!user) return
    let cancelled = false
    const first = poolFirstRun.current
    poolFirstRun.current = false
    setPoolLoading(true)
    fetchPoolStocks(pool, user)
      .then(list => {
        if (cancelled) return
        stocksRef.current = list
        setPoolStocks(list)
        resetKlineCache()
        if (!first) setLive({ status: 'idle' }) // 非首次：触发自动刷新效果按新池重算
      })
      .catch(e => {
        if (cancelled) return
        showToast(`股票池「${POOLS.find(p => p.id === pool)?.name}」加载失败：${e?.message ?? '未知错误'}，仍使用当前股票池`)
      })
      .finally(() => { if (!cancelled) setPoolLoading(false) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool, user])

  // 模拟盘账户（按用户隔离存储）
  const [account, setAccount] = useState<PaperAccount | null>(null)
  const [paperT1, setPaperT1] = useState(true) // 手动模拟盘 T+1 开关
  useEffect(() => {
    setAccount(user ? loadAccount(user) : null)
    setPaperT1(user ? loadPaperT1(user) : true)
    const st = loadStrat()
    setStrat(st)
    setPool(loadPool(user))
    setMineCfg(loadMineCfg(user))
    try {
      const cached = localStorage.getItem(cacheKey(st, loadPool(user)))
      if (cached) {
        const p = JSON.parse(cached)
        if (p?.signals?.length) setLive({ status: 'done', asOf: p.asOf, signals: p.signals, prices: {}, factors: {} })
      }
    } catch { /* ignore */ }
  }, [user])

  // 自动更新：无缓存 / 缓存过期 / 缓存无价格数据（如切换账号后）时，自动拉取（需股票池就绪）
  const todayStr = calDateStr(new Date())
  useEffect(() => {
    if (!poolStocks.length) return
    const noPrices = live.status === 'done' && Object.keys(live.prices).length === 0
    const needRefresh = live.status !== 'done' || live.asOf < todayStr || noPrices
    if (needRefresh && live.status !== 'loading' && live.status !== 'error') refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.status, (live as any).asOf, user, poolStocks])

  const hasPrices = live.status === 'done' && Object.keys(live.prices).length > 0

  // —— 基本面排雷（开关按用户持久化；解禁/业绩预告数据按日缓存，失败时对应过滤不生效）——
  const [mineCfg, setMineCfg] = useState<MineCfg>(() => loadMineCfg(currentUser()))
  const [liftCodes, setLiftCodes] = useState<Set<string>>(new Set())
  const [predictCodes, setPredictCodes] = useState<Set<string>>(new Set())
  const [mineErr, setMineErr] = useState('')
  useEffect(() => {
    if (mineCfg.lift && liftCodes.size === 0) {
      fetchLiftCodes().then(setLiftCodes).catch(() => setMineErr('解禁'))
    }
    if (mineCfg.predict && predictCodes.size === 0) {
      fetchPredictCodes().then(setPredictCodes).catch(() => setMineErr('业绩预告'))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mineCfg.lift, mineCfg.predict])
  const toggleMine = (k: keyof MineCfg) => {
    const next = { ...mineCfg, [k]: !mineCfg[k] }
    setMineCfg(next)
    saveMineCfg(user, next)
  }

  const [startCapital, setStartCapital] = useState('10000')
  const [nHold, setNHold] = useState<number>(() => {
    try { return +(localStorage.getItem(`nhold_${currentUser()}`) ?? 3) || 3 } catch { return 3 }
  })
  const changeNHold = (n: number) => {
    if (n > 10) { showToast('持仓数量不可超过10只'); n = 10 }
    const v = Math.min(10, Math.max(1, n || 3))
    setNHold(v)
    try { localStorage.setItem(`nhold_${user}`, String(v)) } catch { /* ignore */ }
  }

  const handleStart = () => {
    if (live.status !== 'done' || !hasPrices) return
    const amount = Math.max(0, Math.floor(Number(startCapital) || 0))
    if (amount < 1000) { showToast('模拟本金至少 ¥1,000'); return }
    const acc = openAccount(signals, live.asOf, amount, strat, nHold)
    if (user) saveAccount(user, acc); setAccount(acc)
  }
  const handleAdjust = () => {
    if (!account || live.status !== 'done') return
    setDlgInput('5000')
    setDlg({
      title: '出入金',
      body: '正数为入金（如 5000），负数为出金（如 -3000）。出金不能超过可用余额。',
      input: { value: '5000', placeholder: '输入金额' },
      okText: '确定',
      onOk: (val) => {
        const amount = Math.floor(Number(val))
        if (!amount || isNaN(amount)) { showToast('金额无效，请输入非零整数'); return }
        if (account.cash + amount < 0) { showToast('可用余额不足，无法转出这么多'); return }
        const acc = adjustCash(account, amount, live.asOf)
        if (user) saveAccount(user, acc); setAccount(acc)
        showToast(`${amount > 0 ? '入金' : '出金'}成功 ✓ 当前本金基数 ¥${acc.initial.toLocaleString()}`, 'success')
      },
    })
  }
  const handleRebalance = () => {
    if (!account || live.status !== 'done' || !hasPrices) return
    const acc = rebalance(account, signals, live.asOf, live.prices, strat, nHold, paperT1)
    if (user) saveAccount(user, acc); setAccount(acc)
  }
  const handleAddManual = () => {
    if (!account || live.status !== 'done') return
    if (!inTradingSession(new Date())) {
      showToast('当前非交易时段，无法买入：A股交易时段为工作日 9:30–11:30、13:00–15:00（模拟盘与实盘同规则）')
      return
    }
    setDlgInput(''); setDlgInput2('100')
    setDlg({
      title: '新增自选持仓',
      body: '手动买入的股票不属于多因子模型信号，风险需自行判断。调仓时自选持仓会被保留。',
      input: { value: '', placeholder: '6位股票代码，如 600905' },
      input2: { value: '100', placeholder: '买入股数（100的整数倍）' },
      okText: '买入',
      onOk: async (codeVal, sharesVal) => {
        const code = codeVal.trim()
        if (!/^\d{6}$/.test(code)) { showToast('请输入6位股票代码'); return }
        const shares = Math.floor(Number(sharesVal))
        if (!shares || shares < 100 || shares % 100 !== 0) { showToast('买入股数须为100的整数倍'); return }
        const q = await fetchQuote(code)
        if (!q) { showToast('未找到该股票，请检查代码'); return }
        const result = addManualPosition(account, code, q.name, q.price, shares, live.asOf)
        if ('error' in result) { showToast(result.error); return }
        if (user) saveAccount(user, result); setAccount(result)
        // 把自选股价格注入行情表，保证估值与实时刷新可用
        setLive(prev => {
          if (prev.status !== 'done') return prev
          const prices = { ...prev.prices }
          prices[code] = { ...(prices[code] ?? {}), [prev.asOf]: q.price }
          return { ...prev, prices }
        })
        showToast(`已买入 [自选] ${q.name}，请注意该股并非因子模型信号`, 'success')
      },
    })
  }

  const handleSell = (code: string, name: string, pnlPct: number) => {
    if (!account || live.status !== 'done') return
    if (!inTradingSession(new Date())) {
      showToast('当前非交易时段，无法卖出：A股交易时段为工作日 9:30–11:30、13:00–15:00（模拟盘与实盘同规则）')
      return
    }
    const reason = pnlPct * 100 <= risk.stopLoss ? '止损卖出' : pnlPct * 100 >= risk.takeProfit ? '止盈卖出' : '卖出'
    setDlg({
      title: `${reason}确认`, danger: reason === '止损卖出',
      body: `确定${reason} ${name} 吗？将按最新价成交，并扣除卖出费用（佣金+印花税）。`,
      okText: `确定${reason}`,
      onOk: () => {
        const acc = sellPosition(account, code, live.prices, live.asOf, reason, paperT1)
        if ('error' in acc) { showToast(acc.error); return }
        if (user) saveAccount(user, acc); setAccount(acc)
        showToast(`${reason}完成 ✓ ${name} 已按最新价卖出，资金回到可用余额`, 'success')
      },
    })
  }

  const handleUndoTrade = (index: number) => {
    if (!account) return
    const t = account.trades[index]
    if (!t) return
    const codeOf = (name: string) => (stocks as { code: string; name: string }[]).find(s => s.name === name)?.code ?? ''
    setDlg({
      title: '撤销这笔交易', danger: true,
      body: `确定撤销「${t.date} ${t.action} ${t.detail}」吗？将回滚对应资金与持仓（撤销买入=退回扣款并移除持仓；撤销卖出=扣回回款并恢复持仓）。`,
      okText: '确定撤销',
      onOk: () => {
        const r = undoTrade(account, index, codeOf)
        if ('error' in r) { showToast(r.error); return }
        if (user) saveAccount(user, r); setAccount(r)
        showToast('已撤销该笔交易 ✓ 资金与持仓已回滚', 'success')
      },
    })
  }

  const handleReset = () => {
    setDlg({
      title: '重置模拟盘', danger: true,
      body: '确定清空当前模拟盘（含全部持仓、资金和成交记录）并重新开始吗？此操作不可恢复。',
      okText: '确定重置',
      onOk: () => { if (user) resetAccount(user); setAccount(null); showToast('模拟盘已重置', 'success') },
    })
  }

  // 主力资金流向：60秒自动刷新（东财 → 新浪 多源回退）
  const [flow, setFlow] = useState<{ in: FundFlowItem[]; out: FundFlowItem[]; at: string; loading: boolean; source: string }>
    ({ in: [], out: [], at: '', loading: true, source: '' })
  const [flowTab, setFlowTab] = useState<'in' | 'out' | 'sector' | 'north' | 'lhb'>('in')
  const loadFlow = useCallback(async () => {
    try {
      const [fi, fo] = await Promise.all([fetchFundFlowAuto('in', 50), fetchFundFlowAuto('out', 15)])
      setFlow({ in: fi.rows, out: fo.rows, at: new Date().toLocaleTimeString('zh-CN'), loading: false, source: fi.source })
    } catch {
      setFlow(prev => ({ ...prev, loading: false }))
    }
  }, [])
  useEffect(() => {
    loadFlow()
    const t = setInterval(loadFlow, 60000)
    return () => clearInterval(t)
  }, [loadFlow])

  // 风控阈值（本地保存）
  const [risk, setRisk] = useState<{ stopLoss: number; takeProfit: number }>(() => {
    try { return JSON.parse(localStorage.getItem('risk_cfg') ?? '{"stopLoss":-8,"takeProfit":20}') } catch { return { stopLoss: -8, takeProfit: 20 } }
  })
  const saveRisk = (r: { stopLoss: number; takeProfit: number }) => { setRisk(r); localStorage.setItem('risk_cfg', JSON.stringify(r)) }

  // 通用对话框（替代原生 confirm/prompt）
  const [dlg, setDlg] = useState<null | {
    title: string; body?: string; danger?: boolean
    input?: { value: string; placeholder?: string }
    input2?: { value: string; placeholder?: string }
    okText?: string; onOk: (val: string, val2: string) => void
  }>(null)
  const [dlgInput, setDlgInput] = useState('')
  const [dlgInput2, setDlgInput2] = useState('')

  // 全局消息提示（antd message 风格：顶部居中，5秒消失）
  const [toast, setToast] = useState<{ msg: string; type: 'info' | 'success' } | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showToast = (msg: string, type: 'info' | 'success' = 'info') => {
    if (toastTimer.current) clearTimeout(toastTimer.current)
    setToast({ msg, type })
    toastTimer.current = setTimeout(() => setToast(null), 5000)
  }

  // 持仓行情实时刷新（每60秒批量拉取最新价，驱动浮动盈亏实时变化；同时评估条件单触发）
  const [quoteAt, setQuoteAt] = useState('')
  const accountRef = useRef(account)
  accountRef.current = account
  useEffect(() => {
    if (!account || live.status !== 'done' || !Object.keys(live.prices).length) return
    const codes = Array.from(new Set([
      ...account.positions.map(p => p.code),
      ...loadCondOrders(user ?? '').filter(o => o.status === 'pending').map(o => o.code),
    ]))
    if (!codes.length) return
    let cancelled = false
    const tick = async () => {
      const q = await fetchBatchQuotes(codes)
      if (cancelled || !Object.keys(q).length) return
      setLive(prev => {
        if (prev.status !== 'done') return prev
        const prices = { ...prev.prices }
        for (const c of codes) {
          if (q[c] == null) continue
          const hist = { ...(prices[c] ?? {}) }
          hist[prev.asOf] = q[c]
          prices[c] = hist
        }
        return { ...prev, prices }
      })
      setQuoteAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
      // 条件单评估：仅交易时段触发成交（费率/T+1 与手动一致）
      const acc = accountRef.current
      if (acc && user && inTradingSession(new Date())) {
        const qq: Record<string, { price: number }> = {}
        for (const [c, p] of Object.entries(q)) qq[c] = { price: p }
        const { acc: next, fills } = evalCondOrders(user, acc, qq, live.status === 'done' ? live.asOf : '', loadPaperT1(user))
        if (fills.length) {
          if (next !== acc) { saveAccount(user, next); setAccount(next) }
          setCondOrders(loadCondOrders(user))
          for (const f of fills) {
            if (!notifyUser('条件单成交', f.text)) showToast(f.text, f.ok ? 'success' : 'info')
          }
        }
      }
    }
    tick()
    const t = setInterval(tick, 60000)
    return () => { cancelled = true; clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, live.status, (live as any).asOf, user])

  // 盯盘提醒评估（每60秒）：报价类规则用腾讯批量报价，信号分类规则用当前信号榜
  useEffect(() => {
    if (!user) return
    let cancelled = false
    const tick = async () => {
      const rules = loadAlerts(user).filter(r => r.enabled)
      if (!rules.length) return
      const codes = Array.from(new Set(rules.filter(r => r.kind !== 'score_gte').map(r => r.code)))
      const quotes = codes.length ? await fetchBatchQuotesEx(codes) : {}
      if (cancelled) return
      const scores: Record<string, number> = {}
      if (live.status === 'done') for (const s of live.signals) scores[s.code] = s.score
      const fired = evalAlerts(user, quotes, scores)
      if (cancelled || !fired.length) return
      for (const f of fired) {
        if (!notifyUser('盯盘提醒', f.text)) showToast(`提醒触发：${f.text}`)
      }
      setAlertUnread(unreadAlerts(user))
    }
    tick()
    const t = setInterval(tick, 60000)
    return () => { cancelled = true; clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, live.status, (live as any).asOf])

  // 盯盘提醒未读红点初始化
  useEffect(() => { if (user) setAlertUnread(unreadAlerts(user)) }, [user])

  // 模拟盘权益快照：估值变化时按交易日记录（供复盘报告/表现对比）
  useEffect(() => {
    if (!account || live.status !== 'done' || !user) return
    const v = valueAccount(account, live.prices)
    recordSnap(`paper_equity_snap_v1_${user}`, v.total)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, live, user])

  // 实时时钟（每秒更新）
  const [nowTime, setNowTime] = useState(new Date())
  useEffect(() => {
    const t = setInterval(() => setNowTime(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  // 本月最后一个交易日（用交易日历回推，法定节假日以交易所公告为准）
  const y = nowTime.getFullYear(), mo = nowTime.getMonth()
  const lastTradeDay = prevTradingDay(new Date(y, mo + 1, 0))
  const weekCN = ['日', '一', '二', '三', '四', '五', '六'][lastTradeDay.getDay()]
  const lastTradeStr = `${lastTradeDay.getMonth() + 1}月${lastTradeDay.getDate()}日（周${weekCN}）`

  // 月末调仓提醒：距离自然月末 <=4 天时提示
  const nowD = new Date()
  const daysInMonth = new Date(nowD.getFullYear(), nowD.getMonth() + 1, 0).getDate()
  const nearMonthEnd = daysInMonth - nowD.getDate() <= 4

  // 因子拆解弹窗
  const [focus, setFocus] = useState<FactorBreakdown | null>(null)

  // 个股详情弹窗（全站统一入口：任何 openChart 调用打开详情弹窗，含日K/分时/基本面/信号明细）
  const [detailStock, setDetailStock] = useState<{ code: string; name: string } | null>(null)
  const openChart = (code: string, name: string) => setDetailStock({ code, name })

  // 盯盘提醒
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [alertPrefill, setAlertPrefill] = useState<{ code: string; name: string } | null>(null)
  const [alertUnread, setAlertUnread] = useState(0)
  const openAlerts = (prefill?: { code: string; name: string }) => {
    setAlertPrefill(prefill ?? null)
    setAlertsOpen(true)
    setAlertUnread(0)
  }

  // 条件单（手动模拟盘）
  const [condOrders, setCondOrders] = useState(() => (user ? loadCondOrders(user) : []))
  const [condForm, setCondForm] = useState<{ code: string; name: string } | null>(null)
  useEffect(() => { setCondOrders(user ? loadCondOrders(user) : []) }, [user])

  // 自选股
  const [watch, setWatch] = useState<string[]>([])
  const [watchQuotes, setWatchQuotes] = useState<Record<string, WatchQuote | null>>({})
  const [watchInput, setWatchInput] = useState('')
  useEffect(() => {
    // 切换/退出账号时先清空，再加载新账号的自选股，避免残留上一个账号的数据
    setWatch([])
    setWatchQuotes({})
    if (user) setWatch(loadWatchlist(user))
  }, [user])
  useEffect(() => {
    if (!watch.length) { setWatchQuotes({}); return }
    const load = async () => {
      const q: Record<string, WatchQuote | null> = {}
      await Promise.all(watch.map(async c => { q[c] = await fetchQuote(c) }))
      setWatchQuotes(q)
    }
    load()
    const t = setInterval(load, 60000)
    return () => clearInterval(t)
  }, [watch])
  const addWatch = () => {
    const c = watchInput.trim()
    if (!/^\d{6}$/.test(c)) { showToast('请输入6位股票代码，如 600905'); return }
    if (watch.includes(c)) { setWatchInput(''); return }
    const list = [...watch, c]; setWatch(list); if (user) saveWatchlist(user, list); setWatchInput('')
  }
  const removeWatch = (c: string) => {
    const list = watch.filter(x => x !== c); setWatch(list); if (user) saveWatchlist(user, list)
  }
  // 供个股详情弹窗「加自选」按钮复用
  const addWatchCode = (c: string) => {
    if (watch.includes(c)) return
    const list = [...watch, c]; setWatch(list); if (user) saveWatchlist(user, list)
  }

  // 财经快讯：2分钟自动刷新，支持加载更多
  const [news, setNews] = useState<{ list: NewsItem[]; page: number; at: string; loading: boolean }>
    ({ list: [], page: 1, at: '', loading: true })
  const loadNews = useCallback(async (page = 1, append = false) => {
    try {
      const items = await fetchNews(page)
      setNews(prev => ({
        list: append ? [...prev.list, ...items] : items,
        page, at: new Date().toLocaleTimeString('zh-CN'), loading: false,
      }))
    } catch {
      setNews(prev => ({ ...prev, loading: false }))
    }
  }, [])
  useEffect(() => {
    loadNews(1)
    const t = setInterval(() => loadNews(1), 120000)
    return () => clearInterval(t)
  }, [loadNews])

  const isLive = live.status === 'done'
  // 排雷过滤：ST/退市、近30天解禁、业绩预亏预降（默认过滤并显示被过滤数量）
  const rawSignals: BakedSignal[] = isLive ? live.signals : d.signals
  const mine = applyMineFilter(rawSignals, mineCfg, liftCodes, predictCodes)
  const signals = mine.list
  const dataDate = isLive ? live.asOf : d.asOf
  // 当前策略的回测数据
  const s = d.strategies[strat].summary as Record<string, number>
  const b = d.benchSummary as Record<string, number>
  const benchMap = Object.fromEntries(d.benchCurve.map(p => [p.date, p.bench]))
  const curveData = d.strategies[strat].curve.map(p => ({ date: p.date, nav: p.nav, bench: benchMap[p.date] ?? null }))
  const yearlyData = d.strategies[strat].yearly

  // 有效本金：已建仓用账户本金基数，未建仓用输入框金额
  const effectiveCapital = account ? account.initial : (Math.max(1000, Math.floor(Number(startCapital) || 10000)))
  // 模拟盘实际持仓映射（用于排行榜"持有"标记）
  const posMap = new Map<string, number>((account?.positions ?? []).map(p => [p.code, p.shares]))

  // 与模拟盘一致的选股指令：按排名顺序选前 nHold 只买得起的（每只预算=本金1/nHold，含买入费用）
  const budget = effectiveCapital / nHold
  const picks = signals.filter(g => g.lotCost * 1.00025 <= budget).slice(0, nHold)
  const pickCodes = new Set(picks.map(t => t.code))

  if (!user) return <AuthScreen onLogin={u => setUser(u)} />

  return (
    <div className="min-h-screen overflow-x-hidden bg-slate-900 text-slate-100">
              <div className="mx-auto max-w-[2200px] space-y-3 px-6 pt-6">
        {/* Header */}
        <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div>
            <h1 className="text-2xl font-bold">多因子选股信号面板</h1>
            <p className="text-sm text-slate-400 mt-1">
              {POOLS.find(p => p.id === pool)?.name}池{poolLoading ? '（加载成分中…）' : `（${poolStocks.length}只）`} · 反转+动量+低波动+低成交量 · 月度调仓 · 本金 ¥{effectiveCapital.toLocaleString()}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <select
              value={pool}
              onChange={e => { const p = e.target.value as PoolId; setPool(p); savePool(user, p) }}
              disabled={poolLoading || live.status === 'loading'}
              title={POOLS.find(p => p.id === pool)?.desc}
              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-2 text-sm text-slate-300 outline-none focus:border-red-500 disabled:opacity-50">
              {POOLS.map(p => <option key={p.id} value={p.id} title={p.desc}>{p.name}池</option>)}
            </select>
            <span className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-300">
              {isLive ? <Wifi size={14} className="text-emerald-400" /> : <WifiOff size={14} className="text-slate-500" />}
              {isLive ? `实时数据 ${live.asOf}` : `历史快照 ${d.asOf}`}
            </span>
            <button
              onClick={() => refresh()}
              disabled={live.status === 'loading'}
              className="flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-red-500 px-4 py-2 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-50"
            >
              <RefreshCw size={14} className={live.status === 'loading' ? 'animate-spin' : ''} />
              {live.status === 'loading' ? `更新中 ${live.done}/${live.total}` : '更新信号'}
            </button>

            <button onClick={() => openAlerts()} title="盯盘提醒管理"
              className="relative flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-300 hover:border-blue-500 hover:text-blue-300">
              <Bell size={14} />
              {alertUnread > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
                  {alertUnread > 9 ? '9+' : alertUnread}
                </span>
              )}
            </button>

            <span className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-300">
              {user}
              <button onClick={() => { logout(); setUser(null) }}
                className="ml-1 text-xs text-slate-500 hover:text-rose-400">退出</button>
            </span>
          </div>
        </header>

        {/* Progress bar */}
        {live.status === 'loading' && (
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div className="h-full bg-red-500 transition-all" style={{ width: `${(live.done / live.total) * 100}%` }} />
          </div>
        )}
        {live.status === 'error' && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
            实时更新失败（{live.message}），当前显示最近一次数据。可点击"更新信号"重试。
          </div>
        )}

        </div>

<div className="masonry mx-auto max-w-[2200px] columns-1 gap-6 px-6 py-6 md:columns-2 min-[1900px]:columns-3">
        {/* Paper trading */}
        <section className="span-all rounded-xl border border-sky-500/40 bg-sky-500/10 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="flex items-center gap-2 font-semibold text-sky-300">
              <Wallet size={18} /> 模拟盘（虚拟资金，验证3个月）
              {account?.strategy && (
                <span className="rounded bg-sky-500/20 px-2 py-0.5 text-xs">
                  跟随：{STRATS.find(x => x.key === account.strategy)?.name ?? account.strategy}
                </span>
              )}
              <label
                className="flex cursor-pointer select-none items-center gap-1 rounded bg-sky-500/20 px-2 py-0.5 text-xs text-slate-200"
                title="开启后：当日买入的持仓次日才可卖出（A股 T+1 规则），更贴近实盘；关闭则当天买当天可卖">
                <input
                  type="checkbox"
                  checked={paperT1}
                  onChange={e => { setPaperT1(e.target.checked); if (user) savePaperT1(user, e.target.checked) }}
                  className="accent-sky-500"
                />
                T+1
              </label>
            </h2>
            <div className="flex min-w-0 max-w-full flex-wrap gap-2">
              {!account && (
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  <div className="flex items-center rounded-lg border border-slate-600 bg-slate-800 px-2">
                    <span className="text-xs text-slate-400">¥</span>
                    <input
                      value={startCapital}
                      onChange={e => setStartCapital(e.target.value.replace(/[^\d]/g, ''))}
                      className="w-24 bg-transparent px-1 py-2 text-sm text-slate-100 outline-none"
                      placeholder="10000"
                    />
                  </div>
                  <button onClick={handleStart} disabled={!hasPrices}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-600 disabled:opacity-40">
                    <Play size={14} /> 开始模拟
                  </button>
                  <label className="flex w-full items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-600 bg-slate-800 px-2 py-1.5 text-xs text-slate-300 sm:w-auto">
                    持仓数量
                    <NHoldInput value={nHold} onCommit={changeNHold} />
                    <span className="text-slate-500">只</span>
                  </label>
                </div>
              )}
              {account && (
                <>
                  <button onClick={handleRebalance} disabled={!hasPrices}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-40">
                    <Repeat size={14} /> 按最新信号调仓
                  </button>
                  <button onClick={handleAdjust} disabled={live.status !== 'done'}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-sky-600 px-3 py-2 text-sm text-sky-300 hover:bg-sky-500/10 disabled:opacity-40">
                    <Wallet size={14} /> 出入金
                  </button>
                  <button onClick={handleAddManual} disabled={live.status !== 'done'}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-yellow-600 px-3 py-2 text-sm text-yellow-300 hover:bg-yellow-500/10 disabled:opacity-40">
                    <Star size={14} /> 新增自选持仓
                  </button>
                  <label className="flex w-full items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-600 bg-slate-800 px-2 py-1.5 text-xs text-slate-300 sm:w-auto">
                    持仓数量
                    <NHoldInput value={nHold} onCommit={changeNHold} />
                    <span className="text-slate-500">只</span>
                  </label>
                  <button onClick={handleReset}
                    className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-300 hover:bg-slate-800">
                    <Trash2 size={14} /> 重置
                  </button>
                </>
              )}
            </div>
          </div>

          {!account && (
            <p className="text-sm text-slate-400">
              点击"开始模拟"，系统将按当前 Top{nHold} 信号各用 1/{nHold} 资金虚拟建仓（已计佣金与印花税），之后每天打开页面自动按最新收盘价估值。持仓数量可在建仓后随时调整，下次调仓生效。
              {live.status === 'loading' ? ' 正在拉取行情，完成后即可建仓…' : !hasPrices ? ' 点击右上角"更新信号"后即可建仓。' : ''}
            </p>
          )}

          {account && !hasPrices && (
            <p className="text-sm text-slate-400">
              {live.status === 'loading' ? '正在拉取最新行情为持仓估值…' : '点击"更新信号"获取最新估值。'}
            </p>
          )}

          {account && hasPrices && live.status === 'done' && (() => {
            const v = valueAccount(account, live.prices)
            const curve = equityCurve(account, live.prices)
            const dayPnl = curve.length >= 2 ? curve[curve.length - 1].equity - curve[curve.length - 2].equity : 0
            // 已运行天数：按交易日从今天算起（含起始日），法定节假日以交易所公告为准
            const days = Math.max(1, tradingDaysBetween(account.startDate.slice(0, 10), todayStr) + 1)
            return (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                  <div className="min-w-0 rounded-lg bg-slate-800/80 p-3">
                    <div className="text-xs text-slate-400">总资产</div>
                    <div className="truncate text-lg font-bold" title={`总资产 ¥${v.total.toLocaleString()}`}>¥{v.total.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
                  </div>
                  <div className="min-w-0 rounded-lg bg-slate-800/80 p-3">
                    <div className="text-xs text-slate-400">可用余额</div>
                    <div className="truncate text-lg font-bold" title={`可用余额 ¥${v.cash.toLocaleString()}`}>¥{v.cash.toLocaleString(undefined, { maximumFractionDigits: 0 })}</div>
                  </div>
                  <div className="min-w-0 rounded-lg bg-slate-800/80 p-3">
                    <div className="text-xs text-slate-400">净利润</div>
                    <div className={`truncate text-lg font-bold ${v.pnl >= 0 ? 'text-red-400' : 'text-emerald-400'}`}
                      title={`净利润 ${v.pnl >= 0 ? '+' : ''}¥${v.pnl.toLocaleString(undefined, { maximumFractionDigits: 2 })} (${pct(v.pnlPct)})`}>
                      {v.pnl >= 0 ? '+' : ''}¥{v.pnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                    <div className={`text-xs ${v.pnl >= 0 ? 'text-red-400/70' : 'text-emerald-400/70'}`}>{pct(v.pnlPct)}</div>
                  </div>
                  <div className="min-w-0 rounded-lg bg-slate-800/80 p-3">
                    <div className="text-xs text-slate-400">今日盈亏</div>
                    <div className={`truncate text-lg font-bold ${dayPnl >= 0 ? 'text-red-400' : 'text-emerald-400'}`}
                      title={`今日盈亏 ${dayPnl >= 0 ? '+' : ''}¥${dayPnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}>
                      {dayPnl >= 0 ? '+' : ''}¥{dayPnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                  </div>
                  <div className="min-w-0 rounded-lg bg-slate-800/80 p-3">
                    <div className="text-xs text-slate-400">已运行</div>
                    <div className="truncate text-lg font-bold">{days} 天</div>
                    <div className="truncate text-xs text-slate-500" title={`模拟开始日期：${account.startDate}`}>始于 {account.startDate}</div>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-lg bg-slate-800/80 p-3">
                  <div className="mb-1 flex items-center justify-between text-xs text-slate-500">
                    <span>点击持仓行可查看该股走势图</span>
                    {quoteAt && <span className="font-mono text-emerald-400">行情实时刷新中(每60秒刷新一次，可手动点击更新信号刷新) · {quoteAt}</span>}
                  </div>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-700 text-left text-xs text-slate-400">
                        <th className="py-2 pr-3">持仓</th><th className="pr-3 text-right">股数</th>
                        <th className="pr-3 text-right">成本价</th><th className="pr-3 text-right">现价</th>
                        <th className="pr-3 text-right">市值</th><th className="pr-3 text-right">浮动盈亏</th><th className="text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v.holdings.map((h: any) => (
                        <tr key={h.code} className="cursor-pointer border-b border-slate-700/50 hover:bg-slate-700/30"
                          onClick={() => openChart(h.code, h.name)} title="点击查看走势图">
                          <td className="py-2 pr-3 font-medium">
                            {h.name} <span className="text-xs text-slate-500">{h.code}</span>
                            {h.manual && (
                              <span className="ml-1.5 rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-400" title="手动新增的自选持仓，非多因子模型信号，调仓时保留，风险请自行判断">自选</span>
                            )}
                          </td>
                          <td className="pr-3 text-right">{h.shares}</td>
                          <td className="pr-3 text-right">¥{h.cost.toFixed(2)}</td>
                          <td className="pr-3 text-right">¥{h.price.toFixed(2)}</td>
                          <td className="pr-3 text-right">¥{h.marketValue.toLocaleString(undefined, { maximumFractionDigits: 0 })}</td>
                          <td className={`pr-3 text-right font-semibold ${h.pnl >= 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                            {h.pnl >= 0 ? '+' : ''}¥{h.pnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ({pct(h.pnlPct)})
                          </td>
                          <td className="text-right">
                            <span className="flex items-center justify-end gap-1.5">
                              <button
                                onClick={e => { e.stopPropagation(); setCondForm({ code: h.code, name: h.name }) }}
                                title="为该持仓新建条件单（止盈/止损/到价买卖）"
                                className="rounded border border-slate-600 px-1.5 py-0.5 text-[10px] text-sky-300 hover:border-sky-500">
                                条件单
                              </button>
                              <button
                                onClick={e => { e.stopPropagation(); handleSell(h.code, h.name, h.pnlPct) }}
                                className={`rounded px-2 py-0.5 text-xs font-semibold ${
                                  h.pnlPct * 100 <= risk.stopLoss ? 'bg-emerald-500 text-white animate-pulse'
                                  : h.pnlPct * 100 >= risk.takeProfit ? 'bg-red-500 text-white'
                                  : 'border border-slate-600 text-slate-300 hover:bg-slate-700'}`}>
                                {h.pnlPct * 100 <= risk.stopLoss ? '止损卖出' : h.pnlPct * 100 >= risk.takeProfit ? '止盈卖出' : '卖出'}
                              </button>
                            </span>
                          </td>
                        </tr>
                      ))}
                      {v.holdings.length === 0 && (
                        <tr><td colSpan={7} className="py-3 text-center text-slate-500">全部资金闲置（个股均买不起100股）</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* 条件单（手动模拟盘）：待触发/已触发，交易时段内到价自动成交 */}
                <details className="rounded-lg bg-slate-800/60 p-3 text-sm" open={condOrders.some(o => o.status === 'pending')}>
                  <summary className="flex cursor-pointer items-center gap-2 text-slate-400">
                    条件单（待触发 {condOrders.filter(o => o.status === 'pending').length} / 共 {condOrders.length}）
                    <button onClick={e => { e.preventDefault(); setCondForm({ code: '', name: '' }) }}
                      className="ml-auto flex items-center gap-1 rounded border border-sky-600 px-2 py-0.5 text-[11px] text-sky-300 hover:bg-sky-500/10">
                      <ListPlus size={11} /> 新建条件单
                    </button>
                  </summary>
                  <div className="mt-2 space-y-1">
                    {condOrders.length === 0 && (
                      <p className="py-2 text-xs text-slate-500">暂无条件单。可在持仓行点「条件单」或此处新建；触发后自动按最新价成交并计入模拟盘（仅交易时段）。</p>
                    )}
                    {condOrders.map(o => (
                      <div key={o.id} className={`flex items-center gap-2 rounded px-2 py-1 text-xs ${o.status === 'pending' ? 'bg-slate-700/35' : 'bg-slate-800/10 opacity-70'}`}>
                        <span className={`shrink-0 rounded px-1 py-px text-[10px] ${
                          o.status === 'pending' ? 'bg-sky-500/20 text-sky-300' : o.status === 'triggered' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-600/40 text-slate-400'}`}>
                          {o.status === 'pending' ? '待触发' : o.status === 'triggered' ? '已成交' : '已作废'}
                        </span>
                        <span className="text-slate-300">{condDesc(o)}</span>
                        {o.triggeredAt && <span className="text-[10px] text-slate-500">{o.triggeredAt.slice(5, 16)}{o.fillPrice ? ` @ ¥${o.fillPrice.toFixed(2)}` : ''}</span>}
                        {o.note && <span className="text-[10px] text-amber-400/80">{o.note}</span>}
                        {o.status === 'pending' && (
                          <button onClick={() => {
                              const next = loadCondOrders(user ?? '').map(x => x.id === o.id ? { ...x, status: 'cancelled' as const, note: '手动撤销' } : x)
                              saveCondOrders(user ?? '', next); setCondOrders(next)
                              showToast('条件单已撤销')
                            }}
                            className="ml-auto shrink-0 rounded border border-slate-600 px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-amber-900/40 hover:text-amber-300">
                            撤销
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </details>

                {curve.length > 1 && (
                  <div className="equity-chart rounded-lg bg-slate-800/80 p-3">
                    <div className="mb-2 text-xs text-slate-400">账户净值（起步 ¥{account.initial.toLocaleString()}）</div>
                    <div className="h-48">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={curve}>
                          <defs>
                            {/* 流光渐变：一段高亮光带从左向右循环流动 */}
                            <linearGradient id="equityFlow" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="260" y2="0">
                              <stop offset="0" stopColor="#3b82f6" stopOpacity="1" />
                              <stop offset="0.5" stopColor="#eff6ff" />
                              <stop offset="1" stopColor="#3b82f6" stopOpacity="1" />
                              <animateTransform attributeName="gradientTransform" type="translate"
                                from="-260 0" to="1800 0" dur="3.2s" repeatCount="indefinite" />
                            </linearGradient>
                          </defs>
                          <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                          <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8' }} minTickGap={30} />
                          <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} domain={['auto', 'auto']} width={60} />
                          <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }}
                            formatter={(val: number) => [`¥${val.toLocaleString()}`, '总资产']} />
                          <ReferenceLine y={account.initial} stroke="#64748b" strokeDasharray="4 4" />
                          <Line type="monotone" dataKey="equity" stroke="url(#equityFlow)" dot={false}
                            strokeWidth={2.5} isAnimationActive animationDuration={1800} animationEasing="ease-out" />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}

                {account.trades.length > 0 && (
                  <details className="rounded-lg bg-slate-800/60 p-3 text-sm">
                    <summary className="cursor-pointer text-slate-400">成交记录（{account.trades.length} 笔）</summary>
                    <div className="mt-2 space-y-0.5">
                      {account.trades.map((t: any, i: number) => ({ t, i })).reverse().map(({ t, i }: any, row: number) => (
                        <div key={i}
                          className={`flex items-center gap-3 rounded px-2 py-1 text-xs ${row % 2 ? 'bg-slate-700/35' : 'bg-slate-800/10'} hover:bg-slate-700/50`}>
                          <span className="text-slate-500">{t.date}</span>
                          <span className={t.action === '买入' ? 'text-red-400' : t.action.includes('卖出') ? 'text-emerald-400' : 'text-slate-500'}>{t.action}</span>
                          {tradeTag(t)}
                          <span className="text-slate-300">{t.detail.replace('[自选] ', '').replace('[条件单] ', '')}</span>
                          {(t.action.includes('买入') || t.action.includes('卖出')) && (
                            <button onClick={() => handleUndoTrade(i)} title="撤销此笔交易，回滚资金与持仓"
                              className="ml-auto shrink-0 rounded border border-slate-600 px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-amber-900/40 hover:text-amber-300">
                              撤销
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
                {account.strategy && account.strategy !== strat && (
                  <div className="flex items-center gap-2 rounded-lg border border-violet-500/50 bg-violet-500/10 px-3 py-2 text-sm text-violet-300">
                    <Repeat size={15} /> 你当前查看的是「{STRATS.find(x => x.key === strat)?.name}」，
                    而模拟盘跟随的是「{STRATS.find(x => x.key === account.strategy)?.name}」。
                    点击"按最新信号调仓"可让模拟盘切换跟随当前策略。
                  </div>
                )}
                {/* 风控提醒 */}
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-slate-400">风控阈值：</span>
                  <label className="flex items-center gap-1 text-slate-300">
                    止损
                    <input value={risk.stopLoss} onChange={e => saveRisk({ ...risk, stopLoss: +e.target.value || 0 })}
                      className="w-14 rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-center outline-none" />%
                  </label>
                  <label className="flex items-center gap-1 text-slate-300">
                    止盈
                    <input value={risk.takeProfit} onChange={e => saveRisk({ ...risk, takeProfit: +e.target.value || 0 })}
                      className="w-14 rounded border border-slate-600 bg-slate-900 px-1 py-0.5 text-center outline-none" />%
                  </label>
                </div>
                {v.holdings.some(h => h.pnlPct * 100 <= risk.stopLoss) && (
                  <div className="flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
                    <ShieldAlert size={15} /> 止损提醒：{v.holdings.filter(h => h.pnlPct * 100 <= risk.stopLoss).map(h => `${h.name}(${pct(h.pnlPct)})`).join('、')} 已跌破止损线 {risk.stopLoss}%。风控纪律：点击持仓行的「止损卖出」离场，不要等到月末调仓
                  </div>
                )}
                {v.holdings.some(h => h.pnlPct * 100 >= risk.takeProfit) && (
                  <div className="flex items-center gap-2 rounded-lg border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                    <ShieldAlert size={15} /> 止盈提醒：{v.holdings.filter(h => h.pnlPct * 100 >= risk.takeProfit).map(h => `${h.name}(${pct(h.pnlPct)})`).join('、')} 已达到止盈线 +{risk.takeProfit}%。可点击「止盈卖出」落袋，或继续持有到月末调仓
                  </div>
                )}
                {nearMonthEnd && (
                  <div className="flex items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                    <ShieldAlert size={15} /> 临近月末：请在本月最后一个交易日收盘后，点击"按最新信号调仓"
                  </div>
                )}
                <div className="rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2 text-xs leading-relaxed text-sky-200/80">
                  <div>当前 <b>{y}年{mo + 1}月</b>，本月最后一个交易日预计为 <b className="text-amber-300">{lastTradeStr}</b>（按周末排除估算，法定节假日以交易所公告为准）。</div>
                  <div className="mt-1">每月最后一个交易日收盘后，等页面更新完信号，点"按最新信号调仓"即可。其余日子不需要任何操作。</div>
                  <div className="mt-1 font-mono text-sm font-bold text-red-400">现在时间：{nowTime.toLocaleString('zh-CN', { hour12: false })}</div>
                </div>
              </div>
            )
          })()}
        </section>

        {/* AI · 量化超短线（通栏，位于模拟盘下方） */}
        <section className="span-all rounded-xl border border-blue-500/40 bg-blue-500/10 p-5">
          <ErrorBoundary name="AI · 量化超短线">
          <AgentPanel
            user={user}
            openChart={openChart}
            showToast={showToast}
            setDlg={setDlg}
            dlgInput={dlgInput}
            setDlgInput={setDlgInput}
            dlgInput2={dlgInput2}
            setDlgInput2={setDlgInput2}
          />
          </ErrorBoundary>
        </section>

        {/* AI · 策略短线（通栏，位于 AI 量化超短线下方） */}
        <section className="span-all rounded-xl border border-blue-500/40 bg-blue-500/10 p-5">
          <ErrorBoundary name="AI · 策略短线">
          <StratPanel
            user={user}
            openChart={openChart}
            showToast={showToast}
            setDlg={setDlg}
            setDlgInput={setDlgInput}
            signals={signals}
            prices={live.status === 'done' ? live.prices : {}}
            hasPrices={hasPrices}
            poolStocks={poolStocks}
            poolName={POOLS.find(p => p.id === pool)?.name ?? ''}
          />
          </ErrorBoundary>
        </section>

        {/* 策略表现对比（通栏，位于 AI 策略短线下方） */}
        <section className="span-all rounded-xl border border-slate-700/60 bg-slate-800/60 p-5">
          <ErrorBoundary name="策略表现对比">
          <ComparePanel user={user} />
          </ErrorBoundary>
        </section>

        {/* Fund flow monitor */}
        <section className="rounded-xl border border-violet-500/40 bg-violet-500/10 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="flex items-center gap-2 font-semibold text-violet-300">
              <Radar size={18} /> 大资金监控 · {{ in: '主力资金净流入排行', out: '主力资金净流出排行', sector: '板块热点', north: '北向资金', lhb: '龙虎榜' }[flowTab]}
              {(flowTab === 'in' || flowTab === 'out') && <span className="rounded bg-violet-500/20 px-2 py-0.5 text-xs">每60秒自动刷新</span>}
              {(flowTab === 'in' || flowTab === 'out') && flow.source && <span className="rounded bg-slate-700/60 px-2 py-0.5 text-xs text-slate-300">数据源：{flow.source}</span>}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {([['in', '净流入榜'], ['out', '净流出榜'], ['sector', '板块热点'], ['north', '北向资金'], ['lhb', '龙虎榜']] as const).map(([k, label]) => (
                <button key={k} onClick={() => setFlowTab(k)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${flowTab === k ? 'bg-violet-500 text-white' : 'border border-slate-600 text-slate-300'}`}>
                  {label}
                </button>
              ))}
              {(flowTab === 'in' || flowTab === 'out') && <span className="text-xs text-slate-400">{flow.at && `更新于 ${flow.at}`}</span>}
            </div>
          </div>
          {flowTab === 'sector' ? <SectorHotspot openChart={openChart} />
            : flowTab === 'north' ? <NorthPanel />
            : flowTab === 'lhb' ? <ErrorBoundary name="龙虎榜"><LhbPanel openChart={openChart} /></ErrorBoundary>
            : flow.loading && flow.in.length === 0 ? (
            <p className="text-sm text-slate-400">正在拉取资金流数据…</p>
          ) : (flowTab === 'in' ? flow.in : flow.out).length === 0 ? (
            <p className="text-sm text-slate-400">
              暂未获取到资金流数据（数据源可能限流），
              <button onClick={loadFlow} className="ml-1 rounded bg-violet-500/30 px-2 py-0.5 text-xs text-violet-200 hover:bg-violet-500/50">点击重试</button>
            </p>
          ) : (
            <div className="max-h-[480px] overflow-auto rounded-lg bg-slate-800/80">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-800">
                  <tr className="border-b border-slate-700 text-left text-xs text-slate-400">
                    <th className="py-2 pl-3 pr-2">#</th><th className="pr-3">名称</th>
                    <th className="pr-3 text-right">最新价</th><th className="pr-3 text-right">涨跌幅</th>
                    <th className="pr-3 text-right">主力净流入</th><th className="pr-3 text-right">主力净占比</th>
                    <th className="pr-3 text-right">
                      <span className="group relative inline-flex items-center gap-1">
                        超大单
                        <span className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center rounded-full border border-slate-500 text-[9px] text-slate-400">?</span>
                        <span className="pointer-events-none absolute right-0 top-full z-20 mt-1 hidden w-56 rounded-lg border border-slate-600 bg-slate-900 p-3 text-left text-xs font-normal leading-relaxed text-slate-300 shadow-xl group-hover:block">
                          <b className="text-violet-300">超大单</b>：单笔成交额 ≥100万元 的委托单，通常代表机构、游资等大资金。<br />
                          净流入 = 主动买入额 − 主动卖出额。<b>为正</b>：超大单在净买入，大资金进场；<b>为负</b>：超大单在净卖出，大资金撤离或出货。
                        </span>
                      </span>
                    </th>
                    <th className="pr-3 text-right">
                      <span className="group relative inline-flex items-center gap-1">
                        大单
                        <span className="inline-flex h-3.5 w-3.5 cursor-help items-center justify-center rounded-full border border-slate-500 text-[9px] text-slate-400">?</span>
                        <span className="pointer-events-none absolute right-0 top-full z-20 mt-1 hidden w-56 rounded-lg border border-slate-600 bg-slate-900 p-3 text-left text-xs font-normal leading-relaxed text-slate-300 shadow-xl group-hover:block">
                          <b className="text-violet-300">大单</b>：单笔成交额 20万–100万元 的委托单，介于机构与大户之间。<br />
                          为负说明大单资金在净卖出。<br />主力净流入 = 超大单 + 大单，榜单按合计值排序，所以分项可能一正一负——两个分项同号为正说明大资金一致做多；一正一负说明大资金内部存在分歧，需谨慎看待。
                        </span>
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {(flowTab === 'in' ? flow.in : flow.out).map((f, i) => (
                    <tr key={f.code} className="cursor-pointer border-b border-slate-700/50 hover:bg-slate-700/30"
                      onClick={() => openChart(f.code, f.name)} title="点击查看走势图">
                      <td className="py-2 pl-3 pr-2 text-slate-500">{i + 1}</td>
                      <td className="pr-3 font-medium">{f.name} <span className="text-xs text-slate-500">{f.code}</span></td>
                      <td className="pr-3 text-right">¥{f.price}</td>
                      <td className={`pr-3 text-right ${f.pct >= 0 ? 'text-red-400' : 'text-emerald-400'}`}>{pct(f.pct / 100)}</td>
                      <td className={`pr-3 text-right font-semibold ${f.mainNet >= 0 ? 'text-red-400' : 'text-emerald-400'}`}>{yi(f.mainNet)}</td>
                      <td className="pr-3 text-right text-slate-300">{f.mainPct?.toFixed(1)}%</td>
                      <td className={`pr-3 text-right ${f.superNet >= 0 ? 'text-red-300' : 'text-emerald-300'}`}>{yi(f.superNet)}</td>
                      <td className={`pr-3 text-right ${f.bigNet >= 0 ? 'text-red-300' : 'text-emerald-300'}`}>{yi(f.bigNet)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(flowTab === 'in' || flowTab === 'out') && (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-violet-200/70">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            "主力净流入"是数据商按单笔成交金额划分大单推算的，并非真实机构账户数据，仅作情绪参考；大资金流入不代表会上涨，请勿据此单独决策。非交易时段显示的是最近一个交易日的收盘数据。
          </p>
          )}
        </section>

        {/* Today's action */}
        <section className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5">
          <div className="flex items-center gap-2 mb-3">
            <ShoppingCart size={18} className="text-amber-400" />
            <h2 className="font-semibold text-amber-300">
              {account ? '当前持仓（与模拟盘同步）' : `当前持仓信号（${dataDate} · 月末调仓）`}
            </h2>
          </div>
          {account && hasPrices && live.status === 'done' ? (() => {
            const v = valueAccount(account, live.prices)
            return (
              <div className="grid gap-3 md:grid-cols-3">
                {v.holdings.map((h: any, i: number) => (
                  <div key={h.code} className="cursor-pointer rounded-lg bg-slate-800/80 border border-slate-700 p-4 hover:border-amber-500/50"
                    onClick={() => openChart(h.code, h.name)} title="点击查看走势图">
                    <div className="flex items-baseline justify-between">
                      <span className="text-lg font-bold">
                        {i + 1}. {h.name}
                        {h.manual && <span className="ml-1.5 rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-400" title="手动新增的自选持仓，非多因子模型信号，风险请自行判断">自选</span>}
                      </span>
                      <span className="text-xs text-slate-400">{h.code}</span>
                    </div>
                    <div className="mt-2 text-sm text-slate-300">
                      {h.shares}股 · 成本 ¥{h.cost.toFixed(2)} · 现价 <span className="font-semibold text-slate-100">¥{h.price.toFixed(2)}</span>
                    </div>
                    <div className={`mt-2 text-sm font-medium ${h.pnl >= 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                      浮动盈亏 {h.pnl >= 0 ? '+' : ''}¥{h.pnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}（{pct(h.pnlPct)}）
                    </div>
                  </div>
                ))}
                {v.holdings.length === 0 && <p className="text-sm text-slate-400">模拟盘当前无持仓（全部资金闲置）。</p>}
              </div>
            )
          })() : (
          <div className="grid gap-3 md:grid-cols-3">
            {picks.map((t, i) => (
              <div key={t.code} className="rounded-lg bg-slate-800/80 border border-slate-700 p-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-lg font-bold">{i + 1}. {t.name}</span>
                  <span className="text-xs text-slate-400">{t.code}</span>
                </div>
                <div className="mt-2 text-sm text-slate-300">
                  现价 <span className="font-semibold text-slate-100">¥{t.price}</span>
                  <span className="mx-2 text-slate-600">|</span>
                  100股 ¥{t.lotCost.toLocaleString()}
                </div>
                <div className={`mt-2 text-sm font-medium ${t.shares >= 100 ? 'text-red-400' : 'text-slate-500'}`}>
                  {(() => { const sh = Math.floor(budget / (t.lotCost * 1.00025)) * 100
                    return sh >= 100 ? `建议买入 ${sh} 股（约 ¥${(sh * t.price).toLocaleString()}）` : '1/3仓位买不起100股，跳过' })()}
                </div>
              </div>
            ))}
          </div>
          )}
          <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-200/70">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            {account
              ? '此处与模拟盘持仓实时同步，点击卡片可查看走势图。标红「自选」的持仓为手动新增，非多因子模型信号，请自行斟酌风险，「自选」的持仓不做数据分析统计。'
              : '信号仅在每月最后一个交易日收盘后生效，其余时间看到的排名变化不需要操作。历史最大回撤 -44%，请只用闲钱，先用模拟盘验证。'}
          </p>
        </section>

        {/* Strategy selector */}
        <section className="grid gap-3 md:grid-cols-3">
          {STRATS.map(st => (
            <button key={st.key} onClick={() => switchStrat(st.key)}
              className={`rounded-xl border p-4 text-left transition ${strat === st.key ? 'border-red-500 bg-red-500/10' : 'border-slate-700 bg-slate-800/60 hover:border-slate-500'}`}>
              <div className="flex items-center justify-between">
                <span className="font-semibold">{st.name}</span>
                {strat === st.key && <span className="rounded bg-red-500/20 px-2 py-0.5 text-xs text-red-300">当前</span>}
              </div>
              <div className="mt-1 text-xs text-slate-400">{st.desc}</div>
              <div className={`mt-2 text-lg font-bold ${d.strategies[st.key].summary.totalReturn >= 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                {pct(d.strategies[st.key].summary.totalReturn)}
                <span className="ml-1 text-xs font-normal text-slate-500">回测累计</span>
              </div>
            </button>
          ))}
        </section>

        {/* Stats */}
        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatCard label={`累计收益(${STRATS.find(x=>x.key===strat)?.name})`} value={pct(s.totalReturn)} sub={`沪深300 同期 ${pct(b.totalReturn)}`} up={s.totalReturn > 0} />
          <StatCard label="年化收益" value={pct(s.annReturn)} sub={`沪深300 ${pct(b.annReturn)}`} up={s.annReturn > 0} />
          <StatCard label="2026年至今" value={pct(s.ytd)} sub={`沪深300 ${pct(b.ytd)}`} up={s.ytd > 0} />
          <StatCard label="最大回撤" value={pct(s.maxDrawdown)} sub={`沪深300 ${pct(b.maxDrawdown)}`} up={false} />
        </section>

        {/* NAV curve */}
        <section className="rounded-xl border border-slate-700/60 bg-slate-800/60 p-5">
          <h2 className="mb-4 flex items-center gap-2 font-semibold">
            <TrendingUp size={18} className="text-red-400" /> 净值曲线（1元起步 · 回测截至{d.asOf}）
          </h2>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={curveData}>
                <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#94a3b8' }} minTickGap={60} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} domain={[0, 'auto']} />
                <Tooltip
                  contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }}
                  formatter={(v: number, name: string) => [v.toFixed(2), name === 'nav' ? '策略' : '沪深300']}
                />
                <Legend formatter={(v) => (v === 'nav' ? '策略' : '沪深300')} />
                <Line type="monotone" dataKey="nav" stroke="#f87171" dot={false} strokeWidth={2} />
                <Line type="monotone" dataKey="bench" stroke="#60a5fa" dot={false} strokeWidth={1.5} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Yearly bar */}
        <section className="rounded-xl border border-slate-700/60 bg-slate-800/60 p-5">
          <h2 className="mb-4 flex items-center gap-2 font-semibold">
            <TrendingDown size={18} className="text-sky-400" /> 分年度收益对比
            <span className="group relative inline-flex items-center">
              <span className="inline-flex h-4 w-4 cursor-help items-center justify-center rounded-full border border-slate-500 text-[10px] text-slate-400">?</span>
              <span className="pointer-events-none absolute left-0 top-full z-20 mt-1 hidden w-80 rounded-lg border border-slate-600 bg-slate-900 p-3 text-xs font-normal leading-relaxed text-slate-300 shadow-xl group-hover:block">
                每根柱子 = 该年度策略（红）与沪深300（蓝）各自的全年涨跌幅。<br /><br />
                <b className="text-sky-300">为什么2020年特别高？</b><br />
                ① 2020年市场风格恰好配合反转+冷门股因子；<br />
                ② 幸存者偏差：回测用今天的成分股回看历史，事后大涨的股票被"提前选中"，高估了当年收益；<br />
                ③ 此后简单因子被大量量化产品使用而失效，超额收益递减。<br /><br />
                读法：别只看累计收益，分年度才能看出策略是"持续有效"还是"某年运气"。
              </span>
            </span>
            <span className="text-xs font-normal text-amber-400/80">（超额主要来自2020年）</span>
          </h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={yearlyData.map(y => ({ year: y.year, 策略: +(y.strategy * 100).toFixed(1), 沪深300: +(y.bench * 100).toFixed(1) }))}>
                <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                <XAxis dataKey="year" tick={{ fontSize: 12, fill: '#94a3b8' }} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} unit="%" />
                <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }} formatter={(v: number) => [`${v}%`]} />
                <Legend />
                <ReferenceLine y={0} stroke="#64748b" />
                <Bar dataKey="策略" fill="#f87171" radius={[3, 3, 0, 0]} />
                <Bar dataKey="沪深300" fill="#60a5fa" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Ranking table */}
        <section className="rounded-xl border border-slate-700/60 bg-slate-800/60 p-5">
          <h2 className="mb-3 font-semibold">
            因子打分排行榜 Top 15（{dataDate}）
            {isLive && <span className="ml-2 rounded bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-400">实时计算</span>}
          </h2>
          {/* 基本面排雷开关组（按用户持久化；开启后在信号与选股结果中过滤） */}
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-slate-700/60 bg-slate-900/40 px-3 py-2 text-xs text-slate-400">
            <span className="flex items-center gap-1 font-medium text-slate-300">
              <ShieldAlert size={13} className="text-amber-400" /> 排雷
            </span>
            <label className="flex cursor-pointer items-center gap-1.5" title="按名称排除 ST、*ST、退市整理期股票">
              <input type="checkbox" checked={mineCfg.st} onChange={() => toggleMine('st')} className="accent-red-500" />
              排除ST/退市
            </label>
            <label className="flex cursor-pointer items-center gap-1.5" title="排除未来 30 天内有限售股解禁的股票（东财解禁报表，按日更新）">
              <input type="checkbox" checked={mineCfg.lift} onChange={() => toggleMine('lift')} className="accent-red-500" />
              排除近30天解禁
            </label>
            <label className="flex items-center gap-1.5 opacity-50" title="东财公开减持报表接口暂不可用，该过滤器暂降级，找到可用数据源后启用">
              <input type="checkbox" checked={mineCfg.holderReduce && HOLDER_REDUCE_AVAILABLE} disabled={!HOLDER_REDUCE_AVAILABLE} className="accent-red-500" />
              排除大股东减持<span className="text-slate-500">（数据源暂不可用）</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5" title="排除近半年发布业绩预亏/预降公告的股票（东财业绩预告报表，按日更新）">
              <input type="checkbox" checked={mineCfg.predict} onChange={() => toggleMine('predict')} className="accent-red-500" />
              排除业绩预亏/预降
            </label>
            {mine.removed > 0 && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">已过滤 {mine.removed} 只</span>
            )}
            {mineErr && <span className="text-slate-500">{mineErr}数据源加载失败，对应过滤暂未生效</span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-700 text-left text-xs text-slate-400">
                  <th className="py-2 pr-3">#</th><th className="pr-3">代码</th><th className="pr-3">名称</th>
                  <th className="pr-3 text-right">现价</th><th className="pr-3 text-right">综合分</th>
                  <th className="pr-3 text-right">100股金额</th><th className="text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {signals.map((g, i) => (
                  <tr key={g.code}
                    onClick={() => { if (live.status === 'done' && live.factors[g.code]) setFocus(live.factors[g.code]) }}
                    className={`border-b border-slate-800 cursor-pointer hover:bg-slate-700/30 ${posMap.has(g.code) || (!account && pickCodes.has(g.code)) ? 'bg-red-500/5' : (account && pickCodes.has(g.code) ? 'bg-sky-500/10' : '')}`}
                    title="点击查看因子拆解">
                    <td className="py-2 pr-3 text-slate-400">{i + 1}</td>
                    <td className="pr-3 text-slate-400">{g.code}</td>
                    <td className="pr-3 font-medium">
                      <button onClick={e => { e.stopPropagation(); openChart(g.code, g.name) }}
                        className="text-slate-100 hover:text-blue-300 hover:underline" title="点击查看个股详情">
                        {g.name}
                      </button>
                    </td>
                    <td className="pr-3 text-right">¥{g.price}</td>
                    <td className="pr-3 text-right text-red-300">{g.score}</td>
                    <td className="pr-3 text-right">¥{g.lotCost.toLocaleString()}</td>
                    <td className={`text-right text-xs ${posMap.has(g.code) || (!account && pickCodes.has(g.code)) ? 'text-red-400 font-semibold' : (account && pickCodes.has(g.code) ? 'text-sky-400 font-semibold' : 'text-slate-600')}`}>
                      <span className="inline-flex items-center justify-end gap-1.5">
                        <button onClick={e => { e.stopPropagation(); openAlerts({ code: g.code, name: g.name }) }}
                          className="text-slate-500 hover:text-blue-300" title="设置盯盘提醒">
                          <Bell size={13} />
                        </button>
                        {account
                          ? (posMap.has(g.code) ? `持有 ${posMap.get(g.code)}股` : (pickCodes.has(g.code) ? '建议买入' : '备选'))
                          : (pickCodes.has(g.code) ? `持有 ${Math.floor(budget / (g.lotCost * 1.00025)) * 100}股` : (g.shares >= 100 ? '备选' : '资金不足'))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* History */}
        <section className="rounded-xl border border-slate-700/60 bg-slate-800/60 p-5">
          <h2 className="mb-4 flex items-center gap-2 font-semibold">
            <History size={18} className="text-slate-400" /> 近12次调仓记录
          </h2>
          <div className="grid gap-2 md:grid-cols-2">
            {d.history.slice().reverse().map(h => (
              <div key={h.date} className="flex items-start gap-3 rounded-lg bg-slate-900/60 px-3 py-2 text-sm">
                <span className="shrink-0 text-slate-400">{h.date}</span>
                <span>{h.stocks.join('、')}</span>
              </div>
            ))}
          </div>
        </section>

        {/* 全局消息（antd message 风格） */}
        {toast && (
          <div className="fixed left-1/2 top-4 z-[70] -translate-x-1/2">
            <div className={`flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm shadow-2xl ${
              toast.type === 'success'
                ? 'border-emerald-500/50 bg-slate-800 text-emerald-300'
                : 'border-amber-500/50 bg-slate-800 text-amber-300'}`}>
              {toast.type === 'success'
                ? <CheckCircle2 size={16} className="text-emerald-400" />
                : <AlertTriangle size={16} className="text-amber-400" />}
              {toast.msg}
            </div>
          </div>
        )}

        {/* 通用对话框 */}
        {dlg && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" onClick={() => setDlg(null)}>
            <div className="w-full max-w-sm rounded-2xl border border-slate-600 bg-slate-800 p-6 shadow-2xl" onClick={e => e.stopPropagation()}>
              <h3 className={`text-lg font-bold ${dlg.danger ? 'text-rose-400' : 'text-slate-100'}`}>{dlg.title}</h3>
              {dlg.body && <p className="mt-2 text-sm leading-relaxed text-slate-400">{dlg.body}</p>}
              {dlg.input && (
                <input
                  autoFocus
                  defaultValue={dlg.input.value}
                  onChange={e => setDlgInput(e.target.value)}
                  placeholder={dlg.input.placeholder}
                  className="mt-4 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500"
                />
              )}
              {dlg.input2 && (
                <input
                  defaultValue={dlg.input2.value}
                  onChange={e => setDlgInput2(e.target.value)}
                  placeholder={dlg.input2.placeholder}
                  className="mt-2 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500"
                />
              )}
              <div className="mt-5 flex justify-end gap-2">
                <button onClick={() => setDlg(null)}
                  className="rounded-lg border border-slate-600 px-4 py-2 text-sm text-slate-300 hover:bg-slate-700">取消</button>
                <button
                  onClick={() => { const v = dlgInput, v2 = dlgInput2; setDlg(null); dlg.onOk(v, v2) }}
                  className={`rounded-lg px-4 py-2 text-sm font-semibold text-white ${dlg.danger ? 'bg-rose-500 hover:bg-rose-600' : 'bg-sky-600 hover:bg-sky-700'}`}>
                  {dlg.okText ?? '确定'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 个股详情弹窗（全站统一入口） */}
        {detailStock && (
          <StockDetail
            code={detailStock.code}
            name={detailStock.name}
            factor={live.status === 'done' ? (live.factors[detailStock.code] ?? null) : null}
            flow={[...flow.in, ...flow.out].find(f => f.code === detailStock.code) ?? null}
            onClose={() => setDetailStock(null)}
            onAddWatch={addWatchCode}
            onOpenAlert={(code, name) => { setDetailStock(null); openAlerts({ code, name }) }}
            onOpenCond={(code, name) => { setDetailStock(null); setCondForm({ code, name }) }}
            showToast={showToast}
          />
        )}

        {/* 盯盘提醒中心 */}
        {alertsOpen && (
          <AlertsCenter
            user={user}
            prefill={alertPrefill}
            onClose={() => { setAlertsOpen(false); setAlertPrefill(null) }}
            showToast={showToast}
          />
        )}

        {/* 条件单创建表单 */}
        {condForm && (
          <CondOrderForm
            user={user}
            prefill={condForm.code ? condForm : null}
            hasAccount={!!account}
            onClose={() => setCondForm(null)}
            onCreated={() => setCondOrders(loadCondOrders(user))}
            showToast={showToast}
          />
        )}

        {/* Factor breakdown modal */}
        {focus && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setFocus(null)}>
            <div className="w-full max-w-md rounded-2xl border border-slate-600 bg-slate-800 p-6" onClick={e => e.stopPropagation()}>
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-lg font-bold">{focus.name} <span className="text-sm font-normal text-slate-400">{focus.code}</span></h3>
                <button onClick={() => setFocus(null)} className="text-slate-400 hover:text-slate-200"><X size={18} /></button>
              </div>
              <div className="mb-3 flex items-baseline gap-2 text-sm">
                <span className="text-slate-400">现价 ¥{focus.price.toFixed(2)}</span>
                <span className="ml-auto">综合分 <b className="text-red-400">{focus.total}</b></span>
              </div>
              <div className="space-y-3">
                {([
                  { k: 'rev', label: '短期反转(20日)', raw: pct(focus.raw.rev20), hint: '近期跌得多加分' },
                  { k: 'mom', label: '中期动量(60日)', raw: pct(focus.raw.mom60), hint: '趋势强加分' },
                  { k: 'vol', label: '低波动(60日)', raw: (focus.raw.vol60 * 100).toFixed(1) + '%', hint: '波动小加分' },
                  { k: 'amt', label: '低成交量(20日)', raw: (focus.raw.amt20 / 1e4).toFixed(0) + '万股', hint: '越冷门加分' },
                ] as const).map(f => {
                  const v = focus.parts[f.k]
                  const width = Math.min(100, Math.abs(v) * 25)
                  return (
                    <div key={f.k}>
                      <div className="flex justify-between text-xs">
                        <span className="text-slate-300">{f.label} <span className="text-slate-500">({f.hint})</span></span>
                        <span className={v >= 0 ? 'text-red-400' : 'text-emerald-400'}>{v >= 0 ? '+' : ''}{v} 分 · 原始值 {f.raw}</span>
                      </div>
                      <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-700">
                        <div className={`h-full rounded-full ${v >= 0 ? 'bg-red-400' : 'bg-emerald-400'}`} style={{ width: `${width}%` }} />
                      </div>
                    </div>
                  )
                })}
              </div>
              <p className="mt-4 text-xs text-slate-500">各项因子得分相加 = 综合分，分数越高排名越靠前。负分表示该项拖累了排名。</p>
            </div>
          </div>
        )}

        {/* Market news */}
        <section className="rounded-xl border border-teal-500/40 bg-teal-500/10 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="flex items-center gap-2 font-semibold text-teal-300">
              <Newspaper size={18} /> 市场快讯 · 财经时政
              <span className="rounded bg-teal-500/20 px-2 py-0.5 text-xs">每2分钟自动刷新</span>
            </h2>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">{news.at && `更新于 ${news.at}`}</span>
              <button onClick={() => loadNews(1)}
                className="flex items-center gap-1 rounded-lg border border-teal-600/50 px-2.5 py-1 text-xs text-teal-300 hover:bg-teal-500/10">
                <RefreshCw size={11} /> 手动更新
              </button>
            </div>
          </div>
          {news.loading && news.list.length === 0 ? (
            <p className="text-sm text-slate-400">正在拉取快讯…</p>
          ) : (
            <>
              <div className="max-h-96 space-y-1 overflow-y-auto pr-1 rounded-lg bg-slate-800/80 p-3">
                {news.list.map((n, i) => (
                  <div key={i} className="flex gap-3 border-b border-slate-700/40 py-2 text-sm last:border-0">
                    <span className="shrink-0 font-mono text-xs leading-6 text-teal-400/80">{n.time}</span>
                    <span className="leading-6 text-slate-200">{n.text}</span>
                  </div>
                ))}
              </div>
              <div className="mt-3 text-center">
                <button onClick={() => loadNews(news.page + 1, true)}
                  className="rounded-lg border border-teal-600/50 px-4 py-1.5 text-xs text-teal-300 hover:bg-teal-500/10">
                  加载更早的快讯
                </button>
              </div>
            </>
          )}
        </section>

        {/* Watchlist */}
        <section className="rounded-xl border border-yellow-500/40 bg-yellow-500/10 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="flex items-center gap-2 font-semibold text-yellow-300">
              <Star size={18} /> 自选股监控
              <span className="rounded bg-yellow-500/20 px-2 py-0.5 text-xs">每60秒刷新</span>
            </h2>
            <div className="flex items-center gap-2">
              <input value={watchInput} onChange={e => setWatchInput(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                placeholder="6位代码 如600905"
                className="w-40 rounded-lg border border-slate-600 bg-slate-900 px-3 py-1.5 text-sm outline-none focus:border-yellow-500"
                onKeyDown={e => e.key === 'Enter' && addWatch()} />
              <button onClick={addWatch}
                className="rounded-lg bg-yellow-500 px-3 py-1.5 text-xs font-semibold text-slate-900 hover:bg-yellow-400">添加</button>
            </div>
          </div>
          {watch.length === 0 ? (
            <p className="text-sm text-slate-400">还没有自选股。输入6位股票代码添加，支持沪深A股（不限于沪深300）。</p>
          ) : (
            <div className="overflow-x-auto rounded-lg bg-slate-800/80">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-700 text-left text-xs text-slate-400">
                    <th className="py-2 pl-3 pr-3">代码</th><th className="pr-3">名称</th>
                    <th className="pr-3 text-right">最新价</th><th className="pr-3 text-right">涨跌幅</th><th className="pr-3 text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {watch.map(c => {
                    const q = watchQuotes[c]
                    return (
                      <tr key={c} className="cursor-pointer border-b border-slate-700/50 hover:bg-slate-700/30"
                        onClick={() => openChart(c, q?.name ?? c)} title="点击查看走势图">
                        <td className="py-2 pl-3 pr-3 text-slate-400">{c}</td>
                        <td className="pr-3 font-medium">{q ? q.name : '…'}</td>
                        <td className="pr-3 text-right">{q ? `¥${q.price}` : '…'}</td>
                        <td className={`pr-3 text-right ${q && q.pct >= 0 ? 'text-red-400' : 'text-emerald-400'}`}>{q ? pct(q.pct / 100) : '…'}</td>
                        <td className="pr-3 text-right">
                          <span className="inline-flex items-center gap-2">
                            <button onClick={e => { e.stopPropagation(); openAlerts({ code: c, name: q?.name ?? c }) }}
                              className="text-slate-500 hover:text-blue-300" title="设置盯盘提醒">
                              <Bell size={13} />
                            </button>
                            <button onClick={e => { e.stopPropagation(); removeWatch(c) }} className="text-slate-500 hover:text-rose-400"><X size={14} /></button>
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Disclaimer */}
        <footer className="rounded-xl border border-slate-700 bg-slate-800/40 p-4 text-xs leading-relaxed text-slate-400">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-300">
            <Info size={13} /> 模型说明与风险提示
          </div>
          因子：20日反转 + 60日动量 + 60日低波动 + 20日低成交量，等权合成打分，每月末调仓，已计佣金万2.5与卖出印花税0.05%。
          实时信号在你的浏览器中直接计算（行情数据源：腾讯财经；资金流向数据：东方财富），不经过任何服务器。
          回测含幸存者偏差（以当前沪深300成分股回看历史），实盘收益可能低于回测；历史业绩不代表未来表现。
          本面板仅为量化研究演示，不构成投资建议；股市有风险，请先用模拟盘验证至少3个月。
        </footer>
      </div>
    </div>
  )
}
