/**
 * Node.js 标准库测试。用年金解析式、独立反向余额递推验证模型。
 * 不依赖另一套计算语言，也不依赖任何 npm 包。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../..');
const CLI = require('../../src/cli/index.js');
const CSV = require('../../src/io/csv.js');
const close = (actual, expected, tolerance = 1e-5) =>
  assert.ok(Math.abs(actual - expected) <= Math.max(tolerance, Math.abs(expected) * 1e-10), `${actual} ≠ ${expected}`);

test('年龄决定剩余月份；月份和月底年龄对齐，允许更短方案', () => {
  const row = M.calculate();
  assert.equal(row.start_age, 35); assert.equal(row.expected_lifespan, 85);
  assert.equal(row.months, 600); assert.equal(row.end_age, 85);
  assert.equal(M.calculate({ startAge: 35, expectedLifespan: 80 }).months, 540);
  assert.equal(M.calculate({ startAge: 35.5, expectedLifespan: 80 }).months, 534);
  assert.equal(M.calculate({ startAge: 35, expectedLifespan: 35 + 1 / 12 }).months, 1);
  assert.equal(M.calculate({ months: 12 }).end_age, 36);
  assert.equal(M.calculateGrid().length, 4800);
  const flows = M.simulateCashflow(row.initial_capital);
  close(flows[0].age, 35 + 1 / 12); assert.equal(flows.at(-1).age, 85);
});

test('零利率与固定支出年金公式，包括目标余额与名义利率', () => {
  for (const amount of [0, 5000, 8000, 10000, 15000, 20000]) {
    for (const percent of [0, 0.08, 1.2, 12]) {
      for (const rateMode of ['effective', 'nominal']) {
        const config = { monthlyExpense: amount, months: 480, terminalBalance: 100000, annualRatePercent: percent, rateMode };
        const rate = rateMode === 'effective' ? (1 + percent / 100) ** (1 / 12) - 1 : percent / 1200;
        const expected = rate === 0 ? amount * 480 + 100000
          : amount * (1 - (1 + rate) ** -480) / rate + 100000 * (1 + rate) ** -480;
        close(M.calculate(config).initial_capital, expected);
      }
    }
  }
});

test('收入覆盖支出时本金为零，期末余额可高于目标下限', () => {
  const config = { annualRatePercent: 0, months: 12, monthlyExpense: 5000, incomeMode: 'fixed',
    monthlyIncome: 8000, terminalBalance: 10000 };
  const row = M.calculate(config);
  assert.equal(row.initial_capital, 0); assert.equal(row.total_income, 96000);
  assert.equal(row.projected_terminal_balance, 36000);
  assert.ok(M.simulateCashflow(0, config).every(flow => flow.closing_balance >= 0));
});

test('未来收入不能覆盖更早的透支，过程资金需求决定最小本金', () => {
  for (const percent of [0, 12]) {
    const config = { months: 2, annualRatePercent: percent, expenseFunction: month => month === 1 ? 100 : 0,
      incomeFunction: month => month === 2 ? 1000 : 0 };
    const row = M.calculate(config), q = (1 + percent / 100) ** (1 / 12);
    close(row.initial_capital, 100 / q);
    close(row.liquidity_present_value, 100 / q);
    assert.ok(row.net_expense_present_value < 0);
    close(M.simulateCashflow(row.initial_capital, config)[0].closing_balance, 0);
    close(M.simulateCashflow(row.initial_capital, config)[1].closing_balance, 1000);
    assert.ok(M.simulateCashflow(row.initial_capital - .01, config)[0].closing_balance < 0);
  }
});

test('工资在退休边界切换，已退休者从首月领退休收入，工资可增长', () => {
  const config = { incomeMode: 'retirement', monthlyIncome: 12000, retirementAge: 60,
    pensionIncome: 3000, incomeGrowthPercent: 0 };
  const flows = M.monthlyCashflows(config);
  assert.equal(flows[299].age, 60); assert.equal(flows[299].income, 12000);
  assert.equal(flows[300].income, 3000);
  assert.equal(flows.reduce((sum, flow) => sum + flow.income, 0), 4500000);
  assert.equal(M.monthlyCashflows({ ...config, startAge: 65 })[0].income, 3000);
  close(M.monthlyCashflows({ ...config, incomeGrowthPercent: 10 })[12].income, 13200);
});

test('年龄收入/支出插值、端点、曲线倍数与首月增长口径', () => {
  const config = { startAge: 35, months: 24, expenseMode: 'age', agePoints: [[37, 3600], [35, 1200]],
    expenseScale: 2, incomeMode: 'age', incomeAgePoints: [[35, 2400], [36, 0]] };
  const flows = M.monthlyCashflows(config);
  close(flows[0].expense, 2600); close(flows[0].income, 2200);
  assert.equal(flows[11].expense, 4800); assert.equal(flows[11].income, 0);
  assert.equal(flows[23].expense, 7200); assert.equal(flows[23].income, 0);
  const growth = M.expenseValues({ expenseMode: 'growth', monthlyExpense: 8000, growthPercent: 2 }, 13);
  assert.equal(growth[0], 8000); close(growth[12], 8160);
  assert.equal(M.interpolateAge([[35, 100], [60, 200]], 0), 100);
  assert.equal(M.interpolateAge([[35, 100], [60, 200]], 90), 200);
});

test('多种收支方案与独立反向递推一致，正向余额每月可行且本金最小', () => {
  const scenarios = [
    { monthlyExpense: 8000 },
    { monthlyExpense: 8000, expenseMode: 'growth', growthPercent: 2 },
    { expenseMode: 'growth', monthlyExpense: 10000, growthPercent: -20 },
    { expenseMode: 'age', agePoints: [[35, 5000], [60, 6000], [85, 9000]] },
    { monthlyExpense: 8000, incomeMode: 'retirement', monthlyIncome: 12000, retirementAge: 60, pensionIncome: 3000 },
    { monthlyExpense: 15000, incomeMode: 'retirement', monthlyIncome: 12000, incomeGrowthPercent: 2, pensionIncome: 10000 },
    { expenseMode: 'age', incomeMode: 'age', incomeAgePoints: [[35, 10000], [60, 5000], [85, 8000]] },
    { expenseFunction: month => month % 12 === 0 ? 100000 : 0, incomeFunction: month => month % 12 === 1 ? 90000 : 0 },
  ];
  for (const scenario of scenarios) for (const percent of [0, 1.2, 12]) for (const rateMode of ['effective', 'nominal']) {
    const config = { ...scenario, annualRatePercent: percent, rateMode, terminalBalance: 50000 };
    const flows = M.monthlyCashflows(config), q = rateMode === 'effective' ? (1 + percent / 100) ** (1 / 12) : 1 + percent / 1200;
    let needed = config.terminalBalance;
    // 独立反向余额递推：每个月必须有足够余额供下个月，且不能借入资金。
    for (let index = flows.length - 1; index >= 0; index--) {
      needed = Math.max(0, (needed + flows[index].expense - flows[index].income) / q);
    }
    const row = M.calculate(config); close(row.initial_capital, needed);
    const forward = M.simulateCashflow(row.initial_capital, config);
    assert.ok(forward.every(flow => flow.closing_balance >= -1e-5));
    assert.ok(forward.at(-1).closing_balance >= config.terminalBalance - 1e-5);
    close(forward.at(-1).closing_balance, row.projected_terminal_balance);
    if (row.initial_capital > .01) {
      const insufficient = M.simulateCashflow(row.initial_capital - .01, config);
      assert.ok(insufficient.some(flow => flow.closing_balance < -1e-6) ||
        insufficient.at(-1).closing_balance < config.terminalBalance - 1e-6);
    }
  }
});

test('自定义收支函数按月份各求值一次，期限与利率去重', () => {
  let expenseCalls = 0, incomeCalls = 0;
  const rows = M.calculateGrid({ horizons: [12, 1, 12], annualRatesPercent: [0, 1.2, 1.2],
    expenseFunction: () => { expenseCalls++; return 5000; },
    incomeFunction: () => { incomeCalls++; return 1000; } });
  assert.equal(expenseCalls, 12); assert.equal(incomeCalls, 12); assert.equal(rows.length, 4);
});

test('CSV 新旧格式、负净现值、BOM、引号与非法数据', () => {
  const rows = M.calculateGrid({ horizons: [1, 12], annualRatesPercent: [0, 1.2], incomeMode: 'fixed', monthlyIncome: 8000 });
  const parsed = CSV.parse(CSV.stringify(rows));
  parsed.forEach((row, index) => M.fields.forEach(field => close(row[field], rows[index][field])));
  const legacy = M.calculateGrid({ horizons: [1, 12], annualRatesPercent: [0] });
  assert.equal(CSV.parse(CSV.stringify(legacy, M.legacyFields)).length, 2);
  assert.equal(CSV.parse(CSV.stringify([M.calculate({ startAge: 35, expectedLifespan: 35 + 1 / 12 })]))[0].months, 1);
  const quoted = CSV.stringify(legacy).replaceAll(',', '","').replaceAll('\r\n', '"\r\n"').slice(0, -1);
  assert.equal(CSV.parse('"' + quoted.replace(/^\uFEFF/, '')).length, 2);
  assert.throws(() => CSV.parse(CSV.stringify([rows[0], rows[0]])), /重复/);
  assert.throws(() => CSV.parse(CSV.stringify([{ ...rows[0], initial_capital: 100 }])), /本金关系/);
  assert.throws(() => CSV.parse(CSV.stringify([{ ...rows[0], end_age: 99 }])), /年龄与期限/);
  const incompleteFields = M.fields.filter(field => field !== 'total_income');
  assert.throws(() => CSV.parse(CSV.stringify(rows, incompleteFields)), /缺少字段/);
});

test('拒绝非法年龄、收支、利率、月份、空值与非有限数', () => {
  const cases = [{ startAge: -1 }, { expectedLifespan: 35 }, { expectedLifespan: 35.01 }, { months: 601 },
    { startAge: 35, expectedLifespan: 136 }, { months: 0 }, { months: 1.5 }, { monthlyExpense: -1 },
    { monthlyExpense: '' }, { startAge: ' ' }, { monthlyExpense: true }, { monthlyExpense: [] },
    { annualRatePercent: -100 }, { annualRatePercent: Infinity }, { terminalBalance: -1 }, { rateMode: 'bad' },
    { expenseMode: 'growth', growthPercent: -100 }, { incomeMode: 'bad' },
    { incomeMode: 'fixed', monthlyIncome: -1 }, { incomeMode: 'retirement', retirementAge: -1 },
    { incomeMode: 'retirement', pensionIncome: -1 }, { incomeMode: 'retirement', incomeGrowthPercent: -100 },
    { expenseMode: 'age', agePoints: [] }, { expenseMode: 'age', agePoints: [[35, 1], [35, 2]] },
    { incomeMode: 'age', incomeAgePoints: '35:' }, { expenseFunction: () => NaN }, { incomeFunction: false }];
  cases.forEach(config => assert.throws(() => M.calculate(config)));
  assert.throws(() => M.calculateGrid({ horizons: [601] }));
  assert.throws(() => M.calculateGrid({ annualRatesPercent: [] }));
});

test('命令行沿用百分数参数并支持年龄、退休收入与期限校验', () => {
  const config = CLI.parseArgs(['--start-age', '35', '--expected-lifespan', '80', '--income-mode', 'retirement',
    '--monthly-income', '12000', '--retirement-age', '60', '--pension-income', '3000',
    '--annual-rates', '0', '1.2', '--min-months', '12', '--max-months', '24', '--step-months', '12']);
  const rows = M.calculateGrid(config); assert.equal(rows.length, 4);
  assert.equal(rows[0].lifespan_months, 540); assert.equal(rows[0].total_income, 144000);
  assert.throws(() => CLI.parseArgs(['--expected-lifespan', '40', '--max-months', '100']));
  assert.throws(() => CLI.parseArgs(['--monthly-expense']));
  assert.throws(() => CLI.parseArgs(['--unknown', '1']));
});

test('CSV 全精度往返保留原数值，覆盖长周期与正负复利', () => {
  for (const percent of [-90, -20, 0, 12, 20, 30, 50, 100]) {
    for (const months of [1, 12, 600, 1200]) for (const rateMode of ['effective', 'nominal']) {
      const row = M.calculate({ startAge: 20, expectedLifespan: 120, annualRatePercent: percent,
        months, rateMode, terminalBalance: 100000 });
      assert.deepEqual(CSV.parse(CSV.stringify([row]))[0], row);
    }
  }
});
test('CSV 兼容旧文件的金额舍入，在现值尺度校验且拒绝损坏的余额', () => {
  const row = M.calculate({ startAge: 20, expectedLifespan: 120, annualRatePercent: 12, terminalBalance: 100000 });
  const precise = ['years', 'start_age', 'end_age', 'expected_lifespan', 'annual_rate_percent'];
  const oldCSV = M.fields.join(',') + '\n' + M.fields.map(field => row[field].toFixed(
    field === 'monthly_rate_percent' ? 12 : precise.includes(field) ? 8 : 6)).join(',');
  assert.doesNotThrow(() => CSV.parse(oldCSV));
  assert.throws(() => CSV.parse(CSV.stringify([{ ...row, projected_terminal_balance: row.projected_terminal_balance + 100 }])),
    /期末余额/);
});
test('CSV 年月收益率必须符合有效或名义口径，包括旧九列格式', () => {
  for (const fields of [M.fields, M.legacyFields]) {
    const row = M.calculate({ months: 12, annualRatePercent: 0 });
    assert.throws(() => CSV.parse(CSV.stringify([{ ...row, annual_rate_percent: 99 }], fields)), /年收益率与月收益率/);
    for (const rateMode of ['effective', 'nominal']) {
      const valid = M.calculate({ annualRatePercent: 12, rateMode });
      assert.doesNotThrow(() => CSV.parse(CSV.stringify([valid], fields)));
    }
  }
});
