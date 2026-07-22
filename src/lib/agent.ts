// AI · 量化超短线自动交易引擎（模拟环境）
// 基于公开行情信号自动扫描、自动买卖、快进快出，全程记录决策依据
// v2：新增 滑点/冲击成本模型、底仓 T+0 日内做T、可配置决策频率（最低 500ms）
import { FEE_BUY, FEE_SELL } from './paper'
import type { MoverRow } from './fundflow'
import { isTradingDay, tradingDaysBetween } from './calendar'

export interface AgentConfig {
  maxPositions: number  // 最大同时持仓数 1-5
  positionPct: number   // 单仓资金占总资产比例 0.1-1
  takeProfit: number    // 止盈 %（如 2.5）
  stopLoss: number      // 止损 %（如 -1.5）
  maxHoldDays: number   // 最长持仓天数（自然日，超时强制离场）
  respectT1: boolean    // 是否遵守 A股 T+1（当日买入次日才可卖）
  minScore: number      // 买入信号阈值 0-1
  scanIntervalMs: number      // 决策频率（毫秒），最低 500
  slippageBps: number         // 滑点（基点，双边各计，1bp=0.01%）
  impactBpsPerMillion: number // 冲击成本（基点 / 每百万元成交额）
  enableT0: boolean     // 底仓 T+0：对隔夜持仓日内高抛低吸（卖旧买新，不违反 T+1）
  t0TriggerPct: number  // 做T触发：现价较昨收涨幅 %（如 1.5）
  t0BackPct: number     // 回补条件：较高抛价回落 %（如 0.8）
  t0Fraction: number    // 单次做T股数占可做T底仓比例 0.1-1
}

export const MIN_SCAN_MS = 500 // 决策频率下限（毫秒）

export const DEFAULT_CFG: AgentConfig = {
  maxPositions: 3, positionPct: 0.33, takeProfit: 2.5, stopLoss: -1.5,
  maxHoldDays: 2, respectT1: true, minScore: 0.6,
  scanIntervalMs: 60000, slippageBps: 10, impactBpsPerMillion: 5,
  enableT0: true, t0TriggerPct: 1.5, t0BackPct: 0.8, t0Fraction: 0.5,
}

export interface T0Pending {
  soldShares: number  // 已高抛待回补股数
  soldPrice: number   // 高抛成交价（含滑点）
  time: string        // 高抛时间
}

export interface AgentPosition {
  code: string
  name: string
  shares: number
  cost: number        // 买入均价（含佣金摊入；做T盈利会摊薄成本）
  buyTime: string     // 本地时间
  buyDate: string     // YYYY-MM-DD
  score: number       // 买入时信号分
  signals: string[]   // 触发信号列表
  t0?: T0Pending | null // 待回补的做T高抛
  t0Date?: string     // t0Avail 对应的日期
  t0Avail?: number    // 当日可做T的旧股数（T+1 下当日买入为 0，隔夜的已回补新股不可再做T）
  todayBought?: number // 当日买入股数（T+1 锁仓：可卖数量 = shares - todayBought）
}

export interface AgentTrade {
  time: string        // 本地时间
  action: '买入' | '卖出'
  code: string
  name: string
  price: number
  shares: number
  amount: number      // 成交金额
  fee: number
  reason: string      // 触发理由
  pnl?: number        // 卖出时的盈亏；做T回补时为本轮做T净损益
  pnlPct?: number
}

export interface AgentLog {
  time: string        // 本地时间
  type: 'scan' | 'buy' | 'sell' | 'risk' | 'info' | 'error'
  text: string
}

export interface AgentAccount {
  startTime: string
  initial: number
  cash: number
  positions: AgentPosition[]
  trades: AgentTrade[]
  logs: AgentLog[]
  prevClose: Record<string, number> // 持仓股票昨收（算今日盈亏）
  t0Profit: number    // 累计做T净收益（已扣双边费用）
  t0Count: number     // 完成做T回合数（高抛+回补计 1 次）
  t0Wins: number      // 其中盈利回合数
}

const accKey = (user: string) => `agent_account_v1_${user}`
const cfgKey = (user: string) => `agent_cfg_${user}`
const runKey = (user: string) => `agent_running_${user}`

export function loadAgentAccount(user: string): AgentAccount | null {
  try {
    const raw = localStorage.getItem(accKey(user))
    if (!raw) return null
    const a = JSON.parse(raw) as AgentAccount
    if (!a.prevClose) a.prevClose = {}
    if (a.t0Profit == null) a.t0Profit = 0
    if (a.t0Count == null) a.t0Count = 0
    if (a.t0Wins == null) a.t0Wins = 0
    return a
  } catch { return null }
}
export function saveAgentAccount(user: string, a: AgentAccount) {
  // 日志/流水截断，防止 localStorage 膨胀
  const trimmed = { ...a, logs: a.logs.slice(-300), trades: a.trades.slice(-500) }
  localStorage.setItem(accKey(user), JSON.stringify(trimmed))
}
export function resetAgentAccount(user: string) { localStorage.removeItem(accKey(user)) }

export function loadAgentConfig(user: string): AgentConfig {
  try { return { ...DEFAULT_CFG, ...JSON.parse(localStorage.getItem(cfgKey(user)) ?? '{}') } }
  catch { return { ...DEFAULT_CFG } }
}
export function saveAgentConfig(user: string, c: AgentConfig) {
  localStorage.setItem(cfgKey(user), JSON.stringify(c))
}
export function loadAgentRunning(user: string): boolean {
  return localStorage.getItem(runKey(user)) === '1'
}
export function saveAgentRunning(user: string, on: boolean) {
  localStorage.setItem(runKey(user), on ? '1' : '0')
}

export function openAgentAccount(initial: number, now: Date): AgentAccount {
  const t = fmtTime(now)
  return {
    startTime: t, initial, cash: initial, positions: [], trades: [],
    logs: [{ time: t, type: 'info', text: `AI账户创建，初始模拟资金 ¥${initial.toLocaleString()}。等待启动扫描……` }],
    prevClose: {}, t0Profit: 0, t0Count: 0, t0Wins: 0,
  }
}

export function adjustAgentCash(acc: AgentAccount, amount: number, now: Date): AgentAccount | { error: string } {
  if (!amount) return { error: '金额无效' }
  if (amount < 0 && acc.cash + amount < 0) return { error: `可用资金不足：当前可用 ¥${acc.cash.toFixed(2)}` }
  const t = fmtTime(now)
  return {
    ...acc, initial: acc.initial + amount, cash: +(acc.cash + amount).toFixed(2),
    logs: [...acc.logs, { time: t, type: 'info' as const, text: `${amount > 0 ? '入金' : '出金'} ¥${Math.abs(amount).toLocaleString()}，初始资金调整为 ¥${(acc.initial + amount).toLocaleString()}` }],
  }
}

// —— 信号打分：对异动榜候选股票打 0-1 分并给出可解释信号 ——
export function scoreCandidate(m: MoverRow): { score: number; signals: string[] } {
  const signals: string[] = []
  let score = 0
  if (/ST|退/.test(m.name)) return { score: 0, signals }         // 剔除 ST/退市
  if (m.pct >= 9.5) return { score: 0, signals }                 // 涨停附近无法买入
  if (m.pct >= 2 && m.pct <= 7) { score += 0.25; signals.push(`涨幅 +${m.pct.toFixed(1)}% 强势突破`) }
  else if (m.pct > 7 && m.pct < 9.5) { score += 0.12; signals.push(`涨幅 +${m.pct.toFixed(1)}% 接近涨停，追高风险`) }
  else return { score: 0, signals }
  if (m.volumeRatio >= 3) { score += 0.25; signals.push(`量比 ${m.volumeRatio.toFixed(1)} 急剧放量`) }
  else if (m.volumeRatio >= 2) { score += 0.2; signals.push(`量比 ${m.volumeRatio.toFixed(1)} 明显放量`) }
  else if (m.volumeRatio >= 1.5) { score += 0.1; signals.push(`量比 ${m.volumeRatio.toFixed(1)} 温和放量`) }
  if (m.main > 0) {
    const w = Math.min(m.main / 1e8, 1)
    score += 0.2 * (0.4 + 0.6 * w)
    signals.push(`主力净流入 ${(m.main / 1e4).toFixed(0)} 万`)
  }
  if (m.turnover >= 3 && m.turnover <= 20) { score += 0.15; signals.push(`换手 ${m.turnover.toFixed(1)}% 交投活跃`) }
  else if (m.turnover >= 1.5 && m.turnover < 3) { score += 0.08; signals.push(`换手 ${m.turnover.toFixed(1)}%`) }
  if (m.price >= 5) score += 0.1
  else if (m.price >= 2) score += 0.05
  return { score: +score.toFixed(3), signals }
}

export interface AgentEvent { kind: 'buy' | 'sell'; text: string }

const fmtTime = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ` +
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
const dateStr = (d: Date) => fmtTime(d).slice(0, 10)
const hmStr = (d: Date) => fmtTime(d).slice(11, 16)
const daysBetween = (a: string, b: string) => tradingDaysBetween(a, b) // 持有天数按交易日计（法定节假日以交易所公告为准）

// A股交易时段：交易日（周一至五且非法定节假日）09:30-11:30 / 13:00-15:00
// T+1 以「下一交易日开市」为界——过凌晨 0 点不等于可卖；盘后/夜间/周末/节假日不得成交。
// 法定节假日表见 lib/calendar.ts（以交易所公告为准）；表外日期按工作日处理，残余风险可接受
export function inTradingSession(d: Date): boolean {
  if (!isTradingDay(d)) return false
  const hm = hmStr(d)
  return (hm >= '09:30' && hm <= '11:30') || (hm >= '13:00' && hm < '15:00')
}

// —— 成交成本模型：滑点（bp）+ 冲击成本（bp/百万元），买入加价、卖出减价 ——
export const slipBps = (amount: number, cfg: AgentConfig) =>
  cfg.slippageBps + cfg.impactBpsPerMillion * (amount / 1e6)
export const buyFill = (px: number, amount: number, cfg: AgentConfig) =>
  px * (1 + slipBps(amount, cfg) / 1e4)
export const sellFill = (px: number, amount: number, cfg: AgentConfig) =>
  px * (1 - slipBps(amount, cfg) / 1e4)

// T+1 锁仓股数：优先用 todayBought；旧数据缺字段时按 buyDate 推断（今天建的仓全部锁）
export const lockedShares = (p: AgentPosition, today: string, respectT1: boolean): number => {
  if (!respectT1) return 0
  const tb = p.todayBought ?? (p.buyDate === today ? p.shares : 0)
  return Math.min(Math.max(tb, 0), p.shares)
}

// —— 一轮扫描：先做T回补/卖出，再做T高抛，最后买入，返回新账户与本轮事件 ——
export function runAgentScan(acc: AgentAccount, movers: MoverRow[],
  quotes: Record<string, { price: number; prevClose?: number }>,
  cfg: AgentConfig, now: Date): { acc: AgentAccount; events: AgentEvent[] } {
  const t = fmtTime(now)
  const today = dateStr(now)
  const events: AgentEvent[] = []
  // 非交易时段不产出任何交易：T+1 以「下一交易日开市」为界（过 0 点不可卖），
  // 且盘后/夜间报价静止，用旧价成交没有实际意义
  if (!inTradingSession(now)) return { acc, events }
  let { cash, positions, trades, logs, prevClose } = acc
  let { t0Profit, t0Count, t0Wins } = acc
  positions = positions.map(p => ({ ...p })); trades = [...trades]; logs = [...logs]; prevClose = { ...prevClose }

  // 记录昨收
  for (const [c, q] of Object.entries(quotes)) {
    if (q.prevClose && q.prevClose > 0) prevClose[c] = q.prevClose
  }

  // 1) 持仓处理：做T回补 > 止盈/止损/超时 > 做T高抛
  const kept: AgentPosition[] = []
  for (const p of positions) {
    // 新的一天：重置当日买入锁仓与可做T旧股数（全部转为旧股）
    if (p.t0Date !== today) {
      p.t0Date = today
      // 兼容旧数据：没有 todayBought 字段且今天才建的仓，全天锁仓
      p.todayBought = (p.todayBought == null && p.buyDate === today) ? p.shares : 0
      p.t0Avail = p.shares - lockedShares(p, today, cfg.respectT1)
    }
    const px = quotes[p.code]?.price ?? 0
    if (!px) { kept.push(p); continue }

    // 1a) 做T待回补：回落到线即回补；14:55 后或隔夜挂单强制回补（不隔风险敞口过夜）
    if (p.t0 && p.t0.soldShares > 0) {
      const overnight = p.t0.time.slice(0, 10) !== today
      const force = hmStr(now) >= '14:55' || overnight
      const backLine = +(p.t0.soldPrice * (1 - cfg.t0BackPct / 100)).toFixed(3)
      if (force || px <= backLine) {
        const q = p.t0.soldShares
        const fill = +buyFill(px, q * px, cfg).toFixed(3)
        const pay = +(q * fill * (1 + FEE_BUY)).toFixed(2)
        cash = +(cash - pay).toFixed(2)
        const delta = +(q * p.t0.soldPrice * (1 - FEE_SELL) - q * fill * (1 + FEE_BUY)).toFixed(2) // 本轮做T净损益
        const restored = p.shares + q
        const newCost = +Math.max(0.01, p.cost - delta / restored).toFixed(3) // 做T盈亏摊薄成本
        const reason = force
          ? `做T回补：${overnight ? '隔夜挂单按市价' : '尾盘 14:55 强制'}回补 @ ¥${fill.toFixed(2)}，本轮做T${delta >= 0 ? '盈利' : '亏损'} ¥${Math.abs(delta).toFixed(2)}，成本摊薄至 ¥${newCost.toFixed(2)}`
          : `做T回补：较高抛价 ¥${p.t0.soldPrice.toFixed(2)} 回落 ${cfg.t0BackPct}% 触发回补 @ ¥${fill.toFixed(2)}，本轮做T${delta >= 0 ? '盈利' : '亏损'} ¥${Math.abs(delta).toFixed(2)}，成本摊薄至 ¥${newCost.toFixed(2)}`
        p.shares = restored; p.cost = newCost; p.t0 = null
        // 回补属于当日买入：计入 T+1 锁仓，当日不可再卖/再做T（t0Avail 保持高抛时扣减后的值）
        p.todayBought = (p.todayBought ?? 0) + q
        t0Profit = +(t0Profit + delta).toFixed(2); t0Count++; if (delta > 0) t0Wins++
        trades.push({ time: t, action: '买入', code: p.code, name: p.name, price: fill, shares: q, amount: +(q * fill).toFixed(2), fee: +(q * fill * FEE_BUY).toFixed(2), reason, pnl: delta, pnlPct: +(delta / (q * fill) * 100).toFixed(2) })
        logs.push({ time: t, type: 'buy', text: `${p.name} ${reason}` })
        events.push({ kind: 'buy', text: `${p.name} ${reason}` })
      }
    }

    // 1b) 常规卖出检查（止盈/止损/超时）
    const pnlPct = px / p.cost - 1
    const holdDays = daysBetween(p.buyDate, today)
    let reason = ''
    if (p.shares > 0) {
      if (pnlPct * 100 >= cfg.takeProfit) reason = `止盈：收益 +${(pnlPct * 100).toFixed(1)}% 达到止盈线 +${cfg.takeProfit}%`
      else if (pnlPct * 100 <= cfg.stopLoss) reason = `止损：收益 ${(pnlPct * 100).toFixed(1)}% 触及止损线 ${cfg.stopLoss}%`
      else if (holdDays >= cfg.maxHoldDays) reason = `持仓 ${holdDays} 天超过上限 ${cfg.maxHoldDays} 天，超短线纪律离场`
    }
    if (reason) {
      // T+1：可卖数量 = 持仓 − 当日买入锁仓（券商口径，卖旧留新）
      const locked = lockedShares(p, today, cfg.respectT1)
      const qty = Math.floor((p.shares - locked) / 100) * 100
      if (qty < 100) {
        const why = locked > 0
          ? `当日买入的 ${locked} 股受 T+1 锁仓，可卖数量不足 100 股`
          : '受 T+1 规则限制当日不可卖出'
        logs.push({ time: t, type: 'risk', text: `${p.name} 触发「${reason}」，但${why}，明日优先处理` })
        kept.push(p); continue
      }
      const fill = +sellFill(px, qty * px, cfg).toFixed(3)
      const proceeds = +(qty * fill * (1 - FEE_SELL)).toFixed(2)
      const pnl = +(qty * (fill - p.cost) - qty * fill * FEE_SELL).toFixed(2)
      cash = +(cash + proceeds).toFixed(2)
      trades.push({ time: t, action: '卖出', code: p.code, name: p.name, price: fill, shares: qty, amount: +(qty * fill).toFixed(2), fee: +(qty * fill * FEE_SELL).toFixed(2), reason, pnl, pnlPct: +(fill / p.cost * 100 - 100).toFixed(2) })
      const left = p.shares - qty
      const leftNote = left > 0 ? `，剩余 ${left} 股（含 T+1 锁仓 ${locked} 股）继续持有，明日可卖` : ''
      const txt = `卖出 ${p.name} ${qty}股 @ ¥${fill.toFixed(2)}（${reason}），${pnl >= 0 ? '盈利' : '亏损'} ¥${Math.abs(pnl).toFixed(2)}${leftNote}`
      logs.push({ time: t, type: 'sell', text: txt })
      events.push({ kind: 'sell', text: txt })
      p.shares = left
      p.t0Avail = Math.max(0, (p.t0Avail ?? 0) - qty) // 卖掉的旧股同步扣减当日可做T额度
      if (left > 0 || (p.t0 && p.t0.soldShares > 0)) kept.push(p) // 锁仓剩余或有做T待回补：保留仓位
      continue
    }

    // 1c) 底仓 T+0 高抛：现价较昨收涨幅达标，卖出部分旧股待回落回补（14:50 后不再新开，留足回补时间）
    if (cfg.enableT0 && !p.t0 && (p.t0Avail ?? 0) >= 200 && hmStr(now) < '14:50') {
      const pc = quotes[p.code]?.prevClose ?? prevClose[p.code]
      if (pc && pc > 0) {
        const chgPct = (px / pc - 1) * 100
        if (chgPct >= cfg.t0TriggerPct) {
          const q = Math.min(
            Math.floor((p.t0Avail ?? 0) * cfg.t0Fraction / 100) * 100,
            Math.floor(((p.t0Avail ?? 0) - 100) / 100) * 100, // 至少保留 100 股底仓
          )
          if (q >= 100) {
            const fill = +sellFill(px, q * px, cfg).toFixed(3)
            const proceeds = +(q * fill * (1 - FEE_SELL)).toFixed(2)
            cash = +(cash + proceeds).toFixed(2)
            p.shares -= q; p.t0Avail = (p.t0Avail ?? 0) - q
            p.t0 = { soldShares: q, soldPrice: fill, time: t }
            const reason = `做T高抛：现价较昨收 +${chgPct.toFixed(1)}% 触发（阈值 ${cfg.t0TriggerPct}%），卖出旧仓 ${q} 股 @ ¥${fill.toFixed(2)}，待回落 ${cfg.t0BackPct}% 或尾盘回补（底仓T+0，卖旧买新不违反 T+1）`
            trades.push({ time: t, action: '卖出', code: p.code, name: p.name, price: fill, shares: q, amount: +(q * fill).toFixed(2), fee: +(q * fill * FEE_SELL).toFixed(2), reason })
            logs.push({ time: t, type: 'sell', text: `${p.name} ${reason}` })
            events.push({ kind: 'sell', text: `${p.name} 做T高抛 ${q} 股 @ ¥${fill.toFixed(2)}（较昨收 +${chgPct.toFixed(1)}%）` })
          }
        }
      }
    }
    kept.push(p)
  }
  positions = kept.filter(p => p.shares > 0 || (p.t0 && p.t0.soldShares > 0))

  // 2) 买入检查
  const equity = cash + positions.reduce((s, p) => s + p.shares * (quotes[p.code]?.price ?? p.cost), 0)
  const slots = cfg.maxPositions - positions.filter(p => p.shares > 0).length
  const scored = movers
    .map(m => ({ m, ...scoreCandidate(m) }))
    .filter(x => x.score >= cfg.minScore && !positions.some(p => p.code === x.m.code))
    .sort((a, b) => b.score - a.score)
  let bought = 0
  for (const { m, score, signals } of scored.slice(0, Math.max(slots, 0))) {
    const budget = Math.min(equity * cfg.positionPct, cash)
    const unitCost = m.price * (1 + FEE_BUY + slipBps(budget, cfg) / 1e4)
    const shares = Math.floor(budget / (unitCost * 100)) * 100
    if (shares < 100) {
      logs.push({ time: t, type: 'info', text: `${m.name} 信号分 ${score} 达标，但可用资金不足买入 100 股，放弃` })
      continue
    }
    const bps = slipBps(shares * m.price, cfg)
    const fill = +buyFill(m.price, shares * m.price, cfg).toFixed(3)
    const cost = +(fill * (1 + FEE_BUY)).toFixed(3)
    cash = +(cash - shares * cost).toFixed(2)
    positions.push({ code: m.code, name: m.name, shares, cost, buyTime: t, buyDate: today, score, signals, t0: null, t0Date: today, t0Avail: 0, todayBought: shares })
    trades.push({ time: t, action: '买入', code: m.code, name: m.name, price: fill, shares, amount: +(shares * fill).toFixed(2), fee: +(shares * fill * FEE_BUY).toFixed(2), reason: `信号分 ${score}：${signals.join('；')}（成交价已计滑点+冲击 ${bps.toFixed(0)}bp）` })
    const txt = `买入 ${m.name} ${shares}股 @ ¥${fill.toFixed(2)}（信号分 ${score}）：${signals.join('；')}`
    logs.push({ time: t, type: 'buy', text: txt })
    events.push({ kind: 'buy', text: txt })
    bought++
  }

  // 3) 扫描日志
  const scanTxt = bought
    ? `扫描 ${movers.length} 只异动股，命中 ${scored.length} 只达标信号，建仓 ${bought} 只`
    : positions.length
      ? `扫描 ${movers.length} 只异动股，无新增达标信号；监控 ${positions.length} 只持仓中`
      : `扫描 ${movers.length} 只异动股，暂无符合阈值的信号，继续观望`
  logs.push({ time: t, type: 'scan', text: scanTxt })

  return { acc: { ...acc, cash, positions, trades, logs, prevClose, t0Profit, t0Count, t0Wins }, events }
}

export interface AgentHoldingVal extends AgentPosition {
  price: number
  mktVal: number
  pnl: number
  pnlPct: number
  dayPnl: number
  holdDays: number
  sellable: boolean
  sellableShares: number // 当日可卖股数（= 持仓 − T+1 锁仓）
}

export interface AgentVal {
  total: number
  cash: number
  pnl: number
  pnlPct: number
  dayPnl: number
  holdings: AgentHoldingVal[]
  sellCount: number
  winCount: number
  winRate: number
  avgWin: number
  avgLoss: number
  tradeCount: number
  t0Profit: number
  t0Count: number
  t0Wins: number
}

export function valueAgent(acc: AgentAccount,
  quotes: Record<string, { price: number; prevClose?: number }>,
  cfg: AgentConfig, now: Date): AgentVal {
  const today = dateStr(now)
  const holdings: AgentHoldingVal[] = acc.positions.map(p => {
    const price = quotes[p.code]?.price ?? p.cost
    const pc = quotes[p.code]?.prevClose ?? acc.prevClose[p.code] ?? p.cost
    const mktVal = p.shares * price
    const pnl = +(p.shares * (price - p.cost)).toFixed(2)
    const locked = lockedShares(p, today, cfg.respectT1)
    return {
      ...p, price, mktVal, pnl,
      pnlPct: p.cost > 0 ? price / p.cost - 1 : 0,
      dayPnl: +(p.shares * (price - pc)).toFixed(2),
      holdDays: daysBetween(p.buyDate, today),
      sellable: p.shares - locked > 0,
      sellableShares: p.shares - locked,
    }
  })
  const sells = acc.trades.filter(x => x.action === '卖出' && x.pnl != null)
  const wins = sells.filter(x => (x.pnl ?? 0) > 0)
  const losses = sells.filter(x => (x.pnl ?? 0) <= 0)
  const total = acc.cash + holdings.reduce((s, h) => s + h.mktVal, 0)
  const todayRealized = sells.filter(x => x.time.slice(0, 10) === today).reduce((s, x) => s + (x.pnl ?? 0), 0)
  const todayT0 = acc.trades.filter(x => x.action === '买入' && x.pnl != null && x.time.slice(0, 10) === today)
    .reduce((s, x) => s + (x.pnl ?? 0), 0)
  const pnl = total - acc.initial
  return {
    total: +total.toFixed(2), cash: acc.cash,
    pnl: +pnl.toFixed(2), pnlPct: acc.initial > 0 ? pnl / acc.initial : 0,
    dayPnl: +(holdings.reduce((s, h) => s + h.dayPnl, 0) + todayRealized + todayT0).toFixed(2),
    holdings,
    sellCount: sells.length, winCount: wins.length,
    winRate: sells.length ? wins.length / sells.length : 0,
    avgWin: wins.length ? wins.reduce((s, x) => s + (x.pnl ?? 0), 0) / wins.length : 0,
    avgLoss: losses.length ? losses.reduce((s, x) => s + (x.pnl ?? 0), 0) / losses.length : 0,
    tradeCount: acc.trades.length,
    t0Profit: acc.t0Profit ?? 0, t0Count: acc.t0Count ?? 0, t0Wins: acc.t0Wins ?? 0,
  }
}

export { fmtTime as agentFmtTime }
