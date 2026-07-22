// 北向资金 / 南向资金
// 重要背景：2024 年 8 月起，交易所已停止披露北向资金（沪股通/深股通）的每日实时净买入额，
// kamt 接口的 hk2sh/hk2sz dayNetAmtIn 恒为 0。本模块如实展示该说明，
// 并展示仍可获取的数据：南向资金实时净买入（kamt 有值）+ 北向持股规模统计（RPT_MUTUAL_MARKET_STA）。
import { emJsonp, dcGet, EM_UT, EM_UT_LEGACY } from './emapi'

export interface SouthFlow {
  shNet: number   // 沪市港股通当日净买入（元）
  szNet: number   // 深市港股通当日净买入（元）
  date: string
}

// 南向资金实时（kamt 的 sh2hk/sz2hk 仍有数据；北向 hk2sh/hk2sz 已停披，恒为 0）
export async function fetchSouthFlow(): Promise<SouthFlow> {
  for (const ut of [EM_UT, EM_UT_LEGACY]) {
    try {
      const res = await emJsonp(
        `https://push2.eastmoney.com/api/qt/kamt/get?fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55,f56&ut=${ut}`)
      const d = res?.data
      if (!d?.sh2hk) continue
      return {
        shNet: Number(d.sh2hk?.dayNetAmtIn) || 0,
        szNet: Number(d.sz2hk?.dayNetAmtIn) || 0,
        date: String(d.sh2hk?.date2 ?? ''),
      }
    } catch { /* 下一个令牌 */ }
  }
  throw new Error('empty')
}

export interface NorthStat {
  date: string
  holdCap: number     // 北向持股市值（元）
  addCap: number      // 持股市值变动（元）
  chgRate: number     // 变动幅度 %
  addBoard: string    // 增持市值最多板块
}

// 北向持股规模（交易所按季度披露；2024-08 起不再披露每日净买入）
export async function fetchNorthStats(n = 6): Promise<NorthStat[]> {
  const rows = await dcGet({
    reportName: 'RPT_MUTUAL_MARKET_STA',
    columns: 'HOLD_DATE,HOLD_MARKET_CAP,ADD_MARKET_CAP,ADD_MARKET_RATE,ADD_MARKET_BNAME',
    sortColumns: 'HOLD_DATE', sortTypes: '-1', pageSize: n,
  })
  return rows.map((r: any) => ({
    date: String(r.HOLD_DATE ?? '').slice(0, 10),
    holdCap: Number(r.HOLD_MARKET_CAP) || 0,
    addCap: Number(r.ADD_MARKET_CAP) || 0,
    chgRate: Number(r.CHANGE_RATE ?? r.ADD_MARKET_RATE) || 0,
    addBoard: String(r.ADD_MARKET_BNAME ?? ''),
  }))
}
