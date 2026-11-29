/** 通用年龄锚点：纯数据校验、插值和范围裁剪；不依赖 DOM。 */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const V = node ? require('./validation.js') : root.CapitalValidation;
  const F = node ? require('./cashflows.js') : root.CapitalCashflows;
  const R = node ? require('./rates.js') : root.CapitalRates;
  /** 每月最多一个锚点，另加起点；与可规划的最长月数一致。 */
  const MAX_POINTS = V.MAX_MONTHS + 1;
  function parsePoints(value, kind = 'expense') {
    V.choice(kind, ['expense', 'income', 'rate'], '曲线类型');
    const points = typeof value === 'string' ? value.split(/[,，\n]+/).filter(item => item.trim())
      .map(item => item.trim().split(/[:：]/)) : value;
    if (!Array.isArray(points) || points.length < 2 || points.length > MAX_POINTS) {
      throw new Error(`每条曲线需要 2～${MAX_POINTS} 个年龄锚点`);
    }
    const result = points.map(point => {
      if (!Array.isArray(point) || point.length !== 2) throw new Error('锚点格式应为 [年龄, 数值]');
      return [V.nonnegative(point[0], '锚点年龄'), kind === 'rate' ? R.annualPercent(point[1])
        : V.nonnegative(point[1], kind === 'expense' ? '月支出' : '月收入')];
    }).sort((a, b) => a[0] - b[0]);
    if (result.some((point, index) => index > 0 && point[0] - result[index - 1][0] < 1e-7)) {
      throw new Error('年龄锚点不能重复或过于接近');
    }
    return result;
  }
  /**
   * 年龄修改时保留重叠区间内的锚点，新增边界在原曲线上插值。
   * 延长规划范围时保持最近端点数值，不把既有锚点按比例平移。
   */
  function normalizePoints(value, startAge, endAge, kind = 'expense') {
    const points = parsePoints(value, kind);
    startAge = V.nonnegative(startAge, '起始年龄');
    endAge = V.nonnegative(endAge, '预期寿命');
    V.timeline({ startAge, expectedLifespan: endAge });
    const interior = points.filter(point => point[0] > startAge + 1e-7 && point[0] < endAge - 1e-7);
    const result = [[startAge, F.interpolateAge(points, startAge)],
      ...interior, [endAge, F.interpolateAge(points, endAge)]];
    if (result.length > MAX_POINTS) throw new Error(`裁剪后的曲线超过 ${MAX_POINTS} 个锚点，请先减少锚点`);
    return result;
  }
  /**
   * 在 from～to（默认全程）内，每隔 stepMonths（默认一个季度）为一期补上缺失的锚点。
   * 取值来自原曲线，曲线形状不变；已有的锚点（含不在周期点上的）全部保留。
   * 期末年龄与逐月计算使用的年龄是同一个表达式，所以补点后每个锚点就是该期末月的实际取值。
   */
  function addPeriodPoints(value, from, to, stepMonths = 3, kind = 'expense') {
    const points = parsePoints(value, kind), start = points[0][0], end = points.at(-1)[0];
    const step = V.positiveInteger(stepMonths, '细化粒度');
    const low = from === undefined ? start : Math.max(start, V.nonnegative(from, '细化起始年龄'));
    const high = to === undefined ? end : Math.min(end, V.nonnegative(to, '细化结束年龄'));
    const result = [];
    let cursor = 0;
    for (let month = Math.max(step, Math.ceil((low - start) * 12 / step - 1e-6) * step); start + month / 12 < high - 1e-7; month += step) {
      const age = start + month / 12;
      while (points[cursor][0] < age - 1e-5) result.push(points[cursor++]);
      if (Math.abs(points[cursor][0] - age) < 1e-5) { result.push(points[cursor++]); continue; }
      result.push([age, F.interpolateAge(points, age)]);
    }
    return result.concat(points.slice(cursor));
  }
  const api = { MAX_POINTS, parsePoints, normalizePoints, addPeriodPoints, interpolateAge: F.interpolateAge };
  if (node) module.exports = api;
  else root.CapitalCurves = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
