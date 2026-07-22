// A股交易日历（静态表）：2024-2026 为国务院办公厅正式安排，2027 为按农历预估
// 注意：法定节假日安排以交易所/国务院公告为准；本表每年底需随新年公告更新。
// A股在调休上班的周六日同样休市，因此只需排除「工作日中的节假日」。
const RANGES: [string, string][] = [
  // —— 2024（官方）——
  ['2024-01-01', '2024-01-01'], // 元旦
  ['2024-02-10', '2024-02-17'], // 春节
  ['2024-04-04', '2024-04-06'], // 清明
  ['2024-05-01', '2024-05-05'], // 劳动节
  ['2024-06-10', '2024-06-10'], // 端午
  ['2024-09-15', '2024-09-17'], // 中秋
  ['2024-10-01', '2024-10-07'], // 国庆
  // —— 2025（官方）——
  ['2025-01-01', '2025-01-01'], // 元旦
  ['2025-01-28', '2025-02-04'], // 春节
  ['2025-04-04', '2025-04-06'], // 清明
  ['2025-05-01', '2025-05-05'], // 劳动节
  ['2025-05-31', '2025-06-02'], // 端午
  ['2025-10-01', '2025-10-08'], // 国庆+中秋
  // —— 2026（官方，国办发明电〔2025〕7号）——
  ['2026-01-01', '2026-01-03'], // 元旦
  ['2026-02-15', '2026-02-23'], // 春节（9天）
  ['2026-04-04', '2026-04-06'], // 清明
  ['2026-05-01', '2026-05-05'], // 劳动节
  ['2026-06-19', '2026-06-21'], // 端午
  ['2026-09-25', '2026-09-27'], // 中秋
  ['2026-10-01', '2026-10-07'], // 国庆
  // —— 2027（预估，以正式公告为准）——
  ['2027-01-01', '2027-01-01'], // 元旦（估）
  ['2027-02-05', '2027-02-11'], // 春节（估，农历正月初一为 2/6）
  ['2027-04-03', '2027-04-05'], // 清明（估）
  ['2027-05-01', '2027-05-05'], // 劳动节（估）
  ['2027-06-07', '2027-06-09'], // 端午（估）
  ['2027-09-15', '2027-09-15'], // 中秋（估）
  ['2027-10-01', '2027-10-07'], // 国庆（估）
]

const HOLIDAYS = new Set<string>()
for (const [a, b] of RANGES) {
  for (let t = Date.parse(a + 'T00:00:00'); t <= Date.parse(b + 'T00:00:00'); t += 86400000) {
    HOLIDAYS.add(dateStr(new Date(t)))
  }
}

function dateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const toDate = (d: Date | string) => (typeof d === 'string' ? new Date(d + 'T00:00:00') : d)

// 是否交易日：周一至周五且不在节假日表中（法定节假日以交易所公告为准）
export function isTradingDay(d: Date | string): boolean {
  const dd = toDate(d)
  const day = dd.getDay()
  if (day === 0 || day === 6) return false
  return !HOLIDAYS.has(dateStr(dd))
}

export function nextTradingDay(d: Date | string): Date {
  let t = toDate(d).getTime() + 86400000
  while (!isTradingDay(new Date(t))) t += 86400000
  return new Date(t)
}

export function prevTradingDay(d: Date | string): Date {
  let t = toDate(d).getTime() - 86400000
  while (!isTradingDay(new Date(t))) t -= 86400000
  return new Date(t)
}

// 日期偏移 N 个交易日（n 可正可负，0 返回当日）
export function tradingDayOffset(d: Date | string, n: number): Date {
  let cur = toDate(d)
  const step = n >= 0 ? 1 : -1
  for (let i = 0; i < Math.abs(n); i++) {
    cur = step > 0 ? nextTradingDay(cur) : prevTradingDay(cur)
  }
  return cur
}

// a 到 b 之间相隔的交易日数（b 晚于 a 为正；同日为 0；按交易日逐日步进统计）
export function tradingDaysBetween(a: string, b: string): number {
  if (a === b) return 0
  const sign = a < b ? 1 : -1
  let cur = sign > 0 ? a : b
  const end = sign > 0 ? b : a
  let n = 0
  while (cur < end && n < 400) {
    cur = dateStr(nextTradingDay(cur))
    n++
  }
  return sign * n
}

export { dateStr as calDateStr }
