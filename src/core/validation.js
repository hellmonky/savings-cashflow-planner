/**
 * 共享的输入校验与年龄时间轴。无 DOM、无第三方依赖。
 * 普通 script 支持离线 file://；CommonJS 供 Node.js 的 CLI 和测试复用。
 */
(function (root) {
  'use strict';
  const DEFAULT_START_AGE = 35;
  const DEFAULT_LIFESPAN = 85;
  const MAX_MONTHS = 1200;

  function finite(value, name) {
    if (value === null || value === undefined || typeof value === 'boolean' ||
        (typeof value !== 'number' && typeof value !== 'string') ||
        (typeof value === 'string' && !value.trim())) throw new Error(`${name}不能为空或非法`);
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`${name}必须是有限数`);
    return number;
  }
  function nonnegative(value, name) {
    const number = finite(value, name);
    if (number < 0) throw new Error(`${name}必须是非负数`);
    return number;
  }
  function positiveInteger(value, name) {
    const number = nonnegative(value, name);
    if (!Number.isInteger(number) || number < 1) throw new Error(`${name}必须是正整数`);
    return number;
  }
  function growthRate(value, name) {
    const rate = finite(value, name) / 100;
    if (rate <= -1) throw new Error(`${name}必须大于 -100%`);
    return rate;
  }
  function choice(value, choices, name) {
    if (!choices.includes(value)) throw new Error(`${name}必须为 ${choices.join(' / ')}`);
    return value;
  }

  /**
   * 寿命是可编辑的规划假设，并非人口统计预测。
   * 仅计算完整月份；小量补偿兼容浮点与 CSV 年龄八位小数的表示误差。
   * months 可选择更短的方案；不允许计算超出预期寿命的期限。
   */
  function timeline(config = {}) {
    const startAge = nonnegative(config.startAge ?? DEFAULT_START_AGE, '起始年龄');
    const expectedLifespan = nonnegative(config.expectedLifespan ?? DEFAULT_LIFESPAN, '预期寿命');
    const lifespanMonths = Math.floor((expectedLifespan - startAge) * 12 + 1e-6);
    if (lifespanMonths < 1) throw new Error('预期寿命必须大于起始年龄，且至少相差 1 个完整月');
    if (lifespanMonths > MAX_MONTHS) throw new Error(`剩余寿命不能超过 ${MAX_MONTHS.toLocaleString('en-US')} 月`);
    const months = positiveInteger(config.months ?? lifespanMonths, '总输出月数');
    if (months > lifespanMonths) throw new Error(`总输出不能超过剩余寿命 ${lifespanMonths} 月`);
    return { startAge, expectedLifespan, lifespanMonths, months, endAge: startAge + months / 12 };
  }

  const api = { DEFAULT_START_AGE, DEFAULT_LIFESPAN, MAX_MONTHS, finite, nonnegative,
    positiveInteger, growthRate, choice, timeline };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CapitalValidation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
