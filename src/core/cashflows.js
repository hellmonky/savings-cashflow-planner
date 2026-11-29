/**
 * 把支出与收入规则转为连续的逐月金额函数。
 * 月份从 1 开始；年龄曲线在月底年龄取值，工资/退休切换按月初年龄。
 * 全部金额使用元，收入应填写税后、实际可用于该账户的金额。
 */
(function (root) {
  'use strict';
  const V = typeof module !== 'undefined' && module.exports ? require('./validation.js') : root.CapitalValidation;
  const { nonnegative, finite, growthRate, choice, timeline } = V;

  /** 接受 "35:5000,60:6000" 或 [[35,5000],[60,6000]]，排序并拒绝重复年龄。 */
  function agePoints(value, name = '年龄曲线') {
    const points = typeof value === 'string' ? value.split(/[,，\n]+/).filter(item => item.trim()).map(item => {
      const parts = item.trim().split(/[:：]/);
      if (parts.length !== 2) throw new Error(`${name}锚点格式应为 年龄:月金额`);
      return parts;
    }) : value;
    if (!Array.isArray(points) || !points.length) throw new Error(`${name}不能为空`);
    const parsed = points.map(point => {
      if (!Array.isArray(point) || point.length !== 2) throw new Error(`${name}锚点格式应为 年龄:月金额`);
      return [nonnegative(point[0], '年龄锚点'), nonnegative(point[1], `${name}金额`)];
    }).sort((a, b) => a[0] - b[0]);
    if (new Set(parsed.map(point => point[0])).size !== parsed.length) throw new Error(`${name}年龄锚点不能重复`);
    return parsed;
  }

  /** 两锚点之间线性插值；超出范围保持最近端点金额。 */
  function interpolateAge(points, age) {
    if (age <= points[0][0]) return points[0][1];
    if (age >= points[points.length - 1][0]) return points[points.length - 1][1];
    let left = 0, right = points.length - 1;
    while (right - left > 1) {
      const middle = Math.floor((left + right) / 2);
      if (points[middle][0] <= age) left = middle; else right = middle;
    }
    const [a, amount] = points[left], [b, next] = points[right];
    return amount + (age - a) / (b - a) * (next - amount);
  }
  function ageFunction(startAge, points, scale = 1) {
    return month => interpolateAge(points, startAge + month / 12) * scale;
  }
  function growingFunction(base, growth) {
    const factor = Math.log1p(growth);
    return month => base * Math.exp((month - 1) * factor / 12);
  }

  function expenseFunction(config = {}) {
    if (config.expenseFunction !== undefined) {
      if (typeof config.expenseFunction !== 'function') throw new Error('expenseFunction 必须是函数');
      return config.expenseFunction;
    }
    const mode = choice(config.expenseMode ?? 'fixed', ['fixed', 'growth', 'age'], '支出方式');
    if (mode === 'age') {
      return ageFunction(timeline(config).startAge,
        agePoints(config.agePoints ?? '35:5000,60:6000,85:9000', '年龄支出曲线'),
        nonnegative(config.expenseScale ?? 1, '支出比例'));
    }
    return growingFunction(nonnegative(config.monthlyExpense ?? 5000, '月支出'),
      mode === 'growth' ? growthRate(config.growthPercent ?? 0, '年支出增长率') : 0);
  }

  function incomeFunction(config = {}) {
    if (config.incomeFunction !== undefined) {
      if (typeof config.incomeFunction !== 'function') throw new Error('incomeFunction 必须是函数');
      return config.incomeFunction;
    }
    const mode = choice(config.incomeMode ?? 'none', ['none', 'fixed', 'retirement', 'age'], '收入方式');
    if (mode === 'none') return () => 0;
    const { startAge } = timeline(config);
    if (mode === 'age') return ageFunction(startAge,
      agePoints(config.incomeAgePoints ?? '35:12000,60:6000,85:6000', '年龄收入曲线'));
    const base = nonnegative(config.monthlyIncome ?? 0, '月收入');
    if (mode === 'fixed') return () => base;
    const retirementAge = nonnegative(config.retirementAge ?? 60, '退休年龄');
    const pension = nonnegative(config.pensionIncome ?? 0, '退休后月收入');
    const salary = growingFunction(base, growthRate(config.incomeGrowthPercent ?? 0, '工资年增长率'));
    // 例如从 35 岁开始，前 300 月领工资；第 301 月月初已满 60 岁，开始领退休收入。
    return month => startAge + (month - 1) / 12 < retirementAge - 1e-10 ? salary(month) : pension;
  }

  /** 自定义函数只求值一次；每个扫描利率/期限复用相同的现金流。 */
  function values(fn, months, name) {
    return Array.from({ length: months }, (_, index) => nonnegative(fn(index + 1), `第 ${index + 1} 月${name}`));
  }
  function expenseValues(config = {}, months = timeline(config).months) {
    timeline({ ...config, months });
    return values(expenseFunction(config), months, '支出');
  }
  function monthlyCashflows(config = {}, months = timeline(config).months) {
    const time = timeline({ ...config, months });
    const expenses = values(expenseFunction(config), months, '支出');
    const incomes = values(incomeFunction(config), months, '收入');
    return expenses.map((expense, index) => ({
      month: index + 1, age: time.startAge + (index + 1) / 12,
      expense, income: incomes[index], net_expense: finite(expense - incomes[index], '净支出'),
    }));
  }

  const api = { agePoints, interpolateAge, expenseFunction, incomeFunction, expenseValues, monthlyCashflows };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CapitalCashflows = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
