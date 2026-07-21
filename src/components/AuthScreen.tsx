import { useState } from 'react'
import { login, register } from '../lib/auth'
import { TrendingUp, LogIn, UserPlus } from 'lucide-react'

export default function AuthScreen({ onLogin }: { onLogin: (user: string) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [password2, setPassword2] = useState('')
  const [error, setError] = useState('')

  const submit = () => {
    setError('')
    if (!username.trim() || !password) { setError('请输入账号和密码'); return }
    if (mode === 'register') {
      if (password !== password2) { setError('两次输入的密码不一致'); return }
      const r = register(username, password)
      if (!r.ok) { setError(r.msg); return }
    }
    if (login(username, password)) {
      onLogin(username.trim())
    } else {
      setError(mode === 'login' ? '账号或密码错误' : '注册成功但登录失败，请重试')
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-900 px-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-800/80 p-8">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-sky-500/15">
            <TrendingUp size={24} className="text-sky-400" />
          </div>
          <h1 className="text-xl font-bold text-slate-100">多因子选股信号面板</h1>
          <p className="mt-1 text-xs text-slate-400">模拟盘 · 大资金监控 · 财经快讯</p>
        </div>

        <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-slate-900/80 p-1">
          <button onClick={() => { setMode('login'); setError('') }}
            className={`rounded-md py-2 text-sm font-medium ${mode === 'login' ? 'bg-sky-600 text-white' : 'text-slate-400'}`}>
            登录
          </button>
          <button onClick={() => { setMode('register'); setError('') }}
            className={`rounded-md py-2 text-sm font-medium ${mode === 'register' ? 'bg-sky-600 text-white' : 'text-slate-400'}`}>
            注册
          </button>
        </div>

        <div className="space-y-3">
          <input value={username} onChange={e => setUsername(e.target.value)}
            placeholder="账号"
            className="w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500" />
          <input value={password} onChange={e => setPassword(e.target.value)}
            type="password" placeholder="密码"
            className="w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500" />
          {mode === 'register' && (
            <input value={password2} onChange={e => setPassword2(e.target.value)}
              type="password" placeholder="确认密码"
              className="w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500" />
          )}
          {error && <p className="text-xs text-rose-400">{error}</p>}
          <button onClick={submit}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 py-2.5 text-sm font-semibold text-white hover:bg-sky-700">
            {mode === 'login' ? <><LogIn size={15} /> 登录</> : <><UserPlus size={15} /> 注册并登录</>}
          </button>
        </div>

        <p className="mt-5 text-center text-xs text-slate-500">
          账号数据仅保存在本浏览器本地（请自行注册账号使用）
        </p>
      </div>
    </div>
  )
}
