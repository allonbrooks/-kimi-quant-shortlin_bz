// 大盘分析面板：今日收盘总结 + 下一交易日信号研判
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, TrendingUp, TrendingDown, Minus, AlertTriangle } from 'lucide-react'
import type { AgentAccount, AgentConfig, AgentVal } from '../lib/agent'
import { scoreCandidate } from '../lib/agent'
import { fetchFundFlowAuto, yi, type FundFlowItem } from '../lib/fundflow'
import { fetchMoversAuto, type MoverRow } from '../lib/fundflow'
import { fetchIndexQuotes, fetchPoolBreadth, type IndexQuote, type Breadth } from '../lib/market'
import rawStocks from '../stocks.json'

const STOCKS = rawStocks as { code: string; name: string }[]

interface MarketData {
  at: string
  indexes: IndexQuote[]
  breadth: Breadth | null
  flowIn: FundFlowItem[]
  flowOut: FundFlowItem[]
  flowSource: string
  movers: MoverRow[]
}

const pctTxt = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
const cls = (v: number) => (v >= 0 ? 'text-red-400' : 'text-emerald-400')
const money = (v: number) => `¥${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}`

// 时段标签：收盘后=已收盘；盘中=实时；非交易日=最近交易日数据
function sessionLabel(now: Date): { text: string; tone: string } {
  const day = now.getDay()
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  if (day === 0 || day === 6) return { text: '非交易日 · 最近交易日数据', tone: 'bg-slate-600/60 text-slate-300' }
  if (hm >= '15:00') return { text: '已收盘 · 今日收盘数据', tone: 'bg-blue-500/20 text-blue-300' }
  if (hm >= '09:30') return { text: '盘中实时 · 未收盘', tone: 'bg-amber-500/20 text-amber-300' }
  return { text: '盘前 · 最近交易日数据', tone: 'bg-slate-600/60 text-slate-300' }
}

function useMarketData() {
  const [data, setData] = useState<MarketData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const [indexes, breadth, fi, fo, mv] = await Promise.all([
        fetchIndexQuotes().catch(() => [] as IndexQuote[]),
        fetchPoolBreadth(STOCKS).catch(() => null),
        fetchFundFlowAuto('in', 8).catch(() => ({ rows: [] as FundFlowItem[], source: '' })),
        fetchFundFlowAuto('out', 8).catch(() => ({ rows: [] as FundFlowItem[], source: '' })),
        fetchMoversAuto(STOCKS, 60).catch(() => ({ movers: [] as MoverRow[], source: '' })),
      ])
      if (!indexes.length && !breadth && !fi.rows.length) setError('行情数据加载失败，请稍后重试')
      setData({
        at: new Date().toLocaleTimeString('zh-CN'),
        indexes, breadth,
        flowIn: fi.rows, flowOut: fo.rows, flowSource: fi.source,
        movers: mv.movers,
      })
    } catch { setError('行情数据加载失败，请稍后重试') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { load() }, [load])
  return { data, loading, error, reload: load }
}

function Head({ title, loading, at, onReload }: { title: string; loading: boolean; at?: string; onReload: () => void }) {
  const s = sessionLabel(new Date())
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-700 px-3 py-2">
      <span className="text-xs font-semibold text-slate-200">{title}</span>
      <span className={`rounded px-1.5 py-0.5 text-[10px] ${s.tone}`}>{s.text}</span>
      {at && <span className="text-[10px] text-slate-500">更新于 {at}</span>}
      <button onClick={onReload} disabled={loading}
        className="ml-auto flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700/60 disabled:opacity-50">
        <RefreshCw size={11} className={loading ? 'animate-spin' : ''} /> 刷新
      </button>
    </div>
  )
}

function FlowList({ title, rows, up }: { title: string; rows: FundFlowItem[]; up: boolean }) {
  return (
    <div className="rounded-lg bg-slate-800/70 p-3">
      <p className={`mb-2 text-xs font-medium ${up ? 'text-red-300' : 'text-emerald-300'}`}>{title}</p>
      {rows.length === 0 ? <p className="text-[11px] text-slate-500">暂无数据</p> : (
        <div className="space-y-1">
          {rows.slice(0, 5).map(f => (
            <div key={f.code} className="flex items-center justify-between text-xs">
              <span className="text-slate-300">{f.name} <span className="text-[10px] text-slate-500">{f.code}</span></span>
              <span className="flex items-center gap-2">
                <span className={cls(f.pct)}>{pctTxt(f.pct)}</span>
                <span className={`font-medium ${cls(f.mainNet)}`}>{yi(f.mainNet)}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// —— 今日大盘收盘总结分析 ——
export function MarketCloseSummary({ account, val }: { account: AgentAccount; val: AgentVal | null }) {
  const { data, loading, error, reload } = useMarketData()
  const today = new Date().toISOString().slice(0, 10)
  const todayTrades = account.trades.filter(x => x.time.slice(0, 10) === today)
  const buys = todayTrades.filter(x => x.action === '买入' && x.pnl == null).length
  const sells = todayTrades.filter(x => x.action === '卖出').length
  const t0s = todayTrades.filter(x => x.action === '买入' && x.pnl != null).length

  // 情绪总结（规则生成）
  const summary = (() => {
    if (!data) return ''
    const parts: string[] = []
    const idxAvg = data.indexes.length ? data.indexes.reduce((s, i) => s + i.pct, 0) / data.indexes.length : 0
    if (data.indexes.length) parts.push(`三大指数平均 ${pctTxt(idxAvg)}`)
    if (data.breadth) {
      parts.push(`沪深300 上涨 ${data.breadth.up} 家 / 下跌 ${data.breadth.down} 家`)
      if (data.breadth.limitUp) parts.push(`涨停 ${data.breadth.limitUp} 家`)
    }
    const inSum = data.flowIn.reduce((s, f) => s + f.mainNet, 0)
    const outSum = Math.abs(data.flowOut.reduce((s, f) => s + f.mainNet, 0))
    if (inSum || outSum) parts.push(inSum >= outSum ? '主力资金净流入占优' : '主力资金净流出占优')
    const mood = idxAvg > 0.5 && (data.breadth?.up ?? 0) > (data.breadth?.down ?? 0)
      ? '整体情绪偏暖，赚钱效应较好'
      : idxAvg < -0.5 && (data.breadth?.down ?? 0) > (data.breadth?.up ?? 0)
        ? '整体情绪偏弱，注意控制仓位'
        : '多空均衡，结构性行情为主'
    return `${parts.join('，')}。${mood}。`
  })()

  return (
    <div>
      <Head title="今日大盘收盘总结分析" loading={loading} at={data?.at} onReload={reload} />
      <div className="space-y-3 p-3">
        {error && <p className="text-xs text-amber-400">{error}</p>}
        {!data && loading && <p className="py-6 text-center text-xs text-slate-500">正在加载大盘数据…</p>}
        {data && (
          <>
            {/* 指数 */}
            <div className="grid grid-cols-3 gap-2">
              {data.indexes.map(ix => (
                <div key={ix.code} className="rounded-lg bg-slate-800/70 p-3 text-center">
                  <p className="text-[11px] text-slate-400">{ix.name}</p>
                  <p className="mt-0.5 text-base font-semibold text-slate-100">{ix.price ? ix.price.toFixed(2) : '--'}</p>
                  <p className={`text-xs font-medium ${cls(ix.pct)}`}>{pctTxt(ix.pct)}</p>
                  <p className="mt-0.5 text-[10px] text-slate-500">成交 {(ix.amount / 1e8).toFixed(0)} 亿</p>
                </div>
              ))}
            </div>
            {/* 市场宽度 */}
            {data.breadth && (
              <div className="rounded-lg bg-slate-800/70 p-3">
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span>市场宽度（沪深300 样本 {data.breadth.sampled} 只）</span>
                  <span>平均 {pctTxt(data.breadth.avgPct)} · 涨停 {data.breadth.limitUp} / 跌停 {data.breadth.limitDown}</span>
                </div>
                <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-700">
                  <div className="bg-red-500" style={{ width: `${(data.breadth.up / Math.max(data.breadth.sampled, 1)) * 100}%` }} />
                  <div className="bg-slate-500" style={{ width: `${(data.breadth.flat / Math.max(data.breadth.sampled, 1)) * 100}%` }} />
                  <div className="bg-emerald-500" style={{ width: `${(data.breadth.down / Math.max(data.breadth.sampled, 1)) * 100}%` }} />
                </div>
                <div className="mt-1 flex justify-between text-[10px]">
                  <span className="text-red-400">涨 {data.breadth.up}</span>
                  <span className="text-slate-400">平 {data.breadth.flat}</span>
                  <span className="text-emerald-400">跌 {data.breadth.down}</span>
                </div>
              </div>
            )}
            {/* 主力资金 */}
            <div className="grid gap-2 md:grid-cols-2">
              <FlowList title={`主力资金净流入 Top5${data.flowSource ? `（${data.flowSource}）` : ''}`} rows={data.flowIn} up />
              <FlowList title="主力资金净流出 Top5" rows={data.flowOut} up={false} />
            </div>
            {/* AI 今日战况 */}
            <div className="rounded-lg bg-slate-800/70 p-3">
              <p className="mb-2 text-xs font-medium text-blue-300">AI 今日战况</p>
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-300">
                <span>买入 <b className="text-red-300">{buys}</b> 笔</span>
                <span>卖出 <b className="text-emerald-300">{sells}</b> 笔</span>
                <span>做T <b className="text-cyan-300">{t0s}</b> 回合</span>
                <span>今日盈亏 <b className={cls(val?.dayPnl ?? 0)}>{(val?.dayPnl ?? 0) >= 0 ? '+' : '-'}{money(val?.dayPnl ?? 0)}</b></span>
                <span>累计收益 <b className={cls(val?.pnl ?? 0)}>{(val?.pnl ?? 0) >= 0 ? '+' : '-'}{money(val?.pnl ?? 0)}</b></span>
              </div>
            </div>
            {/* 一句话总结 */}
            <p className="rounded-lg border border-slate-700 bg-slate-800/40 px-3 py-2 text-xs leading-relaxed text-slate-300">
              <b className="text-slate-100">收盘总结：</b>{summary}
            </p>
          </>
        )}
      </div>
    </div>
  )
}

// —— 下一交易日大盘信号分析 ——
export function NextDaySignals({ cfg, val }: { account: AgentAccount; cfg: AgentConfig; val: AgentVal | null }) {
  const { data, loading, error, reload } = useMarketData()

  // 信号清单：每项给出 多/空/中 判断
  const signals = (() => {
    if (!data) return [] as { name: string; verdict: '多' | '空' | '中'; detail: string }[]
    const out: { name: string; verdict: '多' | '空' | '中'; detail: string }[] = []
    if (data.indexes.length) {
      const avg = data.indexes.reduce((s, i) => s + i.pct, 0) / data.indexes.length
      out.push({
        name: '指数趋势', verdict: avg > 0.5 ? '多' : avg < -0.5 ? '空' : '中',
        detail: `三大指数平均 ${pctTxt(avg)}，${avg > 0.5 ? '权重走强，明日惯性偏暖' : avg < -0.5 ? '权重走弱，明日低开概率大' : '方向不明，震荡看待'}`,
      })
    }
    if (data.breadth && data.breadth.sampled) {
      const ratio = data.breadth.up / Math.max(data.breadth.down, 1)
      out.push({
        name: '市场宽度', verdict: ratio > 1.5 ? '多' : ratio < 0.67 ? '空' : '中',
        detail: `涨跌比 ${data.breadth.up}:${data.breadth.down}，${ratio > 1.5 ? '普涨格局，做多情绪扩散' : ratio < 0.67 ? '普跌格局，避险情绪浓' : '分化明显，精选个股'}`,
      })
    }
    const inSum = data.flowIn.reduce((s, f) => s + f.mainNet, 0)
    const outSum = Math.abs(data.flowOut.reduce((s, f) => s + f.mainNet, 0))
    if (inSum || outSum) {
      out.push({
        name: '主力资金', verdict: inSum > outSum * 1.2 ? '多' : outSum > inSum * 1.2 ? '空' : '中',
        detail: `流入榜合计 ${yi(inSum)} vs 流出榜合计 ${yi(-outSum)}，${inSum > outSum * 1.2 ? '大资金积极进场' : outSum > inSum * 1.2 ? '大资金撤离明显' : '资金博弈均衡'}`,
      })
    }
    if (data.movers.length) {
      const hot = data.movers.filter(m => m.pct >= 5).length
      out.push({
        name: '短线热度', verdict: hot >= 15 ? '多' : hot <= 4 ? '空' : '中',
        detail: `涨幅≥5% 个股 ${hot} 只，${hot >= 15 ? '短线情绪高涨，注意追高风险' : hot <= 4 ? '短线情绪冰点，观望为主' : '情绪温和，可按信号参与'}`,
      })
    }
    return out
  })()

  const bull = signals.filter(s => s.verdict === '多').length
  const bear = signals.filter(s => s.verdict === '空').length
  const overall = bull >= 3 ? { text: '偏多', icon: <TrendingUp size={14} />, tone: 'bg-red-500/20 text-red-300 border-red-500/40' }
    : bear >= 3 ? { text: '偏空', icon: <TrendingDown size={14} />, tone: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' }
      : { text: '震荡', icon: <Minus size={14} />, tone: 'bg-slate-600/40 text-slate-300 border-slate-500/40' }

  // 明日观察池：当前信号分达标的前 8 只
  const watch = (data?.movers ?? [])
    .map(m => ({ m, ...scoreCandidate(m) }))
    .filter(x => x.score >= cfg.minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)

  return (
    <div>
      <Head title="下一个交易日大盘信号分析" loading={loading} at={data?.at} onReload={reload} />
      <div className="space-y-3 p-3">
        {error && <p className="text-xs text-amber-400">{error}</p>}
        {!data && loading && <p className="py-6 text-center text-xs text-slate-500">正在加载大盘数据…</p>}
        {data && (
          <>
            {/* 综合研判 */}
            <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold ${overall.tone}`}>
              {overall.icon} 明日大盘综合研判：{overall.text}
              <span className="text-xs font-normal opacity-80">（多 {bull} 项 / 空 {bear} 项 / 中 {signals.length - bull - bear} 项）</span>
            </div>
            {/* 信号清单 */}
            <div className="space-y-1.5">
              {signals.map(s => (
                <div key={s.name} className="flex items-start gap-2 rounded-lg bg-slate-800/70 px-3 py-2 text-xs">
                  <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    s.verdict === '多' ? 'bg-red-500/20 text-red-300' : s.verdict === '空' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-600/50 text-slate-300'
                  }`}>{s.verdict}</span>
                  <div>
                    <span className="font-medium text-slate-200">{s.name}</span>
                    <span className="ml-2 text-slate-400">{s.detail}</span>
                  </div>
                </div>
              ))}
            </div>
            {/* AI 持仓明日预案 */}
            {(val?.holdings.length ?? 0) > 0 && (
              <div className="rounded-lg bg-slate-800/70 p-3">
                <p className="mb-2 text-xs font-medium text-blue-300">AI 持仓 · 明日预案</p>
                <div className="space-y-1">
                  {val!.holdings.map(h => {
                    const toTp = (h.cost * (1 + cfg.takeProfit / 100) / h.price - 1) * 100
                    const toSl = (h.cost * (1 + cfg.stopLoss / 100) / h.price - 1) * 100
                    const locked = h.shares - h.sellableShares
                    const tips: string[] = [`距止盈 ${pctTxt(toTp)}`, `距止损 ${pctTxt(toSl)}`]
                    if (locked > 0) tips.push(`T+1 锁仓 ${locked} 股明日解禁可卖`)
                    if (h.t0 && h.t0.soldShares > 0) tips.push(`做T待回补 ${h.t0.soldShares} 股（明日开盘将强制回补）`)
                    if (h.holdDays + 1 >= cfg.maxHoldDays) tips.push(`明日达持仓上限 ${cfg.maxHoldDays} 天，将纪律离场`)
                    return (
                      <div key={h.code} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span className="font-medium text-slate-200">{h.name}</span>
                        <span className="text-slate-500">{h.shares}股</span>
                        <span className="text-slate-400">{tips.join(' · ')}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
            {/* 明日观察池 */}
            <div className="rounded-lg bg-slate-800/70 p-3">
              <p className="mb-2 text-xs font-medium text-amber-300">明日观察池（当前信号分 ≥ {cfg.minScore}，开盘后经实时行情重新验证）</p>
              {watch.length === 0 ? (
                <p className="text-[11px] text-slate-500">当前无达标信号，明日开盘后将重新扫描</p>
              ) : (
                <div className="space-y-1">
                  {watch.map(({ m, score, signals: ss }) => (
                    <div key={m.code} className="flex items-center justify-between text-xs">
                      <span className="text-slate-300">
                        <span className="mr-1 rounded bg-blue-500/20 px-1 text-blue-300">{score}</span>
                        {m.name} <span className="text-[10px] text-slate-500">{m.code}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className={cls(m.pct)}>{pctTxt(m.pct)}</span>
                        <span className="max-w-[220px] truncate text-[10px] text-slate-500">{ss[0] ?? ''}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-slate-500">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              以上研判基于今日盘面公开数据的规则化推断，隔夜消息面（政策、外围市场、公告）可能完全改变明日走势；信号仅供模拟研究，不构成投资建议。
            </p>
          </>
        )}
      </div>
    </div>
  )
}
