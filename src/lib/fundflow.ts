// 主力资金流向监控：东财实时资金流榜单（JSONP 跨域）
// 东财 push2 接口必须带有效 ut 令牌，否则返回 "No data found for resource with given identifier"
const EM_UT = 'fa5fd1943c7b386f172d6893dbfba10b'
const EM_UT_LEGACY = 'b2884a393a59ad64002292a3e90d46a5'

export interface FundFlowItem {
  code: string
  name: string
  price: number        // 最新价
  pct: number          // 涨跌幅 %
  mainNet: number      // 主力净流入（元）
  mainPct: number      // 主力净占比 %
  superNet: number     // 超大单净流入（元）
  bigNet: number       // 大单净流入（元）
}

function jsonp(url: string, timeout = 12000): Promise<any> {
  return new Promise((resolve, reject) => {
    const cb = `ff_${Math.random().toString(36).slice(2)}`
    const script = document.createElement('script')
    const cleanup = () => { clearTimeout(timer); delete (window as any)[cb]; script.remove() }
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    ;(window as any)[cb] = (data: any) => { cleanup(); resolve(data) }
    script.src = `${url}&cb=${cb}`
    script.onerror = () => { cleanup(); reject(new Error('network')) }
    document.head.appendChild(script)
  })
}

// flow: 'in' 净流入榜 / 'out' 净流出榜
export async function fetchFundFlow(flow: 'in' | 'out', count = 30): Promise<FundFlowItem[]> {
  const base = 'https://push2.eastmoney.com/api/qt/clist/get'
    + `?fid=f62&po=${flow === 'in' ? '1' : '0'}&pz=${count}&pn=1&np=1&fltt=2&invt=2`
    + '&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'
    + '&fields=f12,f14,f2,f3,f62,f184,f66,f72'
  // 主令牌失败时回退旧令牌，提高可用性
  for (const ut of [EM_UT, EM_UT_LEGACY]) {
    try {
      const res = await jsonp(`${base}&ut=${ut}`)
      const diff = res?.data?.diff
      if (!Array.isArray(diff) || !diff.length) continue
      return diff.map((it: any) => ({
        code: it.f12, name: it.f14,
        price: Number(it.f2) || 0, pct: Number(it.f3) || 0,
        mainNet: Number(it.f62) || 0, mainPct: Number(it.f184) || 0,
        superNet: Number(it.f66) || 0, bigNet: Number(it.f72) || 0,
      }))
    } catch { /* 尝试下一个令牌 */ }
  }
  throw new Error('资金流数据加载失败')
}

// —— 新浪财经资金流榜（JSONP，东财被网络拦截时的第二数据源） ——
// 返回字段：symbol/name/trade/changeratio/turnover/r0_net(超大单净流入)/r0_ratio/netamount
function sinaJsonp(api: string, timeout = 12000): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const cb = `sina_${Math.random().toString(36).slice(2)}`
    const w = window as any
    w.IO = w.IO || {}
    w.IO.XSRV2 = w.IO.XSRV2 || {}
    w.IO.XSRV2.CallbackList = w.IO.XSRV2.CallbackList || {}
    const script = document.createElement('script')
    const cleanup = () => { clearTimeout(timer); delete w.IO.XSRV2.CallbackList[cb]; script.remove() }
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    w.IO.XSRV2.CallbackList[cb] = (data: any) => { cleanup(); resolve(data) }
    script.src = `https://vip.stock.finance.sina.com.cn/quotes_service/api/jsonp_v2.php/IO.XSRV2.CallbackList%5B'${cb}'%5D/${api}`
    script.onerror = () => { cleanup(); reject(new Error('network')) }
    document.head.appendChild(script)
  })
}

async function fetchFundFlowSina(flow: 'in' | 'out', count = 30): Promise<FundFlowItem[]> {
  // r0_net = 超大单净流入；新浪不区分超大/大单分项，bigNet 置 0
  const asc = flow === 'in' ? '0' : '1'
  const list = await sinaJsonp(
    `MoneyFlow.ssl_bkzj_ssggzj?page=1&num=${count}&sort=r0_net&asc=${asc}&bankuai=&shangzhengm=`)
  if (!Array.isArray(list) || !list.length) throw new Error('empty')
  return list.map((it: any) => ({
    code: String(it.symbol || '').slice(2),
    name: String(it.name || ''),
    price: Number(it.trade) || 0,
    pct: (Number(it.changeratio) || 0) * 100,
    mainNet: Number(it.r0_net) || 0,
    mainPct: (Number(it.r0_ratio) || 0) * 100,
    superNet: Number(it.r0_net) || 0,
    bigNet: 0,
  }))
}

// 多源回退：东财（双令牌）→ 新浪财经
export async function fetchFundFlowAuto(flow: 'in' | 'out', count = 30): Promise<{ rows: FundFlowItem[]; source: string }> {
  try {
    const rows = await fetchFundFlow(flow, count)
    return { rows, source: '东方财富' }
  } catch { /* 东财不可达时走新浪 */ }
  const rows = await fetchFundFlowSina(flow, count)
  return { rows, source: '新浪财经' }
}

export const yi = (v: number) => `${v >= 0 ? '+' : ''}${(v / 1e8).toFixed(2)}亿`

// —— 以下为 AI超短线模块的数据接口 ——

// 涨幅异动榜（AI扫描池）
export interface MoverRow {
  code: string
  name: string
  price: number
  pct: number        // 涨跌幅 %
  turnover: number   // 换手率 %
  volumeRatio: number // 量比
  main: number       // 主力净流入（元）
}

// 涨幅异动榜：东财全市场扫描
export async function fetchMovers(n = 100): Promise<MoverRow[]> {
  const base = 'https://push2.eastmoney.com/api/qt/clist/get'
    + `?fid=f3&po=1&pz=${n}&pn=1&np=1&fltt=2&invt=2`
    + '&fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23'
    + '&fields=f12,f14,f2,f3,f8,f10,f62'
  for (const ut of [EM_UT, EM_UT_LEGACY]) {
    try {
      const res = await jsonp(`${base}&ut=${ut}`)
      const diff = res?.data?.diff
      if (!Array.isArray(diff) || !diff.length) continue
      return diff.map((it: any) => ({
        code: String(it.f12), name: String(it.f14),
        price: Number(it.f2) || 0, pct: Number(it.f3) || 0,
        turnover: Number(it.f8) || 0, volumeRatio: Number(it.f10) || 0,
        main: Number(it.f62) || 0,
      }))
    } catch { /* 尝试下一个令牌 */ }
  }
  throw new Error('empty')
}

// 腾讯行情兜底的异动扫描（东财不可用时，用沪深300池批量报价计算）
export async function fetchMoversTencent(stocks: { code: string; name: string }[], n = 100): Promise<MoverRow[]> {
  const secOf = (code: string) => `${code.startsWith('6') ? 'sh' : 'sz'}${code}`
  const nameOf = Object.fromEntries(stocks.map(s => [s.code, s.name]))
  const chunks: string[][] = []
  for (let i = 0; i < stocks.length; i += 80) chunks.push(stocks.slice(i, i + 80).map(s => secOf(s.code)))
  const rows: MoverRow[] = []
  await Promise.all(chunks.map(secs => new Promise<void>((resolve) => {
    const script = document.createElement('script')
    script.charset = 'gbk'
    const timer = setTimeout(() => { cleanup(); resolve() }, 10000)
    const cleanup = () => {
      clearTimeout(timer)
      secs.forEach(s2 => { try { delete (window as any)[`v_${s2}`] } catch { /* ignore */ } })
      script.remove()
    }
    script.onload = () => {
      for (const s2 of secs) {
        const raw = (window as any)[`v_${s2}`]
        if (typeof raw !== 'string') continue
        const p = raw.split('~')
        const code = String(p[2])
        const price = parseFloat(p[3])
        if (!(price > 0)) continue
        rows.push({
          code, name: nameOf[code] ?? String(p[1]), price,
          pct: parseFloat(p[32]) || 0,
          turnover: parseFloat(p[38]) || 0,
          volumeRatio: parseFloat(p[49]) || 0,
          main: 0,
        })
      }
      cleanup(); resolve()
    }
    script.onerror = () => { cleanup(); resolve() }
    script.src = `https://qt.gtimg.cn/q=${secs.join(',')}`
    document.head.appendChild(script)
  })))
  return rows.filter(r => r.pct > 0.5).sort((a, b) => b.pct - a.pct).slice(0, n)
}

// AI扫描（东财优先，腾讯兜底），返回异动池与数据源标记
export async function fetchMoversAuto(stocks: { code: string; name: string }[], n = 100): Promise<{ movers: MoverRow[]; source: string }> {
  try {
    const movers = await fetchMovers(n)
    if (movers.length) return { movers, source: '全市场异动榜' }
    throw new Error('empty')
  } catch {
    const movers = await fetchMoversTencent(stocks, n)
    return { movers, source: '沪深300池（腾讯行情兜底）' }
  }
}

// 批量实时报价（含昨收，用于AI持仓估值与今日盈亏）
export async function fetchUlistQuotes(codes: string[]): Promise<Record<string, { price: number; prevClose?: number }>> {
  if (!codes.length) return {}
  const secids = codes.map(c => `${c.startsWith('6') ? '1' : '0'}.${c}`).join(',')
  try {
    const res = await jsonp(
      `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f2,f18&ut=${EM_UT}&secids=` + secids)
    const list = res?.data?.diff
    if (!Array.isArray(list)) throw new Error('empty')
    const out: Record<string, { price: number; prevClose?: number }> = {}
    for (const r of list) {
      const px = Number(r.f2)
      if (px > 0) out[String(r.f12)] = { price: px, prevClose: Number(r.f18) || undefined }
    }
    return out
  } catch { return {} }
}
