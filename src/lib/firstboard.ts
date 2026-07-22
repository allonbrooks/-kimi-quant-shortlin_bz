// 「低位潜伏首板」实时选股器：东财 clist 盘中筛选 + 日线低位判定 + 主力资金连续净流入（暗盘吸筹代理）
// 数据口径：
// - 实时字段：东财 clist f2 价格 / f3 涨跌幅 / f6 成交额 / f8 换手率 / f10 量比 / f22 涨速 / f62 主力净流入
// - 低位：腾讯日线近 N 日（默认 120）价格区间，现价处于下半部且距区间低点涨幅 ≤ 阈值
// - 首板前提：近 20 日无涨停（主板 ≥9.5%、创业/科创 ≥19.5% 代理判定）
// - 暗盘资金：东财 push2his 主力流日 k（f52 主力净流入）近 flowDays 日连续为正；接口不可达时降级为仅当日主力净流入为正
import { emClist, emJsonp, EM_UT, EM_UT_LEGACY } from './emapi'
import { fetchDailyKline } from './kline'
import type { StrategyParams } from './strategies'

export interface FbCandidate {
  code: string
  name: string
  price: number
  pct: number          // 涨跌幅 %
  turnover: number     // 换手率 %
  volumeRatio: number  // 量比
  amountYi: number     // 成交额（亿）
  speed: number        // 涨速 %
  mainNet: number      // 当日主力净流入（元）
  flowNetDays: number[] | null // 近几日主力净流入（元），null=数据不可得（降级）
  posInRange: number   // 现价在近 N 日区间中的位置 0-1
  riseFromLow: number  // 距区间低点涨幅 %
  score: number
}

// 个股主力资金日净流入（近 days 日，f52=主力净流入，元）；不可达返回 null
async function fetchMainFlowDays(code: string, days: number): Promise<number[] | null> {
  const secid = `${code.startsWith('6') ? '1' : '0'}.${code}`
  const base = 'https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get'
    + `?secid=${secid}&klt=101&lmt=${days + 1}`
    + '&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55'
  for (const ut of [EM_UT, EM_UT_LEGACY]) {
    try {
      const res = await emJsonp(`${base}&ut=${ut}`)
      const klines: string[] = res?.data?.klines
      if (!Array.isArray(klines) || !klines.length) continue
      // 每行 "date,主力净流入,小单,中单,大单"；排除当日（盘中不完整）
      const vals = klines
        .map(k => Number(String(k).split(',')[1]))
        .filter(v => isFinite(v))
      return vals.slice(0, -1).slice(-days)
    } catch { /* 尝试下一个令牌 */ }
  }
  return null
}

export const limitPctOf = (code: string) =>
  code.startsWith('30') || code.startsWith('68') ? 19.5 : 9.5

export interface FbScanResult {
  list: FbCandidate[]
  degraded: string[] // 降级说明（写入日志/UI）
  at: number
}

// 模块级缓存：扫描结果 60 秒内复用（AI 评估频率可能高达 5 秒，不能每轮都全量拉）
let cache: { key: string; at: number; result: FbScanResult } | null = null
const CACHE_MS = 60_000

export async function scanFirstboard(p: StrategyParams): Promise<FbScanResult> {
  const key = JSON.stringify(p)
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.result

  const degraded: string[] = []
  // 1) 实时粗筛：量比降序 Top100（东财全市场）
  const rows = await emClist({
    fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23',
    fields: 'f12,f14,f2,f3,f6,f8,f10,f22,f62',
    fid: 'f10', po: 1, pz: 100,
  }).catch(() => [] as any[])
  const pre = rows
    .map((it: any) => ({
      code: String(it.f12), name: String(it.f14),
      price: Number(it.f2) || 0, pct: Number(it.f3) || 0,
      amountYi: (Number(it.f6) || 0) / 1e8,
      turnover: Number(it.f8) || 0,
      volumeRatio: Number(it.f10) || 0,
      speed: Number(it.f22) || 0,
      mainNet: Number(it.f62) || 0,
    }))
    .filter(c =>
      c.price > 4 &&
      c.pct >= p.pctMin && c.pct <= p.pctMax &&
      c.volumeRatio >= (p.volRatioMin ?? 3) && c.volumeRatio <= (p.volRatioMax ?? 10) &&
      c.turnover >= (p.turnoverMin ?? 2) && c.turnover <= (p.turnoverMax ?? 15) &&
      c.amountYi >= (p.amountMinYi ?? 2) && c.amountYi <= (p.amountMaxYi ?? 20) &&
      c.speed > 0 &&
      c.mainNet > 0)
    .slice(0, 12)

  // 2) 精筛：日线低位 + 近20日无涨停 + 主力资金连续净流入（并发 4）
  const out: FbCandidate[] = []
  const queue = [...pre]
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const c = queue.shift()!
      try {
        const n = p.lowPosDays ?? 120
        const krows = await fetchDailyKline(c.code, n + 30)
        // 用最近 n 根（含今日不完整 bar 不影响区间估计，涨停检查排除今日）
        const seg = krows.slice(-n)
        if (seg.length < 30) continue
        let hi = -Infinity, lo = Infinity
        for (const r of seg) { hi = Math.max(hi, r.close); lo = Math.min(lo, r.close) }
        if (!(hi > lo)) continue
        const posInRange = (c.price - lo) / (hi - lo)
        const riseFromLow = ((c.price - lo) / lo) * 100
        if (posInRange > 0.5 || riseFromLow > (p.lowPosMaxRise ?? 30)) continue
        // 近 20 日无涨停（排除今日盘中）
        const lim = limitPctOf(c.code)
        const tail = krows.slice(-21, -1)
        let hasLimit = false
        for (let i = 1; i < tail.length; i++) {
          if ((tail[i].close / tail[i - 1].close - 1) * 100 >= lim) { hasLimit = true; break }
        }
        if (hasLimit) continue
        // 暗盘资金：主力净流入近 flowDays 日连续为正（接口不可达则降级）
        const flowDays = p.flowDays ?? 3
        const flowNetDays = await fetchMainFlowDays(c.code, flowDays)
        if (flowNetDays == null) {
          if (!degraded.includes('主力资金历史接口不可达，「连续净流入」条件已降级为仅当日为正')) {
            degraded.push('主力资金历史接口不可达，「连续净流入」条件已降级为仅当日为正')
          }
        } else if (flowNetDays.length < flowDays || !flowNetDays.every(v => v > 0)) {
          continue
        }
        out.push({
          ...c, flowNetDays, posInRange, riseFromLow,
          score: +(c.volumeRatio + c.mainNet / 2e8).toFixed(2),
        })
      } catch { /* 单票失败跳过 */ }
    }
  }))
  out.sort((a, b) => b.score - a.score)
  const result: FbScanResult = { list: out.slice(0, 8), degraded, at: Date.now() }
  cache = { key, at: Date.now(), result }
  return result
}
