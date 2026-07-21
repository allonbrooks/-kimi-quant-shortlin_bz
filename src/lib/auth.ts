// 本地账号系统：用户数据存 localStorage（纯前端演示用途）
export interface User { username: string; password: string; createdAt: string }

const USERS_KEY = 'app_users_v1'
const SESSION_KEY = 'app_session_v1'

export function loadUsers(): User[] {
  try {
    const raw = localStorage.getItem(USERS_KEY)
    const users: User[] = raw ? JSON.parse(raw) : []
    // 保证默认管理员存在
    if (!users.some(u => u.username === 'admin')) {
      users.unshift({ username: 'admin', password: 'admin', createdAt: new Date().toISOString() })
      localStorage.setItem(USERS_KEY, JSON.stringify(users))
    }
    return users
  } catch { return [{ username: 'admin', password: 'admin', createdAt: new Date().toISOString() }] }
}

function saveUsers(users: User[]) {
  localStorage.setItem(USERS_KEY, JSON.stringify(users))
}

export function register(username: string, password: string): { ok: boolean; msg: string } {
  username = username.trim()
  if (!/^[a-zA-Z0-9_一-龥]{2,16}$/.test(username)) return { ok: false, msg: '账号需为2-16位字母、数字、下划线或中文' }
  if (password.length < 4) return { ok: false, msg: '密码至少4位' }
  const users = loadUsers()
  if (users.some(u => u.username === username)) return { ok: false, msg: '该账号已被注册' }
  users.push({ username, password, createdAt: new Date().toISOString() })
  saveUsers(users)
  return { ok: true, msg: '注册成功' }
}

export function login(username: string, password: string): boolean {
  const u = loadUsers().find(u => u.username === username.trim())
  if (!u || u.password !== password) return false
  localStorage.setItem(SESSION_KEY, u.username)
  return true
}

export function logout() {
  localStorage.removeItem(SESSION_KEY)
}

export function currentUser(): string | null {
  return localStorage.getItem(SESSION_KEY)
}
