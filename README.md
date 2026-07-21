# AI · 量化超短线选股看板

[![Deploy to GitHub Pages](https://github.com/Aspiration96/kimi-quant-shortline/actions/workflows/deploy.yml/badge.svg)](https://github.com/Aspiration96/kimi-quant-shortline/actions/workflows/deploy.yml)
[![在线演示](https://img.shields.io/badge/demo-在线演示-brightgreen)](https://aspiration96.github.io/kimi-quant-shortline/)

**🔗 在线演示：https://aspiration96.github.io/kimi-quant-shortline/**（请自行注册）

一个纯前端的 A 股量化选股信号面板：基于沪深 300 成分股的多因子策略，实时计算买卖信号，内置模拟盘、主力资金监控、市场快讯与自选股功能。无需后端，打开即用。

## 界面截图

**主面板 · AI 智能体自动交易 + 主力资金监控 + 净值曲线**

![主面板](screenshots/dashboard.png)

**模拟盘 · 持仓与成交记录**

![模拟盘](screenshots/paper-trading.png)

**个股分时走势 · 市场快讯 + 自选股**

![个股走势](screenshots/stock-chart.png)

## 功能特性

- **多因子策略信号** — 内置均衡 / 防御 / 动量三种策略（balanced / defense / momentum），基于实时行情即时重算因子信号，每月末调仓
- **回测看板** — 预计算的策略净值曲线、年度收益统计与基准对比，因子排行榜（"持有" = 真实持仓，"建议买入" = 当前信号推荐）
- **模拟盘交易** — 建仓 / 调仓 / 单只卖出 / 出入金 / 手动自选持仓，含交易费用（买入万 2.5、卖出万 7.5），按用户隔离存储
- **大资金监控** — 主力资金流向榜单（东方财富数据源）
- **市场快讯** — 新浪财经 7×24 实时快讯
- **自选股** — 批量实时报价、分时与日 K 走势
- **本地账号系统** — 多用户隔离（默认账号 `admin` / `admin`），数据存于 localStorage

## 技术栈

React 19 + TypeScript + Vite 7 + Tailwind CSS 3 + shadcn/ui (Radix) + Recharts + lucide-react

## 快速开始

```bash
# 安装依赖
npm install

# 启动开发服务器
npm run dev

# 构建生产版本
npm run build

# 预览构建产物
npm run preview
```

打开浏览器访问终端提示的地址（默认 `http://localhost:5173`），使用默认账号 `admin / admin` 登录。

## 数据来源

| 数据 | 来源 | 说明 |
| --- | --- | --- |
| 实时行情 / K 线 | 腾讯财经（web.ifzq.gtimg.cn 等三节点容灾） | `_var=` 脚本变量方式跨域，K 线无成交额字段 |
| 主力资金流向 | 东方财富 clist（JSONP） | 部分网络环境可能被拦截，失败时静默显示为空 |
| 市场快讯 | 新浪财经 7×24（JSONP） | |
| 自选股报价 | 腾讯 qt.gtimg.cn（GBK） | 多节点重试 |

> 本项目仅供学习研究使用，不构成任何投资建议。

## 项目结构

```
src/
├── App.tsx          # 全部 UI：头部、模拟盘、大资金监控、策略选择、
│                    # 统计卡、净值/年度图、因子排行榜、调仓记录、快讯、自选股
├── main.tsx         # 入口
├── data.json        # 预计算回测数据（三策略 summary/curve/yearly + 基准 + 调仓历史）
├── stocks.json      # 沪深 300 成分股名单
├── components/ui/   # shadcn/ui 组件
├── hooks/           # 自定义 hooks
└── lib/
    ├── live.ts      # 因子信号实时计算（腾讯行情源）
    ├── paper.ts     # 模拟盘账户逻辑
    ├── auth.ts      # 本地账号系统
    ├── fundflow.ts  # 主力资金流向
    ├── news.ts      # 新浪 7×24 快讯
    ├── watchlist.ts # 自选股 / 报价 / 走势
    └── utils.ts
```

## License

MIT
