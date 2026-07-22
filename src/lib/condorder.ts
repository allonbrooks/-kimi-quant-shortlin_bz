// 条件单：挂在手动模拟盘（paper 模块），行情 tick 评估触发，成交走 paper 一致费率/T+1 口径
import { FEE_BUY, FEE_SELL, type PaperAccount, type Position } from './paper'

export type CondKind = 'tp_sell' | 'sl_sell' | 'px_buy' | 'px_sell'

export interface CondOrder {
  id: string
  code: string
  name: string
  kind: CondKind
  value: number      // tp_sell/sl_sell：相对成本价的盈亏 %；px_buy/px_sell：目标价（元）
  shares: number     // px_buy/px_sell 股数；tp_sell/sl_sell 固定为持仓全部
  createdAt: number
  status: 'pending' | 'triggered' | 'cancelled'
  triggeredAt?: string
  fillPrice?: number
  note?: string
}

export const COND_KINDS: { kind: CondKind; label: string; unit: string; needShares: boolean }[] = [
  { kind: 'tp_sell', label: '止盈卖出（涨至成本+X%）', unit: '%', needShares: false },
  { kind: 'sl_sell', label: '止损卖出（跌至成本-X%）', unit: '%', needShares: false },
  { kind: 'px_buy', label: '到价买入（跌至 X 元买 N 股）', unit: '元', needShares: true },
  { kind: 'px_sell', label: '到价卖出（涨至 X 元卖 N 股）', unit: '元', needShares: true },
]
export const condKindLabel = (k: CondKind) => COND_KINDS.find(x => x.kind === k)?.label ?? k

export function condDesc(o: CondOrder): string {
  switch (o.kind) {
    case 'tp_sell': return `${o.name} 涨至成本 +${o.value}% 全部卖出`
    case 'sl_sell': return `${o.name} 跌至成本 ${o.value}% 全部卖出`
    case 'px_buy': return `${o.name} 跌至 ¥${o.value} 买入 ${o.shares}股`
    case 'px_sell': return `${o.name} 涨至 ¥${o.value} 卖出 ${o.shares}股`
  }
}

const keyOf = (u: string) => `cond_orders_v1_${u}`

export function loadCondOrders(user: string): CondOrder[] {
  try {
    const arr = JSON.parse(localStorage.getItem(keyOf(user)) ?? '[]')
    return Array.isArray(arr) ? arr : []
  } catch { return [] }
}
export function saveCondOrders(user: string, orders: CondOrder[]) {
  localStorage.setItem(keyOf(user), JSON.stringify(orders))
}
export function addCondOrder(user: string, o: Omit<CondOrder, 'id' | 'createdAt' | 'status'>): CondOrder {
  const orders = loadCondOrders(user)
  const order: CondOrder = {
    ...o,
    id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
    status: 'pending',
  }
  orders.push(order)
  saveCondOrders(user, orders)
  return order
}

// —— 成交落账（与 paper.ts 费率口径一致；买入标记 manual: true 以便调仓时保留）——
export function applyCondBuy(acc: PaperAccount, code: string, name: string,
  price: number, shares: number, asOf: string): PaperAccount | { error: string } {
  if (acc.positions.some(p => p.code === code)) return { error: `${name} 已在持仓中，条件单买入跳过` }
  const cost = +(price * (1 + FEE_BUY)).toFixed(3)
  const total = shares * cost
  if (total > acc.cash) return { error: `可用余额不足：买入 ${name} ${shares}股需 ¥${total.toFixed(2)}，当前可用 ¥${acc.cash.toFixed(2)}` }
  const positions = [...acc.positions, { code, name, shares, cost, buyDate: asOf, manual: true }]
  const trades = [...acc.trades, { date: asOf, action: '条件单买入', detail: `[条件单] ${name} ${shares}股 @ ¥${price.toFixed(2)}` }]
  return { ...acc, cash: +(acc.cash - total).toFixed(2), positions, trades }
}

export function applyCondSell(acc: PaperAccount, code: string,
  shares: number, price: number, asOf: string): PaperAccount | { error: string } {
  const pos = acc.positions.find(p => p.code === code)
  if (!pos) return { error: '持仓已不存在' }
  const sellShares = Math.min(shares, pos.shares)
  const proceeds = +(sellShares * price * (1 - FEE_SELL)).toFixed(2)
  const positions: Position[] = sellShares >= pos.shares
    ? acc.positions.filter(p => p.code !== code)
    : acc.positions.map(p => p.code === code ? { ...p, shares: p.shares - sellShares } : p)
  const trades = [...acc.trades, {
    date: asOf, action: '条件单卖出',
    detail: `${pos.name} ${sellShares}股 @ ¥${price.toFixed(2)}，回收 ¥${proceeds.toFixed(2)}`,
  }]
  return { ...acc, cash: +(acc.cash + proceeds).toFixed(2), positions, trades }
}

// —— 评估并触发（调用方保证：仅在交易时段内调用；quotes 为最新报价）——
// 返回更新后的账户（无成交则为原账户）与成交/失败说明列表
export function evalCondOrders(
  user: string,
  acc: PaperAccount,
  quotes: Record<string, { price: number }>,
  asOf: string,
  respectT1: boolean,
): { acc: PaperAccount; fills: { order: CondOrder; text: string; ok: boolean }[] } {
  const orders = loadCondOrders(user)
  const pendings = orders.filter(o => o.status === 'pending')
  if (!pendings.length) return { acc, fills: [] }
  let cur = acc
  const fills: { order: CondOrder; text: string; ok: boolean }[] = []
  const timeStr = new Date().toLocaleString('zh-CN', { hour12: false })
  for (const o of pendings) {
    const q = quotes[o.code]
    if (!q || !(q.price > 0)) continue
    const pos = cur.positions.find(p => p.code === o.code)
    let trigger = false
    if (o.kind === 'tp_sell' && pos) trigger = q.price / pos.cost - 1 >= o.value / 100
    if (o.kind === 'sl_sell' && pos) trigger = q.price / pos.cost - 1 <= o.value / 100
    if (o.kind === 'px_buy') trigger = q.price <= o.value
    if (o.kind === 'px_sell') trigger = q.price >= o.value
    if (!trigger) continue
    const tgt = orders.find(x => x.id === o.id)!
    if (o.kind === 'px_buy') {
      const r = applyCondBuy(cur, o.code, o.name, q.price, o.shares, asOf)
      if ('error' in r) {
        tgt.status = 'cancelled'; tgt.note = r.error; tgt.triggeredAt = timeStr
        fills.push({ order: o, text: `条件单买入失败：${r.error}`, ok: false })
      } else {
        cur = r; tgt.status = 'triggered'; tgt.triggeredAt = timeStr; tgt.fillPrice = q.price
        fills.push({ order: o, text: `条件单买入成交：${o.name} ${o.shares}股 @ ¥${q.price.toFixed(2)}`, ok: true })
      }
    } else {
      // 卖出类：T+1 锁仓则跳过（次日再触发）
      if (pos && respectT1 && pos.buyDate === asOf) continue
      const shares = o.kind === 'px_sell' ? o.shares : (pos?.shares ?? 0)
      if (!pos || shares < 100) {
        tgt.status = 'cancelled'; tgt.note = '持仓不足，条件单作废'; tgt.triggeredAt = timeStr
        fills.push({ order: o, text: `条件单卖出作废：${o.name} 持仓不足`, ok: false })
        continue
      }
      const r = applyCondSell(cur, o.code, shares, q.price, asOf)
      if ('error' in r) {
        fills.push({ order: o, text: `条件单卖出失败：${r.error}`, ok: false })
      } else {
        cur = r; tgt.status = 'triggered'; tgt.triggeredAt = timeStr; tgt.fillPrice = q.price
        fills.push({ order: o, text: `条件单卖出成交：${o.name} ${Math.min(shares, pos.shares)}股 @ ¥${q.price.toFixed(2)}`, ok: true })
      }
    }
  }
  saveCondOrders(user, orders)
  return { acc: cur, fills }
}
