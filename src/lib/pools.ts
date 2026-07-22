// 股票池：沪深300（内置清单）/ 中证500 / 中证1000 / 自选股池
// 成分数据来源：东财 push2 clist（板块成分 / 全市场市值排名），localStorage 按日缓存
import rawStocks from '../stocks.json'
import { emClist } from './emapi'
import { fetchQuote, loadWatchlist } from './watchlist'

export type PoolId = 'hs300' | 'zz500' | 'zz1000' | 'watch'

export const POOLS: { id: PoolId; name: string; desc: string }[] = [
  { id: 'hs300', name: '沪深300', desc: '大盘蓝筹 300 只（内置清单）' },
  { id: 'zz500', name: '中证500', desc: '中盘 500 只（东财板块成分）' },
  { id: 'zz1000', name: '中证1000', desc: '小盘 1000 只（按全市场市值排名 801–1800 近似）' },
  { id: 'watch', name: '自选股池', desc: '使用「我的自选」里的股票' },
]

const poolKey = (user: string) => `stock_pool_v1_${user}`
export function loadPool(user: string | null): PoolId {
  try {
    const v = localStorage.getItem(poolKey(user ?? 'guest')) as PoolId | null
    if (v && POOLS.some(p => p.id === v)) return v
  } catch { /* ignore */ }
  return 'hs300'
}
export function savePool(user: string | null, p: PoolId) {
  try { localStorage.setItem(poolKey(user ?? 'guest'), p) } catch { /* ignore */ }
}

// 成分股按日缓存（盘中成分基本不变，避免每次切池都全量拉取）
const cacheKey = (id: PoolId) => `pool_stocks_v1_${id}`
const todayStr = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function loadCache(id: PoolId): { code: string; name: string }[] | null {
  try {
    const raw = localStorage.getItem(cacheKey(id))
    if (!raw) return null
    const p = JSON.parse(raw)
    if (p?.date === todayStr() && Array.isArray(p.list) && p.list.length) return p.list
  } catch { /* ignore */ }
  return null
}
function saveCache(id: PoolId, list: { code: string; name: string }[]) {
  try { localStorage.setItem(cacheKey(id), JSON.stringify({ date: todayStr(), list })) } catch { /* ignore */ }
}

// 分页拉取 clist 成分（单页上限 100）
async function clistPages(fs: string, fields: string, pages: number[], fid = 'f3'): Promise<any[]> {
  const out: any[] = []
  // 串行分页，避免触发数据源限流
  for (const pn of pages) {
    const rows = await emClist({ fs, fields, pz: 100, pn, fid })
    out.push(...rows)
  }
  return out
}

export async function fetchPoolStocks(id: PoolId, user: string | null): Promise<{ code: string; name: string }[]> {
  if (id === 'hs300') return (rawStocks as { code: string; name: string }[]).map(s => ({ ...s }))

  if (id === 'watch') {
    const codes = loadWatchlist(user ?? '')
    if (!codes.length) throw new Error('自选股池为空，请先在「我的自选」中添加股票')
    const out: { code: string; name: string }[] = []
    await Promise.all(codes.slice(0, 60).map(async c => {
      const q = await fetchQuote(c)
      if (q) out.push({ code: c, name: q.name })
    }))
    if (!out.length) throw new Error('自选股池行情拉取失败')
    return out
  }

  const cached = loadCache(id)
  if (cached) return cached

  let list: { code: string; name: string }[] = []
  if (id === 'zz500') {
    // 东财「中证500」板块 BK0701（实测 total=500）
    const rows = await clistPages('b:BK0701', 'f12,f14', [1, 2, 3, 4, 5])
    list = rows.map(r => ({ code: String(r.f12), name: String(r.f14) }))
  } else {
    // 中证1000 无东财板块：按全市场总市值排名第 801–1800 名近似（中证800 之后的 1000 只）
    const rows = await clistPages('m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23', 'f12,f14', [9, 10, 11, 12, 13, 14, 15, 16, 17, 18], 'f20')
    list = rows.map(r => ({ code: String(r.f12), name: String(r.f14) })).slice(0, 1000)
  }
  if (list.length < 50) throw new Error('成分股数据不足')
  saveCache(id, list)
  return list
}
