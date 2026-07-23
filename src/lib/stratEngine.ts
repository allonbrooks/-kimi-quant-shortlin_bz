// AI · 策略短线 —— 多策略模拟自动交易引擎
// 复用 agent.ts 的交易时段闸门、T+1 锁仓、滑点/冲击成本模型与 paper.ts 的费率约定；
// 与「AI · 量化超短线」账户完全独立（独立 localStorage 命名空间，按登录用户隔离）
import { FEE_BUY, FEE_SELL } from './paper'
import {
  inTradingSession, buyFill, sellFill, slipBps, DEFAULT_CFG, agentFmtTime,
} from './agent'
import type { LiveSignal } from './live'
import type { StrategyDef, StrategyParams } from './strategies'
import { STRATEGY_MAP } from './strategies'
import { tradingDaysBetween } from './calendar'

// 成本模型默认值（可被 AI 参数设置覆盖）
const BASE_COST_CFG = { ...DEFAULT_CFG }

// —— 模块级 AI 参数（localStorage：strat_ai_cfg_v1_{user}，按登录用户隔离）——
export interface StratAiCfg {
  scanIntervalSec: number     // 评估频率（秒）5-300
  respectT1: boolean          // 遵守 A股 T+1（当日买入次日才可卖）
  maxTotalPositions: number   // 全部策略合计持仓上限
  maxPositionPct: number      // 单票最大仓位占比上限 %（钳制策略级单票占比）
  maxDailyBuys: number        // 单日全局最大新开仓笔数（所有策略合计）
  dayLossCircuitPct: number   // 日内亏损熔断：当日（实现+浮动）亏损达本金 X% 当日停止新开仓（0=关闭）
  drawdownPausePct: number    // 账户回撤暂停：净值自高点回撤 X% 暂停所有开仓、仅允许平仓（0=关闭）
  slippageBps: number         // 滑点（基点，双边各计）
  impactBpsPerMillion: number // 冲击成本（基点 / 每百万元成交额）
  forceCloseHm: string        // 超期持仓尾盘强制平仓时间 'HH:MM'
  // —— 市场情绪闸门（退潮期拦截所有策略新开仓，只平仓）——
  sentimentGateOn: boolean    // 情绪闸门开关
  sentMinLimitUps: number     // 昨日涨停家数下限（低于则退潮）
  sentMinPremium: number      // 涨停股次日平均溢价下限 %（低于则退潮）
  sentMaxBrokenRate: number   // 炸板率上限 %（高于则退潮）
}

export const DEFAULT_STRAT_AI_CFG: StratAiCfg = {
  scanIntervalSec: 5, respectT1: true,
  maxTotalPositions: 8, maxPositionPct: 40, maxDailyBuys: 6,
  dayLossCircuitPct: 3, drawdownPausePct: 8,
  slippageBps: 10, impactBpsPerMillion: 5,
  forceCloseHm: '14:45',
  sentimentGateOn: true, sentMinLimitUps: 30, sentMinPremium: 0, sentMaxBrokenRate: 50,
}

const aiCfgKey = (user: string) => `strat_ai_cfg_v1_${user}`

export function loadStratAiCfg(user: string): StratAiCfg {
  try { return { ...DEFAULT_STRAT_AI_CFG, ...JSON.parse(localStorage.getItem(aiCfgKey(user)) ?? '{}') } }
  catch { return { ...DEFAULT_STRAT_AI_CFG } }
}
export function saveStratAiCfg(user: string, c: StratAiCfg) {
  localStorage.setItem(aiCfgKey(user), JSON.stringify(c))
}

export interface StratPosition {
  code: string
  name: string
  shares: number
  cost: number          // 买入均价（含佣金摊入）
  buyTime: string
  buyDate: string       // YYYY-MM-DD
  todayBought: number   // 当日买入股数（T+1 锁仓）
  score: number         // 买入时信号分
  strategyId: string
  strategyName: string
}

export interface StratTrade {
  time: string
  action: '买入' | '卖出'
  code: string
  name: string
  price: number
  shares: number
  amount: number
  fee: number
  reason: string
  pnl?: number
  pnlPct?: number
  strategyId: string
  strategyName: string
}

export interface StratLog {
  time: string
  type: 'buy' | 'sell' | 'risk' | 'scan' | 'info'
  strategy?: string     // 所属策略名（账户级日志为空）
  text: string
}

export interface StratAccount {
  startTime: string
  initial: number
  cash: number
  positions: StratPosition[]
  trades: StratTrade[]
  logs: StratLog[]
  prevClose: Record<string, number>
  dailyBuys: Record<string, { date: string; count: number }>  // 每策略当日开仓计数
  emptyLogged: Record<string, string>                          // 「空仓观望/熔断/回撤暂停」日志当日去重
  peakEquity?: number                                          // 净值高点（用于账户回撤暂停）
}

const accKey = (user: string) => `strat_account_v1_${user}`
const runKey = (user: string) => `strat_running_v1_${user}`

export function loadStratAccount(user: string): StratAccount | null {
  try {
    const raw = localStorage.getItem(accKey(user))
    if (!raw) return null
    const a = JSON.parse(raw) as StratAccount
    if (!a.prevClose) a.prevClose = {}
    if (!a.dailyBuys) a.dailyBuys = {}
    if (!a.emptyLogged) a.emptyLogged = {}
    return a
  } catch { return null }
}
export function saveStratAccount(user: string, a: StratAccount) {
  const trimmed = { ...a, logs: a.logs.slice(-300), trades: a.trades.slice(-500) }
  localStorage.setItem(accKey(user), JSON.stringify(trimmed))
}
export function resetStratAccount(user: string) { localStorage.removeItem(accKey(user)) }
export function loadStratRunning(user: string): boolean {
  return localStorage.getItem(runKey(user)) === '1'
}
export function saveStratRunning(user: string, on: boolean) {
  localStorage.setItem(runKey(user), on ? '1' : '0')
}

export function openStratAccount(initial: number, now: Date): StratAccount {
  const t = agentFmtTime(now)
  return {
    startTime: t, initial, cash: initial, positions: [], trades: [],
    logs: [{ time: t, type: 'info', text: `策略短线账户创建，初始模拟资金 ¥${initial.toLocaleString()}。勾选策略并启动AI后开始自动交易……` }],
    prevClose: {}, dailyBuys: {}, emptyLogged: {}, peakEquity: initial,
  }
}

export function adjustStratCash(acc: StratAccount, amount: number, now: Date): StratAccount | { error: string } {
  if (!amount) return { error: '金额无效' }
  if (amount < 0 && acc.cash + amount < 0) return { error: `可用资金不足：当前可用 ¥${acc.cash.toFixed(2)}` }
  const t = agentFmtTime(now)
  return {
    ...acc, initial: acc.initial + amount, cash: +(acc.cash + amount).toFixed(2),
    logs: [...acc.logs, { time: t, type: 'info' as const, text: `${amount > 0 ? '入金' : '出金'} ¥${Math.abs(amount).toLocaleString()}，初始资金调整为 ¥${(acc.initial + amount).toLocaleString()}` }],
  }
}

// —— 引擎输入：live 信号 + 历史收盘价 + 实时报价 ——
export interface StratMarket {
  signals: LiveSignal[]
  prices: Record<string, Record<string, number>>          // live.prices: code -> date -> close
  quotes: Record<string, { price: number; prevClose?: number }>
  firstboard?: import('./firstboard').FbCandidate[]       // 「低位潜伏首板」实时候选（StratPanel 预拉取）
  pullbackgun?: import('./pullbackgun').GunCand[]         // 「涨停回马枪」实时候选
  singleyang?: import('./singleyang').SyCand[]            // 「单阳不破」实时候选
  trendpack?: import('./trendpack').TpCand[]              // 「趋势合力」实时候选
  weaktostrong?: import('./weaktostrong').W2sCand[]       // 「弱转强」实时候选
  sentiment?: import('./sentiment').SentimentInfo         // 市场情绪闸门状态
}

export interface StratEvent { kind: 'buy' | 'sell'; text: string }

const dateStr = (d: Date) => agentFmtTime(d).slice(0, 10)
const hmStr = (d: Date) => agentFmtTime(d).slice(11, 16)
const inWindow = (hm: string, w: [string, string]) => hm >= w[0] && hm <= w[1]
const daysBetween = (a: string, b: string) => tradingDaysBetween(a, b) // 持有天数按交易日计（法定节假日以交易所公告为准）

// 历史收盘价（不含今日，升序）——用于均线/新高/连阴计算，避免把盘中价混入历史
function histCloses(mkt: StratMarket, code: string, today: string): number[] {
  const rec = mkt.prices[code]
  if (!rec) return []
  return Object.keys(rec).filter(d => d < today).sort().map(d => rec[d]).filter(v => v > 0)
}
const ma = (closes: number[], n: number) =>
  closes.length >= n ? closes.slice(-n).reduce((s, v) => s + v, 0) / n : null

// 5 日线下穿 10 日线（把现价并入今日收盘价判断，趋势合力/涨停回马枪的离场条件）
function maCrossDown(mkt: StratMarket, code: string, today: string, px: number): boolean {
  const hist = histCloses(mkt, code, today)
  if (hist.length < 10) return false
  const now5 = ma([...hist, px], 5), now10 = ma([...hist, px], 10)
  const prev5 = ma(hist, 5), prev10 = ma(hist, 10)
  return now5 != null && now10 != null && prev5 != null && prev10 != null
    && now5 < now10 && prev5 >= prev10
}

// 策略专属买入条件（通用条件：信号分、当日涨幅区间在 runStratScan 里统一检查）
// 返回 null 表示通过；否则返回未通过原因（写入日志可审计）
function kindGate(def: StrategyDef, p: StrategyParams, px: number, pct: number, hist: number[]): string | null {
  switch (def.kind) {
    case 'overnight':
      return null // 通用条件足够：尾盘窗口 + 信号分 + 涨幅 0%~pctMax（避开涨停买不进）
    case 'breakout': {
      const n = def.lookback || 20
      if (hist.length < n) return `历史数据不足 ${n} 日，无法判断平台新高`
      const high = Math.max(...hist.slice(-n))
      if (px <= high) return `现价 ¥${px.toFixed(2)} 未创 ${n} 日新高（前高 ¥${high.toFixed(2)}）`
      return null
    }
    case 'pullback': {
      const ma5 = ma(hist, 5), ma10 = ma(hist, 10), ma20 = ma(hist, 20)
      if (ma5 == null || ma10 == null || ma20 == null) return '历史数据不足 20 日，无法计算均线'
      const lastClose = hist[hist.length - 1]
      if (lastClose < ma20) return `昨收 ¥${lastClose.toFixed(2)} 在 20 日线 ¥${ma20.toFixed(2)} 下方，非多头趋势`
      const tol = 0.02 // 回踩容忍：现价距 5/10 日线 ±2% 以内视为「附近企稳」
      const near5 = Math.abs(px / ma5 - 1) <= tol
      const near10 = Math.abs(px / ma10 - 1) <= tol
      if (!near5 && !near10) return `现价 ¥${px.toFixed(2)} 未回踩至 5 日线 ¥${ma5.toFixed(2)} / 10 日线 ¥${ma10.toFixed(2)} 附近（±2%）`
      if (pct < p.pctMin) return `当日涨幅 ${pct.toFixed(1)}% 低于下限 ${p.pctMin}%，尚未企稳`
      return null
    }
    case 'reversal': {
      const n = def.lookback || 3
      if (hist.length < n + 1) return `历史数据不足 ${n + 1} 日，无法判断连续回调`
      const tail = hist.slice(-(n + 1))
      for (let i = 1; i < tail.length; i++) {
        if (tail[i] >= tail[i - 1]) return `近 ${n} 日未连续回调，不符合缩量反转前提`
      }
      if (pct < p.pctMin) return `当日涨幅 ${pct.toFixed(1)}% 低于 ${p.pctMin}%，尚未确认转强`
      return null
    }
    case 'leader':
      return null // Top1 约束在 runStratScan 里统一处理
    case 'firstboard':
      return null // 量比/换手/成交额/低位/无涨停/主力资金等条件已在 scanFirstboard 实时筛选中全部应用
    case 'pullbackgun':
    case 'singleyang':
    case 'trendpack':
    case 'weaktostrong':
      return null // 形态/趋势/资金条件已在各自实时扫描器中全部应用
  }
}

// —— 一轮评估：先卖出（止损/止盈/窗口离场/强平），再按策略窗口买入 ——
export function runStratScan(acc: StratAccount, defs: StrategyDef[], mkt: StratMarket, now: Date,
  aiCfg: StratAiCfg = DEFAULT_STRAT_AI_CFG)
  : { acc: StratAccount; events: StratEvent[] } {
  const t = agentFmtTime(now)
  const today = dateStr(now)
  const hm = hmStr(now)
  const events: StratEvent[] = []
  if (!inTradingSession(now)) return { acc, events }
  // 成本模型：AI 参数设置里的滑点/冲击覆盖默认值
  const costCfg = { ...BASE_COST_CFG, slippageBps: aiCfg.slippageBps, impactBpsPerMillion: aiCfg.impactBpsPerMillion }
  let { cash, positions, trades, logs, prevClose, dailyBuys, emptyLogged } = acc
  positions = positions.map(p => ({ ...p })); trades = [...trades]; logs = [...logs]
  prevClose = { ...prevClose }; dailyBuys = { ...dailyBuys }; emptyLogged = { ...emptyLogged }
  let peakEquity = acc.peakEquity ?? acc.initial

  for (const [c, q] of Object.entries(mkt.quotes)) {
    if (q.prevClose && q.prevClose > 0) prevClose[c] = q.prevClose
  }

  const defOf = (id: string): StrategyDef | undefined => defs.find(d => d.id === id) ?? STRATEGY_MAP[id]

  // —— 1) 卖出检查：止损/止盈盘中随时生效；窗口离场只在策略卖出窗口内；超期尾盘强平 ——
  const kept: StratPosition[] = []
  for (const p of positions) {
    if (p.buyDate !== today) p.todayBought = 0 // 新的一天：解除 T+1 锁仓
    const px = mkt.quotes[p.code]?.price ?? 0
    if (!px) { kept.push(p); continue }
    const def = defOf(p.strategyId)
    const sp = def?.params
    const pnlPct = px / p.cost - 1
    const holdDays = daysBetween(p.buyDate, today)
    let reason = ''
    if (sp) {
      if (pnlPct * 100 <= sp.stopLoss) reason = `止损：收益 ${(pnlPct * 100).toFixed(1)}% 触及止损线 ${sp.stopLoss}%`
      else if (pnlPct * 100 >= sp.takeProfit) reason = `止盈：收益 +${(pnlPct * 100).toFixed(1)}% 达到止盈线 +${sp.takeProfit}%`
      else if ((def!.kind === 'trendpack' || def!.kind === 'pullbackgun')
        && maCrossDown(mkt, p.code, today, px))
        reason = '趋势破位：5 日线下穿 10 日线，按策略纪律离场'
      else if (holdDays >= def!.exitDays && inWindow(hm, def!.sellWindow))
        reason = `纪律离场：持有 ${holdDays} 日达到策略设定的 ${def!.exitDays} 日，在卖出窗口 ${def!.sellWindow[0]}-${def!.sellWindow[1]} 内离场`
      else if (holdDays >= sp.maxHoldDays && hm >= aiCfg.forceCloseHm)
        reason = `强制平仓：持有 ${holdDays} 日达到最长持有 ${sp.maxHoldDays} 日上限，${aiCfg.forceCloseHm} 尾盘前离场`
    }
    if (!reason) { kept.push(p); continue }
    // T+1：当日买入锁仓不可卖（AI 参数设置里可关闭）
    const locked = aiCfg.respectT1 ? Math.min(Math.max(p.todayBought, 0), p.shares) : 0
    const qty = Math.floor((p.shares - locked) / 100) * 100
    if (qty < 100) {
      logs.push({ time: t, type: 'risk', strategy: p.strategyName, text: `${p.name} 触发「${reason}」，但当日买入的 ${locked} 股受 T+1 锁仓，可卖数量不足 100 股，明日优先处理` })
      kept.push(p); continue
    }
    const fill = +sellFill(px, qty * px, costCfg).toFixed(3)
    const proceeds = +(qty * fill * (1 - FEE_SELL)).toFixed(2)
    const pnl = +(qty * (fill - p.cost) - qty * fill * FEE_SELL).toFixed(2)
    cash = +(cash + proceeds).toFixed(2)
    trades.push({
      time: t, action: '卖出', code: p.code, name: p.name, price: fill, shares: qty,
      amount: +(qty * fill).toFixed(2), fee: +(qty * fill * FEE_SELL).toFixed(2),
      reason, pnl, pnlPct: +(fill / p.cost * 100 - 100).toFixed(2),
      strategyId: p.strategyId, strategyName: p.strategyName,
    })
    const txt = `卖出 ${p.name} ${qty}股 @ ¥${fill.toFixed(2)}（${reason}），${pnl >= 0 ? '盈利' : '亏损'} ¥${Math.abs(pnl).toFixed(2)}`
    logs.push({ time: t, type: 'sell', strategy: p.strategyName, text: txt })
    events.push({ kind: 'sell', text: `[${p.strategyName}] ${txt}` })
    p.shares -= qty
    if (p.shares > 0) kept.push(p)
  }
  positions = kept

  // —— 2) 买入检查：每个启用策略只在自己的买入窗口内选股开仓 ——
  const equity = cash + positions.reduce((s, p) => s + p.shares * (mkt.quotes[p.code]?.price ?? p.cost), 0)

  // 净值高点跟踪（用于账户回撤暂停）
  if (equity > peakEquity) peakEquity = +equity.toFixed(2)

  // —— 全局风控闸门（只拦开仓，不拦平仓；触发原因写入日志，每日去重）——
  const risk = evalStratRisk(
    { ...acc, cash, positions, trades, prevClose, peakEquity },
    mkt.quotes, aiCfg, today)
  const { dayPnl: dayPnlNow, circuitOn, ddPauseOn, drawdown } = risk
  if (circuitOn && emptyLogged.__circuit__ !== today) {
    emptyLogged.__circuit__ = today
    logs.push({
      time: t, type: 'risk',
      text: `日内亏损熔断：今日盈亏 ${dayPnlNow >= 0 ? '+' : ''}¥${dayPnlNow.toFixed(2)} 已达本金 ${aiCfg.dayLossCircuitPct}% 的熔断线（-¥${(acc.initial * aiCfg.dayLossCircuitPct / 100).toFixed(0)}），当日停止所有新开仓，仅保留平仓与风控卖出`,
    })
  }
  if (ddPauseOn && emptyLogged.__drawdown__ !== today) {
    emptyLogged.__drawdown__ = today
    logs.push({
      time: t, type: 'risk',
      text: `账户回撤暂停：净值 ¥${equity.toFixed(0)} 自高点 ¥${peakEquity.toFixed(0)} 回撤 ${(drawdown * 100).toFixed(1)}%，达到 ${aiCfg.drawdownPausePct}% 暂停线，所有策略暂停开仓（仅允许平仓），待净值回升后自动恢复`,
    })
  }
  // 市场情绪闸门：退潮期拦截所有策略新开仓（只平仓），情绪恢复自动解除
  const sent = mkt.sentiment
  const sentBlocked = !!aiCfg.sentimentGateOn && !!sent?.blocked
  if (sentBlocked && emptyLogged.__sentiment__ !== today) {
    emptyLogged.__sentiment__ = today
    logs.push({
      time: t, type: 'risk',
      text: `市场退潮期，情绪闸门拦截开仓（${sent!.reasons.join('；')}）：所有策略只平仓不开仓，情绪恢复正常后自动解除`,
    })
  }
  const riskBlocked = circuitOn || ddPauseOn || sentBlocked

  // c) 单日全局新开仓笔数（按当日成交记录里的买入笔数 + 本轮已开仓计）
  const todayBuyCount = trades.filter(x => x.action === '买入' && x.time.slice(0, 10) === today).length
  let boughtThisScan = 0

  const top1 = mkt.signals[0] // signals 已按信号分降序
  for (const def of defs) {
    const sp = def.params
    if (!inWindow(hm, def.buyWindow)) continue
    const db = dailyBuys[def.id]?.date === today ? dailyBuys[def.id] : { date: today, count: 0 }
    dailyBuys[def.id] = db
    const stratPos = positions.filter(p => p.strategyId === def.id)
    if (riskBlocked) continue            // 熔断/回撤暂停：所有策略不开仓（日志已在上方输出）
    if (todayBuyCount + boughtThisScan >= aiCfg.maxDailyBuys) {
      // 全局日开仓上限：每日只记一条日志
      if (emptyLogged.__buycap__ !== today) {
        emptyLogged.__buycap__ = today
        logs.push({ time: t, type: 'risk', text: `单日全局新开仓上限 ${aiCfg.maxDailyBuys} 笔已用完，今日不再开仓（可在 AI 参数设置中调整）` })
      }
      continue
    }
    if (db.count >= sp.maxDailyBuys) continue
    if (stratPos.length >= sp.maxPositions) continue
    if (positions.length >= aiCfg.maxTotalPositions) continue

    // 候选评估（记录第一名未通过原因，用于空仓日志说明）
    const passed: { sig: { code: string; name: string; score: number }; px: number; pct: number }[] = []
    let bestReject = ''
    // 外部实时扫描器候选（首板/回马枪/单阳不破/趋势合力/弱转强：全部条件已在扫描端把关）
    const isExt = def.kind === 'firstboard' || def.kind === 'pullbackgun' || def.kind === 'singleyang'
      || def.kind === 'trendpack' || def.kind === 'weaktostrong'
    const extCands: { code: string; name: string; price: number; pct: number; score: number }[] | undefined =
      def.kind === 'firstboard' ? mkt.firstboard
      : def.kind === 'pullbackgun' ? mkt.pullbackgun
      : def.kind === 'singleyang' ? mkt.singleyang
      : def.kind === 'trendpack' ? mkt.trendpack
      : def.kind === 'weaktostrong' ? mkt.weaktostrong
      : undefined
    if (isExt) {
      for (const c of extCands ?? []) {
        if (positions.some(p => p.code === c.code)) continue
        const px = mkt.quotes[c.code]?.price ?? c.price
        if (!(px > 0)) continue
        if (c.score < sp.minScore) { if (!bestReject) bestReject = `${c.name} 评分 ${c.score} < 阈值 ${sp.minScore}`; continue }
        passed.push({ sig: { code: c.code, name: c.name, score: c.score }, px, pct: c.pct })
      }
      if (!(extCands?.length)) bestReject = `「${def.name}」实时扫描暂无全部条件达标的标的（形态/量能/资金/情绪任一不满足，或数据源限流）`
    } else {
      for (const sig of mkt.signals) {
        if (positions.some(p => p.code === sig.code)) continue
        const q = mkt.quotes[sig.code]
        const px = q?.price ?? 0
        if (!px) continue
        const pc = q?.prevClose ?? prevClose[sig.code]
        if (!pc || pc <= 0) { if (!bestReject) bestReject = `${sig.name} 缺少昨收价，无法计算当日涨幅`; continue }
        const pct = (px / pc - 1) * 100
        if (sig.score < sp.minScore) { if (!bestReject) bestReject = `${sig.name} 信号分 ${sig.score} < 阈值 ${sp.minScore}`; continue }
        if (pct < sp.pctMin || pct > sp.pctMax) { if (!bestReject) bestReject = `${sig.name} 当日涨幅 ${pct.toFixed(1)}% 不在区间 ${sp.pctMin}%~${sp.pctMax}%`; continue }
        if (def.kind === 'leader' && top1 && sig.code !== top1.code) { if (!bestReject) bestReject = `${sig.name} 非信号分 Top1（当前 Top1：${top1.name}）`; continue }
        const reject = kindGate(def, sp, px, pct, histCloses(mkt, sig.code, today))
        if (reject) { if (!bestReject) bestReject = `${sig.name} ${reject}`; continue }
        passed.push({ sig, px, pct })
      }
    }

    if (!passed.length) {
      // 无合格标的坚决不开仓：每策略每日只记一条空仓原因日志
      if (emptyLogged[def.id] !== today) {
        emptyLogged[def.id] = today
        const candCount = isExt ? (extCands?.length ?? 0) : mkt.signals.length
        logs.push({
          time: t, type: 'scan', strategy: def.name,
          text: candCount
            ? `买入窗口 ${def.buyWindow[0]}-${def.buyWindow[1]} 内评估 ${candCount} 只候选，无满足条件的标的（${bestReject || '均不满足买入条件'}），今日空仓观望`
            : (bestReject || '候选数据尚未就绪，今日空仓观望'),
        })
      }
      continue
    }

    const quota = Math.min(sp.maxDailyBuys - db.count, sp.maxPositions - stratPos.length,
      aiCfg.maxTotalPositions - positions.length, aiCfg.maxDailyBuys - todayBuyCount - boughtThisScan)
    if (quota <= 0) continue
    // 单票仓位：策略级占比 ≤ 全局单票最大占比上限
    const effPositionPct = Math.min(sp.positionPct, aiCfg.maxPositionPct / 100)
    for (const c of passed.slice(0, quota)) {
      const budget = Math.min(equity * effPositionPct, cash)
      const unitCost = c.px * (1 + FEE_BUY + slipBps(budget, costCfg) / 1e4)
      const shares = Math.floor(budget / (unitCost * 100)) * 100
      if (shares < 100) {
        logs.push({ time: t, type: 'info', strategy: def.name, text: `${c.sig.name} 条件达标，但可用资金不足买入 100 股，放弃` })
        continue
      }
      const fill = +buyFill(c.px, shares * c.px, costCfg).toFixed(3)
      const cost = +(fill * (1 + FEE_BUY)).toFixed(3)
      cash = +(cash - shares * cost).toFixed(2)
      positions.push({
        code: c.sig.code, name: c.sig.name, shares, cost, buyTime: t, buyDate: today,
        todayBought: shares, score: c.sig.score, strategyId: def.id, strategyName: def.name,
      })
      db.count++
      const reason = `信号分 ${c.sig.score}，当日涨幅 ${c.pct.toFixed(1)}%，符合「${def.name}」买入条件（成交价已计滑点+冲击）`
      trades.push({
        time: t, action: '买入', code: c.sig.code, name: c.sig.name, price: fill, shares,
        amount: +(shares * fill).toFixed(2), fee: +(shares * fill * FEE_BUY).toFixed(2),
        reason, strategyId: def.id, strategyName: def.name,
      })
      const txt = `买入 ${c.sig.name} ${shares}股 @ ¥${fill.toFixed(2)}（${reason}）`
      logs.push({ time: t, type: 'buy', strategy: def.name, text: txt })
      events.push({ kind: 'buy', text: `[${def.name}] ${txt}` })
      boughtThisScan++
    }
  }

  return { acc: { ...acc, cash, positions, trades, logs, prevClose, dailyBuys, emptyLogged, peakEquity }, events }
}

// —— 全局风控状态（引擎闸门与 UI 头部徽章共用同一计算，保证口径一致）——
export interface StratRiskState {
  equity: number        // 当前净值（现金 + 持仓市值）
  peakEquity: number    // 净值历史高点
  dayPnl: number        // 今日盈亏（已实现卖出 + 持仓较昨收浮动）
  circuitOn: boolean    // 日内亏损熔断触发中
  circuitLine: number   // 熔断线金额（负数，0=未启用）
  drawdown: number      // 当前回撤 0-1
  ddPauseOn: boolean    // 回撤暂停触发中
}
export function evalStratRisk(acc: StratAccount,
  quotes: Record<string, { price: number; prevClose?: number }>,
  aiCfg: StratAiCfg, today: string): StratRiskState {
  const equity = acc.cash + acc.positions.reduce((s, p) => s + p.shares * (quotes[p.code]?.price ?? p.cost), 0)
  const peakEquity = Math.max(acc.peakEquity ?? acc.initial, equity)
  const todayRealized = acc.trades.filter(x => x.action === '卖出' && x.pnl != null && x.time.slice(0, 10) === today)
    .reduce((s, x) => s + (x.pnl ?? 0), 0)
  const dayFloat = acc.positions.reduce((s, p) => {
    const px = quotes[p.code]?.price ?? p.cost
    const pc = quotes[p.code]?.prevClose ?? acc.prevClose[p.code] ?? p.cost
    return s + p.shares * (px - pc)
  }, 0)
  const dayPnl = todayRealized + dayFloat
  const circuitLine = aiCfg.dayLossCircuitPct > 0 && acc.initial > 0
    ? -acc.initial * aiCfg.dayLossCircuitPct / 100 : 0
  const drawdown = peakEquity > 0 ? Math.max(0, 1 - equity / peakEquity) : 0
  return {
    equity, peakEquity, dayPnl,
    circuitOn: circuitLine < 0 && dayPnl <= circuitLine,
    circuitLine,
    drawdown,
    ddPauseOn: aiCfg.drawdownPausePct > 0 && drawdown * 100 >= aiCfg.drawdownPausePct,
  }
}

// —— 账户估值与统计 ——
export interface StratHoldingVal extends StratPosition {
  price: number
  mktVal: number
  pnl: number
  pnlPct: number
  dayPnl: number
  holdDays: number
  sellable: boolean
}

export interface StratVal {
  total: number
  cash: number
  pnl: number
  pnlPct: number
  dayPnl: number
  holdings: StratHoldingVal[]
  sellCount: number
  winCount: number
  winRate: number
  tradeCount: number
  todayTrades: number
}

export function valueStrat(acc: StratAccount,
  quotes: Record<string, { price: number; prevClose?: number }>, now: Date, respectT1 = true): StratVal {
  const today = dateStr(now)
  const holdings: StratHoldingVal[] = acc.positions.map(p => {
    const price = quotes[p.code]?.price ?? p.cost
    const pc = quotes[p.code]?.prevClose ?? acc.prevClose[p.code] ?? p.cost
    const mktVal = p.shares * price
    return {
      ...p, price, mktVal,
      pnl: +(p.shares * (price - p.cost)).toFixed(2),
      pnlPct: p.cost > 0 ? price / p.cost - 1 : 0,
      dayPnl: +(p.shares * (price - pc)).toFixed(2),
      holdDays: daysBetween(p.buyDate, today),
      sellable: !respectT1 || p.shares - Math.min(Math.max(p.buyDate === today ? p.todayBought : 0, 0), p.shares) > 0,
    }
  })
  const sells = acc.trades.filter(x => x.action === '卖出' && x.pnl != null)
  const wins = sells.filter(x => (x.pnl ?? 0) > 0)
  const total = acc.cash + holdings.reduce((s, h) => s + h.mktVal, 0)
  const todayRealized = sells.filter(x => x.time.slice(0, 10) === today).reduce((s, x) => s + (x.pnl ?? 0), 0)
  const pnl = total - acc.initial
  return {
    total: +total.toFixed(2), cash: acc.cash,
    pnl: +pnl.toFixed(2), pnlPct: acc.initial > 0 ? pnl / acc.initial : 0,
    dayPnl: +(holdings.reduce((s, h) => s + h.dayPnl, 0) + todayRealized).toFixed(2),
    holdings,
    sellCount: sells.length, winCount: wins.length,
    winRate: sells.length ? wins.length / sells.length : 0,
    tradeCount: acc.trades.length,
    todayTrades: acc.trades.filter(x => x.time.slice(0, 10) === today).length,
  }
}
