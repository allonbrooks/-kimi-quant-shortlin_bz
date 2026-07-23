// 局部错误边界：任一面板渲染崩溃时只显示错误卡片（可重试），不再整页白屏
import { Component, type ReactNode } from 'react'

interface Props { name: string; children: ReactNode }
interface State { err: Error | null }

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { err: null }
  static getDerivedStateFromError(err: Error): State { return { err } }
  componentDidCatch(err: Error, info: unknown) {
    console.error(`[ErrorBoundary:${this.props.name}]`, err, info)
  }
  render() {
    const { err } = this.state
    if (err) {
      return (
        <div className="rounded-lg border border-red-500/50 bg-red-500/10 p-4 text-sm">
          <p className="mb-1 font-medium text-red-300">「{this.props.name}」模块渲染出错，其余功能不受影响</p>
          <p className="mb-2 break-all text-xs text-slate-400">{String(err.message ?? err)}</p>
          <button onClick={() => this.setState({ err: null })}
            className="rounded border border-slate-600 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700">
            重试
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
