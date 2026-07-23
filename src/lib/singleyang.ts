// 「单阳不破」实时选股器
// 口径：
// - 前提：4~12 个交易日前出现放量大阳线（涨幅 ≥5%，当日量 ≥ 前5日均量 ×1.5）
// - 横盘：此后 4~10 日缩量横盘——区间振幅 <8%，期间收盘价不跌破大阳线实体底部与最低价的较低者
// - 触发：当日放量（量比 ≥1.5，可调）且现价突破横盘区间最高价
// 股票池：东财 clist 量比降序 Top100（突破日必放量，量比榜可覆盖）→ 日线精筛，并发 4
// 降级：clist 不可达返回空并标注；历史日线缺失的标的跳过
import { emClist } from './emapi'
import { fetchDailyKline } from './kline'
import { calDateStr } from './calendar'
import type { StrategyParams } from './strategies'

export interface SyCand {
  code: string
  name: string
  price: number
  pct: number
  score: number
  yangDate: string // 大阳线日期
}

export interface SyScanResult {
  list: SyCand[]
  degraded: string[]
  at: number
}

let cache: { key: string; at: number; result: SyScanResult } | null = null
const CACHE_MS = 60_000

export async function scanSingleYang(p: StrategyParams): Promise<SyScanResult> {
  const key = JSON.stringify(p)
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.result

  const degraded: string[] = []
  const gainMin = p.syGainMin ?? 5
  const yangVol = p.syVolRatio ?? 1.5
  const maxAmp = p.syMaxAmp ?? 8
  const daysMin = p.syDaysMin ?? 4
  const daysMax = p.syDaysMax ?? 10
  const volRatioMin = p.volRatioMin ?? 1.5
  const today = calDateStr(new Date())

  // 1) 股票池：量比降序 Top100（突破横盘当日必放量）
  const rows = await emClist({
    fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23',
    fields: 'f12,f14,f2,f3,f10',
    fid: 'f10', po: 1, pz: 100,
  }).catch(() => {
    degraded.push('实时行情 clist 不可达，单阳不破本轮无候选')
    return [] as any[]
  })
  const pre = rows
    .map((it: any) => ({
      code: String(it.f12), name: String(it.f14),
      price: Number(it.f2) || 0, pct: Number(it.f3) || 0,
      volRatio: Number(it.f10) || 0,
    }))
    .filter(c => c.price > 2 && c.pct > 0 && c.pct < 9.5 && c.volRatio >= volRatioMin)
    .slice(0, 20)

  // 2) 日线精筛，并发 4
  const out: SyCand[] = []
  const queue = [...pre]
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const c = queue.shift()!
      try {
        const krows = await fetchDailyKline(c.code, 60)
        // 完成的 bar（排除今日盘中未完成 bar）
        const bars = krows.length && krows[krows.length - 1].date === today ? krows.slice(0, -1) : krows
        if (bars.length < daysMin + 8) continue
        // 大阳线：位于倒数第 daysMin+1 ~ daysMax+2 根之间（其后横盘 4~10 日）
        for (let j = bars.length - daysMin - 1; j >= Math.max(6, bars.length - daysMax - 2); j--) {
          const y = bars[j]
          const prev = bars[j - 1]
          if (prev.close <= 0) continue
          const gain = (y.close / prev.close - 1) * 100
          if (gain < gainMin || y.close <= y.open) continue
          const avg5 = bars.slice(j - 5, j).reduce((s, r) => s + r.vol, 0) / 5 || 1
          if (y.vol < avg5 * yangVol) continue
          // 横盘期：j 之后的全部完成 bar
          const cons = bars.slice(j + 1)
          if (cons.length < daysMin || cons.length > daysMax) continue
          let hi = -Infinity, lo = Infinity
          for (const r of cons) { hi = Math.max(hi, r.high); lo = Math.min(lo, r.low) }
          if (!(lo > 0) || (hi - lo) / lo * 100 >= maxAmp) continue
          // 收盘价不跌破大阳线实体底部与最低价的较低者
          const floor = Math.min(Math.min(y.open, y.close), y.low)
          if (!cons.every(r => r.close >= floor)) continue
          // 当日放量突破横盘区间最高价
          if (c.price <= hi) continue
          out.push({
            code: c.code, name: c.name, price: c.price, pct: c.pct,
            score: +(c.volRatio + c.pct / 2).toFixed(2),
            yangDate: y.date,
          })
          break // 一只股票取最近一根满足条件的大阳线
        }
      } catch { /* 单票失败跳过 */ }
    }
  }))
  out.sort((a, b) => b.score - a.score)
  const result: SyScanResult = { list: out.slice(0, 6), degraded, at: Date.now() }
  cache = { key, at: Date.now(), result }
  return result
}
