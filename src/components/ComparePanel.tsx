// 策略表现对比（通栏）：两个 AI 模块净值曲线叠加 + 分策略归因统计 + 回测指标对比
import { useEffect, useState } from 'react'
import { GitCompareArrows } from 'lucide-react'
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend,
} from 'recharts'
import { loadSnaps } from '../lib/snapshot'
import { loadStratAccount } from '../lib/stratEngine'
import type { StratAccount } from '../lib/stratEngine'
import { STRATEGIES } from '../lib/strategies'
import { loadBtResults } from '../lib/backtest'
import type { BtResultsCache } from '../lib/backtest'

const pctF = (v: number) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(2)}%`
const pfF = (v: number) => (v === Infinity ? '∞' : v.toFixed(2))
const clsOf = (v: number) => (v >= 0 ? 'text-red-400' : 'text-emerald-400')

const AGENT_KEY = (u: string) => `agent_equity_snap_v1_${u}`
const STRAT_KEY = (u: string) => `strat_equity_snap_v1_${u}`

// 归一化净值（首日=1）叠加：日期并集 + 前向填充
function mergeNorm(a: { date: string; equity: number }[], b: { date: string; equity: number }[]) {
  const dates = [...new Set([...a.map(p => p.date), ...b.map(p => p.date)])].sort()
  const baseA = a.length ? a[0].equity : 0
  const baseB = b.length ? b[0].equity : 0
  let lastA = 0
  let lastB = 0
  const mapA = new Map(a.map(p => [p.date, p.equity]))
  const mapB = new Map(b.map(p => [p.date, p.equity]))
  return dates.map(d => {
    const va = mapA.get(d); if (va != null) lastA = va
    const vb = mapB.get(d); if (vb != null) lastB = vb
    return {
      date: d.slice(5),
      agent: baseA > 0 && lastA > 0 ? +(lastA / baseA).toFixed(4) : null,
      strat: baseB > 0 && lastB > 0 ? +(lastB / baseB).toFixed(4) : null,
    }
  })
}

interface StratStat {
  id: string
  name: string
  sells: number
  wins: number
  winRate: number | null
  pnl: number
  holding: number
}

function stratStats(acc: StratAccount | null): StratStat[] {
  const byId = new Map<string, StratStat>()
  for (const def of STRATEGIES) {
    byId.set(def.id, { id: def.id, name: def.name, sells: 0, wins: 0, winRate: null, pnl: 0, holding: 0 })
  }
  if (acc) {
    for (const t of acc.trades) {
      if (t.action !== '卖出') continue
      const s = byId.get(t.strategyId)
      if (!s) continue
      s.sells++
      if ((t.pnl ?? 0) > 0) s.wins++
      s.pnl += t.pnl ?? 0
    }
    for (const p of acc.positions) {
      const s = byId.get(p.strategyId)
      if (s) s.holding++
    }
    for (const s of byId.values()) s.winRate = s.sells ? s.wins / s.sells : null
  }
  return [...byId.values()]
}

export default function ComparePanel({ user }: { user: string }) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), 30000)
    return () => clearInterval(t)
  }, [])
  void tick // 30 秒轮询 localStorage（快照/成交可能由其他面板更新）

  const agentSnaps = loadSnaps(AGENT_KEY(user))
  const stratSnaps = loadSnaps(STRAT_KEY(user))
  const curve = mergeNorm(agentSnaps, stratSnaps)
  const hasCurve = curve.length > 1 && (agentSnaps.length > 0 || stratSnaps.length > 0)
  const stats = stratStats(loadStratAccount(user))
  const bt: BtResultsCache | null = loadBtResults(user)
  const btDate = bt ? new Date(bt.savedAt) : null
  const btDateStr = btDate
    ? `${btDate.getFullYear()}-${String(btDate.getMonth() + 1).padStart(2, '0')}-${String(btDate.getDate()).padStart(2, '0')}`
    : ''

  return (
    <div>
      <h2 className="mb-1 flex items-center gap-2 font-semibold text-blue-300">
        <GitCompareArrows size={18} /> 策略表现对比
        <span className="rounded bg-blue-500/20 px-2 py-0.5 text-xs">每30秒自动刷新</span>
      </h2>
      <p className="mb-4 text-[11px] text-slate-500">净值快照自启用起按交易日累计（每日保留最新值，最多400天）。</p>

      <div className="grid gap-4 xl:grid-cols-2">
        {/* ① 两个 AI 模块净值曲线叠加 */}
        <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
          <div className="mb-2 text-xs font-medium text-slate-300">AI 模块净值对比（归一化，首日=1）</div>
          {hasCurve ? (
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={curve}>
                  <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8' }} minTickGap={30} />
                  <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} domain={['auto', 'auto']} width={50} />
                  <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #475569', fontSize: 12 }}
                    formatter={(val: number, name: string) => [val == null ? '--' : val.toFixed(4), name === 'agent' ? 'AI·量化超短线' : 'AI·策略短线']} />
                  <Legend wrapperStyle={{ fontSize: 11 }} formatter={(v: string) => (v === 'agent' ? 'AI·量化超短线' : 'AI·策略短线')} />
                  <Line type="monotone" dataKey="agent" stroke="#38bdf8" dot={false} strokeWidth={2} connectNulls />
                  <Line type="monotone" dataKey="strat" stroke="#f59e0b" dot={false} strokeWidth={2} connectNulls />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="py-10 text-center text-xs text-slate-500">
              暂无净值快照。启动「AI·量化超短线」或「AI·策略短线」后，系统将在每次估值时按交易日记录总权益，此处自动叠加对比曲线。
            </p>
          )}
        </div>

        {/* ② 策略短线：分策略归因统计 */}
        <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-3">
          <div className="mb-2 text-xs font-medium text-slate-300">策略短线 · 分策略统计（按成交记录归因）</div>
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400">
                <th className="py-1.5 pr-2 font-normal">策略</th>
                <th className="py-1.5 pr-2 font-normal">平仓笔数</th>
                <th className="py-1.5 pr-2 font-normal">胜率</th>
                <th className="py-1.5 pr-2 font-normal">已实现盈亏</th>
                <th className="py-1.5 font-normal">当前持仓</th>
              </tr>
            </thead>
            <tbody>
              {stats.map(s => (
                <tr key={s.id} className="border-t border-slate-700/50">
                  <td className="py-1.5 pr-2 text-slate-200">{s.name}</td>
                  <td className="py-1.5 pr-2 text-slate-300">{s.sells || '--'}</td>
                  <td className="py-1.5 pr-2 text-slate-300">{s.winRate != null ? `${(s.winRate * 100).toFixed(0)}%` : '--'}</td>
                  <td className={`py-1.5 pr-2 font-medium ${s.sells ? clsOf(s.pnl) : 'text-slate-500'}`}>
                    {s.sells ? `${s.pnl >= 0 ? '+' : ''}${s.pnl.toFixed(0)}` : '--'}
                  </td>
                  <td className="py-1.5 text-slate-300">{s.holding || '--'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ③ 回测指标对比 */}
      <div className="mt-4 rounded-lg border border-slate-700 bg-slate-900/60 p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-medium text-slate-300">
          历史回测指标对比
          {bt && (
            <span className="text-[11px] font-normal text-slate-500">
              {btDateStr} · {bt.poolId} · 本金 ¥{bt.initial.toLocaleString()}（价格/量能代理口径，见回测中心免责声明）
            </span>
          )}
        </div>
        {bt && bt.results.length ? (
          <div className="overflow-auto">
            <table className="w-full min-w-[720px] text-xs">
              <thead>
                <tr className="text-left text-slate-400">
                  <th className="py-1.5 pr-2 font-normal">策略</th>
                  <th className="py-1.5 pr-2 font-normal">收益率</th>
                  <th className="py-1.5 pr-2 font-normal">年化</th>
                  <th className="py-1.5 pr-2 font-normal">胜率</th>
                  <th className="py-1.5 pr-2 font-normal">盈亏比</th>
                  <th className="py-1.5 pr-2 font-normal">最大回撤</th>
                  <th className="py-1.5 pr-2 font-normal">夏普</th>
                  <th className="py-1.5 font-normal">笔数</th>
                </tr>
              </thead>
              <tbody>
                {[...bt.results]
                  .sort((a, b) => b.metrics.totalReturn - a.metrics.totalReturn)
                  .map(r => (
                    <tr key={r.id} className="border-t border-slate-700/50">
                      <td className="py-1.5 pr-2 text-slate-200">{r.name}</td>
                      <td className={`py-1.5 pr-2 font-medium ${clsOf(r.metrics.totalReturn)}`}>{pctF(r.metrics.totalReturn)}</td>
                      <td className={`py-1.5 pr-2 ${clsOf(r.metrics.annReturn)}`}>{pctF(r.metrics.annReturn)}</td>
                      <td className="py-1.5 pr-2 text-slate-300">{r.metrics.trades ? `${(r.metrics.winRate * 100).toFixed(0)}%` : '--'}</td>
                      <td className="py-1.5 pr-2 text-slate-300">{r.metrics.trades ? pfF(r.metrics.profitFactor) : '--'}</td>
                      <td className="py-1.5 pr-2 text-emerald-400">-{(r.metrics.maxDrawdown * 100).toFixed(1)}%</td>
                      <td className="py-1.5 pr-2 text-slate-300">{r.metrics.sharpe.toFixed(2)}</td>
                      <td className="py-1.5 text-slate-400">{r.metrics.trades}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="py-6 text-center text-xs text-slate-500">尚未跑过回测。打开「AI·策略短线」面板的「回测中心」，跑一次历史回测后此处自动展示指标对比。</p>
        )}
      </div>
    </div>
  )
}
