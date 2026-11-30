'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../..');
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} ≠ ${expected}`);
const cases = [
  [35, 85, 60, 65], [62, 85, 60, 65], [60, 85, 60, 65], [65, 85, 60, 65],
  [70, 85, 60, 65], [35, 60, 65, 65], [35, 65, 65, 65], [60, 64, 60, 65],
  [60, 65, 60, 65], [60, 66, 60, 65], [35, 85, 65, 60],
  [64.5, 66, 65, 65], [64.5, 66, 65, 65 + 1 / 12], [64.5, 66, 65, 65.5],
];
test('工资模板按实际退休与领取时间生成逐月收入，所有边界顺序可用', () => {
  for (const [startAge, expectedLifespan, retirementAge, pensionAge] of cases) {
    const config = { startAge, expectedLifespan, retirementAge, pensionAge,
      monthlyIncome: 8000, pensionIncome: 3200, template: 'salary' };
    const points = M.incomeTemplatePoints(config), flows = M.plan({ ...config, incomePoints: points }).flows;
    assert.equal(points[0][0], startAge); assert.equal(points.at(-1)[0], expectedLifespan);
    assert.equal(new Set(points.map(point => point[0])).size, points.length);
    flows.forEach((flow, index) => {
      const monthStart = startAge + index / 12;
      const expected = monthStart < retirementAge - 1e-9 ? 8000
        : monthStart >= Math.max(retirementAge, pensionAge) - 1e-9 ? 3200 : 0;
      close(flow.income, expected);
    });
  }
});
test('不足一年退休的逐年模板仍覆盖工作期，退休后再领取养老金', () => {
  for (const [template, amount] of [['growth', 8000], ['freelance', 10400], ['entrepreneur', 1600]]) {
    for (const remainingMonths of [1, 6, 12]) {
      const config = { startAge: 65 - remainingMonths / 12, expectedLifespan: 66,
        retirementAge: 65, pensionAge: 65, template };
      const result = M.plan({ ...config, incomePoints: M.incomeTemplatePoints(config) });
      result.flows.forEach((flow, index) => close(flow.income, index < remainingMonths ? amount : 3200));
    }
  }
});
test('全部收入模板支持短规划、已退休和年龄重合，不生成区间外或重复锚点', () => {
  for (const template of Object.keys(M.incomeTemplates)) {
    for (const [startAge, expectedLifespan, retirementAge, pensionAge] of cases) {
      const points = M.incomeTemplatePoints({ startAge, expectedLifespan, retirementAge, pensionAge, template });
      assert.ok(points.every(([age, value]) => age >= startAge && age <= expectedLifespan && value >= 0));
      assert.doesNotThrow(() => M.plan({ startAge, expectedLifespan, incomePoints: points }));
    }
  }
});
test('逐年模板生成范围受规划期限约束，保持实际工作曲线的插值', () => {
  const short = M.incomeTemplatePoints({ template: 'growth', startAge: 35, expectedLifespan: 35.5, retirementAge: 1e6 });
  close(short.at(-1)[1], 8200); // 第一年 5% 增长，半年时线性插值。
  assert.equal(short.length, 2);
  assert.throws(() => M.incomeTemplatePoints({ template: 'bad' }), /收入模板/);
  assert.throws(() => M.incomeTemplatePoints({ pensionIncome: -1 }), /非负数/);
});
