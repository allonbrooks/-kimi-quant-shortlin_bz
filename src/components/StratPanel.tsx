// AI · 策略短线（模拟）面板
// 用户从策略库勾选策略，每个策略在自己的交易时间窗口内用多因子信号自动开平仓；
// 无合格标的坚决不开仓并写日志说明原因，全程日志可审计。风格与 AgentPanel 保持一致。
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Bot, Play, Pause, Settings2, RotateCcw, PlusCircle, MinusCircle,
  ChevronDown, ChevronUp, ScanLine, X, Eraser, Trash2, Flame,
  ShieldAlert, AlertTriangle, FlaskConical,
} from 'lucide-react'
import {
  loadStratAccount, saveStratAccount, resetStratAccount,
  loadStratRunning, saveStratRunning, openStratAccount, adjustStratCash,
  runStratScan, valueStrat, evalStratRisk,
  loadStratAiCfg, saveStratAiCfg, DEFAULT_STRAT_AI_CFG,
} from '../lib/stratEngine'
import type { StratAccount, StratVal, StratTrade, StratMarket, StratAiCfg } from '../lib/stratEngine'
import {
  STRATEGIES, loadStratCfg, saveStratCfg, effectiveParams, defaultParams,
} from '../lib/strategies'
import { scanFirstboard } from '../lib/firstboard'
import { scanPullbackGun } from '../lib/pullbackgun'
import { scanSingleYang } from '../lib/singleyang'
import { scanTrendPack } from '../lib/trendpack'
import { scanWeakToStrong } from '../lib/weaktostrong'
import { fetchSentiment, type SentimentInfo } from '../lib/sentiment'
import type { StratCfg, StrategyParams, RiskLevel } from '../lib/strategies'
import { inTradingSession, agentFmtTime } from '../lib/agent'
import { fetchUlistQuotes } from '../lib/fundflow'
import { fetchBatchQuotes } from '../lib/watchlist'
import type { LiveData, LiveSignal } from '../lib/live'
import { recordSnap } from '../lib/snapshot'
import BacktestCenter from './BacktestCenter'

const money = (v: number) => `¥${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pct = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}%`
const pnlCls = (v: number) => v >= 0 ? 'text-red-400' : 'text-emerald-400'
const fmtInterval = (sec: number) => sec >= 60 ? `每 ${sec % 60 === 0 ? sec / 60 : (sec / 60).toFixed(1)} 分钟` : `每 ${sec} 秒`

// 风险等级色标：低=绿、中低=青、中=琥珀、中高=橙、高=红
const RISK_CLS: Record<RiskLevel, string> = {
  低: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  中低: 'border-teal-500/40 bg-teal-500/10 text-teal-300',
  中: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  中高: 'border-orange-500/40 bg-orange-500/10 text-orange-300',
  高: 'border-red-500/40 bg-red-500/10 text-red-300',
}
// 策略彩色 tag（持仓/成交记录/日志标注所属策略）
const TAG_CLS: Record<string, string> = {
  overnight: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  breakout: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
  pullback: 'border-teal-500/40 bg-teal-500/10 text-teal-300',
  reversal: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  leader: 'border-red-500/40 bg-red-500/10 text-red-300',
  firstboard: 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300',
  pullbackgun: 'border-orange-500/40 bg-orange-500/10 text-orange-300',
  singleyang: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
  trendpack: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
  weaktostrong: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
}
const StratTag = ({ id, name }: { id: string; name: string }) => (
  <span className={`shrink-0 rounded border px-1 py-px text-[10px] ${TAG_CLS[id] ?? 'border-slate-500/40 bg-slate-500/10 text-slate-300'}`}>
    {name}
  </span>
)

interface Props {
  user: string
  openChart: (code: string, name: string) => void
  showToast: (msg: string, type?: 'info' | 'success') => void
  setDlg: (d: any) => void
  setDlgInput: (s: string) => void
  signals: LiveSignal[]
  prices: LiveData['prices']
  hasPrices: boolean
  poolStocks: { code: string; name: string }[]
  poolName: string
}

export default function StratPanel({ user, openChart, showToast, setDlg, setDlgInput, signals, prices, hasPrices, poolStocks, poolName }: Props) {
  const [account, setAccount] = useState<StratAccount | null>(() => loadStratAccount(user))
  const [cfg, setCfg] = useState<StratCfg>(() => loadStratCfg(user))
  const [aiCfg, setAiCfg] = useState<StratAiCfg>(() => loadStratAiCfg(user))
  const [running, setRunning] = useState(() => loadStratRunning(user))
  const [quotes, setQuotes] = useState<Record<string, { price: number; prevClose?: number }>>({})
  const [tab, setTab] = useState<'trades' | 'logs'>('trades')
  const [logOpen, setLogOpen] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [lastScan, setLastScan] = useState('')
  const [capitalInput, setCapitalInput] = useState('100000')
  const [settingsFor, setSettingsFor] = useState<string | null>(null)
  const [showAiSettings, setShowAiSettings] = useState(false)
  const [statDetail, setStatDetail] = useState<null | 'pnl' | 'dayPnl' | 'trades'>(null)
  const [showBacktest, setShowBacktest] = useState(false)
  const [sentiment, setSentiment] = useState<SentimentInfo | null>(null)
  const stateRef = useRef({ account, cfg, aiCfg, running, signals, prices })
  stateRef.current = { account, cfg, aiCfg, running, signals, prices }
  const scanBusy = useRef(false)

  const persist = useCallback((a: StratAccount | null) => {
    setAccount(a)
    if (a) saveStratAccount(user, a)
  }, [user])

  // 市场情绪闸门状态：启动即拉取一次，之后每 30 分钟刷新（fetchSentiment 内部也有 30 分钟缓存）
  useEffect(() => {
    if (!aiCfg.sentimentGateOn) { setSentiment(null); return }
    let stop = false
    const pull = () => fetchSentiment(aiCfg).then(s => { if (!stop) setSentiment(s) }).catch(() => { /* 保持旧值 */ })
    pull()
    const t = setInterval(pull, 30 * 60 * 1000)
    return () => { stop = true; clearInterval(t) }
  }, [aiCfg])

  // —— 一轮评估：拉实时报价 → 引擎按策略窗口决策 ——
  const scan = useCallback(async (manual = false) => {
    const st = stateRef.current
    if (!st.account || scanBusy.current) return
    if (!manual && !inTradingSession(new Date())) {
      setLastScan(agentFmtTime(new Date()).slice(11) + ' 非交易时段')
      return
    }
    scanBusy.current = true
    setScanning(true)
    try {
      // 实时选股器预拉取：仅在策略启用、AI 运行中、处于买入窗口且交易时段时拉取（各扫描器内部 60 秒缓存）
      const now0 = new Date()
      const enabledDefs = STRATEGIES
        .filter(d => st.cfg.enabled.includes(d.id))
        .map(d => ({ ...d, params: effectiveParams(st.cfg, d.id) }))
      const hm0 = agentFmtTime(now0).slice(11, 16)
      const needScan = (kind: string) =>
        st.running && inTradingSession(now0)
          ? enabledDefs.find(d => d.kind === kind && hm0 >= d.buyWindow[0] && hm0 <= d.buyWindow[1])
          : undefined
      const fbDef = needScan('firstboard')
      const gunDef = needScan('pullbackgun')
      const syDef = needScan('singleyang')
      const tpDef = needScan('trendpack')
      const w2sDef = needScan('weaktostrong')
      const [fbRes, gunRes, syRes, tpRes, w2sRes, sentRes] = await Promise.all([
        fbDef ? scanFirstboard(fbDef.params).catch(() => null) : Promise.resolve(null),
        gunDef ? scanPullbackGun(gunDef.params).catch(() => null) : Promise.resolve(null),
        syDef ? scanSingleYang(syDef.params).catch(() => null) : Promise.resolve(null),
        tpDef ? scanTrendPack(tpDef.params).catch(() => null) : Promise.resolve(null),
        w2sDef ? scanWeakToStrong(w2sDef.params).catch(() => null) : Promise.resolve(null),
        st.aiCfg.sentimentGateOn ? fetchSentiment(st.aiCfg).catch(() => null) : Promise.resolve(null),
      ])
      const fbList = fbRes?.list
      const gunList = gunRes?.list
      const syList = syRes?.list
      const tpList = tpRes?.list
      const w2sList = w2sRes?.list
      if (sentRes) setSentiment(sentRes)
      // 报价：持仓 + 信号榜 + 各扫描器候选（买卖决策都需要最新价与昨收）
      const codes = Array.from(new Set([
        ...st.account.positions.map(p => p.code),
        ...st.signals.map(s => s.code),
        ...(fbList ?? []).map(c => c.code),
        ...(gunList ?? []).map(c => c.code),
        ...(syList ?? []).map(c => c.code),
        ...(tpList ?? []).map(c => c.code),
        ...(w2sList ?? []).map(c => c.code),
      ]))
      let q: Record<string, { price: number; prevClose?: number }> = {}
      if (codes.length) {
        q = await fetchUlistQuotes(codes).then(async r => {
          if (Object.keys(r).length) return r
          const tq = await fetchBatchQuotes(codes)
          const out: Record<string, { price: number }> = {}
          for (const [c, px] of Object.entries(tq)) out[c] = { price: px }
          return out
        }).catch(() => ({}))
      }
      setQuotes(prev => ({ ...prev, ...q }))
      const now = new Date()
      if (st.running && st.account) {
        // 启用的策略 → 带上用户覆盖后的生效参数
        const defs = enabledDefs
        const mkt: StratMarket = {
          signals: st.signals, prices: st.prices, quotes: { ...quotes, ...q },
          firstboard: fbList, pullbackgun: gunList, singleyang: syList,
          trendpack: tpList, weaktostrong: w2sList,
          sentiment: sentRes ?? undefined,
        }
        const { acc, events } = runStratScan(st.account, defs, mkt, now, st.aiCfg)
        persist(acc)
        for (const e of events) showToast(e.text, e.kind === 'buy' ? 'info' : 'success')
        if (manual && !events.length) {
          showToast(inTradingSession(now) ? '本轮评估无交易触发，详见策略日志' : '已刷新行情（非交易时段，AI 不会买卖）')
        }
      } else if (manual) {
        showToast('已手动刷新行情（AI暂停中，不会自动交易）')
      }
      setLastScan(agentFmtTime(now).slice(11))
    } finally { scanBusy.current = false; setScanning(false) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persist, showToast])

  // 自动评估：页面打开且已启动时才跑（非交易时段引擎内部直接跳过），频率由 AI 参数设置决定
  useEffect(() => {
    if (!account || !running) return
    scan()
    const ms = Math.min(300, Math.max(5, aiCfg.scanIntervalSec)) * 1000
    const t = setInterval(() => scan(), ms)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account == null, running, aiCfg.scanIntervalSec])

  const toggleRunning = () => {
    const next = !running
    if (next && !cfg.enabled.length) { showToast('请先在下方策略库中勾选至少一个策略'); return }
    setRunning(next)
    saveStratRunning(user, next)
    if (next) {
      showToast(`AI已启动：${cfg.enabled.length} 个策略将在各自时间窗口内自动交易`, 'success')
      setTimeout(() => scan(), 300)
    } else {
      showToast('AI已停止：持仓保留，不再自动买卖')
    }
  }

  const toggleStrategy = (id: string) => {
    const enabled = cfg.enabled.includes(id) ? cfg.enabled.filter(x => x !== id) : [...cfg.enabled, id]
    const next = { ...cfg, enabled }
    setCfg(next); saveStratCfg(user, next)
  }

  const createAccount = () => {
    const v = Math.floor(Number(capitalInput))
    if (!v || v < 1000) { showToast('初始模拟资金至少 ¥1,000'); return }
    persist(openStratAccount(v, new Date()))
    showToast(`策略短线账户已创建，模拟资金 ¥${v.toLocaleString()}`, 'success')
  }

  const doReset = () => {
    resetStratAccount(user)
    saveStratRunning(user, false)
    setRunning(false)
    persist(null)
    setQuotes({})
    showToast('策略短线账户已重置，操作记录已清空')
  }

  const openCashDlg = (dir: 'in' | 'out') => {
    setDlgInput('10000')
    setDlg({
      title: dir === 'in' ? '策略账户入金' : '策略账户出金',
      input: { placeholder: '金额（元），如 10000' },
      okText: '确定',
      onOk: (val: string) => {
        const amount = Math.floor(Number(val))
        if (!amount || amount <= 0) { showToast('请输入有效金额'); return }
        const r = adjustStratCash(stateRef.current.account!, dir === 'in' ? amount : -amount, new Date())
        if ('error' in r) showToast(r.error)
        else { persist(r); showToast(`已${dir === 'in' ? '入' : '出'}金 ¥${amount.toLocaleString()}`, 'success') }
      },
    })
  }

  const clearRecords = (scope: 'today' | 'all') => {
    const a = stateRef.current.account
    if (!a) return
    const today = agentFmtTime(new Date()).slice(0, 10)
    const nTrades = scope === 'all' ? a.trades.length : a.trades.filter(x => x.time.slice(0, 10) === today).length
    const nLogs = scope === 'all' ? a.logs.length : a.logs.filter(x => x.time.slice(0, 10) === today).length
    if (!nTrades && !nLogs) { showToast(scope === 'today' ? '今天还没有记录与日志' : '当前没有记录与日志'); return }
    setDlg({
      title: scope === 'today' ? '清除当天记录与日志' : '清除全部记录与日志',
      body: `将删除${scope === 'today' ? '今天' : '全部'}成交记录 ${nTrades} 条、策略日志 ${nLogs} 条（仅清空流水，不影响持仓、资金与收益）。确定吗？`,
      danger: true, okText: '确定清除',
      onOk: () => {
        const cur = stateRef.current.account!
        const mark = { time: agentFmtTime(new Date()), type: 'info' as const, text: `已手动清除${scope === 'today' ? '当天' : '全部'}成交记录与日志（持仓与资金未受影响）` }
        persist({
          ...cur,
          trades: scope === 'all' ? [] : cur.trades.filter(x => x.time.slice(0, 10) !== today),
          logs: scope === 'all' ? [mark] : [...cur.logs.filter(x => x.time.slice(0, 10) !== today), mark],
        })
        showToast(`已清除${scope === 'today' ? '当天' : '全部'}记录与日志`, 'success')
      },
    })
  }

  const v = account ? valueStrat(account, quotes, new Date(), aiCfg.respectT1) : null
  // 全局风控状态：与引擎闸门同一计算口径，每次评估刷新报价后重渲染即更新
  const risk = account ? evalStratRisk(account, quotes, aiCfg, agentFmtTime(new Date()).slice(0, 10)) : null

  // 权益快照：估值变化时按交易日记录总权益（供「策略表现对比」净值曲线使用）
  useEffect(() => {
    if (v) recordSnap(`strat_equity_snap_v1_${user}`, v.total)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v?.total, user])

  // 回测中心「一键应用」：合并当前生效参数后回写覆盖（仅止盈/止损等实盘参数）
  const applyBtParams = (id: string, partial: Partial<StrategyParams>) => {
    const next = { ...cfg, params: { ...cfg.params, [id]: { ...effectiveParams(cfg, id), ...partial } } }
    setCfg(next); saveStratCfg(user, next)
  }

  return (
    <div>
      {/* 头部 */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="flex items-center gap-2 font-semibold text-blue-300">
          <Bot size={18} /> AI · 策略短线
          <span className="rounded bg-blue-500/20 px-2 py-0.5 text-xs">模拟自动交易</span>
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
            running ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-600/40 text-slate-400'}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${running ? 'animate-pulse bg-emerald-400' : 'bg-slate-500'}`} />
            {running ? (scanning ? '评估中…' : '运行中') : '已停止'}
          </span>
          {/* 风控状态徽章：仅在触发时显示，悬停查看原因（未触发保持干净） */}
          {risk?.circuitOn && (
            <span
              className="inline-flex animate-pulse items-center gap-1 rounded-full border border-red-500/50 bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-300"
              title={`日内亏损熔断：今日盈亏 ¥${risk.dayPnl.toFixed(2)} 已触及熔断线 ¥${risk.circuitLine.toFixed(0)}（本金 ${aiCfg.dayLossCircuitPct}%）。当日停止所有新开仓，仅保留平仓与风控卖出；次日自动解除。`}>
              <ShieldAlert size={11} /> 熔断中
            </span>
          )}
          {risk?.ddPauseOn && (
            <span
              className="inline-flex animate-pulse items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300"
              title={`账户回撤暂停：净值 ¥${risk.equity.toFixed(0)} 自高点 ¥${risk.peakEquity.toFixed(0)} 回撤 ${(risk.drawdown * 100).toFixed(1)}%，达到 ${aiCfg.drawdownPausePct}% 暂停线。所有策略暂停开仓（仅允许平仓），净值回升后自动恢复。`}>
              <AlertTriangle size={11} /> 回撤暂停
            </span>
          )}
          {/* 市场情绪闸门徽章：退潮期拦截所有策略新开仓，悬停查看明细 */}
          {aiCfg.sentimentGateOn && sentiment && (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                sentiment.blocked
                  ? 'animate-pulse border-red-500/50 bg-red-500/15 text-red-300'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'}`}
              title={[
                `市场情绪（基准日 ${sentiment.baseDate}）：昨日涨停 ${sentiment.limitUps ?? '--'} 家 · 最高连板 ${sentiment.maxChain ?? '--'} 板 · 涨停股今日平均溢价 ${sentiment.premium ?? '--'}% · 炸板率 ${sentiment.brokenRate ?? '--'}%`,
                sentiment.blocked ? `退潮原因：${sentiment.reasons.join('；')}。所有策略只平仓不开仓，情绪恢复自动解除。` : '情绪正常，策略按各自窗口开仓。',
                sentiment.degraded.length ? `数据降级：${sentiment.degraded.join('；')}` : '',
              ].filter(Boolean).join('\n')}>
              {sentiment.blocked ? '🔴 退潮期' : '🟢 情绪正常'}
            </span>
          )}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setShowBacktest(true)} title="用历史日线对策略做近似回测与参数寻优"
            className="flex items-center gap-1.5 rounded-lg border border-blue-500/50 bg-blue-500/10 px-3 py-1.5 text-xs font-semibold text-blue-300 hover:bg-blue-500/20">
            <FlaskConical size={13} /> 回测中心
          </button>
          {account && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              {lastScan && <span>最近评估 {lastScan}</span>}
              {running
                ? <span className="text-blue-300">{fmtInterval(aiCfg.scanIntervalSec)}按策略窗口自动评估</span>
                : <span>已停止：不自动评估，可点「立即评估」手动刷新行情</span>}
            </div>
          )}
        </div>
      </div>

      {!account ? (
        /* —— 未创建账户：资金设置引导 —— */
        <div className="rounded-xl border border-dashed border-blue-500/50 bg-slate-800/60 p-6 text-center">
          <Bot size={36} className="mx-auto mb-3 text-blue-400" />
          <p className="mb-1 text-sm font-medium text-slate-200">创建策略短线模拟账户</p>
          <p className="mx-auto mb-4 max-w-md text-xs leading-relaxed text-slate-400">
            设置一笔独立的模拟资金。从策略库勾选你信任的短线策略并启动后，每个策略只在自己的交易时间窗口内
            用多因子信号自动选股开平仓；没有满足条件的标的宁可空仓，并在策略日志中说明原因。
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
          <p className="mt-3 text-[11px] text-slate-500">模拟资金独立于「AI · 量化超短线」与手动模拟盘，互不影响</p>
        </div>
      ) : (
        <>
          {/* 控制条 */}
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <button onClick={toggleRunning}
              className={`flex items-center gap-1.5 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-semibold text-white ${
                running ? 'bg-amber-500 hover:bg-amber-600' : 'bg-blue-500 hover:bg-blue-600'}`}>
              {running ? <><Pause size={14} /> 停止AI</> : <><Play size={14} /> 启动AI</>}
            </button>
            <button onClick={() => scan(true)} disabled={scanning}
              className="flex items-center gap-1.5 rounded-lg border border-slate-600 px-3 py-2 text-sm text-slate-300 hover:bg-slate-700/60 disabled:opacity-50">
              <ScanLine size={14} className={scanning ? 'animate-spin' : ''} /> 立即评估
            </button>
            <button onClick={() => setShowAiSettings(true)} title="评估频率、全局仓位与风控、交易执行成本、强平规则"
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
                title: '重置策略短线账户',
                body: '将清空全部持仓、成交记录与日志，且不可恢复。确定重置吗？',
                danger: true, okText: '确定重置',
                onOk: () => doReset(),
              })} className="flex items-center gap-1 rounded-lg border border-slate-600 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-700/60">
                <RotateCcw size={13} /> 重置
              </button>
            </div>
          </div>

          {/* 账户概览 */}
          {v && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6 mb-3">
              {[
                { label: '总资产', value: money(v.total), title: `初始资金 ¥${account.initial.toLocaleString()}` },
                { label: '可用余额', value: money(v.cash) },
                { label: '累计收益', value: `${v.pnl >= 0 ? '+' : ''}${money(v.pnl)}`, sub: pct(v.pnlPct), cls: pnlCls(v.pnl), detail: 'pnl' as const },
                { label: '今日盈亏', value: `${v.dayPnl >= 0 ? '+' : ''}${money(v.dayPnl)}`, cls: pnlCls(v.dayPnl), detail: 'dayPnl' as const },
                { label: '胜率', value: v.sellCount ? `${(v.winRate * 100).toFixed(0)}%` : '--', sub: v.sellCount ? `${v.winCount}胜/${v.sellCount - v.winCount}负` : '暂无平仓' },
                { label: '交易笔数', value: String(v.tradeCount), sub: `今日 ${v.todayTrades} 笔`, detail: 'trades' as const },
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

          {/* 信号数据未就绪提示 */}
          {!hasPrices && (
            <p className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-300">
              多因子信号历史数据尚未就绪：策略评估将一直空仓观望。请先点页面顶部「更新信号」，待信号榜与历史行情加载完成后再启动AI。
            </p>
          )}

          {/* 策略库 */}
          <div className="mb-3 overflow-hidden rounded-lg border border-slate-700">
            <div className="flex items-center justify-between bg-slate-800/70 px-3 py-2">
              <span className="text-xs font-medium text-slate-300">策略库（已启用 {cfg.enabled.length}/{STRATEGIES.length}）</span>
              <span className="text-[11px] text-slate-500">勾选启用 · 点「参数」可调整阈值与仓位</span>
            </div>
            <div className="grid gap-2 p-2 sm:grid-cols-2 xl:grid-cols-3">
              {STRATEGIES.map(def => {
                const on = cfg.enabled.includes(def.id)
                const p = effectiveParams(cfg, def.id)
                return (
                  <div key={def.id}
                    className={`rounded-lg border p-3 transition-colors ${on ? 'border-blue-500/50 bg-blue-500/5' : 'border-slate-700 bg-slate-800/50'}`}>
                    <div className="mb-1.5 flex items-center gap-2">
                      <input type="checkbox" checked={on} onChange={() => toggleStrategy(def.id)}
                        className="h-4 w-4 shrink-0 accent-blue-500" title={on ? '停用该策略' : '启用该策略'} />
                      <span className="flex items-center gap-1 text-sm font-medium text-slate-100">
                        {def.id === 'leader' && <Flame size={13} className="text-red-400" />}
                        {def.name}
                      </span>
                      <span className={`rounded border px-1.5 py-px text-[10px] ${RISK_CLS[def.risk]}`}>{def.risk}风险</span>
                      <button onClick={() => setSettingsFor(def.id)}
                        className="ml-auto flex items-center gap-1 rounded border border-slate-600 px-1.5 py-0.5 text-[10px] text-blue-400 hover:border-blue-500 hover:text-blue-300">
                        <Settings2 size={11} /> 参数
                      </button>
                    </div>
                    <p className="mb-1.5 text-[11px] leading-relaxed text-slate-400">{def.desc}</p>
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-500">
                      <span>买 {def.buyWindow[0]}-{def.buyWindow[1]}</span>
                      <span>卖 {def.sellWindow[0]}-{def.sellWindow[1]}</span>
                      <span>信号分≥{p.minScore}</span>
                      <span>涨幅 {p.pctMin}%~{p.pctMax}%</span>
                      <span>止盈 +{p.takeProfit}% / 止损 {p.stopLoss}%</span>
                      <span>单票 {Math.round(p.positionPct * 100)}% · ≤{p.maxPositions} 只 · 日开 ≤{p.maxDailyBuys} 笔</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* 当前持仓 */}
          <div className="mb-3 overflow-hidden rounded-lg border border-slate-700">
            <div className="flex items-center justify-between bg-slate-800/70 px-3 py-2">
              <span className="text-xs font-medium text-slate-300">
                策略持仓（{v?.holdings.length ?? 0}/{aiCfg.maxTotalPositions}）
              </span>
              <span className="text-[11px] text-slate-500">点击行可查看该股走势图</span>
            </div>
            {v && v.holdings.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-sm">
                  <thead>
                    <tr className="text-left text-xs text-slate-400">
                      <th className="px-3 py-2 font-normal">股票</th>
                      <th className="px-2 py-2 font-normal">所属策略</th>
                      <th className="px-2 py-2 font-normal">股数</th>
                      <th className="px-2 py-2 font-normal">成本价</th>
                      <th className="px-2 py-2 font-normal">现价</th>
                      <th className="px-2 py-2 font-normal">浮动盈亏</th>
                      <th className="px-3 py-2 font-normal">持仓</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.holdings.map(h => (
                      <tr key={`${h.strategyId}-${h.code}`} onClick={() => openChart(h.code, h.name)}
                        className="cursor-pointer border-t border-slate-700/60 hover:bg-slate-700/30">
                        <td className="px-3 py-2">
                          <span className="text-slate-200">{h.name}</span>
                          <span className="ml-1 font-mono text-[10px] text-slate-500">{h.code}</span>
                        </td>
                        <td className="px-2 py-2"><StratTag id={h.strategyId} name={h.strategyName} /></td>
                        <td className="px-2 py-2 text-slate-300">{h.shares}</td>
                        <td className="px-2 py-2 text-slate-300">¥{h.cost.toFixed(2)}</td>
                        <td className="px-2 py-2 text-slate-300">¥{h.price.toFixed(2)}</td>
                        <td className={`px-2 py-2 font-medium ${pnlCls(h.pnl)}`}>
                          {h.pnl >= 0 ? '+' : ''}{money(h.pnl)} ({pct(h.pnlPct)})
                        </td>
                        <td className="px-3 py-2 text-slate-300">
                          {h.holdDays}天
                          {!h.sellable && <span className="ml-1 text-[10px] text-amber-400" title="当日买入，T+1 锁仓，明日可卖">T+1</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-3 py-4 text-center text-xs text-slate-500 bg-slate-800/40">
                {running ? '当前空仓观望中，等待策略窗口内出现达标信号……' : '当前无持仓，勾选策略并点击「启动AI」开始自动交易'}
              </p>
            )}
          </div>

          {/* 成交记录 / 策略日志 */}
          <div className="overflow-hidden rounded-lg border border-slate-700">
            <div className="flex items-center gap-1 bg-slate-800/70 px-3 py-2">
              {([['trades', '成交记录'], ['logs', '策略日志']] as const).map(([k, label]) => (
                <button key={k} onClick={() => setTab(k)}
                  className={`rounded-md px-3 py-1 text-xs ${tab === k ? 'bg-blue-500 text-white' : 'text-slate-400 hover:text-slate-200'}`}>
                  {label}{k === 'trades' ? `（${account.trades.length}）` : `（${account.logs.length}）`}
                </button>
              ))}
              <div className="ml-auto flex items-center gap-1.5">
                {tab === 'logs' && (
                  <button onClick={() => setLogOpen(o => !o)}
                    className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-300">
                    {logOpen ? '收起' : '展开全部'} {logOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>
                )}
                <button onClick={() => clearRecords('today')} title="删除今天的全部成交记录与日志（不影响持仓与资金）"
                  className="flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-700/60 hover:text-slate-200">
                  <Eraser size={11} /> 清今天
                </button>
                <button onClick={() => clearRecords('all')} title="删除全部成交记录与日志（不影响持仓与资金）"
                  className="flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-400 hover:bg-red-900/40 hover:text-red-300">
                  <Trash2 size={11} /> 清全部
                </button>
              </div>
            </div>
            {tab === 'trades' && (
              <div className="max-h-72 overflow-y-auto">
                {account.trades.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-slate-500">暂无成交记录，启动AI后它将自动记录每一笔模拟买卖及所属策略</p>
                ) : (
                  <table className="w-full min-w-[720px] text-sm">
                    <thead className="sticky top-0 bg-slate-800">
                      <tr className="text-left text-xs text-slate-400">
                        <th className="px-3 py-2 font-normal">时间</th>
                        <th className="px-2 py-2 font-normal">方向</th>
                        <th className="px-2 py-2 font-normal">策略</th>
                        <th className="px-2 py-2 font-normal">股票</th>
                        <th className="px-2 py-2 font-normal">价格/股数</th>
                        <th className="px-2 py-2 font-normal">决策理由</th>
                        <th className="px-3 py-2 font-normal">盈亏</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...account.trades].reverse().map((tr, i) => (
                        <tr key={i} className={`border-t border-slate-700/60 ${i % 2 ? 'bg-slate-800/40' : ''}`}>
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-slate-400">{tr.time.slice(5, 16)}</td>
                          <td className="px-2 py-2">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${tr.action === '买入' ? 'bg-red-500/20 text-red-300' : 'bg-emerald-500/20 text-emerald-300'}`}>
                              {tr.action}
                            </span>
                          </td>
                          <td className="px-2 py-2"><StratTag id={tr.strategyId} name={tr.strategyName} /></td>
                          <td className="px-2 py-2">
                            <span className="text-slate-200">{tr.name}</span>
                            <span className="ml-1 font-mono text-[10px] text-slate-500">{tr.code}</span>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-slate-300 text-xs">¥{tr.price.toFixed(2)} / {tr.shares}股</td>
                          <td className="max-w-[220px] px-2 py-2 text-xs text-slate-400" title={tr.reason}>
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
            )}
            {tab === 'logs' && (
              <div className="max-h-72 overflow-y-auto px-3 py-2">
                {(logOpen ? [...account.logs].reverse() : [...account.logs].reverse().slice(0, 30)).map((lg, i) => (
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
                    {lg.strategy && <StratTag id={STRATEGIES.find(s => s.name === lg.strategy)?.id ?? ''} name={lg.strategy} />}
                    <span className="text-slate-300">{lg.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
            从策略库勾选策略后启动AI：每个策略只在自己的买入/卖出时间窗口内，用页面多因子信号（信号分、当日涨幅、历史均线/新高/连阴，由实时报价与日线历史计算）自动选股开平仓；
            没有满足条件的标的坚决不开仓，并在策略日志写明原因；止损/止盈盘中随时生效。评估频率（当前 {fmtInterval(aiCfg.scanIntervalSec)}）、T+1 锁仓（当前{aiCfg.respectT1 ? '开启' : '关闭'}）、
            总持仓上限（当前 {aiCfg.maxTotalPositions} 只）、单票最大仓位、单日全局开仓上限、日内亏损熔断与账户回撤暂停、滑点与冲击成本、尾盘强平时间（当前 {aiCfg.forceCloseHm}）均可在「参数设置」中调整；
            触发熔断/回撤暂停时所有策略只平仓不开仓，并在策略日志输出原因。
            成交价已计入滑点与冲击成本及佣金万 2.5、卖出印花税 0.05%。成交与日志保存在浏览器本地（localStorage，按账号隔离）：记录≤500 条、日志≤300 条自动截断。
            自动交易严格限定在 A股交易时段（工作日 9:30–11:30、13:00–15:00）。全部使用虚拟资金，仅为量化研究模拟，不构成投资建议。
          </p>
        </>
      )}

      {showAiSettings && (
        <AiSettingsModal cfg={aiCfg} onClose={() => setShowAiSettings(false)}
          onSave={(c) => { setAiCfg(c); saveStratAiCfg(user, c); setShowAiSettings(false); showToast('AI参数已保存，下一轮评估生效', 'success') }} />
      )}
      {settingsFor && (
        <StrategySettingsModal
          strategyId={settingsFor}
          cfg={cfg}
          onClose={() => setSettingsFor(null)}
          onSave={(id, params) => {
            const next = { ...cfg, params: { ...cfg.params, [id]: params } }
            setCfg(next); saveStratCfg(user, next); setSettingsFor(null)
            showToast('策略参数已保存，下一轮评估生效', 'success')
          }}
        />
      )}
      {statDetail && account && v && (
        <StatDetailModal kind={statDetail} account={account} v={v} onClose={() => setStatDetail(null)} />
      )}
      {showBacktest && (
        <BacktestCenter
          user={user}
          poolStocks={poolStocks}
          poolName={poolName}
          onClose={() => setShowBacktest(false)}
          onApplyParams={applyBtParams}
          showToast={showToast}
        />
      )}
    </div>
  )
}

// —— 模块级 AI 参数设置弹窗（与现有「AI参数设置」弹窗同风格：分组、蓝底保存、恢复默认）——
// 与「每个策略的参数编辑」互补：这里管运行方式、全局仓位与风控、交易执行成本与强平规则
function AiSettingsModal({ cfg, onSave, onClose }: {
  cfg: StratAiCfg
  onSave: (c: StratAiCfg) => void
  onClose: () => void
}) {
  const [c, setC] = useState<StratAiCfg>({ ...cfg })
  const num = (v: string, fb: number) => { const n = Number(v); return isNaN(n) ? fb : n }
  const inp = 'w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500'
  const group = 'mb-3 rounded-lg border border-slate-700 bg-slate-900/60 p-3'
  const groupTitle = 'mb-2 text-xs font-medium text-slate-200'
  const modified = JSON.stringify(c) !== JSON.stringify(DEFAULT_STRAT_AI_CFG)
  const hmOk = /^([01]\d|2[0-3]):[0-5]\d$/.test(c.forceCloseHm)
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-md max-h-[88vh] overflow-y-auto rounded-xl border border-slate-600 bg-slate-800 p-5 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-semibold text-slate-100">
            <Settings2 size={16} className="text-blue-400" /> AI参数设置
            <span className="rounded bg-blue-500/20 px-1.5 py-px text-[10px] text-blue-300">策略短线 · 全局</span>
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200"><X size={18} /></button>
        </div>

        {/* 运行 */}
        <div className={group}>
          <div className={groupTitle}>运行</div>
          <label className="mb-1 block text-xs text-slate-400">
            评估频率（秒，5-300）
            <span className="ml-1 text-slate-500">— 每隔多久按策略窗口评估一次</span>
          </label>
          <input className={inp} type="number" min={5} max={300} step={1} value={c.scanIntervalSec}
            onChange={e => setC({ ...c, scanIntervalSec: Math.min(300, Math.max(5, Math.floor(num(e.target.value, 5)))) })} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[{ l: '5秒', v: 5 }, { l: '10秒', v: 10 }, { l: '30秒', v: 30 }, { l: '1分钟', v: 60 }, { l: '5分钟', v: 300 }].map(p => (
              <button key={p.v} type="button" onClick={() => setC({ ...c, scanIntervalSec: p.v })}
                className={`rounded-md px-2 py-1 text-[11px] ${c.scanIntervalSec === p.v ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-400 hover:text-slate-200'}`}>
                {p.l}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">行情数据源约每 3 秒刷新一次，更密的频率不会得到更新的报价。</p>
          <label className="mt-2 flex cursor-pointer items-center justify-between rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2">
            <span className="text-xs text-slate-300">
              遵守 A股 T+1 规则
              <span className="ml-1 text-slate-500">（当日买入次日才可卖出，更贴近实盘）</span>
            </span>
            <input type="checkbox" checked={c.respectT1} onChange={e => setC({ ...c, respectT1: e.target.checked })}
              className="h-4 w-4 accent-blue-500" />
          </label>
        </div>

        {/* 仓位与风控（全局） */}
        <div className={group}>
          <div className={groupTitle}>仓位与风控（全局，对所有启用策略生效）</div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="全部策略合计持仓上限">总持仓上限（只）</label>
              <input className={inp} type="number" min={1} max={15} value={c.maxTotalPositions}
                onChange={e => setC({ ...c, maxTotalPositions: Math.min(15, Math.max(1, Math.floor(num(e.target.value, 8)))) })} /></div>
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="单票最大仓位占比上限（%），钳制策略级占比">单票最大仓位（%）</label>
              <input className={inp} type="number" min={5} max={100} value={c.maxPositionPct}
                onChange={e => setC({ ...c, maxPositionPct: Math.min(100, Math.max(5, num(e.target.value, 40))) })} /></div>
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="所有策略合计，单日最多新开仓笔数">单日全局新开仓（笔）</label>
              <input className={inp} type="number" min={1} max={20} value={c.maxDailyBuys}
                onChange={e => setC({ ...c, maxDailyBuys: Math.min(20, Math.max(1, Math.floor(num(e.target.value, 6)))) })} /></div>
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="当日（已实现+浮动）亏损达本金该比例时，当日停止新开仓；0=关闭">日内亏损熔断（%本金，0=关）</label>
              <input className={inp} type="number" min={0} max={50} step={0.5} value={c.dayLossCircuitPct}
                onChange={e => setC({ ...c, dayLossCircuitPct: Math.min(50, Math.max(0, num(e.target.value, 3))) })} /></div>
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="净值自历史高点回撤达该比例时，暂停所有策略开仓（仅允许平仓）；0=关闭">回撤暂停开仓（%，0=关）</label>
              <input className={inp} type="number" min={0} max={80} step={0.5} value={c.drawdownPausePct}
                onChange={e => setC({ ...c, drawdownPausePct: Math.min(80, Math.max(0, num(e.target.value, 8))) })} /></div>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
            熔断与回撤暂停只拦开仓、不拦平仓与风控卖出；触发时会在策略日志写明原因（每日一条），净值回升后回撤暂停自动解除。
          </p>
        </div>

        {/* 交易执行 */}
        <div className={group}>
          <div className={groupTitle}>交易执行（模拟成交成本模型）</div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="滑点（基点，双边各计）">滑点（基点）</label>
              <input className={inp} type="number" min={0} max={100} value={c.slippageBps}
                onChange={e => setC({ ...c, slippageBps: Math.min(100, Math.max(0, num(e.target.value, 10))) })} /></div>
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="冲击成本（基点/每百万元成交额）">冲击成本（基点/百万元）</label>
              <input className={inp} type="number" min={0} max={50} value={c.impactBpsPerMillion}
                onChange={e => setC({ ...c, impactBpsPerMillion: Math.min(50, Math.max(0, num(e.target.value, 5))) })} /></div>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">成交价 = 市价 ×（1 ± (滑点 + 冲击成本×订单额/百万元) / 10000），买入加价、卖出减价。</p>
        </div>

        {/* 强平规则 */}
        <div className={group}>
          <div className={groupTitle}>强平规则</div>
          <label className="mb-1 block text-xs text-slate-400">
            尾盘强制平仓时间（HH:MM）
            <span className="ml-1 text-slate-500">— 持有达策略最长天数后，到该时间强制离场</span>
          </label>
          <input className={`${inp} ${hmOk ? '' : 'border-red-500'}`} type="text" placeholder="14:45" value={c.forceCloseHm}
            onChange={e => setC({ ...c, forceCloseHm: e.target.value.trim() })} />
          {!hmOk && <p className="mt-1 text-[11px] text-red-400">格式应为 HH:MM，如 14:45</p>}
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
            例如隔夜类策略「尾盘进·早盘出」若次日早盘窗口未能离场，最迟持有满最长天数后于该时间前强平，不隔夜扛单。
          </p>
        </div>

        {/* 市场情绪闸门 */}
        <div className={group}>
          <div className={groupTitle}>市场情绪闸门（退潮期拦截所有策略新开仓）</div>
          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2">
            <span className="text-xs text-slate-300">
              启用情绪闸门
              <span className="ml-1 text-slate-500">（头部显示 🟢/🔴 情绪徽章）</span>
            </span>
            <input type="checkbox" checked={c.sentimentGateOn} onChange={e => setC({ ...c, sentimentGateOn: e.target.checked })}
              className="h-4 w-4 accent-blue-500" />
          </label>
          <div className="mt-2 grid grid-cols-3 gap-3">
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="昨日涨停家数低于该值判定退潮">涨停家数下限</label>
              <input className={inp} type="number" min={5} max={200} value={c.sentMinLimitUps}
                onChange={e => setC({ ...c, sentMinLimitUps: Math.min(200, Math.max(5, Math.floor(num(e.target.value, 30)))) })} /></div>
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="昨日涨停股今日平均涨幅（溢价率）低于该值判定退潮">溢价率下限（%）</label>
              <input className={inp} type="number" step={0.5} value={c.sentMinPremium}
                onChange={e => setC({ ...c, sentMinPremium: num(e.target.value, 0) })} /></div>
            <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="炸板率高于该值判定退潮">炸板率上限（%）</label>
              <input className={inp} type="number" min={10} max={90} value={c.sentMaxBrokenRate}
                onChange={e => setC({ ...c, sentMaxBrokenRate: Math.min(90, Math.max(10, num(e.target.value, 50))) })} /></div>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
            每日统计昨日涨停家数 / 最高连板 / 涨停股今日平均溢价 / 炸板率（东财涨停池口径，接口不可达时自动降级并在徽章悬停中标注）；
            触发退潮时所有策略只平仓不开仓，日志写「市场退潮期，情绪闸门拦截开仓」，情绪恢复正常自动解除。
          </p>
        </div>

        <div className="mt-4 flex justify-between gap-2">
          <button onClick={() => setC({ ...DEFAULT_STRAT_AI_CFG })} disabled={!modified}
            className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40">
            恢复默认
          </button>
          <div className="flex gap-2">
            <button onClick={onClose}
              className="rounded-lg border border-slate-600 px-4 py-1.5 text-sm text-slate-300 hover:bg-slate-700">取消</button>
            <button onClick={() => hmOk && onSave({ ...c, scanIntervalSec: Math.min(300, Math.max(5, Math.floor(c.scanIntervalSec || 5))) })}
              disabled={!hmOk}
              className="rounded-lg bg-blue-500 px-4 py-1.5 text-sm font-semibold text-white hover:bg-blue-600 disabled:opacity-40">保存</button>
          </div>
        </div>
      </div>
    </div>
  )
}

// —— 单策略参数设置弹窗（与现有 AI 参数设置弹窗同风格，支持恢复默认）——
function StrategySettingsModal({ strategyId, cfg, onSave, onClose }: {
  strategyId: string
  cfg: StratCfg
  onSave: (id: string, p: StrategyParams) => void
  onClose: () => void
}) {
  const def = STRATEGIES.find(s => s.id === strategyId)!
  const [p, setP] = useState<StrategyParams>(() => effectiveParams(cfg, strategyId))
  const num = (v: string, fb: number) => { const n = Number(v); return isNaN(n) ? fb : n }
  const inp = 'w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-blue-500'
  const modified = JSON.stringify(p) !== JSON.stringify(defaultParams(strategyId))
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-md max-h-[88vh] overflow-y-auto rounded-xl border border-slate-600 bg-slate-800 p-5 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-semibold text-slate-100">
            <Settings2 size={16} className="text-blue-400" /> {def.name} · 参数设置
            <span className={`rounded border px-1.5 py-px text-[10px] ${RISK_CLS[def.risk]}`}>{def.risk}风险</span>
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-200"><X size={18} /></button>
        </div>

        <p className="mb-3 rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
          {def.desc} 买入窗口 {def.buyWindow[0]}-{def.buyWindow[1]}，卖出窗口 {def.sellWindow[0]}-{def.sellWindow[1]}，持有满 {def.exitDays} 日后在卖出窗口内纪律离场。
        </p>

        <div className="grid grid-cols-2 gap-3">
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="信号分阈值">信号分阈值</label>
            <input className={inp} type="number" step={0.1} min={0} max={10} value={p.minScore}
              onChange={e => setP({ ...p, minScore: Math.min(10, Math.max(0, num(e.target.value, def.params.minScore))) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="单票资金占比（%）">单票资金占比（%）</label>
            <input className={inp} type="number" min={5} max={100} value={Math.round(p.positionPct * 100)}
              onChange={e => setP({ ...p, positionPct: Math.min(100, Math.max(5, num(e.target.value, Math.round(def.params.positionPct * 100)))) / 100 })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="当日涨幅下限（%）">当日涨幅下限（%）</label>
            <input className={inp} type="number" step={0.5} value={p.pctMin}
              onChange={e => setP({ ...p, pctMin: num(e.target.value, def.params.pctMin) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="当日涨幅上限（%）">当日涨幅上限（%）</label>
            <input className={inp} type="number" step={0.5} value={p.pctMax}
              onChange={e => setP({ ...p, pctMax: num(e.target.value, def.params.pctMax) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="止盈线（%）">止盈线（%）</label>
            <input className={inp} type="number" step={0.1} value={p.takeProfit}
              onChange={e => setP({ ...p, takeProfit: Math.max(0.5, num(e.target.value, def.params.takeProfit)) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="止损线（%）">止损线（%）</label>
            <input className={inp} type="number" step={0.1} value={p.stopLoss}
              onChange={e => setP({ ...p, stopLoss: Math.min(-0.5, num(e.target.value, def.params.stopLoss)) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="最长持有（交易日）">最长持有（交易日）</label>
            <input className={inp} type="number" min={1} max={10} value={p.maxHoldDays}
              onChange={e => setP({ ...p, maxHoldDays: Math.min(10, Math.max(1, Math.floor(num(e.target.value, def.params.maxHoldDays)))) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="最大持仓数">最大持仓数（只）</label>
            <input className={inp} type="number" min={1} max={5} value={p.maxPositions}
              onChange={e => setP({ ...p, maxPositions: Math.min(5, Math.max(1, Math.floor(num(e.target.value, def.params.maxPositions)))) })} /></div>
          <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="每日最多新开仓笔数">每日最多新开仓（笔）</label>
            <input className={inp} type="number" min={1} max={5} value={p.maxDailyBuys}
              onChange={e => setP({ ...p, maxDailyBuys: Math.min(5, Math.max(1, Math.floor(num(e.target.value, def.params.maxDailyBuys)))) })} /></div>
        </div>
        {def.kind === 'firstboard' && (
          <>
            <p className="mt-3 text-xs font-medium text-slate-300">首板专属条件（低位 + 暗盘资金）</p>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="量比下限">量比下限</label>
                <input className={inp} type="number" step={0.5} value={p.volRatioMin ?? 3}
                  onChange={e => setP({ ...p, volRatioMin: num(e.target.value, 3) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="量比上限">量比上限</label>
                <input className={inp} type="number" step={0.5} value={p.volRatioMax ?? 10}
                  onChange={e => setP({ ...p, volRatioMax: num(e.target.value, 10) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="换手率下限（%）">换手率下限（%）</label>
                <input className={inp} type="number" step={0.5} value={p.turnoverMin ?? 2}
                  onChange={e => setP({ ...p, turnoverMin: num(e.target.value, 2) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="换手率上限（%）">换手率上限（%）</label>
                <input className={inp} type="number" step={0.5} value={p.turnoverMax ?? 15}
                  onChange={e => setP({ ...p, turnoverMax: num(e.target.value, 15) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="成交额下限（亿元）">成交额下限（亿）</label>
                <input className={inp} type="number" step={0.5} value={p.amountMinYi ?? 2}
                  onChange={e => setP({ ...p, amountMinYi: num(e.target.value, 2) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="成交额上限（亿元）">成交额上限（亿）</label>
                <input className={inp} type="number" step={0.5} value={p.amountMaxYi ?? 20}
                  onChange={e => setP({ ...p, amountMaxYi: num(e.target.value, 20) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="低位区间天数（近 N 日区间下半部）">低位区间天数</label>
                <input className={inp} type="number" step={10} value={p.lowPosDays ?? 120}
                  onChange={e => setP({ ...p, lowPosDays: num(e.target.value, 120) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="距区间低点涨幅上限（%）">距低点涨幅上限（%）</label>
                <input className={inp} type="number" step={5} value={p.lowPosMaxRise ?? 30}
                  onChange={e => setP({ ...p, lowPosMaxRise: num(e.target.value, 30) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="主力资金连续净流入天数（数据不可达时降级为仅当日为正）">主力连入天数</label>
                <input className={inp} type="number" min={1} max={10} value={p.flowDays ?? 3}
                  onChange={e => setP({ ...p, flowDays: Math.min(10, Math.max(1, Math.floor(num(e.target.value, 3)))) })} /></div>
            </div>
          </>
        )}
        {def.kind === 'pullbackgun' && (
          <>
            <p className="mt-3 text-xs font-medium text-slate-300">回马枪专属条件（N字低吸）</p>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="涨停后回调最少交易日">回调最少天数</label>
                <input className={inp} type="number" min={1} max={5} value={p.hmgPbMin ?? 2}
                  onChange={e => setP({ ...p, hmgPbMin: Math.min(5, Math.max(1, Math.floor(num(e.target.value, 2)))) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="涨停后回调最多交易日">回调最多天数</label>
                <input className={inp} type="number" min={2} max={15} value={p.hmgPbMax ?? 8}
                  onChange={e => setP({ ...p, hmgPbMax: Math.min(15, Math.max(2, Math.floor(num(e.target.value, 8)))) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="涨停日量 ≥ 前5日均量的倍数">涨停放量倍数</label>
                <input className={inp} type="number" step={0.1} value={p.hmgVolRatio ?? 1.8}
                  onChange={e => setP({ ...p, hmgVolRatio: num(e.target.value, 1.8) })} /></div>
            </div>
          </>
        )}
        {def.kind === 'singleyang' && (
          <>
            <p className="mt-3 text-xs font-medium text-slate-300">单阳不破专属条件</p>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="大阳线涨幅下限（%）">大阳线涨幅（%）</label>
                <input className={inp} type="number" step={0.5} value={p.syGainMin ?? 5}
                  onChange={e => setP({ ...p, syGainMin: num(e.target.value, 5) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="大阳线当日量 ≥ 前5日均量的倍数">大阳线放量倍数</label>
                <input className={inp} type="number" step={0.1} value={p.syVolRatio ?? 1.5}
                  onChange={e => setP({ ...p, syVolRatio: num(e.target.value, 1.5) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="横盘区间最大振幅（%）">横盘最大振幅（%）</label>
                <input className={inp} type="number" step={0.5} value={p.syMaxAmp ?? 8}
                  onChange={e => setP({ ...p, syMaxAmp: num(e.target.value, 8) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="横盘天数区间（最少-最多）">横盘天数（少/多）</label>
                <div className="flex gap-1">
                  <input className={inp} type="number" min={2} max={10} value={p.syDaysMin ?? 4}
                    onChange={e => setP({ ...p, syDaysMin: Math.min(10, Math.max(2, Math.floor(num(e.target.value, 4)))) })} />
                  <input className={inp} type="number" min={3} max={15} value={p.syDaysMax ?? 10}
                    onChange={e => setP({ ...p, syDaysMax: Math.min(15, Math.max(3, Math.floor(num(e.target.value, 10)))) })} />
                </div></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="突破日量比下限">突破量比下限</label>
                <input className={inp} type="number" step={0.1} value={p.volRatioMin ?? 1.5}
                  onChange={e => setP({ ...p, volRatioMin: num(e.target.value, 1.5) })} /></div>
            </div>
          </>
        )}
        {def.kind === 'trendpack' && (
          <>
            <p className="mt-3 text-xs font-medium text-slate-300">趋势合力专属条件</p>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="当日量比下限（放量确认）">量比下限</label>
                <input className={inp} type="number" step={0.1} value={p.volRatioMin ?? 1.5}
                  onChange={e => setP({ ...p, volRatioMin: num(e.target.value, 1.5) })} /></div>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-500">多头排列（MA5&gt;MA10&gt;MA20&gt;MA60）与 20 日新高为固定条件；主力净流入字段缺失时自动降级为仅量价条件。</p>
          </>
        )}
        {def.kind === 'weaktostrong' && (
          <>
            <p className="mt-3 text-xs font-medium text-slate-300">弱转强专属条件（高风险）</p>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="高开型：开盘涨幅下限（%）">高开下限（%）</label>
                <input className={inp} type="number" step={0.5} value={p.w2sGapMin ?? 2}
                  onChange={e => setP({ ...p, w2sGapMin: num(e.target.value, 2) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="高开型：开盘涨幅上限（%）">高开上限（%）</label>
                <input className={inp} type="number" step={0.5} value={p.w2sGapMax ?? 7}
                  onChange={e => setP({ ...p, w2sGapMax: num(e.target.value, 7) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="低开翻红型：低开下限（%，负数）">低开下限（%）</label>
                <input className={inp} type="number" step={0.5} value={p.w2sLowOpen ?? -4}
                  onChange={e => setP({ ...p, w2sLowOpen: num(e.target.value, -4) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="低开翻红型：翻红涨幅下限（%）">翻红涨幅（%）</label>
                <input className={inp} type="number" step={0.5} value={p.w2sRedMin ?? 1}
                  onChange={e => setP({ ...p, w2sRedMin: num(e.target.value, 1) })} /></div>
              <div><label className="mb-1 block truncate whitespace-nowrap text-xs text-slate-400" title="高开型开盘量比下限（量能放大代理）">开盘量比下限</label>
                <input className={inp} type="number" step={0.1} value={p.volRatioMin ?? 1.5}
                  onChange={e => setP({ ...p, volRatioMin: num(e.target.value, 1.5) })} /></div>
            </div>
          </>
        )}
        <p className="mt-1.5 text-[11px] text-slate-500">当日涨幅按实时报价较昨收计算；止盈/止损盘中随时生效，卖出窗口用于纪律性离场。</p>

        <div className="mt-4 flex justify-between gap-2">
          <button onClick={() => setP(defaultParams(strategyId))} disabled={!modified}
            className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40">
            恢复默认
          </button>
          <div className="flex gap-2">
            <button onClick={onClose}
              className="rounded-lg border border-slate-600 px-4 py-1.5 text-sm text-slate-300 hover:bg-slate-700">取消</button>
            <button onClick={() => onSave(strategyId, p)}
              className="rounded-lg bg-blue-500 px-4 py-1.5 text-sm font-semibold text-white hover:bg-blue-600">保存</button>
          </div>
        </div>
      </div>
    </div>
  )
}

// —— 统计卡明细弹窗：累计收益 / 今日盈亏 / 交易笔数 ——
function SumRow({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between px-3 py-1.5 ${strong ? 'bg-slate-700/50 font-semibold' : ''}`}>
      <span className="text-xs text-slate-400">{label}</span>
      <span className={`text-sm ${pnlCls(value)}`}>{value >= 0 ? '+' : ''}{money(value)}</span>
    </div>
  )
}

function TradeTable({ rows, showPnl }: { rows: StratTrade[]; showPnl?: boolean }) {
  return (
    <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-700">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-slate-800">
          <tr className="text-left text-slate-400">
            <th className="px-2 py-1.5 font-normal">时间</th>
            <th className="px-2 py-1.5 font-normal">方向</th>
            <th className="px-2 py-1.5 font-normal">策略</th>
            <th className="px-2 py-1.5 font-normal">股票</th>
            <th className="px-2 py-1.5 font-normal">价格/股数</th>
            <th className="px-2 py-1.5 font-normal">费用</th>
            {showPnl && <th className="px-2 py-1.5 font-normal">盈亏</th>}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={7} className="px-2 py-3 text-center text-slate-500">暂无记录</td></tr>}
          {[...rows].reverse().map((x, i) => (
            <tr key={i} className={`border-t border-slate-700/60 ${i % 2 ? 'bg-slate-800/40' : ''}`}>
              <td className="whitespace-nowrap px-2 py-1.5 font-mono text-slate-400">{x.time.slice(5, 16)}</td>
              <td className={`px-2 py-1.5 ${x.action === '买入' ? 'text-red-400' : 'text-emerald-400'}`}>{x.action}</td>
              <td className="px-2 py-1.5"><StratTag id={x.strategyId} name={x.strategyName} /></td>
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
  kind: 'pnl' | 'dayPnl' | 'trades'
  account: StratAccount
  v: StratVal
  onClose: () => void
}) {
  const today = agentFmtTime(new Date()).slice(0, 10)
  const sells = account.trades.filter(x => x.action === '卖出' && x.pnl != null)
  const todaySells = sells.filter(x => x.time.slice(0, 10) === today)
  const totalFees = account.trades.reduce((s, x) => s + x.fee, 0)
  const floatSum = v.holdings.reduce((s, h) => s + h.pnl, 0)
  const realizedSum = sells.reduce((s, x) => s + (x.pnl ?? 0), 0)
  const dayFloatSum = v.holdings.reduce((s, h) => s + h.dayPnl, 0)
  const todayRealizedSum = todaySells.reduce((s, x) => s + (x.pnl ?? 0), 0)

  const titles: Record<string, string> = { pnl: '累计收益明细', dayPnl: '今日盈亏明细', trades: '交易笔数明细' }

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
              <SumRow label="① 持仓浮动盈亏（现价较成本）" value={floatSum} />
              <SumRow label="② 已实现平仓盈亏（卖出，已扣费用）" value={realizedSum} />
              <SumRow label="① + ② = 累计收益（尾差为四舍五入）" value={floatSum + realizedSum} strong />
            </div>
            <p className="text-[11px] leading-relaxed text-slate-500">累计交易费用 {money(totalFees)} 已计入成本与卖出盈亏。</p>
            <div className="text-xs font-medium text-slate-300">已实现平仓明细（{sells.length} 笔）</div>
            <TradeTable rows={sells} showPnl />
          </div>
        )}

        {kind === 'dayPnl' && (
          <div className="space-y-3">
            <p className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 py-2 text-[11px] leading-relaxed text-blue-300">
              今日盈亏 = ① 持仓今日浮动（现价较<b>昨收</b>）+ ② 今日已实现卖出盈亏。
            </p>
            <div className="overflow-hidden rounded-lg border border-slate-700 divide-y divide-slate-700/60">
              <SumRow label="① 持仓今日浮动（较昨收）" value={dayFloatSum} />
              <SumRow label="② 今日已实现卖出盈亏" value={todayRealizedSum} />
              <SumRow label="① + ② = 今日盈亏" value={v.dayPnl} strong />
            </div>
            <div className="text-xs font-medium text-slate-300">今日已实现卖出（{todaySells.length} 笔）</div>
            <TradeTable rows={todaySells} showPnl />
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
