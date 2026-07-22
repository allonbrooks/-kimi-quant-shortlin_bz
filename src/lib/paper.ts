// 模拟盘账户：localStorage 持久化，随行情每日估值
import type { LiveSignal } from './live'

export interface Position {
  code: string
  name: string
  shares: number
  cost: number      // 买入均价（含买入费用摊入）
  buyDate: string
  manual?: boolean  // 手动新增的自选持仓（非因子模型选出）
}

export interface PaperAccount {
  strategy?: string   // 账户跟随的策略 key
  startDate: string
  initial: number
  cash: number
  positions: Position[]
  trades: { date: string; action: string; detail: string }[]
}

const keyOf = (user: string) => `paper_account_v1_${user}`
const t1Key = (user: string) => `paper_t1_${user}`
export const FEE_BUY = 0.00025
export const FEE_SELL = 0.00075 // 含印花税

// 手动模拟盘 T+1 开关（默认开启，更贴近实盘）
export function loadPaperT1(user: string): boolean {
  try { const v = localStorage.getItem(t1Key(user)); return v == null ? true : v === '1' } catch { return true }
}
export function savePaperT1(user: string, on: boolean) {
  localStorage.setItem(t1Key(user), on ? '1' : '0')
}

export function loadAccount(user: string): PaperAccount | null {
  try {
    const raw = localStorage.getItem(keyOf(user))
    return raw ? JSON.parse(raw) : null
  } catch { return null }
}
export function saveAccount(user: string, a: PaperAccount) {
  localStorage.setItem(keyOf(user), JSON.stringify(a))
}
export function resetAccount(user: string) {
  localStorage.removeItem(keyOf(user))
}

// 从排行榜中挑选买得起的信号（每只预算 budget，最多 count 只）
function pickAffordable(signals: LiveSignal[], budget: number, count: number) {
  const picked: { s: LiveSignal; shares: number }[] = []
  for (const s of signals) {
    if (picked.length >= count) break
    const shares = Math.floor(budget / (s.lotCost * (1 + FEE_BUY))) * 100
    if (shares >= 100) picked.push({ s, shares })
  }
  return picked
}

// 建仓：按排行榜顺序选前3只买得起的，各分配 1/3 资金
export function openAccount(signals: LiveSignal[], asOf: string, initial = 10000, strategy = 'balanced', nHold = 3): PaperAccount {
  let cash = initial
  const positions: Position[] = []
  const trades: PaperAccount['trades'] = []
  for (const { s, shares } of pickAffordable(signals, initial / nHold, nHold)) {
    const cost = +(s.price * (1 + FEE_BUY)).toFixed(3)
    cash -= shares * cost
    positions.push({ code: s.code, name: s.name, shares, cost, buyDate: asOf })
    trades.push({ date: asOf, action: '买入', detail: `${s.name} ${shares}股 @ ¥${s.price}` })
  }
  return { strategy, startDate: asOf, initial, cash: +cash.toFixed(2), positions, trades }
}

// 调仓：卖出全部现有持仓，按最新 Top3 重建
export function rebalance(acc: PaperAccount, signals: LiveSignal[], asOf: string,
  prices: Record<string, Record<string, number>>, strategy?: string, nHold = 3, respectT1 = false): PaperAccount {
  let cash = acc.cash
  const trades = [...acc.trades]
  // 手动新增的自选持仓在调仓时保留，只重建因子仓位
  const manual = acc.positions.filter(p => p.manual)
  // T+1：当日买入的持仓锁仓，调仓时保留并跳过卖出
  const locked = respectT1 ? acc.positions.filter(p => !p.manual && p.buyDate === asOf) : []
  for (const p of acc.positions.filter(p => !p.manual && !locked.includes(p))) {
    const px = latestPrice(prices[p.code], p.cost)
    const proceeds = p.shares * px * (1 - FEE_SELL)
    cash += proceeds
    trades.push({ date: asOf, action: '卖出', detail: `${p.name} ${p.shares}股 @ ¥${px.toFixed(2)}` })
  }
  const budget = cash / nHold
  const positions: Position[] = [...manual, ...locked]
  for (const { s, shares } of pickAffordable(signals, budget, nHold)) {
    if (manual.some(m => m.code === s.code) || locked.some(l => l.code === s.code)) continue
    const cost = +(s.price * (1 + FEE_BUY)).toFixed(3)
    cash -= shares * cost
    positions.push({ code: s.code, name: s.name, shares, cost, buyDate: asOf })
    trades.push({ date: asOf, action: '买入', detail: `${s.name} ${shares}股 @ ¥${s.price}` })
  }
  return { ...acc, strategy: strategy ?? acc.strategy, cash: +cash.toFixed(2), positions, trades }
}

// 手动新增自选持仓（非因子模型选出）
export function addManualPosition(acc: PaperAccount, code: string, name: string,
  price: number, shares: number, asOf: string): PaperAccount | { error: string } {
  if (acc.positions.some(p => p.code === code)) return { error: '该股已在持仓中' }
  if (shares < 100 || shares % 100 !== 0) return { error: '买入股数须为100的整数倍（A股最小交易单位为100股）' }
  const cost = +(price * (1 + FEE_BUY)).toFixed(3)
  const total = shares * cost
  if (total > acc.cash) return { error: `可用余额不足：买入${shares}股需 ¥${total.toFixed(2)}（含佣金），当前可用 ¥${acc.cash.toFixed(2)}` }
  const positions = [...acc.positions, { code, name, shares, cost, buyDate: asOf, manual: true }]
  const trades = [...acc.trades, { date: asOf, action: '买入', detail: `[自选] ${name} ${shares}股 @ ¥${price}` }]
  return { ...acc, cash: +(acc.cash - total).toFixed(2), positions, trades }
}

// 增资/减资：amount 正为入金、负为出金（同步调整本金基数，保持收益率口径一致）
export function adjustCash(acc: PaperAccount, amount: number, date: string): PaperAccount {
  const cash = +(acc.cash + amount).toFixed(2)
  const initial = +(acc.initial + amount).toFixed(2)
  if (cash < 0) return acc
  const trades = [...acc.trades, {
    date, action: amount >= 0 ? '入金' : '出金',
    detail: `${amount >= 0 ? '转入' : '转出'} ¥${Math.abs(amount).toLocaleString()}，本金基数调整为 ¥${initial.toLocaleString()}`,
  }]
  return { ...acc, cash, initial, trades }
}


// 单只卖出（止损/止盈/主动卖出）；respectT1 开启时当日买入不可卖
export function sellPosition(acc: PaperAccount, code: string,
  prices: Record<string, Record<string, number>>, asOf: string, reason = '卖出',
  respectT1 = false): PaperAccount | { error: string } {
  const pos = acc.positions.find(p => p.code === code)
  if (!pos) return acc
  if (respectT1 && pos.buyDate === asOf) {
    return { error: `${pos.name} 为当日买入，按 T+1 规则当日不可卖出，请明日再操作（可在模拟盘标题栏关闭 T+1 开关）` }
  }
  const px = latestPrice(prices[code], pos.cost)
  const proceeds = pos.shares * px * (1 - FEE_SELL)
  const trades = [...acc.trades, {
    date: asOf, action: reason,
    detail: `${pos.name} ${pos.shares}股 @ ¥${px.toFixed(2)}，回收 ¥${proceeds.toFixed(2)}`,
  }]
  return {
    ...acc,
    cash: +(acc.cash + proceeds).toFixed(2),
    positions: acc.positions.filter(p => p.code !== code),
    trades,
  }
}

export function latestPrice(p: Record<string, number> | undefined, fallback: number): number {
  if (!p) return fallback
  const ds = Object.keys(p).sort()
  return ds.length ? p[ds[ds.length - 1]] : fallback
}

// 撤销单笔交易（仅买入/卖出），回滚资金与持仓；codeOf 用股票名称反查代码（来自股票池）
export function undoTrade(acc: PaperAccount, index: number,
  codeOf?: (name: string) => string): PaperAccount | { error: string } {
  const t = acc.trades[index]
  if (!t) return { error: '交易记录不存在' }
  const trades = [...acc.trades]
  let positions = [...acc.positions]
  let cash = acc.cash
  if (t.action === '买入' || t.action === '条件单买入') {
    const m = t.detail.match(/(\d+)股 @ ¥([\d.]+)/)
    if (!m) return { error: '无法解析该笔买入记录' }
    const shares = +m[1], price = +m[2]
    const name = t.detail.replace('[自选] ', '').replace('[条件单] ', '').split(' ')[0]
    const i = positions.findIndex(p => p.name === name && p.shares === shares)
    if (i < 0) return { error: `「${name}」已不在持仓中（可能已卖出），请先撤销后续的卖出记录` }
    positions = positions.filter((_, j) => j !== i)
    cash = +(cash + shares * price * (1 + FEE_BUY)).toFixed(2)
  } else if (t.action.includes('卖出')) {
    // 手动卖出带「，回收 ¥X」后缀；调仓卖出只有「名称 股数 @ ¥价」，需按成交价回算回款（费率与卖出一致）
    const m = t.detail.match(/^(.+?) (\d+)股 @ ¥([\d.]+)(?:，回收 ¥([\d.]+))?/)
    if (!m) return { error: '无法解析该笔卖出记录' }
    const [, name, shares, px, proceedsStr] = m
    const proceeds = proceedsStr
      ? +proceedsStr
      : +(+shares * +px * (1 - FEE_SELL)).toFixed(2)
    if (positions.some(p => p.name === name)) return { error: `当前已持有「${name}」，无法恢复卖出前的持仓` }
    const next = +(cash - +proceeds).toFixed(2)
    if (next < 0) return { error: '撤销后可用资金将为负（资金已被后续交易占用），请先撤销后续交易' }
    cash = next
    const buy = trades.find((x, j) => j !== index && (x.action === '买入' || x.action === '条件单买入') && x.detail.includes(name))
    const bm = buy ? buy.detail.match(/(\d+)股 @ ¥([\d.]+)/) : null
    positions.push({
      code: codeOf?.(name) ?? '', name, shares: +shares,
      cost: bm ? +(+bm[2] * (1 + FEE_BUY)).toFixed(3) : 0,
      buyDate: buy ? buy.date : t.date,
      ...(buy?.detail.startsWith('[自选]') || buy?.detail.startsWith('[条件单]') ? { manual: true } : {}),
    })
  } else {
    return { error: '该记录类型（入金/出金等）不支持撤销' }
  }
  trades.splice(index, 1)
  return { ...acc, cash, positions, trades }
}

// 估值
export function valueAccount(acc: PaperAccount, prices: Record<string, Record<string, number>>) {
  let marketValue = 0
  const holdings = acc.positions.map(p => {
    const px = latestPrice(prices[p.code], p.cost)
    const mv = p.shares * px
    marketValue += mv
    const pnl = (px - p.cost) * p.shares
    return { ...p, price: px, marketValue: mv, pnl, pnlPct: px / p.cost - 1 }
  })
  const total = acc.cash + marketValue
  return {
    holdings,
    cash: acc.cash,
    marketValue,
    total,
    pnl: total - acc.initial,
    pnlPct: total / acc.initial - 1,
  }
}

// 账户净值曲线（从建仓日起，用价格历史回填）
export function equityCurve(acc: PaperAccount, prices: Record<string, Record<string, number>>) {
  const dateSet = new Set<string>()
  acc.positions.forEach(p => Object.keys(prices[p.code] ?? {}).forEach(d => dateSet.add(d)))
  dateSet.add(acc.startDate)
  const dates = [...dateSet].filter(d => d >= acc.startDate).sort()
  return dates.map(d => {
    let mv = 0
    for (const p of acc.positions) {
      const hist = prices[p.code] ?? {}
      const px = hist[d] ?? latestPrice(hist, p.cost)
      mv += p.shares * px
    }
    return { date: d, equity: +(acc.cash + mv).toFixed(0) }
  })
}
