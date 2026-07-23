// 全局市场情绪闸门：每日统计短线情绪，退潮期拦截所有策略新开仓（只平仓）
// 数据源：东财 push2ex 涨停池/炸板池专题接口（getTopicZTPool / getTopicZBPool，已探测可达，历史日期可查）
// 口径：
// - 涨停家数 = 昨日涨停池 tc（接口返回的总数，非当页条数）
// - 连板高度 = 昨日涨停池中 lbc（连板数）最大值
// - 炸板率 = 昨日炸板池家数 / (涨停池 + 炸板池) × 100%
// - 溢价率 = 昨日涨停股今日实时平均涨幅（ulist 批量报价 f3，今日盘中动态变化）
// 降级：涨停池不可达时用 clist 全市场涨幅 ≥9.5% 家数近似（标 degraded）；全部不可达时闸门放开（fail-open）并标注
import { emJsonp, emClist, emUlist } from './emapi'
import { prevTradingDay, calDateStr } from './calendar'

const POOL_UT = '7eea3edcaed734bea9cbfc24409ed989'

export interface ZtPoolItem {
  code: string
  name: string
  lbc: number   // 连板数（首板=1）
}

export interface ZtPool {
  total: number          // 接口返回的总家数 tc
  items: ZtPoolItem[]    // 当页明细（可能不完整，统计总数请用 total）
}

async function fetchPool(kind: 'ZT' | 'ZB', date: string, pagesize = 300): Promise<ZtPool | null> {
  const d = date.replace(/-/g, '')
  try {
    const res = await emJsonp(
      `https://push2ex.eastmoney.com/getTopic${kind}Pool?ut=${POOL_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=${pagesize}&sort=fbt%3Aasc&date=${d}`)
    const data = res?.data
    if (!data || !Array.isArray(data.pool)) return null
    return {
      total: Number(data.tc) || data.pool.length,
      items: data.pool.map((it: any) => ({
        code: String(it.c), name: String(it.n), lbc: Number(it.lbc) || 1,
      })),
    }
  } catch { return null }
}

export const fetchZtPool = (date: string) => fetchPool('ZT', date)
export const fetchZbPool = (date: string) => fetchPool('ZB', date)

export interface SentimentInfo {
  baseDate: string          // 统计基准日（上一交易日）
  limitUps: number | null   // 昨日涨停家数
  maxChain: number | null   // 昨日最高连板高度
  premium: number | null    // 昨日涨停股今日平均涨幅 %（溢价率）
  brokenRate: number | null // 昨日炸板率 %
  blocked: boolean          // 退潮期=true（闸门拦截开仓）
  reasons: string[]         // 触发退潮的具体原因
  degraded: string[]        // 降级/数据缺失说明
  at: number
}

export interface SentimentThresholds {
  sentMinLimitUps: number    // 涨停家数下限（低于则退潮）
  sentMinPremium: number     // 溢价率下限 %（低于则退潮）
  sentMaxBrokenRate: number  // 炸板率上限 %（高于则退潮）
}

// 模块级缓存：30 分钟内复用（溢价率盘中会变化，但无需秒级刷新）
let cache: { key: string; info: SentimentInfo } | null = null
const CACHE_MS = 30 * 60 * 1000

export async function fetchSentiment(th: SentimentThresholds): Promise<SentimentInfo> {
  const baseDate = calDateStr(prevTradingDay(new Date()))
  const key = `${baseDate}|${th.sentMinLimitUps}|${th.sentMinPremium}|${th.sentMaxBrokenRate}`
  if (cache && cache.key === key && Date.now() - cache.info.at < CACHE_MS) return cache.info

  const degraded: string[] = []
  const reasons: string[] = []
  let limitUps: number | null = null
  let maxChain: number | null = null
  let premium: number | null = null
  let brokenRate: number | null = null

  // 1) 昨日涨停池
  const zt = await fetchZtPool(baseDate)
  if (zt && zt.total > 0) {
    limitUps = zt.total
    maxChain = zt.items.reduce((m, x) => Math.max(m, x.lbc), 0) || null
    // 2) 溢价率：昨日涨停股今日实时平均涨幅（最多取 200 只报价）
    const codes = zt.items.slice(0, 200).map(x => x.code)
    const rows = await emUlist(codes, 'f12,f3')
    const pcts = rows.map(r => Number(r.f3)).filter(v => isFinite(v))
    if (pcts.length) premium = +(pcts.reduce((s, v) => s + v, 0) / pcts.length).toFixed(2)
    else degraded.push('涨停股今日报价不可得，溢价率缺失（盘中可能限流）')
  } else {
    // 降级：clist 全市场涨幅 ≥9.5% 家数近似（Top300 内统计，早盘可能低估）
    const rows = await emClist({
      fs: 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23',
      fields: 'f3', fid: 'f3', po: 1, pz: 100,
    }).catch(() => [] as any[])
    if (rows.length) {
      limitUps = rows.filter(r => Number(r.f3) >= 9.5).length
      degraded.push('涨停池接口不可达，涨停家数为 clist 涨幅≥9.5% 近似（仅 Top100 内统计，可能低估）；连板高度/炸板率/溢价率缺失')
    } else {
      degraded.push('涨停池与 clist 均不可达，情绪数据缺失，闸门暂时放开（fail-open）')
    }
  }

  // 3) 炸板率
  if (zt) {
    const zb = await fetchZbPool(baseDate)
    if (zb && (zb.total > 0 || zt.total > 0)) {
      brokenRate = +((zb.total / (zt.total + zb.total)) * 100).toFixed(1)
    } else {
      degraded.push('炸板池接口不可达，炸板率缺失')
    }
  }

  // 4) 退潮判定
  if (limitUps != null && limitUps < th.sentMinLimitUps) {
    reasons.push(`昨日涨停 ${limitUps} 家 < ${th.sentMinLimitUps} 家`)
  }
  if (premium != null && premium < th.sentMinPremium) {
    reasons.push(`涨停股今日平均溢价 ${premium}% < ${th.sentMinPremium}%`)
  }
  if (brokenRate != null && brokenRate > th.sentMaxBrokenRate) {
    reasons.push(`炸板率 ${brokenRate}% > ${th.sentMaxBrokenRate}%`)
  }

  const info: SentimentInfo = {
    baseDate, limitUps, maxChain, premium, brokenRate,
    blocked: reasons.length > 0, reasons, degraded, at: Date.now(),
  }
  cache = { key, info }
  return info
}
