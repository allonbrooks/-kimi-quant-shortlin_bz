// 「涨停回马枪（N字低吸）」实时选股器
// 口径：
// - 前提：近 2~8 个交易日前出现过放量涨停（东财涨停池确定涨停日；日线验证当日量 ≥ 前5日均量 ×1.8）
// - 回调期：最近完成日量 < 涨停日量一半（缩量）；期间收盘价从未跌破涨停日最低价
// - 位置：现价在 10 日线上方或 ±2% 以内
// - 企稳信号（当日，实时报价 open/high/low/price）：长下影（下影线≥实体2倍）/ 小阳（涨幅0~2%）/ 阳包阴，且当日翻红
// 降级：涨停池某日不可达则跳过该日并标注；实时报价缺失的标的跳过
import { emUlist } from './emapi'
import { fetchZtPool } from './sentiment'
import { fetchDailyKline } from './kline'
import { prevTradingDay, calDateStr, tradingDaysBetween } from './calendar'
import type { StrategyParams } from './strategies'

export interface GunCand {
  code: string
  name: string
  price: number
  pct: number
  score: number
  limitDate: string // 涨停日
}

export interface GunScanResult {
  list: GunCand[]
  degraded: string[]
  at: number
}

let cache: { key: string; at: number; result: GunScanResult } | null = null
const CACHE_MS = 60_000

export async function scanPullbackGun(p: StrategyParams): Promise<GunScanResult> {
  const key = JSON.stringify(p)
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.result

  const degraded: string[] = []
  const pbMin = p.hmgPbMin ?? 2
  const pbMax = p.hmgPbMax ?? 8
  const limVolRatio = p.hmgVolRatio ?? 1.8
  const today = calDateStr(new Date())

  // 1) 收集近 pbMax 个交易日的涨停池（回调 2~8 日 → 涨停日窗口为 T-pbMax .. T-pbMin）
  const codeLimitDay = new Map<string, { name: string; date: string }>()
  let d = prevTradingDay(new Date())
  let probed = 0
  for (let back = 1; back <= pbMax && probed < pbMax; back++) {
    const ds = calDateStr(d)
    probed++
    const pool = await fetchZtPool(ds)
    if (!pool) { degraded.push(`涨停池 ${ds} 不可达，该日涨停股未纳入回马枪标的池`); d = prevTradingDay(d); continue }
    const gap = tradingDaysBetween(ds, today)
    if (gap >= pbMin && gap <= pbMax) {
      for (const it of pool.items) {
        // 同一股票多次涨停取最近一次（按日期从近到远遍历，首次出现即最近）
        if (!codeLimitDay.has(it.code)) codeLimitDay.set(it.code, { name: it.name, date: ds })
      }
    }
    d = prevTradingDay(d)
  }

  // 2) 逐票精筛（日线结构 + 实时企稳信号），并发 4
  const entries = [...codeLimitDay.entries()].slice(0, 40)
  const out: GunCand[] = []
  const queue = [...entries]
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const [code, info] = queue.shift()!
      try {
        const krows = await fetchDailyKline(code, 60)
        if (krows.length < 15) continue
        // 完成的 bar（排除今日盘中未完成 bar）
        const bars = krows[krows.length - 1].date === today ? krows.slice(0, -1) : krows
        const li = bars.findIndex(r => r.date === info.date)
        if (li < 6) continue
        const lim = bars[li]
        // 放量涨停验证：涨停日量 ≥ 前5日均量 ×1.8
        const avg5 = bars.slice(li - 5, li).reduce((s, r) => s + r.vol, 0) / 5 || 1
        if (lim.vol < avg5 * limVolRatio) continue
        // 回调期（涨停日之后的完成 bar）：2~8 日、缩量、不破涨停日最低价
        const after = bars.slice(li + 1)
        if (after.length < pbMin || after.length > pbMax) continue
        if (!after.every(r => r.close >= lim.low)) continue
        if (after[after.length - 1].vol >= lim.vol / 2) continue
        // 10 日线（完成 bar）
        const ma10 = bars.slice(-10).reduce((s, r) => s + r.close, 0) / 10
        // 实时报价
        const q = (await emUlist([code], 'f12,f14,f2,f3,f15,f16,f17,f18,f10'))[0]
        if (!q) continue
        const px = Number(q.f2) || 0
        const pct = Number(q.f3) || 0
        const open = Number(q.f17) || 0
        const low = Number(q.f16) || 0
        const prevOpen = bars[bars.length - 1].open
        const prevClose = bars[bars.length - 1].close
        const volRatio = Number(q.f10) || 0
        if (!(px > 0) || pct <= 0) continue // 当日翻红
        if (px < ma10 * 0.98) continue      // 现价在 10 日线上方或 ±2% 内
        // 企稳信号三选一：长下影 / 小阳 / 阳包阴
        const body = Math.abs(px - open)
        const lowerShadow = Math.min(px, open) - low
        const longShadow = open > 0 && low > 0 && lowerShadow >= body * 2 && lowerShadow > 0
        const smallYang = pct <= 2
        const engulf = open > 0 && open < prevClose && px > prevOpen
        if (!longShadow && !smallYang && !engulf) continue
        out.push({
          code, name: String(q.f14) || info.name, price: px, pct,
          score: +(volRatio + pct / 2).toFixed(2),
          limitDate: info.date,
        })
      } catch { /* 单票失败跳过 */ }
    }
  }))
  out.sort((a, b) => b.score - a.score)
  const result: GunScanResult = { list: out.slice(0, 6), degraded, at: Date.now() }
  cache = { key, at: Date.now(), result }
  return result
}
