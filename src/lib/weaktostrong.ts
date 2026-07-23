// 「弱转强」实时选股器（高风险，早盘 09:30-10:30）
// 标的池：昨日涨停股（东财涨停池）+ 昨日炸板股（盘中触板未封，东财炸板池）
// 入场二选一：
//   a) 高开型：今开较昨收高开 2%~7%，量比 ≥1.5（开盘量能放大代理），现价站稳开盘价上方
//   b) 低开翻红型：低开 0~-4%，盘中翻红且涨幅 ≥1%、涨速 > 0
// 降级：涨停/炸板池不可达则本轮无候选并标注；实时报价缺失的标的跳过
import { emUlist } from './emapi'
import { fetchZtPool, fetchZbPool } from './sentiment'
import { prevTradingDay, calDateStr } from './calendar'
import type { StrategyParams } from './strategies'

export interface W2sCand {
  code: string
  name: string
  price: number
  pct: number
  score: number
  pattern: '高开型' | '低开翻红型'
  fromBroken: boolean // 昨日炸板（false=昨日涨停封板）
}

export interface W2sScanResult {
  list: W2sCand[]
  degraded: string[]
  at: number
}

let cache: { key: string; at: number; result: W2sScanResult } | null = null
const CACHE_MS = 60_000

export async function scanWeakToStrong(p: StrategyParams): Promise<W2sScanResult> {
  const key = JSON.stringify(p)
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.result

  const degraded: string[] = []
  const gapMin = p.w2sGapMin ?? 2
  const gapMax = p.w2sGapMax ?? 7
  const lowOpen = p.w2sLowOpen ?? -4
  const redMin = p.w2sRedMin ?? 1
  const volRatioMin = p.volRatioMin ?? 1.5
  const yDate = calDateStr(prevTradingDay(new Date()))

  // 1) 标的池：昨日涨停 + 昨日炸板
  const [zt, zb] = await Promise.all([fetchZtPool(yDate), fetchZbPool(yDate)])
  const pool = new Map<string, { name: string; fromBroken: boolean }>()
  if (zt) for (const it of zt.items) pool.set(it.code, { name: it.name, fromBroken: false })
  else degraded.push(`涨停池 ${yDate} 不可达，昨日涨停股未纳入标的池`)
  if (zb) for (const it of zb.items) { if (!pool.has(it.code)) pool.set(it.code, { name: it.name, fromBroken: true }) }
  else degraded.push(`炸板池 ${yDate} 不可达，昨日炸板股未纳入标的池`)
  if (!pool.size) {
    const result: W2sScanResult = { list: [], degraded, at: Date.now() }
    cache = { key, at: Date.now(), result }
    return result
  }

  // 2) 批量实时报价，按两种形态筛选
  const codes = [...pool.keys()].slice(0, 150)
  const rows = await emUlist(codes, 'f12,f2,f3,f17,f18,f10,f22')
  const out: W2sCand[] = []
  for (const r of rows) {
    const code = String(r.f12)
    const info = pool.get(code)
    if (!info) continue
    const px = Number(r.f2) || 0
    const pct = Number(r.f3) || 0
    const open = Number(r.f17) || 0
    const prevClose = Number(r.f18) || 0
    const volRatio = Number(r.f10) || 0
    const speed = Number(r.f22) || 0
    if (!(px > 0) || !(open > 0) || !(prevClose > 0)) continue
    const openPct = (open / prevClose - 1) * 100
    let pattern: W2sCand['pattern'] | null = null
    if (openPct >= gapMin && openPct <= gapMax && volRatio >= volRatioMin && px >= open) {
      pattern = '高开型'
    } else if (openPct > lowOpen && openPct < 0 && pct >= redMin && speed > 0) {
      pattern = '低开翻红型'
    }
    if (!pattern) continue
    out.push({
      code, name: info.name, price: px, pct,
      score: +(pct + volRatio).toFixed(2),
      pattern, fromBroken: info.fromBroken,
    })
  }
  out.sort((a, b) => b.score - a.score)
  const result: W2sScanResult = { list: out.slice(0, 6), degraded, at: Date.now() }
  cache = { key, at: Date.now(), result }
  return result
}
