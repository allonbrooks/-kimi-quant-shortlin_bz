// 个股详情弹窗：全站统一入口（信号榜/持仓/自选股/板块成分股/龙虎榜点击股票名打开）
// 内容：日K蜡烛图（MA5/10/20 + 量柱）/ 分时、最新行情、基本面速览、多因子信号明细、主力资金
import { useEffect, useMemo, useState } from 'react'
import { X, Star, Bell, ListPlus, RefreshCw } from 'lucide-react'
import {
  ComposedChart, Line, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
  BarChart, LineChart, Brush,
} from 'recharts'
import { fetchDailyKline, type KRow } from '../lib/kline'
import { fetchTrends, fetchTrendsDays, fetchBatchQuotesEx } from '../lib/watchlist'
import type { QuoteEx, TrendDay } from '../lib/watchlist'
import { emJsonp, EM_UT, EM_UT_LEGACY } from '../lib/emapi'
import type { FactorBreakdown } from '../lib/live'

const pctF = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
const clsOf = (v: number) => (v >= 0 ? 'text-red-400' : 'text-emerald-400')
const yiF = (v: number) => `${(v / 1e8).toFixed(2)}亿`

interface Basics {
  totalCap?: number; floatCap?: number; pe?: number; pb?: number
  industry?: string; turnover?: number
}

async function fetchBasics(code: string): Promise<Basics | null> {
  const secid = `${code.startsWith('6') ? '1' : '0'}.${code}`
  const fields = 'f57,f58,f43,f60,f116,f117,f162,f167,f127,f100,f8'
  for (const ut of [EM_UT, EM_UT_LEGACY]) {
    try {
      const res = await emJsonp(
        `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=${fields}&fltt=2&invt=2&ut=${ut}`)
      const d = res?.data
      if (!d) continue
      return {
        totalCap: d.f116, floatCap: d.f117, pe: d.f162, pb: d.f167,
        industry: d.f127 || d.f100 || undefined,
        turnover: d.f8,
      }
    } catch { /* 尝试下一个令牌 */ }
  }
  return null
}

// 蜡烛 custom shape：Bar 的 range 值 [low, high] 给出 y/height，open/close 按比例换算像素
function CandleShape(props: any) {
  const { x, y, width, height, payload } = props
  const { open, close, high, low } = payload
  const up = close >= open
  const color = up ? '#f87171' : '#34d399'
  const span = high - low || 1e-9
  const yOf = (v: number) => y + ((high - v) / span) * height
  const cx = x + width / 2
  const bodyW = Math.max(2, Math.min(10, width * 0.6))
  const yO = yOf(open), yC = yOf(close)
  return (
    <g>
      <line x1={cx} x2={cx} y1={y} y2={y + height} stroke={color} strokeWidth={1} />
      <rect x={cx - bodyW / 2} y={Math.min(yO, yC)} width={bodyW}
        height={Math.max(1, Math.abs(yO - yC))} fill={color} />
    </g>
  )
}

interface Props {
  code: string
  name: string
  factor?: FactorBreakdown | null
  flow?: { mainNet: number } | null
  onClose: () => void
  onAddWatch: (code: string) => void
  onOpenAlert: (code: string, name: string) => void
  onOpenCond: (code: string, name: string) => void
  showToast: (msg: string, type?: 'info' | 'success') => void
}

// 日K区间快捷选择：天数映射（按区间懒加载并缓存）
type RangeKey = '1m' | '3m' | '6m' | '1y' | 'all'
const RANGE_DAYS: Record<RangeKey, number> = { '1m': 25, '3m': 65, '6m': 130, '1y': 260, all: 800 }
const RANGE_TABS: [RangeKey, string][] = [['1m', '1月'], ['3m', '3月'], ['6m', '6月'], ['1y', '1年'], ['all', '全部']]
const BRUSH_WIN = 90 // 默认显示末尾约 90 根

export default function StockDetail({ code, name, factor, flow, onClose, onAddWatch, onOpenAlert, onOpenCond, showToast }: Props) {
  const [tab, setTab] = useState<'day' | 'min'>('day')
  const [range, setRange] = useState<RangeKey>('6m')
  const [cache, setCache] = useState<Partial<Record<RangeKey, KRow[]>>>({})
  const [brushIdx, setBrushIdx] = useState<{ start: number; end: number } | null>(null)
  const [minData, setMinData] = useState<{ time: string; price: number }[]>([])
  const [trendDays, setTrendDays] = useState<TrendDay[]>([])
  const [trendDate, setTrendDate] = useState<string | null>(null)
  const [quote, setQuote] = useState<QuoteEx | null>(null)
  const [basics, setBasics] = useState<Basics | null>(null)
  const [loading, setLoading] = useState(true)

  const rows = cache[range] ?? []

  const load = async () => {
    setLoading(true)
    const needK = !cache[range]
    const [k, m, q, b, td] = await Promise.all([
      needK ? fetchDailyKline(code, RANGE_DAYS[range]).catch(() => [] as KRow[]) : Promise.resolve(cache[range]!),
      fetchTrends(code).catch(() => [] as { time: string; price: number }[]),
      fetchBatchQuotesEx([code]).then(r => r[code] ?? null).catch(() => null),
      fetchBasics(code).catch(() => null),
      fetchTrendsDays(code, 5).catch(() => [] as TrendDay[]),
    ])
    if (needK) setCache(c => ({ ...c, [range]: k }))
    setMinData(m); setQuote(q); setBasics(b)
    setTrendDays(td)
    setTrendDate(d => (d && td.some(x => x.date === d) ? d : (td[0]?.date ?? null)))
    setLoading(false)
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setCache({}); setBrushIdx(null); setTrendDate(null); load() }, [code])
  // 区间切换：懒加载该区间数据（已缓存则直接复用）
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!cache[range]) load() }, [range])

  // 均线 + 图表数据（当前区间全量；窗口由 Brush 控制）
  const chartData = useMemo(() => {
    const ma = (i: number, n: number) => {
      if (i - n + 1 < 0) return null
      let s = 0
      for (let k = i - n + 1; k <= i; k++) s += rows[k].close
      return +(s / n).toFixed(2)
    }
    return rows.map((r, i) => ({
      date: r.date.slice(5),
      hl: [r.low, r.high] as [number, number],
      open: r.open, close: r.close, high: r.high, low: r.low,
      vol: r.vol,
      ma5: ma(i, 5), ma10: ma(i, 10), ma20: ma(i, 20),
    }))
  }, [rows])

  // 数据/区间变化后把 Brush 窗口重置到末尾
  useEffect(() => {
    const len = chartData.length
    setBrushIdx(len ? { start: Math.max(0, len - BRUSH_WIN), end: len - 1 } : null)
  }, [chartData.length, range])

  const visibleData = useMemo(() => {
    if (!brushIdx) return chartData
    return chartData.slice(brushIdx.start, brushIdx.end + 1)
  }, [chartData, brushIdx])

  // 分时：优先用多日分时的选中日期，数据源不可达时回退单日分时
  const minPoints = trendDays.length && trendDate
    ? (trendDays.find(d => d.date === trendDate)?.points ?? [])
    : minData

  const last = rows[rows.length - 1]
  const pctNow = quote ? quote.pct : (last && rows.length >= 2 ? (last.close / rows[rows.length - 2].close - 1) * 100 : 0)
  const priceNow = quote ? quote.price : last?.close

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-600 bg-slate-800 shadow-2xl" onClick={e => e.stopPropagation()}>
        {/* 头部 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-700 px-5 py-3">
          <h3 className="text-lg font-bold text-slate-100">{name}
            <span className="ml-2 font-mono text-sm font-normal text-slate-400">{code}</span>
          </h3>
          {priceNow != null && (
            <span className={`text-base font-bold ${clsOf(pctNow)}`}>
              ¥{priceNow.toFixed(2)} <span className="text-sm">{pctF(pctNow)}</span>
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <button onClick={() => load()} className="rounded-lg border border-slate-600 p-1.5 text-slate-400 hover:text-slate-200" title="刷新">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
            <button onClick={() => { onAddWatch(code); showToast(`已加入自选股：${name}`, 'success') }}
              className="flex items-center gap-1 rounded-lg border border-yellow-600/60 px-2.5 py-1.5 text-xs text-yellow-300 hover:bg-yellow-500/10">
              <Star size={12} /> 加自选
            </button>
            <button onClick={() => onOpenAlert(code, name)}
              className="flex items-center gap-1 rounded-lg border border-blue-500/60 px-2.5 py-1.5 text-xs text-blue-300 hover:bg-blue-500/10">
              <Bell size={12} /> 设提醒
            </button>
            <button onClick={() => onOpenCond(code, name)}
              className="flex items-center gap-1 rounded-lg border border-sky-500/60 px-2.5 py-1.5 text-xs text-sky-300 hover:bg-sky-500/10">
              <ListPlus size={12} /> 条件单
            </button>
            <button onClick={onClose} className="ml-1 text-slate-400 hover:text-slate-200"><X size={18} /></button>
          </div>
        </div>

        <div className="overflow-y-auto px-5 py-4">
          {/* 图表 */}
          <div className="mb-2 flex items-center gap-1.5">
            {([['day', '日K'], ['min', '分时']] as const).map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold ${tab === k ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-300'}`}>
                {label}
              </button>
            ))}
            {tab === 'day' && (
              <span className="ml-2 flex items-center gap-1">
                {RANGE_TABS.map(([k, label]) => (
                  <button key={k} onClick={() => setRange(k)}
                    className={`rounded px-2 py-0.5 text-[11px] ${range === k ? 'bg-slate-600 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}>
                    {label}
                  </button>
                ))}
              </span>
            )}
            {tab === 'min' && trendDays.length > 1 && (
              <span className="ml-2 flex items-center gap-1">
                {trendDays.map(d => (
                  <button key={d.date} onClick={() => setTrendDate(d.date)}
                    className={`rounded px-2 py-0.5 text-[11px] ${trendDate === d.date ? 'bg-slate-600 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}>
                    {d.date.slice(5)}
                  </button>
                ))}
              </span>
            )}
            {basics?.industry && <span className="ml-auto rounded bg-violet-500/15 px-2 py-0.5 text-[11px] text-violet-300">{basics.industry}</span>}
          </div>
          {loading && !chartData.length ? (
            <p className="py-16 text-center text-sm text-slate-400">正在加载行情数据…</p>
          ) : tab === 'day' ? (
            chartData.length ? (
              <>
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={visibleData} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
                      <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8' }} minTickGap={30} />
                      <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} domain={['auto', 'auto']} width={50}
                        tickFormatter={(v: number) => v.toFixed(1)} />
                      <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }}
                        formatter={(val: any, nameV: string) => {
                          if (nameV === 'hl') return ['', '']
                          return [val, nameV]
                        }}
                        labelFormatter={(l: string, payload: any) => {
                          const p = payload?.[0]?.payload
                          return p ? `${l} 开${p.open} 高${p.high} 低${p.low} 收${p.close}` : l
                        }} />
                      <Bar dataKey="hl" shape={<CandleShape />} isAnimationActive={false} />
                      <Line type="monotone" dataKey="ma5" stroke="#fbbf24" dot={false} strokeWidth={1} isAnimationActive={false} name="MA5" connectNulls />
                      <Line type="monotone" dataKey="ma10" stroke="#60a5fa" dot={false} strokeWidth={1} isAnimationActive={false} name="MA10" connectNulls />
                      <Line type="monotone" dataKey="ma20" stroke="#c084fc" dot={false} strokeWidth={1} isAnimationActive={false} name="MA20" connectNulls />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
                <div className="h-16">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                      <XAxis dataKey="date" hide />
                      <YAxis hide domain={[0, 'auto']} />
                      <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }}
                        formatter={(val: number) => [`${(val / 100).toFixed(0)}万手`, '成交量']} />
                      <Bar dataKey="vol" isAnimationActive={false}
                        shape={(props: any) => {
                          const { x, y, width, height, payload } = props
                          return <rect x={x} y={y} width={Math.max(1, width - 1)} height={height}
                            fill={payload.close >= payload.open ? '#7f1d1d' : '#064e3b'} />
                        }} />
                      <Brush dataKey="date" height={18} stroke="#475569" fill="#0f172a"
                        startIndex={brushIdx?.start} endIndex={brushIdx?.end}
                        onChange={(b: any) => {
                          if (b?.startIndex != null) setBrushIdx({ start: b.startIndex, end: b.endIndex ?? chartData.length - 1 })
                        }} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <p className="text-[10px] text-slate-500">MA5 黄 / MA10 蓝 / MA20 紫 · 前复权日线 · 拖动下方滑窗缩放区间（{RANGE_TABS.find(([k]) => k === range)?.[1]}，共 {chartData.length} 根）</p>
              </>
            ) : <p className="py-16 text-center text-sm text-slate-400">日K数据加载失败（数据源可能限流），可点右上角刷新重试</p>
          ) : (
            minPoints.length ? (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={minPoints}>
                    <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                    <XAxis dataKey="time" tick={{ fontSize: 10, fill: '#94a3b8' }} minTickGap={50} />
                    <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} domain={['auto', 'auto']} width={50}
                      tickFormatter={(v: number) => v.toFixed(2)} />
                    <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }}
                      formatter={(val: number) => [`¥${val.toFixed(2)}`, '分时价']} />
                    <Line type="monotone" dataKey="price" stroke="#38bdf8" dot={false} strokeWidth={1.8} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : <p className="py-16 text-center text-sm text-slate-400">暂无分时数据（非交易时段可能为空）</p>
          )}

          {/* 信息栏 */}
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {/* 基本面速览 */}
            <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
              <div className="mb-2 text-xs font-medium text-slate-300">基本面速览（东方财富）</div>
              {basics ? (
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                  <span className="text-slate-400">总市值 <b className="ml-1 text-slate-200">{basics.totalCap ? yiF(basics.totalCap) : '--'}</b></span>
                  <span className="text-slate-400">流通市值 <b className="ml-1 text-slate-200">{basics.floatCap ? yiF(basics.floatCap) : '--'}</b></span>
                  <span className="text-slate-400">市盈率(动) <b className="ml-1 text-slate-200">{basics.pe ? basics.pe.toFixed(1) : '--'}</b></span>
                  <span className="text-slate-400">市净率 <b className="ml-1 text-slate-200">{basics.pb ? basics.pb.toFixed(2) : '--'}</b></span>
                  <span className="text-slate-400">换手率 <b className="ml-1 text-slate-200">{basics.turnover != null ? `${basics.turnover.toFixed(2)}%` : '--'}</b></span>
                  <span className="text-slate-400">行业 <b className="ml-1 text-slate-200">{basics.industry ?? '--'}</b></span>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">{loading ? '加载中…' : '基本面数据暂不可得（数据源可能限流）'}</p>
              )}
              {quote && (
                <p className="mt-2 border-t border-slate-700/60 pt-2 text-[11px] text-slate-500">
                  实时量 {quote.vol ? `${(quote.vol / 100).toFixed(0)}万手` : '--'}（腾讯行情）
                </p>
              )}
            </div>
            {/* 信号与资金 */}
            <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
              <div className="mb-2 text-xs font-medium text-slate-300">多因子信号 / 主力资金</div>
              {factor ? (
                <div className="space-y-1.5">
                  <div className="text-xs text-slate-400">综合分 <b className="text-red-400">{factor.total}</b>（{name} 在当前信号池内）</div>
                  {([
                    ['短期反转', factor.parts.rev], ['中期动量', factor.parts.mom],
                    ['低波动', factor.parts.vol], ['低成交量', factor.parts.amt],
                  ] as const).map(([label, v]) => (
                    <div key={label} className="flex items-center gap-2 text-[11px]">
                      <span className="w-14 text-slate-500">{label}</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-700">
                        <div className={`h-full rounded-full ${v >= 0 ? 'bg-red-400' : 'bg-emerald-400'}`}
                          style={{ width: `${Math.min(100, Math.abs(v) * 25)}%` }} />
                      </div>
                      <span className={v >= 0 ? 'text-red-400' : 'text-emerald-400'}>{v >= 0 ? '+' : ''}{v}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">该股不在当前多因子信号 Top15 池内。</p>
              )}
              {flow && (
                <p className="mt-2 border-t border-slate-700/60 pt-2 text-xs text-slate-400">
                  主力资金净{flow.mainNet >= 0 ? '流入' : '流出'}
                  <b className={`ml-1 ${clsOf(flow.mainNet)}`}>{flow.mainNet >= 0 ? '+' : ''}{yiF(flow.mainNet)}</b>
                  <span className="ml-1 text-[10px] text-slate-500">（今日大单口径，仅供参考）</span>
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
