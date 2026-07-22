// 基本面排雷：ST/退市（按名称）、近 30 天限售解禁、业绩预亏预降
// 数据源：东财 datacenter-web（RPT_LIFT_STAGE 解禁 / RPT_PUBLIC_OP_PREDICT 业绩预告），按日缓存
// 探测结论：东财公开「大股东减持」报表接口（RPT_EXECUTIVEHOLD_DETAILS 等多个候选）均返回
// 「报表配置不存在」，减持排雷暂降级为不可用（开关置灰），后续找到可用源再启用。
import { dcGet } from './emapi'

export interface MineCfg {
  st: boolean            // 排除 ST/*ST/退市整理（按名称，本地判断）
  lift: boolean          // 排除近 30 天有限售解禁
  holderReduce: boolean  // 排除近期大股东减持（数据源暂不可用，降级置灰）
  predict: boolean       // 排除业绩预亏/预降
}

export const DEFAULT_MINE_CFG: MineCfg = { st: true, lift: false, holderReduce: false, predict: false }
export const HOLDER_REDUCE_AVAILABLE = false // 东财公开减持报表接口探测均不可用

const cfgKey = (user: string) => `mine_cfg_v1_${user}`
export function loadMineCfg(user: string | null): MineCfg {
  try { return { ...DEFAULT_MINE_CFG, ...JSON.parse(localStorage.getItem(cfgKey(user ?? 'guest')) ?? '{}') } }
  catch { return { ...DEFAULT_MINE_CFG } }
}
export function saveMineCfg(user: string | null, c: MineCfg) {
  try { localStorage.setItem(cfgKey(user ?? 'guest'), JSON.stringify(c)) } catch { /* ignore */ }
}

export const isStName = (name: string) => /ST|退/.test(name)

const dayStr = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function dailyCacheGet(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const p = JSON.parse(raw)
    if (p?.date === dayStr(new Date()) && Array.isArray(p.codes)) return p.codes
  } catch { /* ignore */ }
  return null
}
function dailyCacheSet(key: string, codes: string[]) {
  try { localStorage.setItem(key, JSON.stringify({ date: dayStr(new Date()), codes })) } catch { /* ignore */ }
}

// 近 N 天内有解禁的股票代码集合（按日缓存）
export async function fetchLiftCodes(days = 30): Promise<Set<string>> {
  const key = 'mine_lift_v1'
  const cached = dailyCacheGet(key)
  if (cached) return new Set(cached)
  const from = dayStr(new Date())
  const to = dayStr(new Date(Date.now() + days * 86400000))
  const rows = await dcGet({
    reportName: 'RPT_LIFT_STAGE',
    columns: 'SECURITY_CODE',
    filter: `(FREE_DATE>='${from}')(FREE_DATE<='${to}')`,
    sortColumns: 'FREE_DATE', sortTypes: '1', pageSize: 500,
  })
  const codes = rows.map((r: any) => String(r.SECURITY_CODE))
  dailyCacheSet(key, codes)
  return new Set(codes)
}

// 近半年公告业绩预亏/预降的股票代码集合（按日缓存）
export async function fetchPredictCodes(): Promise<Set<string>> {
  const key = 'mine_predict_v1'
  const cached = dailyCacheGet(key)
  if (cached) return new Set(cached)
  const rows = await dcGet({
    reportName: 'RPT_PUBLIC_OP_PREDICT',
    columns: 'SECURITY_CODE,NOTICE_DATE,INCREASEL,INCREASET,FORECASTCONTENT',
    sortColumns: 'NOTICE_DATE', sortTypes: '-1', pageSize: 500,
  })
  const cutoff = Date.now() - 183 * 86400000
  const bad = new Set<string>()
  for (const r of rows) {
    const nd = Date.parse(String(r.NOTICE_DATE ?? '').slice(0, 10))
    if (!isNaN(nd) && nd < cutoff) continue
    const incT = Number(r.INCREASET)
    const content = String(r.FORECASTCONTENT ?? '')
    // 预亏（内容含亏损/预亏/首亏/续亏/增亏/减亏）或预降（变动幅度上限为负）
    if ((incT < 0 && !/减亏|扭亏|增长|上升/.test(content)) || /预亏|首亏|续亏|增亏|亏损/.test(content)) {
      bad.add(String(r.SECURITY_CODE))
    }
  }
  dailyCacheSet(key, [...bad])
  return bad
}

// 应用排雷过滤，返回 { list, removed }（removed 为被过滤数量，用于 UI 提示）
export function applyMineFilter<T extends { code: string; name: string }>(
  list: T[], cfg: MineCfg, lift: Set<string>, predict: Set<string>,
): { list: T[]; removed: number } {
  const out = list.filter(s => {
    if (cfg.st && isStName(s.name)) return false
    if (cfg.lift && lift.has(s.code)) return false
    if (cfg.predict && predict.has(s.code)) return false
    return true
  })
  return { list: out, removed: list.length - out.length }
}
