// 每日复盘报告：数据组装 + 按日期持久化（幂等：同日已生成不重复自动跑）
// 数据获取在组件层完成，这里只做纯组装与存储

export interface ReviewIndex { name: string; pct: number; amount: number }
export interface ReviewAccount { module: string; equity: number | null; dayPnl: number | null }
export interface ReviewTrade { source: string; time: string; action: string; name: string; code: string; detail: string; pnl?: number }
export interface ReviewStratStat { name: string; sells: number; pnl: number }
export interface ReviewWatch { kind: 'warn' | 'info'; text: string }

export interface DailyReview {
  date: string          // 交易日 YYYY-MM-DD
  generatedAt: string
  market: {
    indexes: ReviewIndex[]
    southNet: number | null    // 南向合计净买入（万元），不可得为 null
    flowInTop: { name: string; net: number }[]
    flowOutTop: { name: string; net: number }[]
    note: string
  }
  accounts: ReviewAccount[]
  trades: ReviewTrade[]
  stratStats: ReviewStratStat[]
  watch: ReviewWatch[]         // 明日关注（持仓预警 + 信号预览）
}

const keyOf = (u: string) => `reviews_v1_${u}`
const MAX_REVIEWS = 60

export function loadReviews(user: string): DailyReview[] {
  try {
    const arr = JSON.parse(localStorage.getItem(keyOf(user)) ?? '[]')
    return Array.isArray(arr) ? arr : []
  } catch { return [] }
}

export function getReview(user: string, date: string): DailyReview | null {
  return loadReviews(user).find(r => r.date === date) ?? null
}

// 同日覆盖、异日追加，按日期倒序保留最近 N 条
export function saveReview(user: string, review: DailyReview) {
  const arr = loadReviews(user).filter(r => r.date !== review.date)
  arr.unshift(review)
  arr.sort((a, b) => (a.date < b.date ? 1 : -1))
  localStorage.setItem(keyOf(user), JSON.stringify(arr.slice(0, MAX_REVIEWS)))
}
