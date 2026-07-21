# 量化选股信号面板 · 项目交接说明

> 给后续会话的开发者（AI）：本项目为纯前端 React 应用，无后端。修改后 `npm run build`，然后用 website_version_manager 保存 static 版本。

## 技术栈
React 18 + TypeScript + Vite + Tailwind + shadcn/ui + recharts + lucide-react。入口 `src/main.tsx`，主文件 `src/App.tsx`（所有页面区块都在此）。

## 文件结构
- `src/App.tsx` — 全部 UI：头部、模拟盘、大资金监控、策略选择、统计卡、净值/年度图、因子排行榜、调仓记录、市场快讯、自选股、各类弹窗
- `src/lib/live.ts` — 因子信号计算。行情源：**腾讯财经**（web.ifzq.gtimg.cn / ifzq.gtimg.cn / proxy.finance.qq.com 三节点容灾，`_var=` 脚本变量方式跨域）。K线缓存于内存，切策略即时重算。注意：腾讯K线无成交额字段，第四因子为"低成交量"
- `src/lib/paper.ts` — 模拟盘账户：建仓/调仓/单只卖出/出入金/手动自选持仓(manual标记)。费用：买万2.5、卖万7.5。localStorage 按用户隔离 `paper_account_v1_{user}`
- `src/lib/auth.ts` — 本地账号系统（localStorage `app_users_v1`），默认 admin/admin
- `src/lib/fundflow.ts` — 主力资金流向（东方财富 clist JSONP，部分网络可能被拦截，失败时静默显示空）
- `src/lib/news.ts` — 新浪财经 7×24 快讯（JSONP）
- `src/lib/watchlist.ts` — 自选股/批量报价（qt.gtimg.cn，GBK）/分时与日K走势（腾讯，多节点重试）
- `src/data.json` — 预计算回测数据：三策略(balanced/defense/momentum)的 summary/curve/yearly + bench + 初始signals + 调仓历史。生成脚本在 `/mnt/agents/work/factor_model/`
- `src/stocks.json` — 沪深300成分股名单（代码+名称）

## 关键设计约定
- 本地存储键：用户 `app_users_v1`、会话 `app_session_v1`、模拟盘 `paper_account_v1_{user}`、策略偏好 `strategy_{user}`、信号缓存 `live_signals_v1_{strat}`、自选股 `watchlist_{user}`、持仓数 `nhold_{user}`、风控阈值 `risk_cfg`
- 持仓数量上限 10；信号每月末调仓；排行榜"持有"标记=真实持仓(posMap)，"建议买入"=当前信号推荐
- 移动端：页面级 overflow-x 已禁用；390px 视口实测无溢出（playwright 可复测）
- 消息提示统一走 showToast(msg, 'info'|'success')，顶部居中 5 秒；确认类用自定义 dlg 弹窗，禁止原生 alert/confirm/prompt
- 数据源曾踩坑：东财 push2his 对跨站请求返回空响应，故行情切腾讯；东财 clist（资金流）保留但可能失败

## 当前版本
e104835（建议买入蓝色高亮）。用户明确表示"此版本冻结"，新功能应在新版本上迭代。
