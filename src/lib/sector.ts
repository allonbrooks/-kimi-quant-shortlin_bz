// 板块热点：东财 push2 板块行情（行业 fs=m:90+t:2 / 概念 fs=m:90+t:3）
// 字段：f3 涨跌幅 f62 主力净流入 f104 上涨家数 f105 下跌家数 f128 领涨股 f140 领涨股代码
import { emClist } from './emapi'

export type BoardKind = 'industry' | 'concept'

export interface BoardRow {
  code: string       // BK 代码
  name: string
  pct: number        // 涨跌幅 %
  mainNet: number    // 主力净流入（元）
  upCount: number    // 上涨家数
  downCount: number  // 下跌家数
  leadName: string   // 领涨股
  leadCode: string
}

export interface BoardStock {
  code: string
  name: string
  price: number
  pct: number
  mainNet: number
}

export async function fetchBoards(kind: BoardKind, n = 40): Promise<BoardRow[]> {
  const fs = kind === 'industry' ? 'm:90+t:2' : 'm:90+t:3'
  const rows = await emClist({ fs, fields: 'f12,f14,f3,f62,f104,f105,f128,f140', fid: 'f3', po: 1, pz: n })
  return rows.map((r: any) => ({
    code: String(r.f12), name: String(r.f14),
    pct: Number(r.f3) || 0, mainNet: Number(r.f62) || 0,
    upCount: Number(r.f104) || 0, downCount: Number(r.f105) || 0,
    leadName: String(r.f128 ?? ''), leadCode: String(r.f140 ?? ''),
  }))
}

// 板块成分股（按涨幅排序）
export async function fetchBoardStocks(bkCode: string, n = 15): Promise<BoardStock[]> {
  const rows = await emClist({ fs: `b:${bkCode}`, fields: 'f12,f14,f2,f3,f62', fid: 'f3', po: 1, pz: n })
  return rows.map((r: any) => ({
    code: String(r.f12), name: String(r.f14),
    price: Number(r.f2) || 0, pct: Number(r.f3) || 0, mainNet: Number(r.f62) || 0,
  }))
}
