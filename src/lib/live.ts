// 浏览器端实时因子计算：行情源=腾讯财经（脚本变量方式加载，天然跨域，无Referer限制）
export interface LiveSignal {
  code: string; name: string; price: number; score: number
  lotCost: number; shares: number; affordable: boolean
}
export interface Weights { rev: number; mom: number; vol: number; amt: number }
export interface FactorBreakdown {
  code: string; name: string; price: number; total: number
  parts: { rev: number; mom: number; vol: number; amt: number }
  raw: { rev20: number; mom60: number; vol60: number; amt20: number }
}
export interface LiveData {
  asOf: string
  signals: LiveSignal[]
  prices: Record<string, Record<string, number>>
  factors: Record<string, FactorBreakdown>
}

export const STRATEGY_WEIGHTS: Record<string, Weights> = {
  balanced: { rev: 1.0, mom: 0.5, vol: 1.0, amt: 0.5 },
  defense:  { rev: 0.5, mom: 0.0, vol: 1.5, amt: 1.0 },
  momentum: { rev: 0.0, mom: 1.5, vol: 0.5, amt: 0.0 },
}

const CAPITAL = 10000
const N_HOLD = 3
const LOOKBACK = 130

let klineCache: Map<string, Map<string, [number, number]>> | null = null

// 切换股票池后调用：清空 K 线缓存，下次 ensureKlines 按新池重新下载
export function resetKlineCache() { klineCache = null }

const secOf = (code: string) => `${code.startsWith('6') ? 'sh' : 'sz'}${code}`

// 腾讯接口用 _var=xxx 返回 "xxx={json}"，通过 script 标签加载后读取全局变量
function loadVar(url: string, varName: string, timeout = 15000): Promise<any> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    const cleanup = () => {
      clearTimeout(timer)
      delete (window as any)[varName]
      script.remove()
    }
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

// 注意：web.ifzq.gtimg.cn 已被腾讯 WAF 接管（501 + 恶意跳转脚本，会经 JSONP 执行并重定向整页），永久移除。
const KLINE_HOSTS = [
  (sec: string, v: string) => `https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sec},day,,,${LOOKBACK},qfq&_var=${v}`,
  (sec: string, v: string) => `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get?param=${sec},day,,,${LOOKBACK},qfq&_var=${v}`,
]

async function fetchStock(code: string): Promise<Map<string, [number, number]>> {
  const sec = secOf(code)
  const varName = `kd_${code}_${Math.random().toString(36).slice(2, 6)}`
  let data: any = null, lastErr: any = null
  for (const makeUrl of KLINE_HOSTS) {
    try { data = await loadVar(makeUrl(sec, varName), varName); break } catch (e) { lastErr = e }
  }
  if (!data) throw lastErr ?? new Error('all hosts failed')
  const stock = data?.data?.[sec]
  const rows: any[] = stock?.qfqday ?? stock?.day ?? []
  const map = new Map<string, [number, number]>()
  for (const r of rows) {
    // [date, open, close, high, low, volume]
    map.set(r[0], [parseFloat(r[2]), parseFloat(r[5]) || 0])
  }
  if (!map.size) throw new Error('no kline')
  return map
}

export async function ensureKlines(
  stocks: { code: string; name: string }[],
  onProgress: (done: number, total: number) => void,
) {
  if (klineCache) return
  const data = new Map<string, Map<string, [number, number]>>()
  let done = 0
  const queue = [...stocks]
  // 并发 4 + 每票小间隔：避免突发流量触发腾讯 WAF（触发后返回 501 + 跳转脚本，会重定向整页）
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const s = queue.shift()!
      try { data.set(s.code, await fetchStock(s.code)) } catch { /* 单只失败跳过 */ }
      onProgress(++done, stocks.length)
      await new Promise(r => setTimeout(r, 50))
    }
  }))
  if (data.size < stocks.length * 0.5) throw new Error('行情数据不足')
  klineCache = data
}

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
const std = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map(v => (v - m) ** 2))) }
function zscore(vals: number[]) {
  const m = mean(vals), s = std(vals) || 1
  return vals.map(v => (v - m) / s)
}

export function computeSignals(
  stocks: { code: string; name: string }[],
  w: Weights,
): LiveData {
  if (!klineCache) throw new Error('klines not loaded')
  const data = klineCache
  const dateSet = new Set<string>()
  data.forEach(m => m.forEach((_, d) => dateSet.add(d)))
  const dates = [...dateSet].sort()
  if (dates.length < 70) throw new Error('行情数据不足')

  const codes = stocks.map(s => s.code).filter(c => data.has(c))
  const close: (number | null)[][] = dates.map(d => codes.map(c => data.get(c)!.get(d)?.[0] ?? null))
  const amount: number[][] = dates.map(d => codes.map(c => data.get(c)!.get(d)?.[1] ?? NaN))
  const n = dates.length, m = codes.length

  const lastClose: number[] = [], rev20: number[] = [], mom60: number[] = [], vol60: number[] = [], amt20: number[] = []
  for (let j = 0; j < m; j++) {
    const col = close.map(r => r[j])
    const c0 = col[n - 1]
    const find = (k: number) => { for (let i = n - 1 - k; i >= 0; i--) if (col[i] != null && col[i]! > 0) return col[i]!; return null }
    if (c0 == null || c0 <= 0) { lastClose.push(NaN); rev20.push(NaN); mom60.push(NaN); vol60.push(NaN); amt20.push(NaN); continue }
    const c20 = find(20), c60 = find(60)
    const rets: number[] = []
    for (let i = n - 60; i < n; i++) {
      const a = col[i - 1], b = col[i]
      if (a != null && b != null && a > 0 && b > 0) rets.push(b / a - 1)
    }
    const amts = amount.slice(n - 20).map(r => r[j]).filter(v => !isNaN(v))
    lastClose.push(c0)
    rev20.push(c20 ? c0 / c20 - 1 : NaN)
    mom60.push(c60 ? c0 / c60 - 1 : NaN)
    vol60.push(rets.length > 10 ? std(rets) : NaN)
    amt20.push(amts.length > 5 ? mean(amts) : NaN)
  }

  const valid = codes.map((_, j) => j).filter(j => [rev20, mom60, vol60, amt20].every(f => !isNaN(f[j])))
  const zr = zscore(valid.map(j => rev20[j]))
  const zm = zscore(valid.map(j => mom60[j]))
  const zv = zscore(valid.map(j => vol60[j]))
  const za = zscore(valid.map(j => amt20[j]))
  const nameOf = Object.fromEntries(stocks.map(s => [s.code, s.name]))

  const factors: Record<string, FactorBreakdown> = {}
  const ranked = valid.map((j, i) => {
    const parts = { rev: -w.rev * zr[i], mom: w.mom * zm[i], vol: -w.vol * zv[i], amt: -w.amt * za[i] }
    const total = parts.rev + parts.mom + parts.vol + parts.amt
    const code = codes[j]
    factors[code] = {
      code, name: nameOf[code] ?? code, price: lastClose[j], total: +total.toFixed(2),
      parts: { rev: +parts.rev.toFixed(2), mom: +parts.mom.toFixed(2), vol: +parts.vol.toFixed(2), amt: +parts.amt.toFixed(2) },
      raw: { rev20: rev20[j], mom60: mom60[j], vol60: vol60[j], amt20: amt20[j] },
    }
    return { code, name: nameOf[code] ?? code, price: lastClose[j], score: total }
  }).sort((a, b) => b.score - a.score).slice(0, 15)

  const prices: Record<string, Record<string, number>> = {}
  data.forEach((mm, code) => { prices[code] = {}; mm.forEach((v, d) => { prices[code][d] = v[0] }) })

  return {
    asOf: dates[n - 1],
    signals: ranked.map(r => {
      const lotCost = Math.floor(r.price * 100)
      const shares = Math.floor(CAPITAL / N_HOLD / lotCost) * 100
      return { ...r, score: +r.score.toFixed(2), price: +r.price.toFixed(2), lotCost, shares, affordable: lotCost <= CAPITAL }
    }),
    prices,
    factors,
  }
}

export async function fetchLiveSignals(
  stocks: { code: string; name: string }[],
  onProgress: (done: number, total: number) => void,
  weights: Weights = STRATEGY_WEIGHTS.balanced,
): Promise<LiveData> {
  await ensureKlines(stocks, onProgress)
  return computeSignals(stocks, weights)
}
