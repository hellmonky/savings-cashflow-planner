/** 收入模板及退休时间边界。纯函数供页面和测试共用，金额使用元。 */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const V = node ? require('./validation.js') : root.CapitalValidation;
  const C = node ? require('./curves.js') : root.CapitalCurves;
  const MONTH = 1 / 12;
  // 保留不足一年的工作起点；只生成规划区间所需的年份及插值用的下一个年份。
  const yearly = (start, end, retirement, factor) => Array.from({
    length: Math.max(1, Math.ceil(Math.min(retirement, end + 1) - start - 1e-9)),
  }, (_, year) => [start + year, factor(year)]);
  const FREELANCE = [1.3, .7, 1.45, .8, 1.15];
  const incomeTemplates = {
    none: { label: '不计收入', note: '只靠已有存款和投资收益支撑支出。', build: null },
    salary: { label: '工资到退休', note: '退休前每月工资保持不变，到退休年龄停止；从开始领养老金的年龄起，每月领取退休收入。',
      build: start => [[start, 1]] },
    growth: { label: '工资逐步增长', note: '从当前工资出发，前 5 年每年增长约 5%，之后逐步放缓到每年 1.5%，逐年给出锚点；退休后转为退休收入。',
      build: (start, end, retirement) => yearly(start, end, retirement, year => {
        let value = 1;
        for (let t = 0; t < year; t++) value *= 1 + (t < 5 ? .05 : t < 10 ? .04 : t < 15 ? .03 : .015);
        return value;
      }) },
    freelance: { label: '自由职业', note: '收入随项目周期逐年波动：旺季约为工作月收入的 1.3～1.45 倍，淡季只有 7～8 成；到龄后转为退休收入。',
      build: (start, end, retirement) => yearly(start, end, retirement, year => FREELANCE[year % FREELANCE.length]) },
    early: { label: '提前退休', note: '把退休年龄设为 50 岁：之后到开始领养老金之前没有工资，靠存款支撑；到龄后领取退休收入。',
      build: start => [[start, 1]] },
    dual: { label: '双职工家庭', note: '按双职工家庭估算：30～36 岁一方减少工作照顾孩子，家庭收入降到约工作月收入的 1 倍，其余在业时间约为 1.8 倍；退休后两人退休收入合计约为退休月收入的 1.6 倍。',
      build: () => [[20, 1.8], [29, 1.8], [30, 1], [36, 1], [38, 1.8]], pensionScale: 1.6 },
    side: { label: '工资加副业', note: '固定工资之外有逐步做大的副业收入，45 岁前后达到工作月收入的 1.6 倍，之后副业逐步减少；退休后只拿退休收入。',
      build: () => [[20, 1.1], [35, 1.2], [45, 1.6], [52, 1.5], [60, 1.4]] },
    gap: { label: '职业空窗期', note: '工资保持不变，但 38～40 岁有一段空窗期（深造或调整），期间没有收入；重返岗位后工资略降，到 43 岁恢复。',
      build: () => [[20, 1], [38, 1], [38 + MONTH, 0], [40, 0], [40 + MONTH, .9], [43, 1]] },
    entrepreneur: { label: '创业起伏', note: '从现在开始创业：头两年几乎没有收入，随后随业务起伏，高峰期可达工作月收入的 2.5 倍；十几年后回归平稳，退休后转为退休收入。',
      build: (start, end, retirement) => yearly(start, end, retirement,
        year => year < 2 ? .2 : year < 5 ? 1.5 : year < 10 ? 2.5 : year < 14 ? 1.5 : 1.2) },
    phased: { label: '逐步退休', note: '55 岁开始逐步减少工作，收入从全额工资线性过渡到退休年龄时的一半，之后转为退休收入。',
      build: (_start, _end, retirement) => retirement > 55 ? [[20, 1], [55, 1], [retirement, .5]] : [[20, 1]] },
  };

  /**
   * 事件当月仍取切换前金额，下一个月完成切换；与已有月底曲线口径一致。
   * 先定义完整阶段，再取规划边界的实际值，避免把终点无条件设为养老金。
   */
  function incomeTemplatePoints(config = {}) {
    const { startAge: start, expectedLifespan: end } = V.timeline(config);
    const name = V.choice(config.template ?? 'salary', Object.keys(incomeTemplates), '收入模板');
    const template = incomeTemplates[name];
    if (!template.build) return [[start, 0], [end, 0]];
    const base = V.nonnegative(config.monthlyIncome ?? 8000, '工作月收入');
    const retirement = V.nonnegative(config.retirementAge ?? 65, '退休年龄');
    const from = Math.max(retirement, V.nonnegative(config.pensionAge ?? 65, '开始领养老金年龄'));
    const pension = V.nonnegative(config.pensionIncome ?? 3200, '退休月收入') * (template.pensionScale ?? 1);
    const working = start < retirement
      ? template.build(start, end, retirement).map(([age, factor]) => [age, base * factor]) : [];
    const retirementSalary = working.length ? C.interpolateAge(working, retirement) : 0;
    const progress = (age, event) => age <= event + 1e-9 ? 0
      : age >= event + MONTH - 1e-9 ? 1 : (age - event) / MONTH;
    const valueAt = age => {
      const salary = working.length && age <= retirement ? C.interpolateAge(working, age)
        : retirementSalary * (1 - progress(age, retirement));
      return salary + pension * progress(age, from);
    };
    // 起点在领取年龄之后时，首个计算月已经完成切换；保留事件曲线也兼容非整月年龄。
    const events = [retirement, retirement + MONTH, from, from + MONTH,
      ...working.filter(([age]) => age < retirement).map(([age]) => age)]
      .filter(age => age > start + 1e-7 && age < end - 1e-7).sort((a, b) => a - b);
    const ages = [start, ...events.filter((age, index) => !index || age - events[index - 1] > 1e-7), end];
    return C.parsePoints(ages.map(age => [age, valueAt(age)]), 'income');
  }
  const api = { incomeTemplates, incomeTemplatePoints };
  if (node) module.exports = api;
  else root.CapitalIncomeTemplates = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
