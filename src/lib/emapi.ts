// 东财公开接口共享封装（纯前端，JSONP 跨域）
// push2 行情类接口用 cb= 回调；datacenter-web 报表接口用 callback= 回调（无 CORS 头，只能 JSONP）
export const EM_UT = 'fa5fd1943c7b386f172d6893dbfba10b'
export const EM_UT_LEGACY = 'b2884a393a59ad64002292a3e90d46a5'

// push2 行情接口 JSONP（cb= 回调参数）
export function emJsonp(url: string, timeout = 12000): Promise<any> {
  return new Promise((resolve, reject) => {
    const cb = `em_${Math.random().toString(36).slice(2)}`
    const script = document.createElement('script')
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    const cleanup = () => {
      clearTimeout(timer)
      delete (window as any)[cb]
      script.remove()
    }
    ;(window as any)[cb] = (data: any) => { cleanup(); resolve(data) }
    script.src = `${url}${url.includes('?') ? '&' : '?'}cb=${cb}`
    script.onerror = () => { cleanup(); reject(new Error('network')) }
    document.head.appendChild(script)
  })
}

// push2 clist 通用查询（双令牌回退；pz 单页上限 100，需自行分页）
export async function emClist(opts: {
  fs: string; fields: string; fid?: string; po?: 0 | 1; pz?: number; pn?: number
}): Promise<any[]> {
  const { fs, fields, fid = 'f3', po = 1, pz = 100, pn = 1 } = opts
  const base = 'https://push2.eastmoney.com/api/qt/clist/get'
    + `?fid=${fid}&po=${po}&pz=${pz}&pn=${pn}&np=1&fltt=2&invt=2`
    + `&fs=${encodeURIComponent(fs)}&fields=${fields}`
  for (const ut of [EM_UT, EM_UT_LEGACY]) {
    try {
      const res = await emJsonp(`${base}&ut=${ut}`)
      const diff = res?.data?.diff
      if (Array.isArray(diff)) return diff
    } catch { /* 尝试下一个令牌 */ }
  }
  throw new Error('empty')
}

// 指定代码批量实时报价（ulist，fields 自定义，双令牌回退，失败返回 []）
export async function emUlist(codes: string[], fields: string): Promise<any[]> {
  if (!codes.length) return []
  const secids = codes.map(c => `${c.startsWith('6') ? '1' : '0'}.${c}`).join(',')
  for (const ut of [EM_UT, EM_UT_LEGACY]) {
    try {
      const res = await emJsonp(
        `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=${fields}&ut=${ut}&secids=${secids}`)
      const list = res?.data?.diff
      if (Array.isArray(list)) return list
    } catch { /* 尝试下一个令牌 */ }
  }
  return []
}

// datacenter-web 报表 JSONP（callback= 回调参数）
export interface DcQuery {
  reportName: string
  columns?: string        // 默认 ALL
  filter?: string         // 如 (FREE_DATE>='2026-07-01')
  sortColumns?: string
  sortTypes?: string      // 1 升序 / -1 降序
  pageSize?: number       // 上限 500
  pageNumber?: number
}
export async function dcGet(q: DcQuery, timeout = 15000): Promise<any[]> {
  const url = 'https://datacenter-web.eastmoney.com/api/data/v1/get'
    + `?reportName=${q.reportName}`
    + `&columns=${encodeURIComponent(q.columns ?? 'ALL')}`
    + (q.filter ? `&filter=${encodeURIComponent(q.filter)}` : '')
    + (q.sortColumns ? `&sortColumns=${q.sortColumns}` : '')
    + (q.sortTypes ? `&sortTypes=${q.sortTypes}` : '')
    + `&pageSize=${q.pageSize ?? 50}&pageNumber=${q.pageNumber ?? 1}`
  const data: any = await new Promise((resolve, reject) => {
    const cb = `dc_${Math.random().toString(36).slice(2)}`
    const script = document.createElement('script')
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    const cleanup = () => {
      clearTimeout(timer)
      delete (window as any)[cb]
      script.remove()
    }
    ;(window as any)[cb] = (d: any) => { cleanup(); resolve(d) }
    script.src = `${url}&callback=${cb}`
    script.onerror = () => { cleanup(); reject(new Error('network')) }
    document.head.appendChild(script)
  })
  if (!data?.success || !Array.isArray(data?.result?.data)) {
    throw new Error(data?.message ?? 'empty')
  }
  return data.result.data
}
