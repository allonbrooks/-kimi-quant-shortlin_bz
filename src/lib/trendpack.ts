// 「趋势合力」实时选股器
// 口径：
// - 趋势：MA5 > MA10 > MA20 > MA60 多头排列（完成 bar 收盘价计算）
// - 突破：现价创 20 日新高（高于近 20 根完成 bar 最高收盘价）
// - 量能：当日量比 ≥1.5（clist f10）
// - 资金：当日主力净流入为正（clist f62，东财大单口径）；f62 缺失时降级为仅量价条件并标注
// - 幅度：当日涨幅 1%~7%（pctMin/pctMax 控制，不追涨停）
// 股票池：东财 clist 量比降序 Top100 → 日线精筛，并发 4
import { emClist } from './emapi'
import { fetchDailyKline } from './kline'
import { calDateStr } from './calendar'
import type { StrategyParams } from './strategies'

export interface TpCand {
  code: string
  name: string
  price: number
  pct: number
  score: number
  mainNet: number // 当日主力净流入（元）
}

export interface TpScanResult {
  list: TpCand[]
  degraded: string[]
  at: number
}

let cache: { key: string; at: number; result: TpScanResult } | null = null
const CACHE_MS = 60_000

export async function scanTrendPack(p: StrategyParams): Promise<TpScanResult> {
  const key = JSON.stringify(p)
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.result

  const degraded: string[] = []
  const volRatioMin = p.volRatioMin ?? 1.5
  const newHighDays = 20
  const today = calDateStr(new Date())

  // 1) 股票池：量比降序 Top100，初筛涨幅区间 + 量比 + 主力净流入
  const rows = await emClist({
    fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23',
    fields: 'f12,f14,f2,f3,f10,f62',
    fid: 'f10', po: 1, pz: 100,
  }).catch(() => {
    degraded.push('实时行情 clist 不可达，趋势合力本轮无候选')
    return [] as any[]
  })
  let flowMissing = false
  const pre = rows
    .map((it: any) => ({
      code: String(it.f12), name: String(it.f14),
      price: Number(it.f2) || 0, pct: Number(it.f3) || 0,
      volRatio: Number(it.f10) || 0,
      mainNet: it.f62 == null || it.f62 === '-' ? NaN : Number(it.f62),
    }))
    .filter(c => {
      if (!(c.price > 2) || c.volRatio < volRatioMin) return false
      if (c.pct < p.pctMin || c.pct > p.pctMax) return false
      if (isNaN(c.mainNet)) { flowMissing = true; return true } // 资金字段缺失：降级放行，仅量价条件
      return c.mainNet > 0
    })
    .slice(0, 20)
  if (flowMissing) degraded.push('主力净流入字段缺失，「主力净流入为正」条件已降级为仅量价条件')

  // 2) 日线精筛：多头排列 + 20 日新高，并发 4
  const out: TpCand[] = []
  const queue = [...pre]
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const c = queue.shift()!
      try {
        const krows = await fetchDailyKline(c.code, 90)
        const bars = krows.length && krows[krows.length - 1].date === today ? krows.slice(0, -1) : krows
        if (bars.length < 61) continue
        const closes = bars.map(r => r.close)
        const maOf = (n: number) => closes.slice(-n).reduce((s, v) => s + v, 0) / n
        const ma5 = maOf(5), ma10 = maOf(10), ma20 = maOf(20), ma60 = maOf(60)
        if (!(ma5 > ma10 && ma10 > ma20 && ma20 > ma60)) continue
        const high20 = Math.max(...closes.slice(-newHighDays))
        if (c.price <= high20) continue
        out.push({
          code: c.code, name: c.name, price: c.price, pct: c.pct,
          mainNet: isNaN(c.mainNet) ? 0 : c.mainNet,
          score: +(c.volRatio + (isNaN(c.mainNet) ? 0 : c.mainNet / 2e8)).toFixed(2),
        })
      } catch { /* 单票失败跳过 */ }
    }
  }))
  out.sort((a, b) => b.score - a.score)
  const result: TpScanResult = { list: out.slice(0, 6), degraded, at: Date.now() }
  cache = { key, at: Date.now(), result }
  return result
}
