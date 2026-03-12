# Capital Trader - CFD Algorithmic Trading System

Capital.com CFD 自动交易系统，支持 7 种内置策略、AI Agent 智能决策、参数回测优化、实时 K 线与持仓管理。

## 目录

- [快速开始](#快速开始)
- [环境变量配置](#环境变量配置)
- [界面使用指南](#界面使用指南)
- [策略配置](#策略配置)
- [回测与参数优化](#回测与参数优化)
- [AI Agent](#ai-agent)
- [风控配置](#风控配置)
- [项目结构](#项目结构)
- [API 文档](#api-文档)

---

## 一键部署（CLI）

**前提条件：** Node.js >= 18、npm >= 9

```bash
# 1. 克隆项目
git clone https://github.com/alfredzhang98/moneyCapital.git
cd moneyCapital

# 2. 复制环境变量模板并填入你的 API 密钥
cp .env.example .env
# 用任意编辑器打开 .env，填入 Capital.com 和 OpenAI 的密钥（见下方说明）

# 3. 一键安装 + 构建 + 启动
npm install && npm run build && npm run dev
```

执行完毕后，打开浏览器访问 http://localhost:7321 即可使用。

> **Windows 用户提示：** 如果端口被占用，可以用 `netstat -ano | findstr :7001` 查找占用进程，然后 `taskkill /F /PID <PID>` 结束它。

### 分步启动（可选）

```bash
npm run dev          # 同时启动前后端（推荐）
npm run dev:server   # 仅启动后端
npm run dev:client   # 仅启动前端
```

### 访问地址

| 服务 | 地址 |
|------|------|
| 前端界面 | http://localhost:7321 |
| REST API | http://localhost:7001 |
| WebSocket | ws://localhost:7002 |

---

## 环境变量配置

在项目根目录创建 `.env` 文件：

```env
# ═══ Capital.com API 凭证 ═══
# 从 https://capital.com 注册并在 Settings > API Integrations 获取
CAPITAL_API_KEY=your_api_key_here
CAPITAL_IDENTIFIER=your_email@example.com
CAPITAL_PASSWORD=your_password_here

# ═══ 运行模式 ═══
# demo = Capital.com 模拟盘（推荐先用这个测试）
# live = 真实资金交易（谨慎！）
CAPITAL_ENV=demo

# ═══ 服务端口 ═══
SERVER_PORT=7001      # REST API 端口
WS_PORT=7002          # WebSocket 实时数据端口

# ═══ 日志级别 ═══
LOG_LEVEL=info        # error | warn | info | debug

# ═══ 风控默认值（可在界面中修改）═══
DEFAULT_RISK_PER_TRADE=1     # 每笔交易风险 1%
DEFAULT_MAX_DAILY_LOSS=5     # 日最大亏损 5%（触发后暂停交易）
DEFAULT_MAX_POSITIONS=3      # 最大同时持仓数

# ═══ OpenAI API（AI Agent 功能需要）═══
OPENAI_API_KEY=sk-your_openai_key_here
OPENAI_MODEL=gpt-4o-mini     # 推荐 gpt-4o-mini（快速便宜）或 gpt-4o（更精准）
```

### Capital.com API 申请步骤

1. 注册 Capital.com 账号：https://capital.com
2. 登录后进入 Settings > API Integrations
3. 创建 API Key，记录下 API Key
4. `CAPITAL_IDENTIFIER` = 登录邮箱
5. `CAPITAL_PASSWORD` = 登录密码
6. 建议先使用 `CAPITAL_ENV=demo` 模拟盘测试

> Capital.com API 文档：https://open-api.capital.com/

### OpenAI API 申请

1. 注册 OpenAI：https://platform.openai.com
2. 创建 API Key：https://platform.openai.com/api-keys
3. 填入 `OPENAI_API_KEY`
4. AI Agent 和参数优化功能需要此密钥

---

## 界面使用指南

### 整体布局

```
┌─────────────────────────────────────────────────────────┐
│  Header: 品种名称 | Bid/Ask 报价 | 主题切换 | Debug | ? │
├───────────────────────────────────────┬─────────────────┤
│  Watchlist（自选列表 + 迷你走势图）    │  Account Panel  │
├───────────────────────────────────────┤  (账户/持仓)    │
│  K 线图（支持 1m/5m/15m/30m/1H/4H/D）│─────────────────┤
│  + EMA/BB 指标叠加 + 信号标记         │  AI Agent Panel │
├───────────────────────────────────────┤─────────────────┤
│  Indicator Bar（RSI/MACD/BB/ATR/EMA） │  Manual Trade   │
├──────────────────┬────────────────────┤  (手动下单)     │
│  Trade History   │   Signal Log       │─────────────────┤
│  (交易记录)      │   (策略信号)       │ Strategy Manager│
│                  │                    │ (策略管理)      │
└──────────────────┴────────────────────┴─────────────────┘
```

### 主要面板说明

#### Watchlist（自选列表）
- 显示所有关注品种的迷你走势图和实时报价
- 点击切换当前查看的品种
- 默认品种：OIL_CRUDE（原油）、GOLD（黄金）、SILVER（白银）

#### K 线图
- 支持 7 种时间周期：1m / 5m / 15m / 30m / 1H / 4H / 1D
- 自动叠加 EMA9（蓝色）、EMA21（黄色）、Bollinger Bands（灰色）
- 策略信号以箭头标记在 K 线上（绿色=买入，红色=卖出）
- 实时 tick 更新最新 K 线

#### Indicator Bar（指标栏）
- Bid / Ask / Last / Spread（实时报价）
- RSI(14) + 可视化进度条（<30 绿色=超卖，>70 红色=超买）
- MACD Histogram（绿=多头，红=空头）
- Bollinger Bands 上中下轨
- ATR(14)、EMA(9)、EMA(21)、EMA(50)

#### Account Panel（账户面板）
- 账户余额 / 净值 / 未实现盈亏
- 当前持仓列表（品种、方向、数量、入场价、当前价、止损/止盈、浮动盈亏）
- 可直接平仓

#### Signal Log（信号日志）
- 所有策略产生的交易信号
- 显示时间、方向、策略名、品种、置信度、入场价
- 展开可查看止损/止盈距离、风险回报比

#### Trade History（交易历史）
- **Positions** — 当前持仓（WebSocket 实时更新）
- **Orders** — 挂单（每 10 秒刷新）
- **History** — 历史成交记录（合并 Broker 和系统交易）

#### Manual Trade Panel（手动交易面板）
- 根据实时 Bid/Ask 报价下单
- 支持市价单和限价单
- 可设置止损/止盈
- 策略信号或 AI Agent 推荐时，顶部会出现 "建议交易" 横幅，点击 "Apply" 自动填充

---

## 策略配置

### 内置 7 种策略

| 策略 | 说明 | 适用场景 |
|------|------|----------|
| **Mean Reversion** | 价格快速偏离后回归开盘价 | 震荡市 |
| **RSI Reversal** | RSI 超买/超卖反转信号 | 过热/过冷行情 |
| **Bollinger Bounce** | 价格触及布林带后回归均线 | 区间震荡 |
| **MACD Crossover** | MACD 金叉/死叉 + 柱状图确认 | 趋势启动 |
| **EMA Scalping** | EMA9/EMA21 交叉 + 趋势过滤 | 短期趋势 |
| **Momentum Acceleration** | 连续加速上涨/下跌确认 | 强趋势 |
| **Deceleration Fade** | 动量减速后逆势交易 | 趋势末期 |

### 执行模式（Exec Mode）

在 Strategy Manager 面板中，每个策略可设置 3 种模式：

| 模式 | 说明 |
|------|------|
| **Disabled** | 策略禁用，不产生任何信号 |
| **Signal Only** | 产生信号并显示在 Signal Log，但不自动下单。点击信号可手动执行 |
| **Auto Trade** | 信号自动执行为真实交易（通过风控检查后） |

> 切换品种时，所有策略自动重置为 Disabled，需要手动重新启用。

### 策略参数调整

每个策略的参数可以在 Strategy Manager 中调整，也可通过 REST API：

```bash
# 查看策略参数
GET /api/strategies/{strategy-id}/params

# 修改策略参数
PUT /api/strategies/{strategy-id}/params
Content-Type: application/json
{
  "epic": "GOLD",
  "params": {
    "stopAtrMult": 0.3,
    "rrMultiplier": 2.0,
    "zeroFilterPct": 0.0001
  }
}
```

---

## 回测与参数优化

### 基础回测

在 Strategy Dashboard 面板中：
1. 选择要回测的品种
2. 点击 "Run Backtest"
3. 查看每个策略的胜率、盈亏比、交易次数、综合评分

也可通过 REST API：

```bash
# 对单个品种回测
POST /api/backtest/GOLD
Content-Type: application/json
{ "resolution": "MINUTE", "hours": 24 }

# 全品种回测报告
POST /api/backtest/report/all
Content-Type: application/json
{ "resolution": "MINUTE", "hours": 48 }
```

### AI 参数优化（Greedy Optimizer）

使用 AI（GPT）分析回测结果并自动调整策略参数：

```bash
POST /api/backtest/greedy-optimize
Content-Type: application/json
{
  "epics": ["GOLD", "OIL_CRUDE"],
  "resolution": "MINUTE_5",
  "maxIterations": 5,
  "targetReturn": 0.03,
  "strategyFilter": ["macd-crossover", "ema-scalping"]
}
```

**流程：**
1. 运行回测 → 获取基线结果
2. AI 分析交易细节，建议参数调整
3. 应用新参数，重新回测
4. 重复直到达到目标收益率或最大迭代次数

**响应格式：** NDJSON 流式输出（实时查看每轮迭代）

### 应用优化结果

```bash
POST /api/backtest/greedy-optimize/apply
Content-Type: application/json
{
  "epic": "GOLD",
  "params": { ... }   # 从优化结果中获取
}
```

### 自动优化（闭环系统）

系统内置 Performance Monitor，每 15 分钟检测交易表现：
- 胜率 < 35% → 触发自动优化
- 平均盈亏 < -0.5 → 触发自动优化
- 优化包含 Walk-Forward 验证（70% 训练 / 30% 验证）
- 验证通过后自动部署新参数

---

## AI Agent

### 配置

在 Agent Panel 中设置，或通过 API：

```bash
PUT /api/agent/config
Content-Type: application/json
{
  "enabled": true,
  "triggerMode": "auto",
  "intervalMinutes": 20,
  "model": "gpt-4o-mini",
  "temperature": 0.3,
  "maxTokens": 1024
}
```

### 触发模式

| 模式 | 说明 |
|------|------|
| **Manual** | 仅手动点击 "Trigger" 触发 |
| **Periodic** | 每 N 分钟自动触发一次 |
| **Auto** | 智能触发：当价格波动超过 0.5*ATR 时自动触发 |

### Agent 的决策依据

AI Agent 接收以下上下文做出 BUY/SELL/HOLD 决策：
- 最近 50 根 1 分钟 K 线
- 技术指标（RSI、MACD、BB、EMA、ATR）
- 高时间框架趋势（H1、D1）
- 当前持仓和风控状态
- 策略回测评分
- 自己的历史决策与结果（自我学习）
- 当前策略参数和性能告警

### 查看 Agent 决策历史

```bash
GET /api/agent/decisions
GET /api/agent/performance
```

---

## 风控配置

### 在界面中配置

在 Risk Config Panel 中调整以下参数：

| 参数 | 说明 | 默认值 |
|------|------|--------|
| Risk Per Trade | 单笔交易风险占账户比例 | 1% |
| Max Daily Loss | 日最大亏损（触发后暂停交易） | 5% |
| Max Positions | 最大同时持仓数 | 5 |
| Min Reward:Risk | 最低风险回报比 | 0.8 |
| Max Leverage | 最大杠杆使用比例 | 50% |
| Loss Cooldown | 亏损后冷却时间 | 15 秒 |

### 通过 API 配置

```bash
PUT /api/risk/config
Content-Type: application/json
{
  "riskPerTradePct": 1,
  "maxDailyLossPct": 5,
  "maxPositions": 5,
  "minRewardToRisk": 0.8,
  "maxLeverageUtilPct": 50,
  "cooldownAfterLossMs": 15000
}
```

### 风控自动保护

- **日亏损限制**：当日亏损超过 `maxDailyLossPct` 时，自动暂停所有交易
- **持仓限制**：达到 `maxPositions` 上限后拒绝新开仓
- **对冲保护**：同一品种已有 2 个同方向持仓时不再加仓；开反向仓时自动平掉原方向持仓
- **止损自动计算**：根据 ATR 和风险比例自动计算仓位大小和止损距离
- **市场状态检测**：市场关闭时自动跳过交易

---

## 项目结构

```
Trade212/
├── .env.example                    # 环境变量模板
├── .env                            # 实际环境变量（不要提交到 git）
├── package.json                    # 根工作区配置
├── packages/
│   ├── shared/                     # 共享类型和常量
│   │   └── src/types/              # TypeScript 接口定义
│   ├── server/                     # 后端服务
│   │   └── src/
│   │       ├── config.ts           # 环境变量加载与校验
│   │       ├── index.ts            # 主入口（初始化流程）
│   │       ├── api/                # Capital.com REST/WS 客户端
│   │       ├── data/               # 市场数据服务（内存 → SQLite → API）
│   │       ├── db/                 # 数据库初始化与 Schema
│   │       ├── engine/             # 交易引擎、信号处理、订单管理
│   │       ├── strategies/         # 7 个内置交易策略
│   │       ├── indicators/         # 技术指标计算
│   │       ├── risk/               # 风控管理器
│   │       ├── agent/              # AI Agent（调度、决策、优化）
│   │       ├── backtest/           # 回测引擎 + Greedy Optimizer
│   │       └── server/             # Express API + WebSocket 服务
│   └── client/                     # 前端 React 应用
│       └── src/
│           ├── charts/             # K 线图组件（lightweight-charts）
│           ├── components/         # UI 组件
│           ├── hooks/              # WebSocket Hook
│           └── store/              # Zustand 状态管理
└── packages/data/
    └── trading.db                  # SQLite 数据库（自动创建）
```

---

## API 文档

### 主要端点

#### 账户
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/account` | 账户信息 |
| GET | `/api/dashboard` | 仪表盘聚合数据 |
| GET | `/api/mode` | 当前运行模式 |

#### 交易
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/trade/manual` | 手动下单 |
| GET | `/api/positions` | 当前持仓 |
| DELETE | `/api/positions/:dealId` | 平仓 |
| PUT | `/api/positions/:dealId` | 修改止损/止盈 |
| GET | `/api/working-orders` | 挂单列表 |

#### 市场数据
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/prices/:epic` | K 线数据 `?resolution=MINUTE&from=...&to=...` |
| GET | `/api/markets/:epic` | 品种详情（杠杆、最小手数等） |
| GET | `/api/markets/search` | 搜索品种 `?term=gold` |

#### 策略
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/strategies` | 所有策略列表 |
| PUT | `/api/strategies/:id/exec-mode` | 设置执行模式 |
| GET | `/api/strategies/:id/params` | 获取参数 |
| PUT | `/api/strategies/:id/params` | 修改参数 |

#### 回测
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/backtest/:epic` | 单品种回测 |
| POST | `/api/backtest/report/all` | 全品种回测报告 |
| POST | `/api/backtest/greedy-optimize` | AI 参数优化 |

#### AI Agent
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/agent/config` | Agent 配置 |
| PUT | `/api/agent/config` | 修改配置 |
| POST | `/api/agent/trigger` | 手动触发决策 |
| GET | `/api/agent/decisions` | 决策历史 |

#### 风控
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/risk/config` | 风控配置 |
| PUT | `/api/risk/config` | 修改风控参数 |
| GET | `/api/risk/state` | 实时风控状态 |

#### 自选
| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/watchlist` | 自选列表 |
| POST | `/api/watchlist` | 添加品种 |
| DELETE | `/api/watchlist/:epic` | 移除品种 |

---

## 运行测试

```bash
npm run test
```

---

## 注意事项

- **首次使用建议 `CAPITAL_ENV=demo`** 模拟盘测试，确认策略和风控配置无误后再切换 live
- 切换品种时所有策略自动重置为 Disabled，需要手动重新启用
- AI Agent 需要 OpenAI API Key，未配置时 Agent 功能不可用
- 数据库文件 `trading.db` 首次启动时自动创建，包含所有表和索引
- WebSocket 端口 (7002) 需要和 REST API 端口 (7001) 同时可用
