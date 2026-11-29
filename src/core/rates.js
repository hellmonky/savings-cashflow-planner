/** 利率共享口径。百分数可以为负，必须大于 -100%；不把负收益当作收入。 */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const V = node ? require('./validation.js') : root.CapitalValidation;
  function annualPercent(value) {
    const percent = V.finite(value, '年收益率');
    if (percent <= -100) throw new Error('年收益率必须大于 -100%');
    return percent;
  }
  /** 底层接受小数，如 0.02 = 2%；对外配置与曲线使用百分数。 */
  function monthlyRate(annualRate, mode = 'effective') {
    const rate = V.finite(annualRate, '年收益率');
    if (rate <= -1) throw new Error('年收益率必须大于 -100%');
    V.choice(mode, ['effective', 'nominal'], '利率口径');
    return V.finite(mode === 'effective' ? Math.expm1(Math.log1p(rate) / 12) : rate / 12, '月收益率');
  }
  const api = { annualPercent, monthlyRate };
  if (node) module.exports = api;
  else root.CapitalRates = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
