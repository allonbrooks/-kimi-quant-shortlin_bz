// 每日复盘：挂在 AI 面板 tab 组（操作记录/AI日志/收盘总结/明日信号/每日复盘）
// 收盘后（15:05+）自动生成一次（幂等），也可手动生成；报告按日期存 localStorage 可回看
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, CalendarClock, AlertTriangle } from 'lucide-react'
import type { AgentAccount, AgentConfig, AgentVal } from '../lib/agent'
import { scoreCandidate } from '../lib/agent'
import { fetchIndexQuotes } from '../lib/market'
import { fetchFundFlowAuto, fetchMoversAuto, yi, type MoverRow } from '../lib/fundflow'
import { fetchSouthFlow } from '../lib/north'
import { loadAccount } from '../lib/paper'
import { loadStratAccount } from '../lib/stratEngine'
import { loadSnaps } from '../lib/snapshot'
import { isTradingDay, calDateStr } from '../lib/calendar'
import { loadReviews, getReview, saveReview } from '../lib/review'
import type { DailyReview, ReviewTrade, ReviewWatch } from '../lib/review'
import rawStocks from '../stocks.json'

const STOCKS = rawStocks as { code: string; name: string }[]
const pctTxt = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
const cls = (v: number) => (v >= 0 ? 'text-red-400' : 'text-emerald-400')
const money = (v: number) => `¥${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
const wan2yi = (v: number) => `${(v / 1e4).toFixed(2)}亿`

interface Props {
  user: string
  account: AgentAccount
  val: AgentVal | null
  cfg: AgentConfig
}

// 从快照取最新权益与当日盈亏（[最新, 前一日]）
function snapInfo(key: string): { equity: number | null; dayPnl: number | null } {
  const s = loadSnaps(key)
  if (!s.length) return { equity: null, dayPnl: null }
  const last = s[s.length - 1]
  const prev = s.length >= 2 ? s[s.length - 2] : null
  return { equity: last.equity, dayPnl: prev ? last.equity - prev.equity : null }
}

export default function ReviewPanel({ user, account, val, cfg }: Props) {
  const [reviews, setReviews] = useState<DailyReview[]>(() => loadReviews(user))
  const [date, setDate] = useState<string>(() => loadReviews(user)[0]?.date ?? '')
  const [generating, setGenerating] = useState(false)

  const generate = useCallback(async (targetDate: string) => {
    if (generating) return
    setGenerating(true)
    try {
      // —— 大盘 ——
      const [indexes, south, fi, fo, mv] = await Promise.all([
        fetchIndexQuotes().catch(() => [] as { name: string; pct: number; amount: number }[]),
        fetchSouthFlow().catch(() => null),
        fetchFundFlowAuto('in', 5).catch(() => ({ rows: [] as any[], source: '' })),
        fetchFundFlowAuto('out', 5).catch(() => ({ rows: [] as any[], source: '' })),
        fetchMoversAuto(STOCKS, 60).catch(() => ({ movers: [] as MoverRow[], source: '' })),
      ])
      // —— 三个账户（权益快照口径）——
      const paperSnap = snapInfo(`paper_equity_snap_v1_${user}`)
      const agentSnap = snapInfo(`agent_equity_snap_v1_${user}`)
      const stratSnap = snapInfo(`strat_equity_snap_v1_${user}`)
      const accounts = [
        { module: '手动模拟盘', equity: paperSnap.equity, dayPnl: paperSnap.dayPnl },
        { module: 'AI · 量化超短线', equity: agentSnap.equity ?? val?.total ?? null, dayPnl: agentSnap.dayPnl ?? val?.dayPnl ?? null },
        { module: 'AI · 策略短线', equity: stratSnap.equity, dayPnl: stratSnap.dayPnl },
      ]
      // —— 当日成交（三模块合并，带来源）——
      const paper = loadAccount(user)
      const strat = loadStratAccount(user)
      const trades: ReviewTrade[] = []
      for (const t of paper?.trades.filter(x => x.date === targetDate) ?? []) {
        trades.push({ source: '模拟盘', time: t.date, action: t.action, name: '', code: '', detail: t.detail.replace('[自选] ', '').replace('[条件单] ', '') })
      }
      for (const t of account.trades.filter(x => x.time.slice(0, 10) === targetDate)) {
        trades.push({ source: 'AI超短线', time: t.time.slice(5, 16), action: t.action, name: t.name, code: t.code, detail: `¥${t.price.toFixed(2)} / ${t.shares}股 · ${t.reason}`, pnl: t.pnl })
      }
      for (const t of strat?.trades.filter(x => x.time.slice(0, 10) === targetDate) ?? []) {
        trades.push({ source: '策略短线', time: t.time.slice(5, 16), action: t.action, name: t.name, code: t.code, detail: `¥${t.price.toFixed(2)} / ${t.shares}股 · ${t.reason}`, pnl: t.pnl })
      }
      // —— 策略归因（今日策略短线卖出盈亏按策略汇总）——
      const statMap = new Map<string, { name: string; sells: number; pnl: number }>()
      for (const t of strat?.trades.filter(x => x.time.slice(0, 10) === targetDate && x.action === '卖出') ?? []) {
        const s = statMap.get(t.strategyId) ?? { name: t.strategyName, sells: 0, pnl: 0 }
        s.sells++
        s.pnl += t.pnl ?? 0
        statMap.set(t.strategyId, s)
      }
      // —— 明日关注：持仓预警 + 信号预览 ——
      const watch: ReviewWatch[] = []
      for (const h of val?.holdings ?? []) {
        const toTp = (h.cost * (1 + cfg.takeProfit / 100) / h.price - 1) * 100
        const toSl = (h.cost * (1 + cfg.stopLoss / 100) / h.price - 1) * 100
        if (toSl > -1.5) watch.push({ kind: 'warn', text: `${h.name} 距止损线仅 ${pctTxt(toSl)}，明日重点盯防` })
        else if (toTp < 1.5) watch.push({ kind: 'info', text: `${h.name} 距止盈线 ${pctTxt(toTp)}，接近落袋区间` })
        if (h.holdDays + 1 >= cfg.maxHoldDays) watch.push({ kind: 'warn', text: `${h.name} 明日达持仓上限 ${cfg.maxHoldDays} 天，将纪律离场` })
      }
      const preview = mv.movers
        .map(m => ({ m, ...scoreCandidate(m) }))
        .filter(x => x.score >= cfg.minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
      if (preview.length) {
        watch.push({ kind: 'info', text: `明日信号预览：${preview.map(x => `${x.m.name}(${x.score})`).join('、')}（开盘后经实时行情重新验证）` })
      }
      const review: DailyReview = {
        date: targetDate,
        generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
        market: {
          indexes: indexes.map(i => ({ name: i.name, pct: i.pct, amount: i.amount })),
          southNet: south ? south.shNet + south.szNet : null,
          flowInTop: fi.rows.slice(0, 5).map((f: any) => ({ name: f.name, net: f.mainNet })),
          flowOutTop: fo.rows.slice(0, 5).map((f: any) => ({ name: f.name, net: f.mainNet })),
          note: fi.source ? `资金流数据源：${fi.source}` : '',
        },
        accounts,
        trades,
        stratStats: [...statMap.values()],
        watch,
      }
      saveReview(user, review)
      const next = loadReviews(user)
      setReviews(next)
      setDate(targetDate)
    } finally { setGenerating(false) }
  }, [generating, user, account, val, cfg])

  // 自动生成：页面打开且为交易日 15:05 之后、当日报告未生成时生成一次（幂等）
  useEffect(() => {
    const now = new Date()
    if (!isTradingDay(now)) return
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
    if (hm < '15:05') return
    const today = calDateStr(now)
    if (!getReview(user, today)) generate(today)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  const r = reviews.find(x => x.date === date) ?? reviews[0]
  const todayStr = calDateStr(new Date())

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-700 px-3 py-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <CalendarClock size={13} className="text-blue-400" /> 每日复盘
        </span>
        <div className="flex flex-wrap items-center gap-1">
          {reviews.slice(0, 10).map(x => (
            <button key={x.date} onClick={() => setDate(x.date)}
              className={`rounded-md px-2 py-1 font-mono text-[11px] ${r?.date === x.date ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-400 hover:text-slate-200'}`}>
              {x.date.slice(5)}
            </button>
          ))}
        </div>
        <button onClick={() => generate(todayStr)} disabled={generating}
          className="ml-auto flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700/60 disabled:opacity-50">
          <RefreshCw size={11} className={generating ? 'animate-spin' : ''} /> {getReview(user, todayStr) ? '重新生成今日复盘' : '生成今日复盘'}
        </button>
      </div>

      <div className="space-y-3 p-3">
        {!r && !generating && (
          <p className="py-8 text-center text-xs text-slate-500">
            暂无复盘报告。交易日 15:05 后打开本页会自动生成当日复盘，也可点右上角「生成今日复盘」手动生成。
          </p>
        )}
        {generating && <p className="py-8 text-center text-xs text-slate-500">正在汇总大盘、账户与成交数据…</p>}
        {r && !generating && (
          <>
            <p className="text-[11px] text-slate-500">{r.date} 复盘 · 生成于 {r.generatedAt} · 账户口径为权益快照（估值时按交易日记录）</p>

            {/* ① 大盘 */}
            <div className="rounded-lg bg-slate-800/70 p-3">
              <p className="mb-2 text-xs font-medium text-slate-300">大盘回顾</p>
              {!!r.market.indexes.length && (
                <div className="mb-2 grid grid-cols-3 gap-2">
                  {r.market.indexes.map(ix => (
                    <div key={ix.name} className="rounded-lg bg-slate-900/60 p-2 text-center">
                      <p className="text-[10px] text-slate-500">{ix.name}</p>
                      <p className={`text-sm font-semibold ${cls(ix.pct)}`}>{pctTxt(ix.pct)}</p>
                      <p className="text-[10px] text-slate-500">成交 {(ix.amount / 1e8).toFixed(0)} 亿</p>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-400">
                {r.market.southNet != null && (
                  <span>南向净买入 <b className={cls(r.market.southNet)}>{r.market.southNet >= 0 ? '+' : ''}{wan2yi(r.market.southNet)}</b></span>
                )}
                {r.market.flowInTop.length > 0 && (
                  <span>主力净流入居前：{r.market.flowInTop.map(f => `${f.name}(${yi(f.net)})`).join('、')}</span>
                )}
              </div>
              <p className="mt-1 text-[10px] text-slate-600">北向每日净买入自 2024 年 8 月起交易所已停披，以南向与主力资金代替。{r.market.note}</p>
            </div>

            {/* ② 账户 */}
            <div className="rounded-lg bg-slate-800/70 p-3">
              <p className="mb-2 text-xs font-medium text-blue-300">账户表现（快照口径）</p>
              <div className="grid gap-2 sm:grid-cols-3">
                {r.accounts.map(a => (
                  <div key={a.module} className="rounded-lg bg-slate-900/60 p-2.5">
                    <p className="text-[10px] text-slate-500">{a.module}</p>
                    <p className="text-sm font-bold text-slate-100">{a.equity != null ? `¥${a.equity.toLocaleString(undefined, { maximumFractionDigits: 0 })}` : '--'}</p>
                    <p className={`text-[11px] ${a.dayPnl != null ? cls(a.dayPnl) : 'text-slate-600'}`}>
                      {a.dayPnl != null ? `当日 ${a.dayPnl >= 0 ? '+' : '-'}${money(a.dayPnl)}` : '当日盈亏 --（快照不足两日）'}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* ③ 操作清单 */}
            <div className="rounded-lg bg-slate-800/70 p-3">
              <p className="mb-2 text-xs font-medium text-slate-300">当日操作清单（{r.trades.length} 笔）</p>
              {!r.trades.length ? (
                <p className="text-[11px] text-slate-500">当日三个模块均无成交。</p>
              ) : (
                <div className="max-h-56 space-y-1 overflow-y-auto">
                  {r.trades.map((t, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded bg-slate-900/50 px-2 py-1 text-xs">
                      <span className={`shrink-0 rounded px-1 py-px text-[10px] ${
                        t.source === '模拟盘' ? 'bg-sky-500/20 text-sky-300' : t.source === 'AI超短线' ? 'bg-blue-500/20 text-blue-300' : 'bg-violet-500/20 text-violet-300'}`}>
                        {t.source}
                      </span>
                      <span className={`shrink-0 ${t.action.includes('买入') ? 'text-red-400' : t.action.includes('卖出') ? 'text-emerald-400' : 'text-slate-500'}`}>{t.action}</span>
                      <span className="text-slate-300">{t.name ? `${t.name} ` : ''}{t.detail}</span>
                      {t.pnl != null && <span className={`ml-auto ${cls(t.pnl)}`}>{t.pnl >= 0 ? '+' : '-'}¥{Math.abs(t.pnl).toFixed(0)}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* ④ 策略归因 */}
            <div className="rounded-lg bg-slate-800/70 p-3">
              <p className="mb-2 text-xs font-medium text-slate-300">策略归因（今日策略短线卖出）</p>
              {!r.stratStats.length ? (
                <p className="text-[11px] text-slate-500">今日无策略卖出，暂无损益归因。</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {r.stratStats.map(s => (
                    <span key={s.name} className="rounded-lg bg-slate-900/60 px-2.5 py-1.5 text-xs text-slate-300">
                      {s.name} · {s.sells}笔 <b className={cls(s.pnl)}>{s.pnl >= 0 ? '+' : '-'}¥{Math.abs(s.pnl).toFixed(0)}</b>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* ⑤ 明日关注 */}
            <div className="rounded-lg bg-slate-800/70 p-3">
              <p className="mb-2 text-xs font-medium text-amber-300">明日关注</p>
              {!r.watch.length ? (
                <p className="text-[11px] text-slate-500">暂无持仓预警或信号预览（AI 空仓或未达标信号）。</p>
              ) : (
                <div className="space-y-1">
                  {r.watch.map((w, i) => (
                    <p key={i} className={`flex items-start gap-1.5 text-xs ${w.kind === 'warn' ? 'text-amber-300' : 'text-slate-300'}`}>
                      {w.kind === 'warn' && <AlertTriangle size={12} className="mt-0.5 shrink-0" />}
                      {w.text}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
