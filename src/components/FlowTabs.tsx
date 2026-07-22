// 「大资金监控」扩展 tab：板块热点 / 北向资金 / 龙虎榜
// 深色 slate + violet 主题，与现有净流入/净流出 tab 同风格
import { Fragment, useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw, AlertTriangle } from 'lucide-react'
import { fetchBoards, fetchBoardStocks, type BoardKind, type BoardRow, type BoardStock } from '../lib/sector'
import { fetchSouthFlow, fetchNorthStats, type SouthFlow, type NorthStat } from '../lib/north'
import { fetchLhb, fetchLhbSeats, type LhbRow, type LhbSeat } from '../lib/lhb'
import { prevTradingDay, isTradingDay, calDateStr } from '../lib/calendar'

const pctCls = (v: number) => (v >= 0 ? 'text-red-400' : 'text-emerald-400')
const yi = (v: number) => `${v >= 0 ? '+' : ''}${(v / 1e8).toFixed(2)}亿`
const yiAbs = (v: number) => `${(v / 1e8).toFixed(2)}亿`
const wan2yi = (v: number) => `${(v / 1e4).toFixed(2)}亿` // kamt 南向净买入单位是万元

function RetryHint({ onRetry, text }: { onRetry: () => void; text: string }) {
  return (
    <p className="text-sm text-slate-400">
      {text}
      <button onClick={onRetry} className="ml-1 rounded bg-violet-500/30 px-2 py-0.5 text-xs text-violet-200 hover:bg-violet-500/50">点击重试</button>
    </p>
  )
}

// —— 板块热点：行业/概念板块涨跌 + 主力净流入排行，点击展开成分股 ——
export function SectorHotspot({ openChart }: { openChart: (code: string, name: string) => void }) {
  const [kind, setKind] = useState<BoardKind>('industry')
  const [rows, setRows] = useState<BoardRow[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(false)
  const [at, setAt] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [stocks, setStocks] = useState<Record<string, BoardStock[]>>({})

  const load = useCallback(async (k: BoardKind) => {
    setErr(false)
    try {
      const r = await fetchBoards(k, 40)
      setRows(r)
      setAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
    } catch { setErr(true) } finally { setLoading(false) }
  }, [])

  useEffect(() => {
    setLoading(true); setRows([]); setExpanded(null)
    load(kind)
    const t = setInterval(() => load(kind), 60000) // 跟随行情 tick 自动刷新
    return () => clearInterval(t)
  }, [kind, load])

  const toggle = async (b: BoardRow) => {
    if (expanded === b.code) { setExpanded(null); return }
    setExpanded(b.code)
    if (!stocks[b.code]) {
      try {
        const s = await fetchBoardStocks(b.code, 15)
        setStocks(prev => ({ ...prev, [b.code]: s }))
      } catch { setStocks(prev => ({ ...prev, [b.code]: [] })) }
    }
  }

  if (loading && !rows.length) return <p className="text-sm text-slate-400">正在拉取板块数据…</p>
  if (err && !rows.length) return <RetryHint onRetry={() => load(kind)} text="板块数据加载失败（数据源可能限流或被拦截），" />

  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-xs">
        <button onClick={() => setKind('industry')}
          className={`rounded-md px-2.5 py-1 ${kind === 'industry' ? 'bg-violet-500 text-white' : 'border border-slate-600 text-slate-400 hover:text-slate-200'}`}>
          行业板块
        </button>
        <button onClick={() => setKind('concept')}
          className={`rounded-md px-2.5 py-1 ${kind === 'concept' ? 'bg-violet-500 text-white' : 'border border-slate-600 text-slate-400 hover:text-slate-200'}`}>
          概念题材
        </button>
        <span className="ml-auto text-slate-500">{at && `更新于 ${at} · 每60秒自动刷新`}</span>
      </div>
      <div className="max-h-[480px] overflow-auto rounded-lg bg-slate-800/80">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-slate-800">
            <tr className="border-b border-slate-700 text-left text-xs text-slate-400">
              <th className="py-2 pl-3 pr-2">#</th><th className="pr-3">板块</th>
              <th className="pr-3 text-right">涨跌幅</th>
              <th className="pr-3 text-right">主力净流入</th>
              <th className="pr-3 text-right">上涨/下跌</th>
              <th className="pr-3 text-right">领涨股</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b, i) => (
              <Fragment key={b.code}>
                <tr onClick={() => toggle(b)}
                  className="cursor-pointer border-b border-slate-700/50 hover:bg-slate-700/30" title="点击展开成分股">
                  <td className="py-2 pl-3 pr-2 text-slate-500">{i + 1}</td>
                  <td className="pr-3 font-medium text-slate-200">
                    <span className="mr-1 inline-block text-slate-500">
                      {expanded === b.code ? <ChevronDown size={13} className="inline" /> : <ChevronRight size={13} className="inline" />}
                    </span>
                    {b.name} <span className="text-xs text-slate-500">{b.code}</span>
                  </td>
                  <td className={`pr-3 text-right font-semibold ${pctCls(b.pct)}`}>{b.pct >= 0 ? '+' : ''}{b.pct.toFixed(2)}%</td>
                  <td className={`pr-3 text-right ${pctCls(b.mainNet)}`}>{yi(b.mainNet)}</td>
                  <td className="pr-3 text-right text-xs">
                    <span className="text-red-400">{b.upCount}</span>
                    <span className="text-slate-500"> / </span>
                    <span className="text-emerald-400">{b.downCount}</span>
                  </td>
                  <td className="pr-3 text-right text-xs text-slate-300">
                    {b.leadName && (
                      <button onClick={e => { e.stopPropagation(); openChart(b.leadCode, b.leadName) }}
                        className="text-violet-300 hover:underline">{b.leadName}</button>
                    )}
                  </td>
                </tr>
                {expanded === b.code && (
                  <tr key={`${b.code}-x`} className="border-b border-slate-700/50 bg-slate-900/50">
                    <td colSpan={6} className="px-6 py-2">
                      {!stocks[b.code] ? (
                        <p className="py-1 text-xs text-slate-500">正在加载成分股…</p>
                      ) : stocks[b.code].length === 0 ? (
                        <p className="py-1 text-xs text-slate-500">成分股加载失败（数据源可能限流）</p>
                      ) : (
                        <div className="grid gap-1 sm:grid-cols-2">
                          {stocks[b.code].map(s => (
                            <button key={s.code} onClick={() => openChart(s.code, s.name)}
                              className="flex items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-slate-700/40">
                              <span className="text-slate-300">{s.name} <span className="text-slate-600">{s.code}</span></span>
                              <span className="flex gap-3">
                                <span className="text-slate-400">¥{s.price.toFixed(2)}</span>
                                <span className={pctCls(s.pct)}>{s.pct >= 0 ? '+' : ''}{s.pct.toFixed(2)}%</span>
                                <span className={pctCls(s.mainNet)}>{yi(s.mainNet)}</span>
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// —— 北向资金：停披说明 + 南向实时 + 北向持股规模（季度披露）——
export function NorthPanel() {
  const [south, setSouth] = useState<SouthFlow | null>(null)
  const [stats, setStats] = useState<NorthStat[]>([])
  const [err, setErr] = useState(false)

  const load = useCallback(async () => {
    setErr(false)
    try {
      const [s, n] = await Promise.all([fetchSouthFlow().catch(() => null), fetchNorthStats(6).catch(() => [])])
      setSouth(s); setStats(n)
      if (!s && !n.length) setErr(true)
    } catch { setErr(true) }
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(load, 60000)
    return () => clearInterval(t)
  }, [load])

  if (err) return <RetryHint onRetry={load} text="北向/南向数据加载失败（数据源可能限流或被拦截），" />
  if (!south && !stats.length) return <p className="text-sm text-slate-400">正在拉取数据…</p>

  return (
    <div className="space-y-3">
      <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-300">
        <AlertTriangle size={12} className="mr-1 inline" />
        自 2024 年 8 月起，交易所已停止披露北向资金（沪股通/深股通）每日实时净买入额，相关接口返回值恒为 0。
        本页展示仍可获取的数据：南向资金实时净买入、北向持股规模（按季度披露）。
      </p>
      {south && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="rounded-lg border border-slate-700 bg-slate-800/70 p-3">
            <div className="text-[11px] text-slate-400">南向 · 沪市港股通净买入</div>
            <div className={`text-base font-bold ${pctCls(south.shNet)}`}>{south.shNet >= 0 ? '+' : ''}{wan2yi(south.shNet)}</div>
          </div>
          <div className="rounded-lg border border-slate-700 bg-slate-800/70 p-3">
            <div className="text-[11px] text-slate-400">南向 · 深市港股通净买入</div>
            <div className={`text-base font-bold ${pctCls(south.szNet)}`}>{south.szNet >= 0 ? '+' : ''}{wan2yi(south.szNet)}</div>
          </div>
          <div className="rounded-lg border border-slate-700 bg-slate-800/70 p-3">
            <div className="text-[11px] text-slate-400">南向 · 合计</div>
            <div className={`text-base font-bold ${pctCls(south.shNet + south.szNet)}`}>
              {south.shNet + south.szNet >= 0 ? '+' : ''}{wan2yi(south.shNet + south.szNet)}
            </div>
            {south.date && <div className="text-[10px] text-slate-500">{south.date}</div>}
          </div>
        </div>
      )}
      {stats.length > 0 && (
        <div className="overflow-hidden rounded-lg bg-slate-800/80">
          <div className="border-b border-slate-700 px-3 py-2 text-xs font-medium text-slate-300">北向持股规模（陆股通，季度披露）</div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-700 text-left text-xs text-slate-400">
                <th className="py-2 pl-3 pr-3">披露日期</th>
                <th className="pr-3 text-right">持股市值</th>
                <th className="pr-3 text-right">较上季变动</th>
                <th className="pr-3 text-right">变动幅度</th>
                <th className="pr-3 text-right">增持最多板块</th>
              </tr>
            </thead>
            <tbody>
              {stats.map(s => (
                <tr key={s.date} className="border-b border-slate-700/50">
                  <td className="py-2 pl-3 pr-3 text-slate-300">{s.date}</td>
                  <td className="pr-3 text-right text-slate-200">{yiAbs(s.holdCap)}</td>
                  <td className={`pr-3 text-right ${pctCls(s.addCap)}`}>{yi(s.addCap)}</td>
                  <td className={`pr-3 text-right ${pctCls(s.chgRate)}`}>{s.chgRate >= 0 ? '+' : ''}{s.chgRate.toFixed(2)}%</td>
                  <td className="pr-3 text-right text-xs text-violet-300">{s.addBoard || '--'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// —— 龙虎榜：个股日榜 + 点击展开营业部席位，可切换近日交易日期 ——
export function LhbPanel({ openChart }: { openChart: (code: string, name: string) => void }) {
  const [dates] = useState(() => {
    // 最近 7 个交易日（今日若在盘中，榜单要收盘后才出，默认从上一交易日起）
    const out: string[] = []
    let d = new Date()
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    if (!isTradingDay(d) || hm < '16:00') d = prevTradingDay(d)
    if (isTradingDay(d) && hm >= '16:00') out.push(calDateStr(d))
    while (out.length < 7) { d = prevTradingDay(d); out.push(calDateStr(d)) }
    return out
  })
  const [date, setDate] = useState(dates[0])
  const [rows, setRows] = useState<LhbRow[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  // 席位数据三态缓存（key 含日期）：loading / err(可重试) / data，避免请求失败后永远卡在「正在加载」
  const [seatState, setSeatState] = useState<Record<string, {
    loading?: boolean; err?: boolean; data?: { buys: LhbSeat[]; sells: LhbSeat[] }
  }>>({})

  const load = useCallback(async (dt: string) => {
    setLoading(true); setErr(false); setExpanded(null)
    try {
      setRows(await fetchLhb(dt, 50))
    } catch { setErr(true); setRows([]) } finally { setLoading(false) }
  }, [])

  useEffect(() => { load(date) }, [date, load])

  const loadSeats = async (k: string, code: string, dt: string) => {
    setSeatState(prev => ({ ...prev, [k]: { loading: true } }))
    try {
      const data = await fetchLhbSeats(code, dt, 5)
      setSeatState(prev => ({ ...prev, [k]: { data } }))
    } catch {
      setSeatState(prev => ({ ...prev, [k]: { err: true } }))
    }
  }

  const toggle = (r: LhbRow) => {
    const k = `${r.code}-${date}`
    if (expanded === k) { setExpanded(null); return }
    setExpanded(k)
    const st = seatState[k]
    if (!st?.data && !st?.loading) void loadSeats(k, r.code, date)
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
        {dates.map(dt => (
          <button key={dt} onClick={() => setDate(dt)}
            className={`rounded-md px-2 py-1 font-mono ${date === dt ? 'bg-violet-500 text-white' : 'border border-slate-600 text-slate-400 hover:text-slate-200'}`}>
            {dt.slice(5)}
          </button>
        ))}
        {loading && <RefreshCw size={12} className="ml-1 animate-spin text-slate-500" />}
      </div>
      {err ? (
        <RetryHint onRetry={() => load(date)} text={`${date} 龙虎榜加载失败（数据源可能限流或被拦截），`} />
      ) : !loading && rows.length === 0 ? (
        <p className="text-sm text-slate-400">{date} 暂无龙虎榜数据（当日未出榜或非交易日）。</p>
      ) : (
        <div className="max-h-[480px] overflow-auto rounded-lg bg-slate-800/80">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-800">
              <tr className="border-b border-slate-700 text-left text-xs text-slate-400">
                <th className="py-2 pl-3 pr-2">#</th><th className="pr-3">股票</th>
                <th className="pr-3 text-right">收盘价</th>
                <th className="pr-3 text-right">涨跌幅</th>
                <th className="pr-3 text-right">龙虎榜成交额</th>
                <th className="pr-3 text-right">占比</th>
                <th className="pr-3 text-right">换手率</th>
                <th className="pr-3">上榜原因</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const k = `${r.code}-${date}`
                const st = seatState[k]
                return (
                  <Fragment key={k}>
                    <tr onClick={() => toggle(r)}
                      className="cursor-pointer border-b border-slate-700/50 hover:bg-slate-700/30" title="点击展开营业部席位">
                      <td className="py-2 pl-3 pr-2 text-slate-500">{i + 1}</td>
                      <td className="pr-3 font-medium text-slate-200">
                        <span className="mr-1 inline-block text-slate-500">
                          {expanded === k ? <ChevronDown size={13} className="inline" /> : <ChevronRight size={13} className="inline" />}
                        </span>
                        {r.name} <span className="text-xs text-slate-500">{r.code}</span>
                      </td>
                      <td className="pr-3 text-right text-slate-300">¥{r.close.toFixed(2)}</td>
                      <td className={`pr-3 text-right font-semibold ${pctCls(r.pct)}`}>{r.pct >= 0 ? '+' : ''}{r.pct.toFixed(2)}%</td>
                      <td className="pr-3 text-right text-slate-200">{yiAbs(r.amount)}</td>
                      <td className="pr-3 text-right text-slate-300">{r.amountRatio.toFixed(1)}%</td>
                      <td className="pr-3 text-right text-slate-300">{r.turnover.toFixed(1)}%</td>
                      <td className="max-w-[180px] truncate pr-3 text-xs text-slate-400" title={r.explain}>{r.explain}</td>
                    </tr>
                    {expanded === k && (
                      <tr key={`${k}-x`} className="border-b border-slate-700/50 bg-slate-900/50">
                        <td colSpan={8} className="px-6 py-2">
                          {!st || st.loading ? (
                            <p className="py-1 text-xs text-slate-500">正在加载席位…</p>
                          ) : st.err || !st.data ? (
                            <p className="py-1 text-xs text-red-400">
                              席位数据加载失败（数据源可能限流）
                              <button onClick={(e) => { e.stopPropagation(); void loadSeats(k, r.code, date) }}
                                className="ml-2 rounded border border-slate-600 px-1.5 py-0.5 text-slate-300 hover:bg-slate-700">重试</button>
                            </p>
                          ) : (
                            <div className="grid gap-3 sm:grid-cols-2">
                              <div>
                                <div className="mb-1 text-xs font-medium text-red-300">买入席位 Top{st.data.buys.length}</div>
                                {st.data.buys.length === 0 && <p className="text-xs text-slate-500">无数据</p>}
                                {st.data.buys.map((s, j) => (
                                  <div key={j} className="flex items-center justify-between py-0.5 text-xs">
                                    <span className="mr-2 truncate text-slate-300" title={s.dept}>{s.dept}</span>
                                    <span className="shrink-0 text-red-400">{yiAbs(s.buy)}</span>
                                  </div>
                                ))}
                              </div>
                              <div>
                                <div className="mb-1 text-xs font-medium text-emerald-300">卖出席位 Top{st.data.sells.length}</div>
                                {st.data.sells.length === 0 && <p className="text-xs text-slate-500">无数据</p>}
                                {st.data.sells.map((s, j) => (
                                  <div key={j} className="flex items-center justify-between py-0.5 text-xs">
                                    <span className="mr-2 truncate text-slate-300" title={s.dept}>{s.dept}</span>
                                    <span className="shrink-0 text-emerald-400">{yiAbs(s.sell)}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          <button onClick={() => openChart(r.code, r.name)}
                            className="mt-1 text-xs text-violet-300 hover:underline">查看 {r.name} 走势图</button>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
