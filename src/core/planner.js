/**
 * 完整寿命规划：反算本金 / 已有本金下的最大支出分配。
 * 每月以月底年龄在三条输入曲线上线性插值，先计息，再计收支。
 * d[x] = 1 / ∏(j=1..x)(1+i[j])；所有约束均折现到当前时点。
 * 本金 P = max(0, max Σ(E-I)d, Σ(E-I)d + 遗产*d[N])。
 * 预算模式把支出曲线视为相对权重 w，求最大公共倍数 s：
 * s <= (P+ΣI*d)/Σw*d（每个月），并额外满足期末遗产约束。
 * 因此不会以晚年的收入支付更早的账单。内部不按月舍入。
 */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const V = node ? require('./validation.js') : root.CapitalValidation;
  const C = node ? require('./curves.js') : root.CapitalCurves;
  const R = node ? require('./rates.js') : root.CapitalRates;
  const plannerFields = Object.freeze(['month', 'age', 'annual_rate_percent', 'monthly_rate_percent',
    'opening_balance', 'interest', 'income', 'expense', 'net_expense', 'closing_balance']);
  // 各时点均以元比较，最多容许半分的浮点残差；不随本金现值或分配权重放大。
  const BALANCE_TOLERANCE = .005;
  const numericalError = () => new Error('收益率、金额与期限组合超出可可靠计算的数值范围，请调整规划假设');
  function accumulator() {
    let sum = 0, compensation = 0;
    return value => {
      const adjusted = value - compensation, next = sum + adjusted;
      compensation = (next - sum) - adjusted;
      return (sum = V.finite(next, '累计现值'));
    };
  }
  // 与折现公式等价的反向递推，避免“支出现值减收入现值”的大数消减。
  function capitalNeeded(inputs, terminal, amplitude) {
    let needed = terminal;
    for (let index = inputs.length - 1; index >= 0; index--) {
      const input = inputs[index];
      needed = V.nonnegative(Math.max(0, (needed + input.weight * amplitude - input.income) /
        (1 + input.monthly_rate_percent / 100)), '所需存款');
    }
    return needed;
  }

  function simulate(inputs, initialCapital, amplitude, terminal) {
    let balance = initialCapital, totalExpense = 0, totalIncome = 0, totalInterest = 0;
    let minimumBalance = initialCapital, capitalCorrection = 0, expenseCorrection = 0;
    const flows = inputs.map((input, index) => {
      // 若现值的一次浮点舍入在该月会被放大到半分以上，不能承诺金额级的可靠结果。
      // 这里只使用实际收支和实际本金，预算模式的原始权重不参与精度判断。
      const resolution = Number.EPSILON * (initialCapital + input.incomePv + input.weightPv * amplitude) / input.discount;
      if (!Number.isFinite(resolution) || resolution > BALANCE_TOLERANCE) throw numericalError();
      const opening = balance, interest = V.finite(opening * (input.monthly_rate_percent / 100), '当月利息');
      const expense = V.nonnegative(input.weight * amplitude, '当月支出');
      balance = V.finite(opening + interest + input.income - expense, '期末余额');
      totalExpense = V.nonnegative(totalExpense + expense, '累计支出');
      totalIncome = V.nonnegative(totalIncome + input.income, '累计收入');
      totalInterest = V.finite(totalInterest + interest, '累计收益');
      minimumBalance = Math.min(minimumBalance, balance);
      const target = index === inputs.length - 1 ? terminal : 0;
      const shortfallPv = Math.max(0, target - balance) * input.discount;
      capitalCorrection = Math.max(capitalCorrection, shortfallPv);
      if (input.weightPv > 0) expenseCorrection = Math.max(expenseCorrection, shortfallPv / input.weightPv);
      return { month: input.month, age: input.age, annual_rate_percent: input.annual_rate_percent,
        monthly_rate_percent: input.monthly_rate_percent, opening_balance: opening, interest,
        income: input.income, expense, net_expense: expense - input.income, closing_balance: balance };
    });
    return { flows, totalExpense, totalIncome, totalInterest, minimumBalance,
      projectedTerminalBalance: balance, capitalCorrection, expenseCorrection,
      meetsTarget: balance >= terminal - BALANCE_TOLERANCE && minimumBalance >= -BALANCE_TOLERANCE };
  }

  function plan(config = {}) {
    const time = V.timeline({ ...config, months: undefined });
    const mode = V.choice(config.mode ?? 'capital', ['capital', 'budget'], '计算模式');
    const terminal = V.nonnegative(config.terminalBalance ?? 0, '目标遗产');
    const points = {};
    const defaults = { expense: config.monthlyExpense ?? 8000, income: config.monthlyIncome ?? 0,
      rate: config.annualRatePercent ?? 2 };
    for (const kind of ['expense', 'income', 'rate']) {
      points[kind] = C.normalizePoints(config[`${kind}Points`] ??
        [[time.startAge, defaults[kind]], [time.expectedLifespan, defaults[kind]]],
      time.startAge, time.expectedLifespan, kind);
    }
    // 预算仅依赖相对形状。以最大锚点归一化后求“元”的公共幅度，最后才转换回输入倍数。
    const normalization = mode === 'budget' ? Math.max(...points.expense.map(point => point[1])) || 1 : 1;
    const weights = points.expense.map(([age, value]) => [age, value / normalization]);
    const addIncomePv = accumulator(), addWeightPv = accumulator();
    let logDiscount = 0, incomePv = 0, expensePv = 0;
    let amplitude = Infinity, bindingMonth = null;
    const existing = mode === 'budget' ? V.nonnegative(config.initialCapital ?? 1000000, '已有存款') : 0;
    const inputs = Array.from({ length: time.months }, (_, index) => {
      const month = index + 1, age = time.startAge + month / 12;
      const annual = C.interpolateAge(points.rate, age);
      const monthly = R.monthlyRate(annual / 100, config.rateMode ?? 'effective');
      logDiscount -= Math.log1p(monthly);
      const discount = Math.exp(logDiscount);
      if (discount === 0 || !Number.isFinite(discount)) throw new Error('收益率与期限组合超出可计算的数值范围');
      const income = C.interpolateAge(points.income, age), weight = C.interpolateAge(weights, age);
      incomePv = addIncomePv(income * discount);
      expensePv = addWeightPv(weight * discount);
      if (mode === 'budget' && expensePv > 0) {
        const bound = (existing + incomePv) / expensePv;
        if (bound < amplitude) { amplitude = bound; bindingMonth = month; }
      }
      return { month, age, annual_rate_percent: annual, monthly_rate_percent: monthly * 100,
        income, weight, discount, incomePv, weightPv: expensePv };
    });
    const finalDiscount = inputs.at(-1).discount;
    let requiredCapital = capitalNeeded(inputs, terminal, normalization);
    const minimumWithoutExpenses = capitalNeeded(inputs, terminal, 0);
    const fundingGap = mode === 'budget' ? Math.max(0, minimumWithoutExpenses - existing) : 0;
    let status = 'ok';
    if (mode === 'budget') {
      // 零支出可行性按实际期末金额判断，避免把现值容差用于远期金额。
      const withoutExpenses = simulate(inputs, existing, 0, terminal);
      if (!withoutExpenses.meetsTarget) { status = 'infeasible'; amplitude = 0; bindingMonth = time.months; }
      else if (expensePv === 0) { status = 'empty_distribution'; amplitude = 0; }
      else {
        const bound = (existing + incomePv - terminal * finalDiscount) / expensePv;
        if (bound < amplitude) { amplitude = bound; bindingMonth = time.months; }
        amplitude = V.nonnegative(Math.max(0, amplitude), '支出分配金额');
      }
    } else amplitude = 1;
    let initialCapital = mode === 'capital' ? requiredCapital : existing;
    let actual = simulate(inputs, initialCapital, amplitude, terminal);
    // 有界的保守修正：增加本金或降低支出，修正后重新验证实际输出的逐月余额。
    for (let attempt = 0; status === 'ok' && attempt < 3; attempt++) {
      const correction = mode === 'capital' ? actual.capitalCorrection : actual.expenseCorrection;
      if (correction === 0) break;
      if (mode === 'capital') {
        initialCapital = V.nonnegative(initialCapital + correction +
          4 * Number.EPSILON * Math.max(initialCapital, correction), '所需存款');
        requiredCapital = initialCapital;
      } else {
        if (amplitude === 0) break;
        amplitude = Math.max(0, amplitude - correction - 4 * Number.EPSILON * amplitude);
      }
      actual = simulate(inputs, initialCapital, amplitude, terminal);
    }
    if (status !== 'infeasible' && !actual.meetsTarget) throw numericalError();
    const scale = V.nonnegative(amplitude / normalization, '支出分配倍数');
    const { flows, totalExpense, totalIncome, totalInterest, minimumBalance, projectedTerminalBalance } = actual;
    const summary = { mode, status, initialCapital, requiredCapital, fundingGap, bindingMonth,
      expenseScale: scale, averageExpense: totalExpense / time.months, firstExpense: flows[0].expense,
      totalExpense, totalIncome, totalInterest, terminalBalance: terminal, projectedTerminalBalance,
      minimumBalance, meetsTarget: status !== 'infeasible' && actual.meetsTarget,
      netExpensePresentValue: expensePv * amplitude - incomePv };
    return { timeline: time, points, expensePoints: weights.map(([age, value]) => [age, value * amplitude]), summary, flows };
  }
  const api = { plan, plannerFields };
  if (node) module.exports = api;
  else root.CapitalPlanner = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
