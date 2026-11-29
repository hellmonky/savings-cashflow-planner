#!/usr/bin/env node
/**
 * Node.js 命令行入口；计算逻辑直接复用浏览器内核。
 * 用法：npm run calculate -- --help
 * 参数解析和命令行输出集中于此；导入模块不会执行 CLI。
 */
'use strict';
const path = require('node:path');
const M = require('../index.js');

const options = {
  '--start-age': ['startAge', '起始年龄（默认 35 岁）'],
  '--expected-lifespan': ['expectedLifespan', '预期寿命假设（默认 85 岁）'],
  '--monthly-expense': ['monthlyExpense', '固定或首月支出（默认 5000 元）'],
  '--annual-expense-growth': ['growthPercent', '年支出增长率（百分数，启用增长模式）'],
  '--age-curve': ['agePoints', '年龄:月支出锚点，启用年龄模式'],
  '--expense-scale': ['expenseScale', '年龄支出曲线倍数（默认 1）'],
  '--income-mode': ['incomeMode', 'none / fixed / retirement / age（默认 none）'],
  '--monthly-income': ['monthlyIncome', '固定或首月工资收入（默认 0 元）'],
  '--income-growth': ['incomeGrowthPercent', '工资年增长率（百分数，默认 0）'],
  '--retirement-age': ['retirementAge', '退休年龄（默认 60 岁）'],
  '--pension-income': ['pensionIncome', '退休后每月收入（默认 0 元）'],
  '--income-age-curve': ['incomeAgePoints', '年龄:月收入锚点，启用年龄收入模式'],
  '--annual-rates': ['annualRatesPercent', '百分数列表，例如 0.08 1 1.2'],
  '--rate-mode': ['rateMode', 'effective / nominal（默认 effective）'],
  '--terminal-balance': ['terminalBalance', '期末余额下限（默认 0 元）'],
  '--min-months': ['minMonths', '扫描起始月（默认 1）'],
  '--max-months': ['maxMonths', '扫描结束月（默认到预期寿命）'],
  '--step-months': ['stepMonths', '扫描月数步长（默认 1）'],
  '--output': ['output', '结果 CSV（默认 capital_results.csv）'],
};
function parseArgs(args) {
  const config = {};
  for (let index = 0; index < args.length; index++) {
    const option = args[index], definition = options[option];
    if (!definition) throw new Error(`未知参数：${option}`);
    if (config[definition[0]] !== undefined) throw new Error(`参数重复：${option}`);
    if (option === '--annual-rates') {
      const rates = [];
      while (args[index + 1] !== undefined && !args[index + 1].startsWith('--')) {
        rates.push(...args[++index].split(/[,，\s]+/).filter(Boolean));
      }
      if (!rates.length) throw new Error('--annual-rates 需要至少一个年利率');
      config.annualRatesPercent = rates;
    } else {
      const value = args[++index];
      if (value === undefined || value.startsWith('--')) throw new Error(`${option} 缺少值`);
      config[definition[0]] = value;
    }
  }
  if (config.agePoints !== undefined && config.growthPercent !== undefined) throw new Error('年龄曲线和支出增长不能同时设置');
  config.expenseMode = config.agePoints !== undefined ? 'age' : config.growthPercent !== undefined ? 'growth' : 'fixed';
  if (config.incomeAgePoints !== undefined) {
    if (config.incomeMode !== undefined && config.incomeMode !== 'age') throw new Error('收入锚点需使用 age 收入方式');
    config.incomeMode = 'age';
  } else if (config.incomeMode === undefined && config.monthlyIncome !== undefined) config.incomeMode = 'fixed';
  const time = M.timeline(config);
  const min = M.positiveInteger(config.minMonths ?? 1, '扫描起始月');
  const max = M.positiveInteger(config.maxMonths ?? time.lifespanMonths, '扫描结束月');
  const step = M.positiveInteger(config.stepMonths ?? 1, '扫描步长');
  if (max < min) throw new Error('扫描结束月不能小于起始月');
  M.timeline({ ...config, months: max });
  config.horizons = [];
  for (let month = min; month <= max; month += step) config.horizons.push(month);
  return config;
}
function main(args = process.argv.slice(2)) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('存款与收支规划器\n按年龄规划月度收支，计算每月不透支且达到期末余额目标的最小本金。\n');
    console.log(Object.entries(options).map(([flag, [, help]]) => `${flag.padEnd(25)}${help}`).join('\n'));
    return;
  }
  const config = parseArgs(args), rows = M.calculateGrid(config);
  const output = path.resolve(config.output ?? 'capital_results.csv');
  M.writeResultsCSV(rows, output);
  console.log(`已计算 ${rows.length} 个组合，写入 ${path.basename(output)}`);
  const longest = Math.max(...rows.map(row => row.months));
  rows.filter(row => row.months === longest).forEach(row => console.log(
    `${row.start_age} → ${row.end_age} 岁，年利率 ${row.annual_rate_percent}%，${row.months} 月，` +
    `本金 ${row.initial_capital.toFixed(2)} 元，实算期末余额 ${row.projected_terminal_balance.toFixed(2)} 元`));
}
module.exports = { parseArgs, main };
if (require.main === module) {
  try { main(); } catch (error) { console.error(`参数或计算错误：${error.message}`); process.exitCode = 1; }
}
