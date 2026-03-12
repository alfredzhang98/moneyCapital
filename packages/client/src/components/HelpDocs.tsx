import React, { useState } from 'react';

const SECTIONS = [
  {
    title: '模式说明',
    content: [
      { term: '回测模式', desc: '使用历史数据测试策略效果，不进行真实交易。从 Capital.com API 拉取历史K线数据并缓存到本地。' },
      { term: '模拟盘 (Paper)', desc: '连接 Capital.com Demo API，使用真实市场数据，但不花真钱。适合验证策略在实际市场条件下的表现。' },
      { term: '实盘 (Live)', desc: '连接 Capital.com Live API，使用真实资金交易。请确保已设置好风控参数后再开启！' },
    ],
  },
  {
    title: '风控参数',
    content: [
      { term: '单笔风险 % (Risk Per Trade)', desc: '每笔交易最多亏损账户净值的百分比。例如 1% 表示账户有 £1000 时，每笔最多亏 £10。推荐 1-2%。' },
      { term: '每日最大亏损 % (Max Daily Loss)', desc: '当日累计亏损达到此百分比后，系统自动停止开新仓（熔断机制）。不会自动平仓。推荐 3-5%。' },
      { term: '最大同时持仓 (Max Positions)', desc: '同一时间最多持有的仓位数。避免过度暴露风险。' },
      { term: '最小盈亏比 R:R (Min Reward:Risk)', desc: '潜在盈利与潜在亏损的最低比率。例如 1.5 表示预期盈利至少是风险的 1.5 倍才会下单。' },
      { term: '冷却期 (Cooldown)', desc: '亏损一笔后等待多少秒才允许下一笔交易，防止情绪化连续亏损。' },
      { term: '仓位计算公式', desc: 'position_size = (账户净值 × 风险%) ÷ 止损距离。系统自动根据止损位计算合适的下单量。' },
    ],
  },
  {
    title: '技术指标',
    content: [
      { term: 'RSI (相对强弱指数)', desc: '衡量价格涨跌力度。RSI > 70 表示超买（可能下跌），RSI < 30 表示超卖（可能上涨）。周期默认 14。' },
      { term: 'MACD (移动平均收敛发散)', desc: '趋势动量指标。MACD 线上穿信号线（金叉）→ 做多信号；下穿（死叉）→ 做空信号。柱状图显示动量强度。' },
      { term: '布林带 (Bollinger Bands)', desc: '由中轨（20日均线）和上下轨（±2标准差）组成的价格通道。价格触及上轨可能回落，触及下轨可能反弹。带宽收窄表示即将突破。' },
      { term: 'EMA (指数移动平均线)', desc: 'EMA(9) 短期趋势，EMA(21) 中期趋势，EMA(50) 长期趋势。短期 EMA 上穿长期 EMA 为看多信号，反之看空。' },
      { term: 'ATR (真实波幅)', desc: '衡量市场波动性的指标。ATR 越大表示波动越剧烈。常用于计算止损距离（如 1.5x ATR）和仓位大小。' },
    ],
  },
  {
    title: '交易策略',
    content: [
      { term: '均值回归 (Mean Reversion)', desc: '价格快速偏离均值后倾向于回归。当价格急速上涨到前一根K线高点附近时做空，急速下跌到低点附近时做多。' },
      { term: 'RSI 反转', desc: 'RSI 从超卖区（<30）回穿 30 时做多，从超买区（>70）回穿 70 时做空。止损用 1.5 倍 ATR。' },
      { term: '布林带反弹', desc: '价格触及布林带下轨做多，触及上轨做空。当带宽过窄（挤压）时不交易，因为可能突破。' },
      { term: 'MACD 交叉', desc: 'MACD 线上穿信号线且柱状图连续递增时做多，下穿且递减时做空。过滤零轴附近的噪音信号。' },
      { term: 'EMA 剥头皮', desc: 'EMA(9) 上穿 EMA(21) 做多，下穿做空。只做 EMA(50) 方向的交易（趋势过滤）。极紧止损 0.5 倍 ATR。' },
    ],
  },
  {
    title: 'AI Agent',
    content: [
      { term: '定时模式 (Periodic)', desc: '每隔设定的分钟数（默认20分钟）自动分析市场数据并给出交易建议。适合不想一直盯盘的用户。' },
      { term: '手动模式 (Manual)', desc: '只在点击"立即决策"按钮时才触发一次 AI 分析。其他时间静默。适合想要自主控制的用户。' },
      { term: '全自动模式 (Auto)', desc: 'AI 根据市场状况自主决定何时分析和下单。每分钟检查一次市场条件，在发现机会时才行动。' },
      { term: '置信度 (Confidence)', desc: 'AI 对其决策的信心程度（0-100%）。置信度越高，信号越可靠。系统会结合风控规则决定是否执行。' },
    ],
  },
];

export const HelpDocs: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const [activeSection, setActiveSection] = useState(0);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div
        className="bg-dark-400 rounded-xl border border-panel w-[800px] max-h-[80vh] flex overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sidebar */}
        <div className="w-48 bg-dark-500 border-r border-panel p-3 flex-shrink-0">
          <h2 className="text-sm font-bold text-white mb-3">帮助文档</h2>
          {SECTIONS.map((section, i) => (
            <button
              key={i}
              onClick={() => setActiveSection(i)}
              className={`w-full text-left px-3 py-2 text-xs rounded mb-1 transition-colors ${
                activeSection === i ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white hover:bg-dark-300'
              }`}
            >
              {section.title}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 p-6 overflow-y-auto">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-bold text-white">{SECTIONS[activeSection].title}</h3>
            <button onClick={onClose} className="text-gray-500 hover:text-white text-xl leading-none">&times;</button>
          </div>

          <div className="space-y-4">
            {SECTIONS[activeSection].content.map((item, i) => (
              <div key={i} className="bg-dark-500 rounded-lg p-4">
                <dt className="text-sm font-semibold text-indigo-400 mb-1">{item.term}</dt>
                <dd className="text-xs text-gray-300 leading-relaxed">{item.desc}</dd>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
