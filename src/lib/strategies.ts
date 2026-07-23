// AI · 策略短线 —— 策略注册表
// 每个策略：独立买入/卖出时间窗口 + 可编辑参数（信号分阈值、当日涨幅区间、止盈止损、仓位规则）
// 买入条件只使用 live.ts 实际可用字段：信号分 score（z 分数合计）、live.prices 历史收盘价、
// 实时报价（fetchUlistQuotes 的 price/prevClose 推导当日涨幅）
export type RiskLevel = '低' | '中低' | '中' | '中高' | '高'
export type StrategyKind = 'overnight' | 'breakout' | 'pullback' | 'reversal' | 'leader' | 'firstboard'
  | 'pullbackgun' | 'singleyang' | 'trendpack' | 'weaktostrong'

export interface StrategyParams {
  minScore: number      // 买入信号分阈值（live 信号分为多因子 z 分数合计，Top15 榜，通常 0~4）
  pctMin: number        // 当日涨幅下限 %（较昨收）
  pctMax: number        // 当日涨幅上限 %（避免追涨停买不进）
  takeProfit: number    // 止盈 %
  stopLoss: number      // 止损 %（负数）
  maxHoldDays: number   // 最长持有交易日数（按自然日近似，到点尾盘强制平仓）
  positionPct: number   // 单票资金占总资产比例 0-1
  maxPositions: number  // 该策略最大同时持仓数
  maxDailyBuys: number  // 该策略每日最多新开仓笔数
  // —— 以下为「低位潜伏首板」专属可选参数（其他策略不使用）——
  volRatioMin?: number  // 量比下限
  volRatioMax?: number  // 量比上限
  turnoverMin?: number  // 换手率下限 %
  turnoverMax?: number  // 换手率上限 %
  amountMinYi?: number  // 成交额下限（亿）
  amountMaxYi?: number  // 成交额上限（亿）
  lowPosDays?: number   // 低位判定区间（交易日，如 120）
  lowPosMaxRise?: number // 距区间低点最大涨幅 %（低位约束）
  flowDays?: number     // 主力资金连续净流入天数（暗盘吸筹代理）
  // —— 以下为「涨停回马枪」专属可选参数 ——
  hmgPbMin?: number     // 涨停后回调最少交易日（默认 2）
  hmgPbMax?: number     // 涨停后回调最多交易日（默认 8）
  hmgVolRatio?: number  // 涨停日放量倍数（≥前5日均量，默认 1.8）
  // —— 以下为「单阳不破」专属可选参数 ——
  syGainMin?: number    // 大阳线涨幅下限 %（默认 5）
  syVolRatio?: number   // 大阳线放量倍数（默认 1.5）
  syMaxAmp?: number     // 横盘区间最大振幅 %（默认 8）
  syDaysMin?: number    // 横盘最少天数（默认 4）
  syDaysMax?: number    // 横盘最多天数（默认 10）
  // —— 以下为「弱转强」专属可选参数（volRatioMin 复用为开盘量比门槛）——
  w2sGapMin?: number    // 高开型：开盘涨幅下限 %（默认 2）
  w2sGapMax?: number    // 高开型：开盘涨幅上限 %（默认 7）
  w2sLowOpen?: number   // 低开翻红型：低开下限 %（默认 -4）
  w2sRedMin?: number    // 低开翻红型：翻红涨幅下限 %（默认 1）
}

export interface StrategyDef {
  id: string
  kind: StrategyKind
  name: string
  desc: string                  // 一句话描述（UI 卡片）
  risk: RiskLevel
  buyWindow: [string, string]   // 买入时间窗口 'HH:MM'
  sellWindow: [string, string]  // 卖出时间窗口（止盈/止损盘中随时生效，窗口用于纪律性离场）
  exitDays: number              // 持有满 N 日后，在卖出时间窗口内纪律离场
  lookback: number              // 历史回溯参数：突破=N 日新高；回踩/反转=均线/连阴天数参考
  params: StrategyParams
}

export const STRATEGIES: StrategyDef[] = [
  {
    id: 'overnight', kind: 'overnight',
    name: '尾盘进·早盘出',
    desc: '尾盘 14:30 后买入信号分达标、当日涨幅温和的标的，次日早盘卖出，赚隔夜情绪差。',
    risk: '中',
    buyWindow: ['14:30', '14:55'],
    sellWindow: ['09:35', '10:30'],
    exitDays: 1,
    lookback: 0,
    params: {
      minScore: 1.2, pctMin: 0, pctMax: 5,
      takeProfit: 2.0, stopLoss: -2.5, maxHoldDays: 2,
      positionPct: 0.3, maxPositions: 2, maxDailyBuys: 2,
    },
  },
  {
    id: 'breakout', kind: 'breakout',
    name: '平台突破',
    desc: '盘中价格创 20 日新高且信号分达标时追入，趋势确认后快进快出。',
    risk: '中高',
    buyWindow: ['09:45', '14:30'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 3,
    lookback: 20,
    params: {
      minScore: 1.5, pctMin: 1, pctMax: 7,
      takeProfit: 4.0, stopLoss: -2.0, maxHoldDays: 3,
      positionPct: 0.25, maxPositions: 2, maxDailyBuys: 1,
    },
  },
  {
    id: 'pullback', kind: 'pullback',
    name: '回踩低吸',
    desc: '多头趋势股（站上 20 日线）回踩 5/10 日均线附近企稳时低吸，跌破止损离场。',
    risk: '中',
    buyWindow: ['09:45', '14:30'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 3,
    lookback: 10,
    params: {
      minScore: 1.0, pctMin: -3, pctMax: 3,
      takeProfit: 3.5, stopLoss: -2.0, maxHoldDays: 3,
      positionPct: 0.25, maxPositions: 2, maxDailyBuys: 1,
    },
  },
  {
    id: 'reversal', kind: 'reversal',
    name: '缩量反转',
    desc: '连续回调 3 日后首次转强（当日翻红）且信号分更高要求，轻仓试错博反转。',
    risk: '中低',
    buyWindow: ['10:00', '14:30'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 4,
    lookback: 3,
    params: {
      minScore: 1.8, pctMin: 0.5, pctMax: 6,
      takeProfit: 3.0, stopLoss: -1.8, maxHoldDays: 4,
      positionPct: 0.15, maxPositions: 1, maxDailyBuys: 1,
    },
  },
  {
    id: 'leader', kind: 'leader',
    name: '强势龙头',
    desc: '只做信号分 Top1 且当日最强的票，严止损、最小仓位，纯强者恒强博弈。',
    risk: '高',
    buyWindow: ['09:45', '14:00'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 1,
    lookback: 0,
    params: {
      minScore: 2.0, pctMin: 2, pctMax: 9,
      takeProfit: 5.0, stopLoss: -1.5, maxHoldDays: 2,
      positionPct: 0.1, maxPositions: 1, maxDailyBuys: 1,
    },
  },
  {
    id: 'firstboard', kind: 'firstboard',
    name: '低位潜伏首板',
    desc: '盘中实时筛选「低位+底部吸筹」的首次启动标的：量比 3~10、涨幅 2%~10%、价格>4元、换手 2%~15%、成交额 2~20亿、涨速>0；现价处于近 120 日价格区间下半部且距区间低点涨幅 ≤30%（低位约束），近 20 日无涨停（排除连板/高位板）；主力资金近 3 日连续净流入且当日主力净流入为正（暗盘吸筹代理，东财主力流口径，数据缺失时该条件自动降级）。次日不能连板即走（冲高止盈 +4%），止损 -3%，最多持有 2 个交易日。',
    risk: '高',
    buyWindow: ['09:45', '14:30'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 1,
    lookback: 120,
    params: {
      minScore: 0, pctMin: 2, pctMax: 10,
      takeProfit: 4.0, stopLoss: -3.0, maxHoldDays: 2,
      positionPct: 0.12, maxPositions: 1, maxDailyBuys: 2,
      volRatioMin: 3, volRatioMax: 10,
      turnoverMin: 2, turnoverMax: 15,
      amountMinYi: 2, amountMaxYi: 20,
      lowPosDays: 120, lowPosMaxRise: 30,
      flowDays: 3,
    },
  },
  {
    id: 'pullbackgun', kind: 'pullbackgun',
    name: '涨停回马枪',
    desc: 'N字低吸：近 2~8 个交易日前出现放量涨停（量≥前5日均量1.8倍），此后缩量回调（最近日量<涨停日量一半）且收盘价从未跌破涨停日最低价，现价在 10 日线上方或±2% 内，当日翻红并出现企稳信号（长下影/小阳/阳包阴）时低吸。止盈 +8%，止损 -3%（近似跌破涨停日最低价），5 日线下穿 10 日线离场，最多持有 8 个交易日。标的池来自东财涨停池，池数据不可达时本轮无候选（降级标注）。',
    risk: '中',
    buyWindow: ['13:00', '14:55'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 8,
    lookback: 10,
    params: {
      minScore: 0, pctMin: 0, pctMax: 5,
      takeProfit: 8.0, stopLoss: -3.0, maxHoldDays: 8,
      positionPct: 0.15, maxPositions: 2, maxDailyBuys: 2,
      hmgPbMin: 2, hmgPbMax: 8, hmgVolRatio: 1.8,
    },
  },
  {
    id: 'singleyang', kind: 'singleyang',
    name: '单阳不破',
    desc: '4~12 个交易日前出现放量大阳线（涨幅≥5%，量≥前5日均量1.5倍），此后 4~10 日缩量横盘（区间振幅<8%，收盘价不破大阳线实体底部/最低价较低者），当日放量（量比≥1.5）突破横盘区间最高价时买入。止盈 +10%，止损 -3%（近似跌破大阳线实底），最多持有 10 个交易日。股票池为量比榜 Top100，数据源不可达时本轮无候选（降级标注）。',
    risk: '中低',
    buyWindow: ['09:45', '14:30'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 10,
    lookback: 12,
    params: {
      minScore: 0, pctMin: 0, pctMax: 9,
      takeProfit: 10.0, stopLoss: -3.0, maxHoldDays: 10,
      positionPct: 0.15, maxPositions: 2, maxDailyBuys: 2,
      syGainMin: 5, syVolRatio: 1.5, syMaxAmp: 8, syDaysMin: 4, syDaysMax: 10,
      volRatioMin: 1.5,
    },
  },
  {
    id: 'trendpack', kind: 'trendpack',
    name: '趋势合力',
    desc: 'MA5>MA10>MA20>MA60 多头排列 + 当日放量（量比≥1.5）创 20 日新高 + 当日主力净流入为正（东财大单口径，字段缺失时降级为仅量价条件）+ 涨幅 1%~7% 不追涨停，趋势共振时顺势买入。5 日线下穿 10 日线离场，止损 -4%，止盈 +12%，最多持有 15 个交易日。',
    risk: '中',
    buyWindow: ['09:45', '14:30'],
    sellWindow: ['09:35', '14:55'],
    exitDays: 15,
    lookback: 20,
    params: {
      minScore: 0, pctMin: 1, pctMax: 7,
      takeProfit: 12.0, stopLoss: -4.0, maxHoldDays: 15,
      positionPct: 0.2, maxPositions: 2, maxDailyBuys: 2,
      volRatioMin: 1.5,
    },
  },
  {
    id: 'weaktostrong', kind: 'weaktostrong',
    name: '弱转强',
    desc: '高风险早盘博弈（09:30-10:30）：标的池为昨日涨停股 + 昨日炸板股（东财涨停池/炸板池）。高开型：今开高开 2%~7% 且量比≥1.5（开盘放量代理）且现价站稳开盘价上方；低开翻红型：低开 0~-4% 但盘中翻红涨幅≥1%、涨速>0。止盈 +8%，止损 -5%，次日尾盘纪律离场（持有≤2 交易日）。池数据不可达时本轮无候选（降级标注）。',
    risk: '高',
    buyWindow: ['09:30', '10:30'],
    sellWindow: ['14:30', '14:55'],
    exitDays: 1,
    lookback: 0,
    params: {
      minScore: 0, pctMin: 0, pctMax: 9.5,
      takeProfit: 8.0, stopLoss: -5.0, maxHoldDays: 2,
      positionPct: 0.1, maxPositions: 1, maxDailyBuys: 1,
      volRatioMin: 1.5,
      w2sGapMin: 2, w2sGapMax: 7, w2sLowOpen: -4, w2sRedMin: 1,
    },
  },
]

export const STRATEGY_MAP: Record<string, StrategyDef> =
  Object.fromEntries(STRATEGIES.map(s => [s.id, s]))

export const defaultParams = (id: string): StrategyParams => ({ ...STRATEGY_MAP[id].params })

// —— 策略启用状态与参数覆盖（localStorage，按登录用户隔离）——
export interface StratCfg {
  enabled: string[]                       // 勾选的策略 id
  params: Record<string, StrategyParams>  // 参数覆盖（未覆盖用默认）
}
const cfgKey = (user: string) => `strat_cfg_v1_${user}`

export function loadStratCfg(user: string): StratCfg {
  try {
    const raw = localStorage.getItem(cfgKey(user))
    if (raw) {
      const p = JSON.parse(raw) as StratCfg
      if (Array.isArray(p.enabled)) return { enabled: p.enabled, params: p.params ?? {} }
    }
  } catch { /* ignore */ }
  // 默认勾选两个中风险策略
  return { enabled: ['overnight', 'pullback'], params: {} }
}
export function saveStratCfg(user: string, c: StratCfg) {
  localStorage.setItem(cfgKey(user), JSON.stringify(c))
}

// 取策略当前生效参数（默认 + 用户覆盖）
export function effectiveParams(cfg: StratCfg, id: string): StrategyParams {
  return { ...defaultParams(id), ...(cfg.params[id] ?? {}) }
}
