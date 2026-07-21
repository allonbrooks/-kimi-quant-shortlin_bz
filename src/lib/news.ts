// 7×24 财经快讯：新浪财经全球快讯（JSONP 跨域，免服务器）
export interface NewsItem {
  time: string
  text: string
}

function jsonpRaw(url: string, timeout = 12000): Promise<string> {
  return new Promise((resolve, reject) => {
    const cb = `nw_${Math.random().toString(36).slice(2)}`
    const script = document.createElement('script')
    const cleanup = () => { clearTimeout(timer); delete (window as any)[cb]; script.remove() }
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeout)
    ;(window as any)[cb] = (data: any) => { cleanup(); resolve(JSON.stringify(data)) }
    script.src = `${url}&callback=${cb}`
    script.onerror = () => { cleanup(); reject(new Error('network')) }
    document.head.appendChild(script)
  })
}

const strip = (html: string) => html.replace(/<[^>]*>/g, '').trim()

export async function fetchNews(page = 1, pageSize = 30): Promise<NewsItem[]> {
  const url = 'https://zhibo.sina.com.cn/api/zhibo/feed'
    + `?page=${page}&page_size=${pageSize}&zhibo_id=152&tag_id=0&dire=f&dpc=1&pagesize=${pageSize}&type=0`
  const raw = await jsonpRaw(url)
  const j = JSON.parse(raw)
  const list = j?.result?.data?.feed?.list ?? []
  return list.map((it: any) => ({
    time: (it.create_time ?? '').slice(5, 16), // "07-20 14:32"
    text: strip(it.rich_text ?? ''),
  })).filter((n: NewsItem) => n.text)
}
