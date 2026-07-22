// 龙虎榜：东财 datacenter-web
// RPT_DAILYBILLBOARD_DETAILS 个股上榜日榜；RPT_BILLBOARD_DAILYDETAILSBUY/SELL 营业部买卖席位
import { dcGet } from './emapi'

export interface LhbRow {
  code: string
  name: string
  close: number
  pct: number          // 涨跌幅 %
  explain: string      // 上榜原因
  amount: number       // 龙虎榜成交额（元）
  amountRatio: number  // 龙虎榜成交额占当日总成交 %
  turnover: number     // 换手率 %
}

export interface LhbSeat {
  dept: string
  buy: number
  sell: number
  net: number
}

// 某日龙虎榜个股日榜（按龙虎榜成交额降序）
export async function fetchLhb(date: string, n = 50): Promise<LhbRow[]> {
  const rows = await dcGet({
    reportName: 'RPT_DAILYBILLBOARD_DETAILS',
    columns: 'SECURITY_CODE,SECURITY_NAME_ABBR,CLOSE_PRICE,CHANGE_RATE,EXPLAIN,BILLBOARD_DEAL_AMT,DEAL_AMOUNT_RATIO,TURNOVERRATE',
    filter: `(TRADE_DATE='${date}')`,
    sortColumns: 'BILLBOARD_DEAL_AMT', sortTypes: '-1', pageSize: n,
  })
  return rows.map((r: any) => ({
    code: String(r.SECURITY_CODE),
    name: String(r.SECURITY_NAME_ABBR ?? ''),
    close: Number(r.CLOSE_PRICE) || 0,
    pct: Number(r.CHANGE_RATE) || 0,
    explain: String(r.EXPLAIN ?? ''),
    amount: Number(r.BILLBOARD_DEAL_AMT) || 0,
    amountRatio: Number(r.DEAL_AMOUNT_RATIO) || 0,
    turnover: Number(r.TURNOVERRATE) || 0,
  }))
}

// 个股当日营业部席位（买入榜 + 卖出榜，按金额排序取前 N）
export async function fetchLhbSeats(code: string, date: string, n = 5)
  : Promise<{ buys: LhbSeat[]; sells: LhbSeat[] }> {
  const cols = 'OPERATEDEPT_NAME,BUY,SELL,NET'
  const [buys, sells] = await Promise.all([
    dcGet({
      reportName: 'RPT_BILLBOARD_DAILYDETAILSBUY', columns: cols,
      filter: `(SECURITY_CODE="${code}")(TRADE_DATE='${date}')`,
      sortColumns: 'BUY', sortTypes: '-1', pageSize: n,
    }).catch(() => []),
    dcGet({
      reportName: 'RPT_BILLBOARD_DAILYDETAILSSELL', columns: cols,
      filter: `(SECURITY_CODE="${code}")(TRADE_DATE='${date}')`,
      sortColumns: 'SELL', sortTypes: '-1', pageSize: n,
    }).catch(() => []),
  ])
  const map = (r: any): LhbSeat => ({
    dept: String(r.OPERATEDEPT_NAME ?? ''),
    buy: Number(r.BUY) || 0, sell: Number(r.SELL) || 0, net: Number(r.NET) || 0,
  })
  return { buys: buys.map(map), sells: sells.map(map) }
}
