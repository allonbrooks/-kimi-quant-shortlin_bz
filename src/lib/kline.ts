// 日 K 线拉取（腾讯 fqkline，script 变量方式跨域，与 live.ts 同源同模式）
// 供回测中心使用：需要 open/close/high/low/volume 全字段（live.ts 内部缓存只存 close/volume 且私有）
export interface KRow {
  date: string
  open: number
  close: number
  high: number
  low: number
  vol: number     // 成交量（手）
}

const secOf = (code: string) => `${code.startsWith('6') ? 'sh' : 'sz'}${code}`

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

const KLINE_HOSTS = [
  (sec: string, v: string, days: number) => `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sec},day,,,${days},qfq&_var=${v}`,
  (sec: string, v: string, days: number) => `https://ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sec},day,,,${days},qfq&_var=${v}`,
  (sec: string, v: string, days: number) => `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get?param=${sec},day,,,${days},qfq&_var=${v}`,
]

export async function fetchDailyKline(code: string, days = 330): Promise<KRow[]> {
  const sec = secOf(code)
  const varName = `bk_${code}_${Math.random().toString(36).slice(2, 6)}`
  let data: any = null, lastErr: any = null
  for (const makeUrl of KLINE_HOSTS) {
    try { data = await loadVar(makeUrl(sec, varName, days), varName); break } catch (e) { lastErr = e }
  }
  if (!data) throw lastErr ?? new Error('all hosts failed')
  const stock = data?.data?.[sec]
  const rows: any[] = stock?.qfqday ?? stock?.day ?? []
  const out: KRow[] = []
  for (const r of rows) {
    // [date, open, close, high, low, volume]
    const close = parseFloat(r[2])
    if (!(close > 0)) continue
    out.push({
      date: String(r[0]),
      open: parseFloat(r[1]) || close,
      close,
      high: parseFloat(r[3]) || close,
      low: parseFloat(r[4]) || close,
      vol: parseFloat(r[5]) || 0,
    })
  }
  if (out.length < 30) throw new Error('kline too short')
  return out
}

// 批量拉取：受控并发（默认 5）+ 进度回调；单票失败跳过不阻塞整体
export async function fetchKlineBatch(
  codes: string[], days: number, onProgress: (done: number, total: number) => void,
  concurrency = 5, isCancelled?: () => boolean,
): Promise<Map<string, KRow[]>> {
  const out = new Map<string, KRow[]>()
  const queue = [...codes]
  let done = 0
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (queue.length) {
      if (isCancelled?.()) return
      const c = queue.shift()!
      try { out.set(c, await fetchDailyKline(c, days)) } catch { /* 单票失败跳过 */ }
      onProgress(++done, codes.length)
      // 轻微间隔，降低被限流概率
      await new Promise(r => setTimeout(r, 60))
    }
  }))
  return out
}
