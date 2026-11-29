/**
 * 收支与初始本金计算内核。浏览器、CLI、测试均使用这一份实现。
 *
 * 每月先对期初余额计息，再入账收入、扣除支出：
 *   B[x] = (1 + i) * B[x-1] + income[x] - expense[x]
 * 令 D[k] = Σ(x=1..k) (expense[x] - income[x]) / (1+i)^x。
 * 为确保每月不透支、期末余额至少为 z，最小本金为：
 *   P = max(0, max(k=1..n) D[k], D[n] + z / (1+i)^n)
 *
 * 收入为零时，退化为支出现值 + 目标余额现值。
 * 有未来收入时，不能直接使用期限末净现值：它可能漏掉早期的资金缺口。
 */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const V = node ? require('./validation.js') : root.CapitalValidation;
  const F = node ? require('./cashflows.js') : root.CapitalCashflows;
  const R = node ? require('./rates.js') : root.CapitalRates;
  const { nonnegative, finite, positiveInteger, timeline } = V;
  const defaultRates = Object.freeze([0.08, 1, 1.2, 1.4, 1.6, 1.8, 2, 2.2]);
  const legacyFields = Object.freeze(['annual_rate_percent', 'monthly_rate_percent', 'months', 'years', 'total_expense',
    'expense_present_value', 'terminal_present_value', 'terminal_balance', 'initial_capital']);
  const fields = Object.freeze([...legacyFields, 'start_age', 'expected_lifespan', 'end_age', 'lifespan_months',
    'monthly_expense', 'monthly_income', 'total_income', 'income_present_value', 'net_expense_present_value',
    'liquidity_present_value', 'projected_terminal_balance']);
  const cashflowFields = Object.freeze(['month', 'age', 'opening_balance', 'interest', 'income', 'expense',
    'net_expense', 'closing_balance']);

  /** 该底层函数接受小数利率：0.012 表示 1.2%；配置 annualRatePercent 则使用 1.2。 */
  const monthlyRate = R.monthlyRate;

  /**
   * 一次扫描所有期限，复杂度 O(月数 × 利率数)，不重复调用收支函数。
   * 每行的总余额是目标下限；projected_terminal_balance 是该最小本金的实算期末余额。
   */
  function calculateGrid(config = {}) {
    const time = timeline(config), terminal = nonnegative(config.terminalBalance ?? 0, '总余额');
    const sourceRates = config.annualRatesPercent ?? defaultRates;
    const sourceHorizons = config.horizons ?? Array.from({ length: time.lifespanMonths }, (_, index) => index + 1);
    if (!Array.isArray(sourceRates) || !sourceRates.length || !Array.isArray(sourceHorizons) || !sourceHorizons.length) {
      throw new Error('利率列表与期限列表不能为空，且须为数组');
    }
    const rates = [...new Set(sourceRates.map(R.annualPercent))];
    const horizons = [...new Set(sourceHorizons.map(value => positiveInteger(value, '总输出月数')))].sort((a, b) => a - b);
    const maximum = horizons[horizons.length - 1];
    timeline({ ...config, months: maximum });
    const requested = new Set(horizons), flows = F.monthlyCashflows(config, maximum);
    const totals = [{ expense: 0, income: 0 }];
    flows.forEach(flow => {
      const previous = totals[totals.length - 1];
      totals.push({ expense: nonnegative(previous.expense + flow.expense, '累计支出'),
        income: nonnegative(previous.income + flow.income, '累计收入') });
    });
    const results = [];
    rates.forEach(percent => {
      const rate = monthlyRate(percent / 100, config.rateMode ?? 'effective'), factor = Math.log1p(rate);
      let expensePv = 0, incomePv = 0, netPv = 0, liquidityPv = 0;
      flows.forEach(flow => {
        const month = flow.month, discount = Math.exp(-month * factor);
        if (discount === 0) throw new Error('利率与期限组合超出可计算的数值范围');
        expensePv = nonnegative(expensePv + flow.expense * discount, '支出现值');
        incomePv = nonnegative(incomePv + flow.income * discount, '收入现值');
        netPv = finite(netPv + flow.net_expense * discount, '净支出现值');
        liquidityPv = Math.max(liquidityPv, netPv);
        if (!requested.has(month)) return;
        const terminalPv = terminal * discount, principal = Math.max(0, liquidityPv, netPv + terminalPv);
        results.push({
          annual_rate_percent: percent, monthly_rate_percent: rate * 100, months: month, years: month / 12,
          total_expense: totals[month].expense, expense_present_value: expensePv, terminal_present_value: terminalPv,
          terminal_balance: terminal, initial_capital: nonnegative(principal, '总本金'),
          start_age: time.startAge, expected_lifespan: time.expectedLifespan, end_age: time.startAge + month / 12,
          lifespan_months: time.lifespanMonths, monthly_expense: flows[0].expense, monthly_income: flows[0].income,
          total_income: totals[month].income, income_present_value: incomePv, net_expense_present_value: netPv,
          liquidity_present_value: liquidityPv,
          projected_terminal_balance: nonnegative(Math.max(0, (principal - netPv) / discount), '期末实算余额'),
        });
      });
    });
    return results;
  }
  function calculate(config = {}) {
    return calculateGrid({ ...config, annualRatesPercent: [config.annualRatePercent ?? 1.2],
      horizons: [timeline(config).months] })[0];
  }

  /** 正向逐月模拟，用于余额轨迹、明细和本金可行性验证。中间不舍入到分。 */
  function simulateCashflow(initialCapital, config = {}) {
    let balance = nonnegative(initialCapital, '总本金');
    const rate = monthlyRate(R.annualPercent(config.annualRatePercent ?? 1.2) / 100, config.rateMode ?? 'effective');
    return F.monthlyCashflows(config).map(flow => {
      const opening = balance, interest = finite(opening * rate, '当月利息');
      balance = finite(opening + interest + flow.income - flow.expense, '期末余额');
      return { ...flow, opening_balance: opening, interest, closing_balance: balance };
    });
  }

  const api = { ...V, ...F, fields, legacyFields, cashflowFields, defaultRates, monthlyRate,
    calculateGrid, calculate, simulateCashflow };
  if (node) module.exports = api;
  else root.CapitalModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
