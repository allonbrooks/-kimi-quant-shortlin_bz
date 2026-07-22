// 盯盘到价提醒：规则按用户持久化，行情 tick 评估触发
// 触发渠道：浏览器 Notification（授权后），未授权/被拒绝时由调用方降级为页面内 toast
import type { QuoteEx } from './watchlist'

export type AlertKind = 'price_gte' | 'price_lte' | 'pct_gte' | 'pct_lte' | 'score_gte'

export interface AlertRule {
  id: string
  code: string
  name: string
  kind: AlertKind
  value: number
  enabled: boolean
  createdAt: number
  lastFired?: number // 上次触发时间戳（冷却用）
}

export interface AlertFire {
  time: string // 本地时间字符串
  code: string
  name: string
  text: string
}

export const ALERT_KINDS: { kind: AlertKind; label: string; unit: string }[] = [
  { kind: 'price_gte', label: '价格 ≥', unit: '元' },
  { kind: 'price_lte', label: '价格 ≤', unit: '元' },
  { kind: 'pct_gte', label: '涨跌幅 ≥', unit: '%' },
  { kind: 'pct_lte', label: '涨跌幅 ≤', unit: '%' },
  { kind: 'score_gte', label: '信号分 ≥', unit: '分' },
]

export const kindLabel = (k: AlertKind) => ALERT_KINDS.find(x => x.kind === k)?.label ?? k
export const ruleDesc = (r: AlertRule) =>
  `${r.name} ${kindLabel(r.kind)} ${r.value}${ALERT_KINDS.find(x => x.kind === r.kind)?.unit ?? ''}`

const COOLDOWN_MS = 30 * 60 * 1000 // 同一规则 30 分钟冷却，防刷屏
const MAX_HIST = 50

const ruleKey = (u: string) => `alerts_v1_${u}`
const histKey = (u: string) => `alerts_hist_v1_${u}`
const seenKey = (u: string) => `alerts_seen_v1_${u}`

export function loadAlerts(user: string): AlertRule[] {
  try {
    const arr = JSON.parse(localStorage.getItem(ruleKey(user)) ?? '[]')
    return Array.isArray(arr) ? arr : []
  } catch { return [] }
}
export function saveAlerts(user: string, rules: AlertRule[]) {
  localStorage.setItem(ruleKey(user), JSON.stringify(rules))
}
export function addAlert(user: string, r: Omit<AlertRule, 'id' | 'createdAt' | 'enabled'>): AlertRule {
  const rules = loadAlerts(user)
  const rule: AlertRule = {
    ...r,
    id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    createdAt: Date.now(),
  }
  rules.push(rule)
  saveAlerts(user, rules)
  return rule
}

export function loadAlertHist(user: string): AlertFire[] {
  try {
    const arr = JSON.parse(localStorage.getItem(histKey(user)) ?? '[]')
    return Array.isArray(arr) ? arr : []
  } catch { return [] }
}
function pushHist(user: string, fires: AlertFire[]) {
  const arr = [...fires, ...loadAlertHist(user)].slice(0, MAX_HIST)
  localStorage.setItem(histKey(user), JSON.stringify(arr))
}

// 未读数：触发历史里时间戳晚于「上次查看」的条数
export function unreadAlerts(user: string): number {
  const seen = +(localStorage.getItem(seenKey(user)) ?? 0)
  return loadAlertHist(user).filter(h => {
    const t = Date.parse(h.time.replace(/\//g, '-'))
    return !isNaN(t) && t > seen
  }).length
}
export function markAlertsSeen(user: string) {
  localStorage.setItem(seenKey(user), String(Date.now()))
}

// —— 浏览器通知：返回 true=已用系统通知，false=需调用方降级 toast ——
export function notifyUser(title: string, body: string): boolean {
  try {
    if (typeof Notification === 'undefined') return false
    if (Notification.permission !== 'granted') return false
    new Notification(title, { body, icon: '/favicon.ico', tag: `${title}${body}` })
    return true
  } catch { return false }
}
export function notifPermission(): 'granted' | 'denied' | 'default' | 'unsupported' {
  try {
    if (typeof Notification === 'undefined') return 'unsupported'
    return Notification.permission
  } catch { return 'unsupported' }
}
export async function requestNotif(): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  try {
    if (typeof Notification === 'undefined') return 'unsupported'
    if (Notification.permission === 'default') return await Notification.requestPermission()
    return Notification.permission
  } catch { return 'unsupported' }
}

// —— 评估：输入启用的规则 + 最新报价 + 信号分表，返回命中的规则与触发文案 ——
// 副作用：写冷却时间、写触发历史。返回命中的规则（含文案）供调用方弹通知/toast。
export function evalAlerts(
  user: string,
  quotes: Record<string, QuoteEx>,
  scores: Record<string, number>,
): { rule: AlertRule; text: string }[] {
  const rules = loadAlerts(user).filter(r => r.enabled)
  if (!rules.length) return []
  const now = Date.now()
  const fired: { rule: AlertRule; text: string }[] = []
  const updated = loadAlerts(user) // 全量（含停用），用于回写 lastFired
  for (const r of rules) {
    if (r.lastFired && now - r.lastFired < COOLDOWN_MS) continue
    let hit = false
    let actual = ''
    if (r.kind === 'score_gte') {
      const s = scores[r.code]
      if (s != null && s >= r.value) { hit = true; actual = `信号分 ${s}` }
    } else {
      const q = quotes[r.code]
      if (!q) continue
      if (r.kind === 'price_gte' && q.price >= r.value) { hit = true; actual = `现价 ¥${q.price}` }
      if (r.kind === 'price_lte' && q.price <= r.value) { hit = true; actual = `现价 ¥${q.price}` }
      if (r.kind === 'pct_gte' && q.pct >= r.value) { hit = true; actual = `涨跌幅 ${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(2)}%` }
      if (r.kind === 'pct_lte' && q.pct <= r.value) { hit = true; actual = `涨跌幅 ${q.pct >= 0 ? '+' : ''}${q.pct.toFixed(2)}%` }
    }
    if (hit) {
      const text = `${ruleDesc(r)}（当前：${actual}）`
      fired.push({ rule: r, text })
      const tgt = updated.find(x => x.id === r.id)
      if (tgt) tgt.lastFired = now
    }
  }
  if (fired.length) {
    saveAlerts(user, updated)
    pushHist(user, fired.map(f => ({
      time: new Date().toLocaleString('zh-CN', { hour12: false }),
      code: f.rule.code,
      name: f.rule.name,
      text: f.text,
    })))
  }
  return fired
}
