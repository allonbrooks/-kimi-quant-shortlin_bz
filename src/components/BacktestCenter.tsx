// 回测中心：策略历史回测 + 参数寻优（弹窗）
// 口径说明：历史「信号分」不可得（依赖实时行情/资金/板块数据），
// 回测仅使用价格/量能代理条件近似入场，结果仅供参数敏感性参考，不代表实盘表现。
import { useEffect, useRef, useState } from 'react'
import {
  X, Play, Square, ChevronDown, ChevronUp, FlaskConical, SlidersHorizontal,
  AlertTriangle, CheckCircle2,
} from 'lucide-react'
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts'
import { STRATEGIES, STRATEGY_MAP, loadStratCfg, effectiveParams } from '../lib/strategies'
import type { StrategyParams } from '../lib/strategies'
import { fetchKlineBatch, type KRow } from '../lib/kline'
import {
  runBacktest, runOptimize, collectDates, loadBtResults, saveBtResults,
  DEFAULT_VOL_RATIO,
} from '../lib/backtest'
import type { BtResult, OptimizeGrid, OptimizeRow, BtParams } from '../lib/backtest'

const RANGES = [
  { key: '3m', label: '近3月', days: 63 },
  { key: '6m', label: '近半年', days: 126 },
  { key: '1y', label: '近1年', days: 250 },
] as const
type RangeKey = (typeof RANGES)[number]['key']

// K 线模块级缓存：同一批 codes + 天数只拉一次，寻优/重复回测直接复用
let klineCache: { key: string; map: Map<string, KRow[]> } | null = null

const pctF = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}%`
const pfF = (v: number) => (v === Infinity ? '∞' : v.toFixed(2))
const clsOf = (v: number) => (v >= 0 ? 'text-red-400' : 'text-emerald-400')
const money = (v: number) =>
  `¥${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

interface Props {
  user: string
  poolStocks: { code: string; name: string }[]
  poolName: string
  onClose: () => void
  onApplyParams: (id: string, partial: Partial<StrategyParams>) => void
  showToast: (msg: string, type?: 'info' | 'success') => void
}

export default function BacktestCenter({ user, poolStocks, poolName, onClose, onApplyParams, showToast }: Props) {
  const [tab, setTab] = useState<'bt' | 'opt'>('bt')
  const [selected, setSelected] = useState<string[]>(STRATEGIES.map(s => s.id))
  const [rangeKey, setRangeKey] = useState<RangeKey>('1y')
  const [initialStr, setInitialStr] = useState('100000')
  const [phase, setPhase] = useState<'idle' | 'fetch' | 'run'>('idle')
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [results, setResults] = useState<BtResult[]>([])
  const [cacheNote, setCacheNote] = useState('')
  const [openCurve, setOpenCurve] = useState<string | null>(null)
  const [openTrades, setOpenTrades] = useState<string | null>(null)
  // 寻优
  const [optId, setOptId] = useState(STRATEGIES[0].id)
  const [useTp, setUseTp] = useState(true)
  const [useSl, setUseSl] = useState(true)
  const [useVr, setUseVr] = useState(false)
  const [optPhase, setOptPhase] = useState<'idle' | 'fetch' | 'run'>('idle')
  const [optProgress, setOptProgress] = useState({ done: 0, total: 0 })
  const [optRows, setOptRows] = useState<OptimizeRow[] | null>(null)
  const [applied, setApplied] = useState<string>('')
  const cancelRef = useRef(false)
  const optCancelRef = useRef(false)

  // 打开时读取上次缓存结果
  useEffect(() => {
    const c = loadBtResults(user)
    if (c) {
      setResults(c.results)
      const d = new Date(c.savedAt)
      setCacheNote(
        `上次结果：${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} · ${c.poolId} · ${RANGES.find(r => r.key === c.rangeKey)?.label ?? c.rangeKey} · 本金 ${money(c.initial)}`,
      )
    }
  }, [user])

  const range = RANGES.find(r => r.key === rangeKey)!
  const busy = phase !== 'idle'
  const optBusy = optPhase !== 'idle'

  const ensureKlines = async (
    setPh: (p: 'fetch') => void,
    setPg: (p: { done: number; total: number }) => void,
    cancelled: () => boolean,
  ): Promise<{ klines: Map<string, KRow[]>; dates: string[] } | null> => {
    const fetchDays = Math.min(range.days + 80, 640)
    const codes = poolStocks.map(s => s.code)
    const key = `${rangeKey}|${fetchDays}|${codes.join(',')}`
    let klines: Map<string, KRow[]>
    if (klineCache?.key === key) {
      klines = klineCache.map
    } else {
      setPh('fetch')
      setPg({ done: 0, total: codes.length })
      klines = await fetchKlineBatch(codes, fetchDays, (d, t) => setPg({ done: d, total: t }), 5, cancelled)
      if (cancelled()) return null
      if (!klines.size) throw new Error('历史行情拉取失败，请稍后重试')
      klineCache = { key, map: klines }
    }
    const dates = collectDates(klines, range.days)
    if (dates.length < 20) throw new Error('区间内交易日太少，无法回测')
    return { klines, dates }
  }

  const runBt = async () => {
    if (!poolStocks.length) { showToast('股票池尚未就绪，请稍后重试'); return }
    if (!selected.length) { showToast('请至少勾选一个策略'); return }
    cancelRef.current = false
    const cfg = loadStratCfg(user)
    const initial = Math.max(1000, Math.floor(Number(initialStr) || 100000))
    try {
      const got = await ensureKlines(setPhase, setProgress, () => cancelRef.current)
      if (!got) { setPhase('idle'); return }
      setPhase('run')
      const out: BtResult[] = []
      for (let i = 0; i < selected.length; i++) {
        if (cancelRef.current) break
        const id = selected[i]
        setProgress({ done: i + 1, total: selected.length })
        await new Promise(r => setTimeout(r, 0))
        const def = STRATEGY_MAP[id]
        const bp: BtParams = { ...effectiveParams(cfg, id), volRatioMin: DEFAULT_VOL_RATIO[id] ?? 0 }
        out.push(runBacktest(def, bp, poolStocks, got.klines, got.dates, initial))
      }
      if (out.length) {
        setResults(out)
        saveBtResults(user, { savedAt: Date.now(), poolId: poolName, rangeKey, initial, results: out })
        setCacheNote('')
        showToast(`回测完成：${out.length} 个策略（${got.dates.length} 个交易日）`, 'success')
      }
    } catch (e: any) {
      showToast(`回测失败：${e?.message ?? '未知错误'}`)
    } finally {
      setPhase('idle')
    }
  }

  const combos =
    (useTp ? 4 : 1) * (useSl ? 4 : 1) * (useVr ? 3 : 1)

  const runOpt = async () => {
    if (!poolStocks.length) { showToast('股票池尚未就绪，请稍后重试'); return }
    if (!useTp && !useSl && !useVr) { showToast('请至少勾选一个寻优参数'); return }
    optCancelRef.current = false
    const cfg = loadStratCfg(user)
    const initial = Math.max(1000, Math.floor(Number(initialStr) || 100000))
    const grid: OptimizeGrid = {}
    if (useTp) grid.takeProfit = [2, 3, 4, 5]
    if (useSl) grid.stopLoss = [-1.5, -2, -2.5, -3]
    if (useVr) grid.volRatioMin = [0, 1.2, 1.5]
    try {
      const got = await ensureKlines(setOptPhase, setOptProgress, () => optCancelRef.current)
      if (!got) { setOptPhase('idle'); return }
      setOptPhase('run')
      setOptProgress({ done: 0, total: Math.min(combos, 36) })
      const def = STRATEGY_MAP[optId]
      const base: BtParams = { ...effectiveParams(cfg, optId), volRatioMin: DEFAULT_VOL_RATIO[optId] ?? 0 }
      const rows = await runOptimize(
        def, base, poolStocks, got.klines, got.dates, initial, grid,
        (d, t) => setOptProgress({ done: d, total: t }),
        () => optCancelRef.current,
      )
      if (rows.length) {
        setOptRows(rows)
        setApplied('')
        showToast(`寻优完成：${rows.length} 组参数（按夏普排序）`, 'success')
      } else {
        showToast('寻优已取消')
      }
    } catch (e: any) {
      showToast(`寻优失败：${e?.message ?? '未知错误'}`)
    } finally {
      setOptPhase('idle')
    }
  }

  const applyRow = (row: OptimizeRow) => {
    // volRatioMin 是回测代理参数，真实策略没有，只回写止盈/止损
    onApplyParams(optId, { takeProfit: row.params.takeProfit, stopLoss: row.params.stopLoss })
    setApplied(`tp${row.params.takeProfit}_sl${row.params.stopLoss}`)
    showToast(`已应用「${STRATEGY_MAP[optId].name}」最优参数：止盈 ${row.params.takeProfit}% / 止损 ${row.params.stopLoss}%`, 'success')
  }

  const bar = (p: { done: number; total: number }) => (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-40 overflow-hidden rounded-full bg-slate-700">
        <div className="h-full bg-blue-500 transition-all" style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} />
      </div>
      <span className="text-[11px] text-slate-400">{p.done}/{p.total}</span>
    </div>
  )

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-600 bg-slate-800 shadow-2xl" onClick={e => e.stopPropagation()}>
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-slate-700 px-5 py-3">
          <h3 className="flex items-center gap-2 font-semibold text-slate-100">
            <FlaskConical size={16} className="text-blue-400" /> 回测中心
            <span className="rounded bg-blue-500/20 px-1.5 py-px text-[10px] text-blue-300">{poolName}池 · {poolStocks.length}只</span>
          </h3>
          <div className="flex items-center gap-1">
            {([['bt', '历史回测'], ['opt', '参数寻优']] as const).map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${tab === k ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-300 hover:bg-slate-700/60'}`}>
                {label}
              </button>
            ))}
            <button onClick={onClose} className="ml-2 text-slate-400 hover:text-slate-200"><X size={18} /></button>
          </div>
        </div>

        <div className="overflow-y-auto px-5 py-4">
          {/* 口径免责声明 */}
          <p className="mb-4 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-300">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              历史「信号分」不可得（实盘信号依赖实时行情、资金流与板块数据），回测仅使用<b>价格/量能代理条件</b>近似入场：
              涨幅区间、均线位置、20日新高、缩量/放量等。卖出含止盈/止损/到期离场/强平，计 T+1、整手、滑点+冲击成本、佣金万2.5与印花税0.05%。
              结果仅供参数敏感性参考，不代表实盘表现，不构成投资建议。
            </span>
          </p>

          {/* 公共设置：区间 + 本金 */}
          <div className="mb-4 flex flex-wrap items-center gap-3 text-xs text-slate-300">
            <span className="text-slate-400">回测区间</span>
            {RANGES.map(r => (
              <button key={r.key} onClick={() => setRangeKey(r.key)} disabled={busy || optBusy}
                className={`rounded-lg px-3 py-1.5 font-semibold ${rangeKey === r.key ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-300 hover:bg-slate-700/60'} disabled:opacity-50`}>
                {r.label}
              </button>
            ))}
            <span className="ml-2 text-slate-400">初始资金</span>
            <div className="flex items-center rounded-lg border border-slate-600 bg-slate-900 px-2">
              <span className="text-slate-500">¥</span>
              <input value={initialStr} onChange={e => setInitialStr(e.target.value.replace(/[^\d]/g, ''))}
                inputMode="numeric" disabled={busy || optBusy}
                className="w-24 bg-transparent px-1 py-1.5 text-sm text-slate-100 outline-none" />
            </div>
          </div>

          {tab === 'bt' && (
            <>
              {/* 策略多选 + 运行 */}
              <div className="mb-4 flex flex-wrap items-center gap-2">
                {STRATEGIES.map(s => {
                  const on = selected.includes(s.id)
                  return (
                    <button key={s.id} disabled={busy}
                      onClick={() => setSelected(on ? selected.filter(x => x !== s.id) : [...selected, s.id])}
                      className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${on ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-400 hover:text-slate-200'} disabled:opacity-50`}>
                      {s.name}
                    </button>
                  )
                })}
                <div className="ml-auto flex items-center gap-2">
                  {busy && bar(progress)}
                  {busy ? (
                    <button onClick={() => { cancelRef.current = true }}
                      className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-600">
                      <Square size={13} /> 取消
                    </button>
                  ) : (
                    <button onClick={runBt}
                      className="flex items-center gap-1.5 rounded-lg bg-blue-500 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-600">
                      <Play size={13} /> 开始回测
                    </button>
                  )}
                </div>
              </div>
              {phase === 'fetch' && <p className="mb-3 text-[11px] text-slate-400">正在拉取 {poolStocks.length} 只股票的历史日线（仅首次，之后复用缓存）…</p>}
              {cacheNote && <p className="mb-3 text-[11px] text-slate-500">{cacheNote}</p>}

              {/* 结果 */}
              {!results.length && !busy && (
                <p className="py-8 text-center text-xs text-slate-500">勾选策略后点击「开始回测」；结果会按日期缓存到本地，下次打开直接展示。</p>
              )}
              <div className="space-y-3">
                {results.map(r => (
                  <div key={r.id} className="rounded-lg border border-slate-700 bg-slate-900/60">
                    <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <span className="text-sm font-semibold text-slate-100">{r.name}</span>
                      <span className={`text-sm font-bold ${clsOf(r.metrics.totalReturn)}`}>{pctF(r.metrics.totalReturn)}</span>
                      <div className="ml-auto flex items-center gap-1.5">
                        <button onClick={() => setOpenCurve(openCurve === r.id ? null : r.id)}
                          className="flex items-center gap-1 rounded border border-slate-600 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700/60">
                          收益曲线 {openCurve === r.id ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        </button>
                        <button onClick={() => setOpenTrades(openTrades === r.id ? null : r.id)}
                          className="flex items-center gap-1 rounded border border-slate-600 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700/60">
                          逐笔明细({r.trades.length}) {openTrades === r.id ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-px border-t border-slate-700/60 bg-slate-700/40 sm:grid-cols-7">
                      {[
                        { l: '年化', v: pctF(r.metrics.annReturn), c: clsOf(r.metrics.annReturn) },
                        { l: '胜率', v: r.metrics.trades ? `${(r.metrics.winRate * 100).toFixed(0)}%` : '--' },
                        { l: '盈亏比', v: r.metrics.trades ? pfF(r.metrics.profitFactor) : '--' },
                        { l: '最大回撤', v: `-${(r.metrics.maxDrawdown * 100).toFixed(2)}%`, c: 'text-emerald-400' },
                        { l: '夏普', v: r.metrics.sharpe.toFixed(2) },
                        { l: '笔数', v: String(r.metrics.trades) },
                        { l: '期末权益', v: money(r.metrics.finalEquity) },
                      ].map(m => (
                        <div key={m.l} className="bg-slate-900/80 px-3 py-2">
                          <div className="text-[10px] text-slate-500">{m.l}</div>
                          <div className={`text-xs font-semibold ${m.c ?? 'text-slate-200'}`}>{m.v}</div>
                        </div>
                      ))}
                    </div>
                    {openCurve === r.id && r.curve.length > 1 && (
                      <div className="border-t border-slate-700/60 p-3">
                        <div className="h-44">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={r.curve}>
                              <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                              <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8' }} minTickGap={40} />
                              <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} domain={['auto', 'auto']} width={70}
                                tickFormatter={(v: number) => `${(v / 10000).toFixed(1)}万`} />
                              <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }}
                                formatter={(val: number) => [money(val), '权益']} />
                              <Line type="monotone" dataKey="equity" stroke="#3b82f6" dot={false} strokeWidth={2} />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    )}
                    {openTrades === r.id && (
                      <div className="max-h-60 overflow-auto border-t border-slate-700/60">
                        {!r.trades.length ? (
                          <p className="px-3 py-4 text-center text-xs text-slate-500">区间内无触发成交（代理条件下该策略全程空仓）</p>
                        ) : (
                          <table className="w-full min-w-[680px] text-xs">
                            <thead className="sticky top-0 bg-slate-800">
                              <tr className="text-left text-slate-400">
                                <th className="px-3 py-1.5 font-normal">股票</th>
                                <th className="px-2 py-1.5 font-normal">买入</th>
                                <th className="px-2 py-1.5 font-normal">卖出</th>
                                <th className="px-2 py-1.5 font-normal">股数</th>
                                <th className="px-2 py-1.5 font-normal">原因</th>
                                <th className="px-3 py-1.5 font-normal">盈亏</th>
                              </tr>
                            </thead>
                            <tbody>
                              {r.trades.map((t, i) => (
                                <tr key={i} className={`border-t border-slate-700/50 ${i % 2 ? 'bg-slate-800/40' : ''}`}>
                                  <td className="px-3 py-1.5 text-slate-200">{t.name}<span className="ml-1 font-mono text-[10px] text-slate-500">{t.code}</span></td>
                                  <td className="whitespace-nowrap px-2 py-1.5 font-mono text-slate-400">{t.buyDate.slice(5)} @{t.buyPrice.toFixed(2)}</td>
                                  <td className="whitespace-nowrap px-2 py-1.5 font-mono text-slate-400">{t.sellDate.slice(5)} @{t.sellPrice.toFixed(2)}</td>
                                  <td className="px-2 py-1.5 text-slate-400">{t.shares}</td>
                                  <td className="px-2 py-1.5 text-slate-400">{t.reason}</td>
                                  <td className={`px-3 py-1.5 font-medium ${clsOf(t.pnl)}`}>{t.pnl >= 0 ? '+' : ''}{t.pnl.toFixed(0)}（{pctF(t.pnlPct)}）</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'opt' && (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
                <span className="flex items-center gap-1 text-slate-400"><SlidersHorizontal size={13} /> 策略</span>
                {STRATEGIES.map(s => (
                  <button key={s.id} onClick={() => { setOptId(s.id); setOptRows(null) }} disabled={optBusy}
                    className={`rounded-lg px-3 py-1.5 font-semibold ${optId === s.id ? 'bg-blue-500 text-white' : 'border border-slate-600 text-slate-300 hover:bg-slate-700/60'} disabled:opacity-50`}>
                    {s.name}
                  </button>
                ))}
              </div>
              <div className="mb-4 flex flex-wrap items-center gap-3 text-xs text-slate-300">
                <span className="text-slate-400">寻优参数</span>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={useTp} onChange={e => setUseTp(e.target.checked)} disabled={optBusy} className="accent-blue-500" />
                  止盈（2/3/4/5%）
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={useSl} onChange={e => setUseSl(e.target.checked)} disabled={optBusy} className="accent-blue-500" />
                  止损（-1.5/-2/-2.5/-3%）
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" checked={useVr} onChange={e => setUseVr(e.target.checked)} disabled={optBusy} className="accent-blue-500" />
                  放量阈值（0/1.2/1.5，回测代理参数）
                </label>
                <span className="text-slate-500">共 {combos} 组{combos > 36 ? '（上限36组，将截断）' : ''}</span>
                <div className="ml-auto flex items-center gap-2">
                  {optBusy && bar(optProgress)}
                  {optBusy ? (
                    <button onClick={() => { optCancelRef.current = true }}
                      className="flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-600">
                      <Square size={13} /> 取消
                    </button>
                  ) : (
                    <button onClick={runOpt}
                      className="flex items-center gap-1.5 rounded-lg bg-blue-500 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-600">
                      <Play size={13} /> 开始寻优
                    </button>
                  )}
                </div>
              </div>
              {optPhase === 'fetch' && <p className="mb-3 text-[11px] text-slate-400">正在拉取历史日线（与回测共用缓存）…</p>}

              {!optRows && !optBusy && (
                <p className="py-8 text-center text-xs text-slate-500">选择一个策略与参数网格后点击「开始寻优」；K线数据只拉一次，各组参数复用同一批数据。结果按夏普比率排序。</p>
              )}
              {optRows && (
                <div className="overflow-auto rounded-lg border border-slate-700">
                  <table className="w-full min-w-[760px] text-xs">
                    <thead className="sticky top-0 bg-slate-800">
                      <tr className="text-left text-slate-400">
                        <th className="px-3 py-2 font-normal">#</th>
                        <th className="px-2 py-2 font-normal">止盈%</th>
                        <th className="px-2 py-2 font-normal">止损%</th>
                        <th className="px-2 py-2 font-normal">放量阈值</th>
                        <th className="px-2 py-2 font-normal">收益率</th>
                        <th className="px-2 py-2 font-normal">年化</th>
                        <th className="px-2 py-2 font-normal">胜率</th>
                        <th className="px-2 py-2 font-normal">最大回撤</th>
                        <th className="px-2 py-2 font-normal">夏普</th>
                        <th className="px-2 py-2 font-normal">笔数</th>
                        <th className="px-3 py-2 font-normal"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {optRows.map((row, i) => {
                        const tag = `tp${row.params.takeProfit}_sl${row.params.stopLoss}`
                        const isBest = i === 0
                        const isApplied = applied === tag
                        return (
                          <tr key={i} className={`border-t border-slate-700/60 ${isBest ? 'bg-blue-500/10' : i % 2 ? 'bg-slate-800/40' : ''}`}>
                            <td className="px-3 py-2">
                              {isBest ? <span className="rounded bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300">最优</span> : <span className="text-slate-500">{i + 1}</span>}
                            </td>
                            <td className="px-2 py-2 text-slate-200">{row.params.takeProfit}</td>
                            <td className="px-2 py-2 text-slate-200">{row.params.stopLoss}</td>
                            <td className="px-2 py-2 text-slate-400">{row.params.volRatioMin || '不限'}</td>
                            <td className={`px-2 py-2 font-medium ${clsOf(row.metrics.totalReturn)}`}>{pctF(row.metrics.totalReturn)}</td>
                            <td className={`px-2 py-2 ${clsOf(row.metrics.annReturn)}`}>{pctF(row.metrics.annReturn)}</td>
                            <td className="px-2 py-2 text-slate-300">{row.metrics.trades ? `${(row.metrics.winRate * 100).toFixed(0)}%` : '--'}</td>
                            <td className="px-2 py-2 text-emerald-400">-{(row.metrics.maxDrawdown * 100).toFixed(1)}%</td>
                            <td className="px-2 py-2 text-slate-300">{row.metrics.sharpe.toFixed(2)}</td>
                            <td className="px-2 py-2 text-slate-400">{row.metrics.trades}</td>
                            <td className="px-3 py-2">
                              <button onClick={() => applyRow(row)} disabled={isApplied}
                                className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold ${isApplied ? 'border border-emerald-500/50 text-emerald-300' : 'bg-blue-500 text-white hover:bg-blue-600'}`}>
                                {isApplied ? <><CheckCircle2 size={11} /> 已应用</> : '一键应用'}
                              </button>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {optRows && (
                <p className="mt-2 text-[11px] text-slate-500">「一键应用」仅回写止盈/止损到策略参数（放量阈值为回测代理参数，不实盘使用）。排序以夏普为主、收益率次之。</p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
