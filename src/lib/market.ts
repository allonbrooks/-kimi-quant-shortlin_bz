// 大盘分析数据：指数行情 + 市场宽度
// 全部走腾讯行情（qt.gtimg.cn，script 标签 GBK 加载，无跨域限制，东财被拦时也可用）

export interface IndexQuote {
  code: string
  name: string
  price: number   // 点位
  pct: number     // 涨跌幅 %
  amount: number  // 成交额（元）
}

export interface Breadth {
  up: number        // 上涨家数（|涨幅|>0.05%）
  down: number      // 下跌家数
  flat: number      // 平盘家数
  limitUp: number   // 涨停数（≥9.8%）
  limitDown: number // 跌停数（≤-9.8%）
  avgPct: number    // 平均涨跌幅 %
  totalAmount: number // 样本总成交额（元）
  sampled: number   // 有效报价只数
}

// 单批腾讯报价（≤80 只），返回 sec -> 字段数组
function loadTencentQuotes(secs: string[], timeout = 10000): Promise<Record<string, string[]>> {
  return new Promise((resolve) => {
    const out: Record<string, string[]> = {}
    const script = document.createElement('script')
    script.charset = 'gbk'
    const timer = setTimeout(() => { cleanup(); resolve(out) }, timeout)
    const cleanup = () => {
      clearTimeout(timer)
      secs.forEach(s => { try { delete (window as any)[`v_${s}`] } catch { /* ignore */ } })
      script.remove()
    }
    script.onload = () => {
      for (const s of secs) {
        const raw = (window as any)[`v_${s}`]
        if (typeof raw === 'string') out[s] = raw.split('~')
      }
      cleanup(); resolve(out)
    }
    script.onerror = () => { cleanup(); resolve(out) }
    script.src = `https://qt.gtimg.cn/q=${secs.join(',')}`
    document.head.appendChild(script)
  })
}

async function batchTencent(secs: string[], chunk = 80): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  const chunks: string[][] = []
  for (let i = 0; i < secs.length; i += chunk) chunks.push(secs.slice(i, i + chunk))
  await Promise.all(chunks.map(c => loadTencentQuotes(c).then(r => Object.assign(out, r))))
  return out
}

const INDEXES = [
  { sec: 'sh000001', name: '上证指数' },
  { sec: 'sz399001', name: '深证成指' },
  { sec: 'sz399006', name: '创业板指' },
]

// 三大指数实时行情（字段：3=最新 32=涨跌幅% 37=成交额(万)）
export async function fetchIndexQuotes(): Promise<IndexQuote[]> {
  const r = await loadTencentQuotes(INDEXES.map(i => i.sec))
  return INDEXES.map(i => {
    const p = r[i.sec]
    return {
      code: i.sec, name: i.name,
      price: p ? parseFloat(p[3]) || 0 : 0,
      pct: p ? parseFloat(p[32]) || 0 : 0,
      amount: p ? (parseFloat(p[37]) || 0) * 1e4 : 0,
    }
  })
}

// 市场宽度：对给定股票池（如沪深300）批量报价后统计涨跌分布
export async function fetchPoolBreadth(stocks: { code: string; name: string }[]): Promise<Breadth> {
  const secs = stocks.map(s => `${s.code.startsWith('6') ? 'sh' : 'sz'}${s.code}`)
  const r = await batchTencent(secs)
  let up = 0, down = 0, flat = 0, limitUp = 0, limitDown = 0, sumPct = 0, n = 0, totalAmount = 0
  for (const p of Object.values(r)) {
    const price = parseFloat(p[3])
    if (!(price > 0)) continue
    const pct = parseFloat(p[32]) || 0
    if (pct > 0.05) up++; else if (pct < -0.05) down++; else flat++
    if (pct >= 9.8) limitUp++
    if (pct <= -9.8) limitDown++
    sumPct += pct
    totalAmount += (parseFloat(p[37]) || 0) * 1e4
    n++
  }
  return {
    up, down, flat, limitUp, limitDown,
    avgPct: n ? +(sumPct / n).toFixed(2) : 0,
    totalAmount, sampled: n,
  }
}
