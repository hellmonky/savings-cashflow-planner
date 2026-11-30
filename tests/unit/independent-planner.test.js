'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { plan } = require('../..');

// 独立插值与收益换算，不使用生产代码的曲线、利率或现金流函数。
function at(points, age) {
  if (age <= points[0][0]) return points[0][1];
  for (let index = 1; index < points.length; index++) {
    if (age <= points[index][0]) {
      const [left, a] = points[index - 1], [right, b] = points[index];
      return ((right - age) * a + (age - left) * b) / (right - left);
    }
  }
  return points.at(-1)[1];
}
function monthlyInputs(config) {
  const months = Math.round((config.expectedLifespan - config.startAge) * 12);
  return Array.from({ length: months }, (_, index) => {
    const age = config.startAge + (index + 1) / 12, percent = at(config.ratePoints, age);
    return { income: at(config.incomePoints, age), expense: at(config.expensePoints, age),
      q: config.rateMode === 'nominal' ? 1 + percent / 1200 : (1 + percent / 100) ** (1 / 12) };
  });
}
function neededCapital(flows, target, scale = 1) {
  let needed = target;
  for (let index = flows.length - 1; index >= 0; index--) {
    const flow = flows[index];
    needed = Math.max(0, (needed + flow.expense * scale - flow.income) / flow.q);
  }
  return needed;
}
function solvent(result, target) {
  assert.equal(result.summary.status, 'ok');
  assert.equal(result.summary.meetsTarget, true);
  assert.ok(result.flows.every(flow => flow.closing_balance >= -.005));
  assert.ok(result.flows.at(-1).closing_balance >= target - .005);
}
test('固定随机种子的 600 组动态曲线：本金递推和预算二分分别独立对照', () => {
  let seed = 20261130;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let index = 0; index < 600; index++) {
    const months = 12 + Math.floor(random() * 589), start = 20 + Math.floor(random() * 30),
      end = start + months / 12;
    const ages = [start, start + (end - start) * .3, start + (end - start) * .6, end];
    const config = { startAge: start, expectedLifespan: end,
      rateMode: index % 2 ? 'nominal' : 'effective', terminalBalance: random() * 1000000,
      expensePoints: ages.map(age => [age, random() * 30000]),
      incomePoints: ages.map(age => [age, random() * 30000]),
      ratePoints: ages.map(age => [age, -10 + random() * 20]) };
    const flows = monthlyInputs(config), expected = neededCapital(flows, config.terminalBalance);
    const capital = plan(config);
    assert.ok(Math.abs(capital.summary.initialCapital - expected) / Math.max(1, expected) < 1e-8,
      `本金对照失败：第 ${index} 组`);
    solvent(capital, config.terminalBalance);

    const existing = neededCapital(flows, config.terminalBalance, 0) + 1 + random() * 2000000;
    const budget = plan({ ...config, mode: 'budget', initialCapital: existing });
    // 通过反向余额判定可行性，独立二分求最大倍数，不复用生产代码的折现约束解。
    let low = 0, high = 1;
    while (neededCapital(flows, config.terminalBalance, high) <= existing) high *= 2;
    for (let iteration = 0; iteration < 80; iteration++) {
      const mid = (low + high) / 2;
      if (neededCapital(flows, config.terminalBalance, mid) <= existing) low = mid;
      else high = mid;
    }
    assert.ok(Math.abs(budget.summary.expenseScale - low) / Math.max(1, low) < 1e-8,
      `预算对照失败：第 ${index} 组`);
    solvent(budget, config.terminalBalance);
  }
});
