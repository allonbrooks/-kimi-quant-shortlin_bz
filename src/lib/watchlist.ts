// 自选股与实时报价：腾讯行情（script 变量加载，GBK 编码）
export interface WatchQuote {
  code: string; name: string; price: number; pct: number; mainPct: number
}

const secOf = (code: string) => `${code.startsWith('6') ? 'sh' : 'sz'}${code}`

// 加载 qt.gtimg.cn 的 v_xxx="..." 脚本，返回 v_ 变量表
function loadQt(codes: string[], timeout = 12000): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    const secs = codes.map(secOf)
    const script = document.createElement('script')
    script.charset = 'gbk'
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    const cleanup = () => {
      clearTimeout(timer)
      secs.forEach(s2 => delete (window as any)[`v_${s2}`])
      script.remove()
    }
    script.onload = () => {
      const out: Record<string, string> = {}
      secs.forEach(s2 => { const v = (window as any)[`v_${s2}`]; if (typeof v === 'string') out[s2] = v })
      cleanup()
      Object.keys(out).length ? resolve(out) : reject(new Error('empty'))
    }
    script.onerror = () => { cleanup(); reject(new Error('network')) }
    script.src = `https://qt.gtimg.cn/q=${secs.join(',')}`
    document.head.appendChild(script)
  })
}

function parseQt(raw: string) {
  const p = raw.split('~')
  return { name: p[1], price: parseFloat(p[3]), pct: parseFloat(p[32]) }
}

export async function fetchQuote(code: string): Promise<WatchQuote | null> {
  try {
    const res = await loadQt([code])
    const raw = res[secOf(code)]
    if (!raw) return null
    const q = parseQt(raw)
    if (!q.price) return null
    return { code, name: q.name, price: q.price, pct: q.pct, mainPct: 0 }
  } catch { return null }
}

// 批量实时报价（一次请求多只股票，用于持仓盈亏实时刷新）
export async function fetchBatchQuotes(codes: string[]): Promise<Record<string, number>> {
  if (!codes.length) return {}
  try {
    const res = await loadQt(codes)
    const out: Record<string, number> = {}
    codes.forEach(c => {
      const raw = res[secOf(c)]
      if (raw) { const px = parseQt(raw).price; if (px > 0) out[c] = px }
    })
    return out
  } catch { return {} }
}

// 批量实时报价（扩展版：带名称/涨跌幅/成交量，供盯盘提醒与个股详情使用）
export interface QuoteEx { price: number; pct: number; name: string; vol: number }
export async function fetchBatchQuotesEx(codes: string[]): Promise<Record<string, QuoteEx>> {
  if (!codes.length) return {}
  try {
    const res = await loadQt(codes)
    const out: Record<string, QuoteEx> = {}
    codes.forEach(c => {
      const raw = res[secOf(c)]
      if (!raw) return
      const p = raw.split('~')
      const price = parseFloat(p[3])
      if (!(price > 0)) return
      out[c] = {
        price,
        pct: parseFloat(p[32]) || 0,
        name: p[1] || c,
        vol: parseFloat(p[6]) || 0, // 成交量（手）
      }
    })
    return out
  } catch { return {} }
}

function loadVar(url: string, varName: string, timeout = 15000): Promise<any> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    const cleanup = () => { clearTimeout(timer); delete (window as any)[varName]; script.remove() }
    script.onload = () => {
      const v = (window as any)[varName]
      cleanup()
      v != null ? resolve(v) : reject(new Error('empty'))
    }
    script.onerror = () => { cleanup(); reject(new Error('network')) }
    script.src = url
    document.head.appendChild(script)
  })
}

// 当日分时走势（每分钟）
// 注意：web.ifzq.gtimg.cn 已被腾讯 WAF 接管（501 + 跳转脚本，会经 JSONP 重定向整页），永久移除。
const IFZQ_HOSTS = ['https://ifzq.gtimg.cn', 'https://proxy.finance.qq.com/ifzqgtimg']
async function loadVarRetry(path: string, varName: string) {
  let lastErr: any = null
  for (const host of IFZQ_HOSTS) {
    try { return await loadVar(`${host}${path}`, varName) } catch (e) { lastErr = e }
  }
  throw lastErr ?? new Error('all hosts failed')
}

export async function fetchTrends(code: string): Promise<{ time: string; price: number }[]> {
  const sec = secOf(code)
  const varName = `md_${code}`
  try {
    const data = await loadVarRetry(`/appstock/app/minute/query?code=${sec}&_var=${varName}`, varName)
    const list: any[] = data?.data?.[sec]?.data?.data ?? []
    return list.map((t: any) => {
      const parts = String(t).split(' ')
      return { time: `${parts[0].slice(0, 2)}:${parts[0].slice(2)}`, price: parseFloat(parts[1]) }
    }).filter(x => !isNaN(x.price))
  } catch { return [] }
}

export interface TrendDay { date: string; points: { time: string; price: number }[] }

// 最近 N 个交易日分时（腾讯 day/query，通常返回最近 5 日）；数据源不可达时返回 []
export async function fetchTrendsDays(code: string, maxDays = 5): Promise<TrendDay[]> {
  const sec = secOf(code)
  const varName = `fdays_${code}`
  try {
    const data = await loadVarRetry(`/appstock/app/day/query?code=${sec}&_var=${varName}`, varName)
    const list: any[] = data?.data?.[sec]?.data?.data ?? []
    const days: TrendDay[] = []
    for (const item of list) {
      if (!Array.isArray(item) || item.length < 2) continue
      const ds = String(item[0])
      const date = ds.includes('-') ? ds : `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`
      const arr: any[] = Array.isArray(item[1]) ? item[1] : []
      const points = arr.map((t: any) => {
        const parts = String(Array.isArray(t) ? t.join(' ') : t).split(' ')
        return { time: `${parts[0].slice(0, 2)}:${parts[0].slice(2)}`, price: parseFloat(parts[1]) }
      }).filter(x => x.time.length === 5 && !isNaN(x.price))
      if (points.length) days.push({ date, points })
    }
    return days.slice(-maxDays).reverse()
  } catch { return [] }
}

// 近60个交易日收盘价
export async function fetchDailyKline(code: string, lmt = 60): Promise<{ time: string; price: number }[]> {
  const sec = secOf(code)
  const varName = `kd_${code}`
  try {
    const data = await loadVarRetry(`/appstock/app/fqkline/get?param=${sec},day,,,${lmt},qfq&_var=${varName}`, varName)
    const stock = data?.data?.[sec]
    const rows: any[] = stock?.qfqday ?? stock?.day ?? []
    return rows.map((r: any[]) => ({ time: r[0].slice(5), price: parseFloat(r[2]) }))
  } catch { return [] }
}

export const watchKey = (user: string) => `watchlist_${user}`
export function loadWatchlist(user: string): string[] {
  try { return JSON.parse(localStorage.getItem(watchKey(user)) ?? '[]') } catch { return [] }
}
export function saveWatchlist(user: string, list: string[]) {
  localStorage.setItem(watchKey(user), JSON.stringify(list))
}
