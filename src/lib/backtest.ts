// 历史回测引擎：用日线数据对 5 个内置策略做近似回测
// 重要口径：历史「信号分」不可得（依赖实时行情/资金/板块数据），
// 回测仅使用价格/量能代理条件近似入场，结果仅供参数敏感性参考。

import type { StrategyDef, StrategyParams } from './strategies';
import { FEE_BUY, FEE_SELL } from './paper';
import { buyFill, sellFill, DEFAULT_CFG } from './agent';
import type { KRow } from './kline';
import { limitPctOf } from './firstboard';

// 与实盘模拟一致的成交成本模型（10bp 滑点 + 5bp/百万 冲击）
const COST_CFG = { ...DEFAULT_CFG };

/** 回测参数 = 策略参数 + 回测专用代理参数（放量阈值） */
export interface BtParams extends StrategyParams {
  volRatioMin: number;
}

export const DEFAULT_VOL_RATIO: Record<string, number> = {
  overnight: 1.2,
  breakout: 1.5,
  pullback: 0,
  reversal: 0, // reversal 用缩量条件
  leader: 1.5,
  firstboard: 3,
  pullbackgun: 0,
  singleyang: 1.5,
  trendpack: 1.5,
  weaktostrong: 0,
};

export function defaultBtParams(def: StrategyDef): BtParams {
  return {
    ...def.params,
    volRatioMin: DEFAULT_VOL_RATIO[def.id] ?? 0,
  };
}

export interface BtTrade {
  code: string;
  name: string;
  buyDate: string;
  buyPrice: number;
  sellDate: string;
  sellPrice: number;
  shares: number;
  pnl: number;
  pnlPct: number;
  reason: string;
}

export interface BtMetrics {
  totalReturn: number; // 小数
  annReturn: number;
  winRate: number; // 小数
  profitFactor: number; // 总盈/总亏，无亏损时为 Infinity
  maxDrawdown: number; // 小数（正数）
  sharpe: number;
  trades: number;
  finalEquity: number;
  days: number;
}

export interface BtResult {
  id: string;
  name: string;
  initial: number;
  curve: { date: string; equity: number }[];
  trades: BtTrade[];
  metrics: BtMetrics;
}

interface OpenPos {
  code: string;
  name: string;
  buyIdx: number;
  buyDate: string;
  buyPrice: number; // 含费成本单价
  shares: number;
}

function ma(closes: number[], idx: number, n: number): number | null {
  if (idx - n + 1 < 0) return null;
  let s = 0;
  for (let i = idx - n + 1; i <= idx; i++) s += closes[i];
  return s / n;
}

/** 入场代理条件（T 日收盘确认，按收盘价成交）；closes 为预计算收盘价数组 */
function entryOk(
  defId: string,
  rows: KRow[],
  closes: number[],
  i: number,
  p: BtParams,
  code?: string,
): boolean {
  const r = rows[i];
  const prev = rows[i - 1];
  if (!prev || prev.close <= 0) return false;
  const chg = ((r.close - prev.close) / prev.close) * 100;
  if (chg < p.pctMin || chg > p.pctMax) return false;
  const volRatio =
    i >= 5
      ? r.vol /
        (rows.slice(i - 5, i).reduce((s, x) => s + x.vol, 0) / 5 || 1)
      : 1;
  switch (defId) {
    case 'overnight':
      return volRatio >= p.volRatioMin;
    case 'breakout': {
      if (i < 20) return false;
      let hh = -Infinity;
      for (let k = i - 20; k < i; k++) hh = Math.max(hh, rows[k].close);
      return r.close > hh && volRatio >= p.volRatioMin;
    }
    case 'pullback': {
      const m20 = ma(closes, i, 20);
      if (m20 == null || r.close <= m20) return false;
      const m5 = ma(closes, i, 5);
      const m10 = ma(closes, i, 10);
      const near = (m: number | null) =>
        m != null && Math.abs(r.close - m) / m <= 0.02;
      return near(m5) || near(m10);
    }
    case 'reversal': {
      if (i < 5) return false;
      const down3 =
        rows[i - 1].close < rows[i - 2].close &&
        rows[i - 2].close < rows[i - 3].close;
      const avgV = rows.slice(i - 5, i).reduce((s, x) => s + x.vol, 0) / 5 || 1;
      return down3 && chg >= p.pctMin && r.vol < avgV;
    }
    case 'leader':
      // 全池口径在 runBacktest 中单独处理，这里只判断个股条件
      return volRatio >= p.volRatioMin;
    case 'firstboard': {
      // 低位潜伏首板（历史代理）：低位 + 近20日无涨停 + 放量；
      // 暗盘资金（主力连续净流入）历史数据不可得，回测不强制该条件
      const n = Math.max(20, Math.floor(p.lowPosDays ?? 120));
      if (i < 21) return false;
      const from = Math.max(0, i - n);
      let hi = -Infinity;
      let lo = Infinity;
      for (let k = from; k < i; k++) {
        hi = Math.max(hi, rows[k].close);
        lo = Math.min(lo, rows[k].close);
      }
      if (!(hi > lo)) return false;
      const posInRange = (r.close - lo) / (hi - lo);
      if (posInRange > 0.5) return false;
      const riseFromLow = lo > 0 ? ((r.close - lo) / lo) * 100 : Infinity;
      if (riseFromLow > (p.lowPosMaxRise ?? 30)) return false;
      // 近 20 日（不含当日）无涨停
      const lim = limitPctOf(code ?? '');
      for (let k = Math.max(1, i - 20); k < i; k++) {
        const pv = rows[k - 1].close;
        if (pv > 0 && ((rows[k].close - pv) / pv) * 100 >= lim) return false;
      }
      if (volRatio < (p.volRatioMin ?? 3) || volRatio > (p.volRatioMax ?? 10))
        return false;
      return true;
    }
    case 'pullbackgun': {
      // 涨停回马枪（历史完整回测）：放量涨停 → 缩量回调不破涨停日最低价 → 当日企稳翻红
      const lim = limitPctOf(code ?? '');
      const pbMin = p.hmgPbMin ?? 2;
      const pbMax = p.hmgPbMax ?? 8;
      const limVol = p.hmgVolRatio ?? 1.8;
      if (i < pbMin + 7) return false;
      for (let j = i - pbMin; j >= Math.max(6, i - pbMax); j--) {
        const lj = rows[j];
        const chgJ = (lj.close / rows[j - 1].close - 1) * 100;
        if (chgJ < lim) continue; // 非涨停
        const avg5 = rows.slice(j - 5, j).reduce((s, x) => s + x.vol, 0) / 5 || 1;
        if (lj.vol < avg5 * limVol) continue; // 非放量涨停
        const after = rows.slice(j + 1, i); // 回调期（不含当日）
        if (after.length < pbMin || after.length > pbMax) continue;
        if (!after.every((x) => x.close >= lj.low)) continue; // 跌破涨停日最低价
        if (after[after.length - 1].vol >= lj.vol / 2) continue; // 未缩量
        // 现价在 10 日线上方或 ±2% 内
        const m10 = ma(closes, i - 1, 10);
        if (m10 != null && r.close < m10 * 0.98) continue;
        // 当日企稳：长下影 / 小阳 / 阳包阴，且翻红（chg>0 已由 pctMin≥0 把关时仍需显式确认）
        if (chg <= 0) continue;
        const body = Math.abs(r.close - r.open);
        const lowerShadow = Math.min(r.close, r.open) - r.low;
        const longShadow = lowerShadow > 0 && lowerShadow >= body * 2;
        const smallYang = chg <= 2;
        const engulf = r.open < rows[i - 1].close && r.close > rows[i - 1].open;
        if (longShadow || smallYang || engulf) return true;
      }
      return false;
    }
    case 'singleyang': {
      // 单阳不破（历史完整回测）：放量大阳线 → 缩量横盘不破实底 → 当日放量突破横盘最高价
      const gainMin = p.syGainMin ?? 5;
      const yangVol = p.syVolRatio ?? 1.5;
      const maxAmp = p.syMaxAmp ?? 8;
      const dMin = p.syDaysMin ?? 4;
      const dMax = p.syDaysMax ?? 10;
      if (i < dMin + 8) return false;
      for (let j = i - dMin - 1; j >= Math.max(6, i - dMax - 2); j--) {
        const y = rows[j];
        const gain = (y.close / rows[j - 1].close - 1) * 100;
        if (gain < gainMin || y.close <= y.open) continue;
        const avg5 = rows.slice(j - 5, j).reduce((s, x) => s + x.vol, 0) / 5 || 1;
        if (y.vol < avg5 * yangVol) continue;
        const cons = rows.slice(j + 1, i); // 横盘期（不含当日）
        if (cons.length < dMin || cons.length > dMax) continue;
        let hi = -Infinity, lo = Infinity;
        for (const x of cons) { hi = Math.max(hi, x.high); lo = Math.min(lo, x.low); }
        if (!(lo > 0) || ((hi - lo) / lo) * 100 >= maxAmp) continue;
        const floor = Math.min(Math.min(y.open, y.close), y.low);
        if (!cons.every((x) => x.close >= floor)) continue;
        if (r.close > hi && volRatio >= p.volRatioMin) return true; // 放量突破横盘最高价
      }
      return false;
    }
    case 'trendpack': {
      // 趋势合力（历史回测，主力资金历史不可得——仅量价+趋势条件，结果偏乐观）
      if (i < 61) return false;
      const m5 = ma(closes, i - 1, 5), m10 = ma(closes, i - 1, 10);
      const m20 = ma(closes, i - 1, 20), m60 = ma(closes, i - 1, 60);
      if (m5 == null || m10 == null || m20 == null || m60 == null) return false;
      if (!(m5 > m10 && m10 > m20 && m20 > m60)) return false;
      let hh = -Infinity;
      for (let k = i - 20; k < i; k++) hh = Math.max(hh, rows[k].close);
      return r.close > hh && volRatio >= p.volRatioMin;
    }
    case 'weaktostrong': {
      // 弱转强（历史近似回测）：昨日涨停/炸板（盘中触板未封）+ 今日高开 2~7% 且收盘站稳开盘价上方。
      // 竞价量能与盘中涨速历史数据不可得，仅以日线开收盘近似，结果仅供参数参考。
      if (i < 2) return false;
      const lim = limitPctOf(code ?? '');
      const y = rows[i - 1];
      const yChg = (y.close / rows[i - 2].close - 1) * 100;
      const yHighChg = (y.high / rows[i - 2].close - 1) * 100;
      const wasLimit = yChg >= lim; // 昨日涨停
      const wasBroken = yHighChg >= lim && yChg < lim; // 昨日炸板（触板未封）
      if (!wasLimit && !wasBroken) return false;
      const openPct = (r.open / y.close - 1) * 100;
      if (openPct < (p.w2sGapMin ?? 2) || openPct > (p.w2sGapMax ?? 7)) return false;
      return r.close >= r.open; // 站稳开盘价上方
    }
    default:
      return false;
  }
}

export function calcMetrics(
  curve: { date: string; equity: number }[],
  trades: BtTrade[],
  initial: number,
): BtMetrics {
  const finalEquity = curve.length ? curve[curve.length - 1].equity : initial;
  const totalReturn = initial > 0 ? finalEquity / initial - 1 : 0;
  const days = curve.length;
  const annReturn =
    days > 1 && finalEquity > 0
      ? Math.pow(finalEquity / initial, 250 / days) - 1
      : 0;
  const wins = trades.filter((t) => t.pnl > 0);
  const winRate = trades.length ? wins.length / trades.length : 0;
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = trades
    .filter((t) => t.pnl < 0)
    .reduce((s, t) => s + Math.abs(t.pnl), 0);
  const profitFactor =
    grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0;
  let peak = initial;
  let maxDrawdown = 0;
  const rets: number[] = [];
  for (let i = 0; i < curve.length; i++) {
    const eq = curve[i].equity;
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? (peak - eq) / peak : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (i > 0 && curve[i - 1].equity > 0)
      rets.push(eq / curve[i - 1].equity - 1);
  }
  let sharpe = 0;
  if (rets.length > 1) {
    const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
    const varr =
      rets.reduce((s, x) => s + (x - mean) * (x - mean), 0) /
      (rets.length - 1);
    const sd = Math.sqrt(varr);
    sharpe = sd > 0 ? (mean / sd) * Math.sqrt(250) : 0;
  }
  return {
    totalReturn,
    annReturn,
    winRate,
    profitFactor,
    maxDrawdown,
    sharpe,
    trades: trades.length,
    finalEquity,
    days,
  };
}

export function runBacktest(
  def: StrategyDef,
  params: BtParams,
  universe: { code: string; name: string }[],
  klines: Map<string, KRow[]>,
  dates: string[],
  initial: number,
): BtResult {
  // 每股一行对齐到 dates 索引
  const aligned = new Map<
    string,
    {
      name: string;
      byDate: Map<string, { row: KRow; idx: number }>;
      rows: KRow[];
      closes: number[];
    }
  >();
  for (const s of universe) {
    const rows = klines.get(s.code);
    if (!rows || rows.length < 30) continue;
    const byDate = new Map<string, { row: KRow; idx: number }>();
    rows.forEach((row, idx) => byDate.set(row.date, { row, idx }));
    aligned.set(s.code, {
      name: s.name,
      byDate,
      rows,
      closes: rows.map((x) => x.close),
    });
  }

  let cash = initial;
  const positions: OpenPos[] = [];
  const trades: BtTrade[] = [];
  const curve: { date: string; equity: number }[] = [];

  const markEquity = (di: number): number => {
    let eq = cash;
    for (const p of positions) {
      const a = aligned.get(p.code);
      const date = dates[di];
      const rec = a?.byDate.get(date);
      eq += p.shares * (rec ? rec.row.close : p.buyPrice);
    }
    return eq;
  };

  for (let di = 0; di < dates.length; di++) {
    const date = dates[di];

    // ---- 卖出（先卖后买，释放资金）----
    const stillOpen: OpenPos[] = [];
    for (const p of positions) {
      const a = aligned.get(p.code);
      const rec = a?.byDate.get(date);
      const holdDays = di - p.buyIdx; // 交易日索引差，T+1 要求 ≥1
      if (!a || !rec) {
        stillOpen.push(p); // 当日无数据（停牌等），继续持有
        continue;
      }
      const row = rec.row;
      const chgSinceBuy = (row.close - p.buyPrice) / p.buyPrice;
      let sellPrice: number | null = null;
      let reason = '';
      if (holdDays >= def.exitDays) {
        sellPrice = row.open > 0 ? row.open : row.close;
        reason = '到期离场';
      } else if (chgSinceBuy * 100 >= params.takeProfit) {
        sellPrice = row.close;
        reason = '止盈';
      } else if (chgSinceBuy * 100 <= params.stopLoss) {
        sellPrice = row.close;
        reason = '止损';
      } else if (holdDays >= params.maxHoldDays) {
        sellPrice = row.close;
        reason = '强平';
      }
      if (sellPrice != null && sellPrice > 0 && holdDays >= 1) {
        const execPrice = sellFill(sellPrice, sellPrice * p.shares, COST_CFG);
        const proceeds = execPrice * p.shares * (1 - FEE_SELL);
        cash += proceeds;
        const cost = p.buyPrice * p.shares;
        const pnl = proceeds - cost;
        trades.push({
          code: p.code,
          name: p.name,
          buyDate: p.buyDate,
          buyPrice: p.buyPrice,
          sellDate: date,
          sellPrice,
          shares: p.shares,
          pnl,
          pnlPct: cost > 0 ? pnl / cost : 0,
          reason,
        });
      } else {
        stillOpen.push(p);
      }
    }
    positions.length = 0;
    positions.push(...stillOpen);

    // ---- 买入 ----
    if (di < dates.length - 1) {
      const equity = markEquity(di);
      const budget = equity * params.positionPct;
      let buysToday = 0;
      // leader 策略：全池候选取涨幅 Top1
      const candidates: { code: string; chg: number }[] = [];
      for (const [code, a] of aligned) {
        if (positions.some((p) => p.code === code)) continue;
        const rec = a.byDate.get(date);
        if (!rec || rec.idx < 1) continue;
        if (!entryOk(def.id, a.rows, a.closes, rec.idx, params, code)) continue;
        const prev = a.rows[rec.idx - 1];
        const chg =
          prev.close > 0 ? (rec.row.close - prev.close) / prev.close : 0;
        candidates.push({ code, chg });
      }
      candidates.sort((x, y) => y.chg - x.chg);
      const maxBuys =
        def.id === 'leader'
          ? Math.min(1, params.maxDailyBuys)
          : params.maxDailyBuys;
      for (const c of candidates) {
        if (positions.length >= params.maxPositions) break;
        if (buysToday >= maxBuys) break;
        const a = aligned.get(c.code);
        const rec = a?.byDate.get(date);
        if (!a || !rec) continue;
        const px = rec.row.close;
        if (!(px > 0)) continue;
        const budgetNow = Math.min(budget, cash);
        let shares = Math.floor(budgetNow / px / 100) * 100;
        if (shares < 100) continue;
        if (buyFill(px, shares * px, COST_CFG) * shares * (1 + FEE_BUY) > cash) {
          shares = Math.floor(cash / (px * (1 + FEE_BUY)) / 100) * 100;
          if (shares < 100) continue;
        }
        const execPrice = buyFill(px, shares * px, COST_CFG);
        cash -= execPrice * shares * (1 + FEE_BUY);
        positions.push({
          code: c.code,
          name: a.name,
          buyIdx: di,
          buyDate: date,
          buyPrice: execPrice * (1 + FEE_BUY),
          shares,
        });
        buysToday++;
      }
    }

    curve.push({ date, equity: markEquity(di) });
  }

  return {
    id: def.id,
    name: def.name,
    initial,
    curve,
    trades,
    metrics: calcMetrics(curve, trades, initial),
  };
}

/** 从 klines 提取区间内的并集交易日（升序） */
export function collectDates(
  klines: Map<string, KRow[]>,
  rangeDays: number,
): string[] {
  const set = new Set<string>();
  for (const rows of klines.values()) {
    for (const r of rows) set.add(r.date);
  }
  const all = [...set].sort();
  return rangeDays > 0 ? all.slice(-rangeDays) : all;
}

// ---------- 参数寻优 ----------

export interface OptimizeGrid {
  takeProfit?: number[];
  stopLoss?: number[];
  volRatioMin?: number[];
}

export interface OptimizeRow {
  params: BtParams;
  metrics: BtMetrics;
}

export const DEFAULT_GRID: OptimizeGrid = {
  takeProfit: [2, 3, 4, 5],
  stopLoss: [-1.5, -2, -2.5, -3],
};

export async function runOptimize(
  def: StrategyDef,
  base: BtParams,
  universe: { code: string; name: string }[],
  klines: Map<string, KRow[]>,
  dates: string[],
  initial: number,
  grid: OptimizeGrid,
  onProgress?: (done: number, total: number) => void,
  isCancelled?: () => boolean,
): Promise<OptimizeRow[]> {
  const tps = grid.takeProfit?.length ? grid.takeProfit : [base.takeProfit];
  const sls = grid.stopLoss?.length ? grid.stopLoss : [base.stopLoss];
  const vrs = grid.volRatioMin?.length
    ? grid.volRatioMin
    : [base.volRatioMin];
  const combos: BtParams[] = [];
  for (const tp of tps)
    for (const sl of sls)
      for (const vr of vrs)
        combos.push({ ...base, takeProfit: tp, stopLoss: sl, volRatioMin: vr });
  const total = Math.min(combos.length, 36);
  const out: OptimizeRow[] = [];
  for (let i = 0; i < total; i++) {
    if (isCancelled?.()) break;
    const p = combos[i];
    const r = runBacktest(def, p, universe, klines, dates, initial);
    out.push({ params: p, metrics: r.metrics });
    onProgress?.(i + 1, total);
    // 让出主线程，保持进度条/取消按钮可响应
    await new Promise((r2) => setTimeout(r2, 0));
  }
  // 按夏普排序，夏普并列时按收益率
  out.sort((a, b) =>
    b.metrics.sharpe !== a.metrics.sharpe
      ? b.metrics.sharpe - a.metrics.sharpe
      : b.metrics.totalReturn - a.metrics.totalReturn,
  );
  return out;
}

// ---------- 结果缓存 ----------

export interface BtResultsCache {
  savedAt: number;
  poolId: string;
  rangeKey: string;
  initial: number;
  results: BtResult[];
}

const keyOf = (user: string) => `bt_results_v1_${user}`;

export function saveBtResults(user: string, cache: BtResultsCache): void {
  try {
    localStorage.setItem(keyOf(user), JSON.stringify(cache));
  } catch {
    /* ignore */
  }
}

export function loadBtResults(user: string): BtResultsCache | null {
  try {
    const raw = localStorage.getItem(keyOf(user));
    if (!raw) return null;
    const obj = JSON.parse(raw) as BtResultsCache;
    if (!obj || !Array.isArray(obj.results)) return null;
    return obj;
  } catch {
    return null;
  }
}
