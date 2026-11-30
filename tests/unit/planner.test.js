/** 动态收益率与两种求解方向，用独立反向递推和正向约束验证。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../..');
const close = (a, b) => assert.ok(Math.abs(a - b) <= Math.max(1e-5, Math.abs(b) * 1e-10), `${a} ≠ ${b}`);
function backward(flows, target) {
  let needed = target;
  for (let index = flows.length - 1; index >= 0; index--) {
    const flow = flows[index];
    const q = 1 + flow.monthly_rate_percent / 100;
    needed = Math.max(0, (needed + flow.expense - flow.income) / q);
  }
  return needed;
}
test('动态收益率、不同年龄收入支出与独立反向递推一致', () => {
  for (const startAge of [35, 40.5, 60]) for (const rateMode of ['effective', 'nominal']) {
    const config = { startAge, expectedLifespan: 85, terminalBalance: 300000, rateMode,
      expensePoints: [[20, 5000], [50, 10000], [65, 12000], [100, 15000]],
      incomePoints: [[20, 8000], [60, 20000], [60 + 1 / 12, 3000], [100, 4000]],
      ratePoints: [[20, 3], [50, 5], [55, -8], [60, 2], [80, 0], [100, 1]] };
    const result = M.plan(config), s = result.summary;
    close(s.initialCapital, backward(result.flows, config.terminalBalance));
    assert.ok(s.meetsTarget); assert.ok(result.flows.every(flow => flow.closing_balance >= -1e-5));
    assert.equal(result.points.rate[0][0], startAge); assert.equal(result.points.rate.at(-1)[0], 85);
    assert.equal(result.flows.at(-1).age, 85);
    if (startAge < 60) assert.ok(result.flows.some(flow => flow.annual_rate_percent < 0));
    if (s.initialCapital > 1) {
      let balance = s.initialCapital - .01, broke = false;
      for (const flow of result.flows) {
        balance = balance * (1 + flow.monthly_rate_percent / 100) + flow.income - flow.expense;
        if (balance < -1e-5) broke = true;
      }
      assert.ok(broke || balance < config.terminalBalance - 1e-5);
    }
  }
});
test('固定曲线结果保持原有年金与收入现值公式', () => {
  for (const percent of [-12, 0, 1.2, 12]) {
    const config = { startAge: 35, expectedLifespan: 85, annualRatePercent: percent,
      monthlyExpense: 8000, monthlyIncome: 3000, incomeMode: 'fixed', terminalBalance: 100000 };
    const result = M.plan(config), legacy = M.calculate(config);
    close(result.summary.initialCapital, legacy.initial_capital);
    close(result.summary.projectedTerminalBalance, legacy.projected_terminal_balance);
    assert.ok(result.summary.meetsTarget);
  }
});
test('已有存款求最大月支出，零利率公式和不同年龄的分配比例', () => {
  const config = { mode: 'budget', startAge: 35, expectedLifespan: 85, initialCapital: 3100000,
    terminalBalance: 100000, annualRatePercent: 0, monthlyExpense: 8000 };
  const result = M.plan(config);
  close(result.summary.averageExpense, 5000);
  close(result.summary.projectedTerminalBalance, 100000);
  assert.ok(result.summary.meetsTarget); assert.equal(result.summary.bindingMonth, 600);
  const shape = M.plan({ ...config, expensePoints: [[35, 8000], [60, 4000], [85, 12000]] });
  close(shape.summary.totalExpense, 3000000);
  close(shape.expensePoints[1][1] / shape.expensePoints[0][1], .5);
  close(shape.expensePoints[2][1] / shape.expensePoints[0][1], 1.5);
  assert.ok(shape.summary.meetsTarget);
});
test('预算模式含波动/负收益、未来收入与过程约束，增加支出必然破坏可行性', () => {
  const cases = [
    { startAge: 35, expectedLifespan: 85, initialCapital: 1500000, terminalBalance: 200000,
      expensePoints: [[35, 8000], [45, 12000], [65, 5000], [85, 10000]],
      incomePoints: [[35, 0], [40, 0], [40 + 1 / 12, 14000], [60, 14000], [60 + 1 / 12, 4000], [85, 4000]],
      ratePoints: [[35, 4], [50, -5], [60, 3], [85, 1]] },
    { startAge: 35, expectedLifespan: 36, initialCapital: 100, terminalBalance: 0, annualRatePercent: 0,
      expensePoints: [[35, 100], [36, 100]], incomePoints: [[35, 0], [35 + 1 / 12, 0], [35 + 2 / 12, 10000], [36, 0]] },
  ];
  for (const config of cases) {
    const result = M.plan({ ...config, mode: 'budget' });
    assert.equal(result.summary.status, 'ok'); assert.ok(result.summary.meetsTarget);
    close(backward(result.flows, config.terminalBalance), config.initialCapital);
    let balance = config.initialCapital, broken = false;
    for (const flow of result.flows) {
      balance = balance * (1 + flow.monthly_rate_percent / 100) + flow.income - flow.expense * (1 + 1e-5);
      if (balance < -1e-6) broken = true;
    }
    assert.ok(broken || balance < config.terminalBalance - 1e-6);
  }
  const early = M.plan({ ...cases[1], mode: 'budget' });
  assert.equal(early.summary.bindingMonth, 1); close(early.summary.averageExpense, 100);
  assert.ok(early.summary.projectedTerminalBalance > 10000); // 遗产是下限，过程约束可能先绑定。
});
test('预算不足、全零权重、零资金与收入盈余不会产生 Infinity 或伪可行结果', () => {
  const common = { mode: 'budget', startAge: 35, expectedLifespan: 36, annualRatePercent: 0 };
  const impossible = M.plan({ ...common, initialCapital: 100, terminalBalance: 200, monthlyExpense: 5000 });
  assert.equal(impossible.summary.status, 'infeasible'); close(impossible.summary.fundingGap, 100);
  assert.equal(impossible.summary.totalExpense, 0); assert.equal(impossible.summary.meetsTarget, false);
  close(impossible.summary.projectedTerminalBalance, 100);
  const empty = M.plan({ ...common, initialCapital: 1000, monthlyExpense: 0 });
  assert.equal(empty.summary.status, 'empty_distribution'); assert.equal(empty.summary.expenseScale, 0);
  const zero = M.plan({ ...common, initialCapital: 0 });
  assert.equal(zero.summary.status, 'ok'); assert.equal(zero.summary.averageExpense, 0);
  const surplus = M.plan({ ...common, initialCapital: 0, monthlyIncome: 8000, monthlyExpense: 1 });
  close(surplus.summary.averageExpense, 8000); assert.ok(surplus.summary.meetsTarget);
});
test('年龄范围裁剪插值与延长保持原锚点，曲线输入校验严格', () => {
  assert.deepEqual(M.normalizePoints([[35, 100], [60, 200], [85, 300]], 40, 80), [[40, 120], [60, 200], [80, 280]]);
  assert.deepEqual(M.normalizePoints([[35, 100], [60, 200], [85, 300]], 30, 90),
    [[30, 100], [35, 100], [60, 200], [85, 300], [90, 300]]);
  const oneMonth = M.plan({ startAge: 35, expectedLifespan: 35 + 1 / 12 });
  assert.equal(oneMonth.flows.length, 1);
  for (const config of [{ mode: 'bad' }, { ratePoints: [[35, -100], [85, 2]] },
    { incomePoints: [[35, -1], [85, 2]] }, { expensePoints: [[35, 1], [35, 2]] },
    { expensePoints: [[35, 1]] }, { ratePoints: [[35, ''], [85, 2]] }, { mode: 'budget', initialCapital: -1 }]) {
    assert.throws(() => M.plan(config));
  }
  assert.throws(() => M.plan({ annualRatePercent: Number.MAX_VALUE }), /范围|有限数/);
});
test('按周期补点保持曲线形状，默认每季，逐月锚点可被校验、裁剪与完整计算', () => {
  const sparse = [[35, 8000], [60, 9000], [85, 12000]];
  const quarterly = M.addPeriodPoints(sparse), dense = M.addPeriodPoints(sparse, undefined, undefined, 1);
  assert.equal(M.MAX_POINTS, M.MAX_MONTHS + 1);
  assert.equal(quarterly.length, 201); // 起点 + 200 个季度
  assert.deepEqual(quarterly[0], [35, 8000]); assert.deepEqual(quarterly.at(-1), [85, 12000]);
  assert.deepEqual(quarterly[1], [35.25, 8000 + 1000 * 3 / 300]);
  assert.equal(M.addPeriodPoints(sparse, undefined, undefined, 12).length, 51); // 每年
  assert.deepEqual(quarterly.filter(point => point[0] === 60), [[60, 9000]]); // 已有锚点保留且不重复
  assert.deepEqual(M.addPeriodPoints(quarterly), quarterly); // 幂等
  assert.equal(dense.length, 601);
  // 锚点年龄与逐月计算使用的月底年龄是同一个值，每个锚点就是该月的实际取值。
  assert.equal(dense[1][0], 35 + 1 / 12); close(dense[1][1], 8000 + 1000 / 300);
  const partial = M.addPeriodPoints(sparse, 50, 60); // 50～60 岁共 40 个季度，加上原有 3 个锚点
  assert.equal(partial.length, 43);
  assert.deepEqual(partial[1], [50, 8000 + 1000 * 15 / 25]); assert.deepEqual(partial.at(-2), [60, 9000]);
  assert.ok(partial.every((point, index) => !index || point[0] > partial[index - 1][0]));
  const config = { startAge: 35, expectedLifespan: 85, terminalBalance: 100000,
    incomePoints: [[35, 0], [85, 0]], ratePoints: [[35, 2], [85, 2]] };
  const before = M.plan({ ...config, expensePoints: sparse });
  for (const points of [quarterly, dense]) {
    const after = M.plan({ ...config, expensePoints: points });
    close(after.summary.initialCapital, before.summary.initialCapital);
    after.flows.forEach((flow, index) => close(flow.expense, before.flows[index].expense));
  }
  const clipped = M.normalizePoints(dense, 40, 80);
  assert.equal(clipped.length, 481); close(clipped[0][1], 8200); assert.deepEqual(clipped.at(-1), [80, 11400]);
  const longest = M.addPeriodPoints([[35, 1], [135, 1]], undefined, undefined, 1);
  assert.equal(longest.length, 1201);
  assert.doesNotThrow(() => M.plan({ startAge: 35, expectedLifespan: 135, expensePoints: longest }));
  assert.throws(() => M.parsePoints([...longest, [135.5, 1]]), /锚点/);
  assert.throws(() => M.addPeriodPoints(sparse, -1), /非负数/);
  for (const step of [0, 2.5, -3]) assert.throws(() => M.addPeriodPoints(sparse, undefined, undefined, step), /正整数|非负数/);
});

test('预算可行性和实际支出不随输入权重的数量级改变', () => {
  const base = { mode: 'budget', startAge: 35, expectedLifespan: 36,
    annualRatePercent: 0, initialCapital: 100, terminalBalance: 200 };
  for (const monthlyExpense of [1e-100, 1, 1e11, 1e100]) {
    const result = M.plan({ ...base, monthlyExpense }).summary;
    assert.equal(result.status, 'infeasible');
    assert.equal(result.meetsTarget, false);
    assert.equal(result.fundingGap, 100);
    assert.equal(result.projectedTerminalBalance, 100);
  }
  const points = [[35, 1], [35.5, .2], [36, 1.5]];
  const reference = M.plan({ ...base, initialCapital: 10000, expensePoints: points });
  for (const factor of [1e-100, 1e-11, 1e11, 1e100]) {
    const result = M.plan({ ...base, initialCapital: 10000, expensePoints: points.map(([age, value]) => [age, value * factor]) });
    assert.equal(result.summary.status, reference.summary.status);
    assert.equal(result.summary.meetsTarget, true);
    result.flows.forEach((flow, index) => close(flow.expense, reference.flows[index].expense));
  }
});
test('长期亏损与极小现值缺口不能伪装为达到遗产目标', () => {
  for (const annualRatePercent of [-40, -50, 100]) {
    const result = M.plan({ mode: 'budget', startAge: 35, expectedLifespan: 85,
      annualRatePercent, initialCapital: annualRatePercent > 0 ? 0 : 300000, terminalBalance: 100000 }).summary;
    assert.equal(result.status, 'infeasible');
    assert.equal(result.meetsTarget, false);
    assert.ok(result.fundingGap > 0);
    assert.ok(result.projectedTerminalBalance < 100000);
  }
});
test('长周期正常复利修正浮点残差，正常结果与实际余额约束一致', () => {
  for (const mode of ['capital', 'budget']) for (const terminalBalance of [0, 100000]) {
    const result = M.plan({ mode, startAge: 20, expectedLifespan: 120,
      annualRatePercent: 12, initialCapital: 300000, terminalBalance, monthlyExpense: 8000 });
    assert.equal(result.summary.status, 'ok');
    assert.equal(result.summary.meetsTarget, true);
    assert.ok(result.flows.every(flow => flow.closing_balance >= -.005));
    assert.ok(result.flows.at(-1).closing_balance >= terminalBalance - .005);
    close(backward(result.flows, terminalBalance), result.summary.initialCapital);
  }
});
test('复利使金额精度失真时明确拒绝求解，不返回会透支的正常预算', () => {
  for (const mode of ['capital', 'budget']) {
    assert.throws(() => M.plan({ mode, startAge: 35, expectedLifespan: 85,
      annualRatePercent: 100, initialCapital: 300000, terminalBalance: 100000, monthlyExpense: 8000 }),
    /可可靠计算的数值范围/);
  }
});
