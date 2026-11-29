/**
 * 页面控制器：方案数据与 DOM 分开；所有数值均由 CapitalPlanner.plan 计算。
 * 输入编辑立即重算，派生图表和明细合并到一次 animation frame 渲染。
 * 方案 JSON 包含完整曲线；月度 CSV 是计算结果，不反推或替代输入曲线。
 */
(function () {
  'use strict';
  const V = window.CapitalValidation, C = window.CapitalCurves, P = window.CapitalPlanner;
  const $ = id => document.getElementById(id);
  const kinds = ['expense', 'income', 'rate'], editors = {};
  const colors = { expense: '#6855c7', income: '#25877e', rate: '#da9360', balance: '#547ca7' };
  const money = value => (Math.abs(value) < .005 ? 0 : value).toLocaleString('zh-CN', {
    minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ageText = window.CapitalCurveEditor.ageText; // “40 岁 1 个月”
  const compact = value => `${Number((value / 10000).toFixed(1)).toLocaleString('zh-CN')}万`;
  let state, result, frame = null, page = 0, valid = true, ledgerView = 'month';
  const chart = echarts.init($('overview-chart'), null, { renderer: 'canvas' });

  // 窄屏把结果卡移入页头下方的常驻栏，滚动时始终可见；宽屏放回侧栏原位。
  const resultCard = document.querySelector('.result-card');
  const sidebar = document.querySelector('.planning-sidebar');
  const resultDock = $('result-dock');
  const narrowLayout = window.matchMedia('(max-width: 760px)');
  function placeResultCard() {
    if (narrowLayout.matches) resultDock.appendChild(resultCard);
    else sidebar.insertBefore(resultCard, sidebar.querySelector('.sidebar-note'));
  }
  placeResultCard();
  if (narrowLayout.addEventListener) narrowLayout.addEventListener('change', placeResultCard);
  else narrowLayout.addListener(placeResultCard);

  // 页面滚动时收起图表提示框，避免它飘到顶部结果常驻栏上。
  addEventListener('scroll', () => chart.dispatchAction({ type: 'hideTip' }), { passive: true, capture: true });

  /**
   * 策略模板。锚点按人生阶段用真实年龄定义（[年龄, 系数， 增量]），数值为“参考值 × 系数 + 增量”。
   * 超出规划范围的部分由模型自动裁剪，所以同一套模板适用于任何起步年龄。
   * 每个模板配一句说明，显示在下拉框下方。
   */
  const TEMPLATES = {
    expense: {
      fixed: { label: '平稳生活', note: '每个年龄的支出都等于参考月金额，适合先做最简单的估算。',
        points: [[20, 1], [110, 1]] },
      aging: { label: '随年龄增加', note: '60 岁前基本持平，之后医疗、保健和照护支出逐步上升，85 岁约为参考月金额的 1.5 倍。',
        points: [[20, 1], [45, 1.02], [55, 1.05], [62, 1.1], [70, 1.18], [76, 1.27], [81, 1.38], [85, 1.5], [90, 1.65], [110, 1.85]] },
      family: { label: '城市家庭（买房育儿）', note: '以 28 岁买房并生育为例：房贷和育儿叠加，28～53 岁是支出高峰（约为参考月金额的 1.5～1.7 倍，子女大学阶段最高）；55 岁后回到基本水平，高龄阶段因照护再度上升。',
        points: [[20, 1.1], [27, 1.1], [28, 1.45], [30, 1.5], [33, 1.6], [45, 1.65], [49, 1.7], [53, 1.2], [55, 1.05], [62, 1], [72, 1.05], [79, 1.25], [85, 1.5], [92, 1.7], [110, 1.8]] },
      dink: { label: '丁克自由', note: '没有子女开支，可支配支出一直保持较高水平；退休前后旅行和爱好支出约为参考月金额的 1.5 倍，之后回落，高龄阶段因照护回升。',
        points: [[20, 1.2], [35, 1.3], [45, 1.3], [55, 1.4], [62, 1.5], [68, 1.35], [75, 1.15], [82, 1.3], [90, 1.55], [110, 1.7]] },
      front: { label: '年轻多花', note: '20 多岁旅行、社交和兴趣支出较高（约为参考月金额的 1.4 倍），成家后逐步收敛到基本水平并保持到退休，高龄阶段因照护略有上升。',
        points: [[20, 1.4], [27, 1.45], [31, 1.3], [36, 1.15], [42, 1], [50, .95], [60, .9], [70, .9], [80, 1.1], [90, 1.35], [110, 1.5]] },
      travel: { label: '退休后环游', note: '工作期间保持基本支出，退休后十来年集中旅行（约为参考月金额的 1.5 倍），体力下降后回到基本水平，高龄阶段照护支出上升。',
        points: [[20, 1], [45, 1.05], [60, 1.1], [62, 1.5], [70, 1.5], [74, 1.2], [78, 1], [85, 1.25], [92, 1.5], [110, 1.6]] },
      retirement: { label: '退休后放缓', note: '工作期间通勤、社交支出略高；退休后开支明显下降到参考月金额的 75% 左右，之后随年龄缓慢回升。',
        points: [[20, 1.05], [40, 1.1], [55, 1.12], [60, .75], [70, .8], [80, 1], [90, 1.25], [110, 1.4]] },
      lean: { label: '简朴生活', note: '长期把生活开支压到参考月金额的 60% 左右，常见于为提前退休做准备的计划；高龄阶段略有增加。',
        points: [[20, .6], [60, .6], [75, .7], [85, .85], [110, 1]] },
      care: { label: '高龄护理', note: '75 岁前接近参考月金额；80 岁后护理和医疗费用快速上升，90 岁约为参考月金额的 3 倍，适合评估长期护理对存款的要求。',
        points: [[20, 1], [60, 1.02], [70, 1.05], [76, 1.1], [80, 1.3], [83, 1.8], [86, 2.4], [90, 3], [110, 3.2]] }
    },
    rate: {
      fixed: { label: '固定收益率', note: '每个年龄的年收益率都等于参考值，不考虑市场波动。', points: [[20, 1, 0], [120, 1, 0]] },
      glidepath: { label: '生命周期配置', note: '年轻时承受较高波动，之后逐步转向稳健资产，高龄阶段只保留参考值一半左右的收益率，适合随年龄降低风险。',
        points: [[20, 2.5, 0], [45, 2.2, 0], [55, 1.8, 0], [64, 1.2, 0], [72, .9, 0], [85, .7, 0], [120, .5, 0]] },
      conservative: { label: '逐步保守', note: '收益率随年龄平缓走低，高龄时约为参考值的三成。',
        points: [[20, 1, 0], [40, .9, 0], [55, .75, 0], [70, .6, 0], [85, .45, 0], [120, .3, 0]] },
      cycle: { label: '经济周期', note: '按 7～10 年一轮的经济周期估算：扩张期高于参考值，衰退期出现负收益，长期平均略高于参考值。',
        points: [[20, 1, 0], [28, 1, 3], [31, 1, 6], [34, 1, -4], [36, 1, -7], [39, 1, 5], [43, 1, 7], [46, 1, -3], [48, 1, -1], [52, 1, 4], [56, 1, 7], [60, 1, -6], [63, 1, 3], [67, 1, 6], [71, 1, -2], [75, 1, 3], [80, 1, 5], [84, 1, -4], [88, 1, 2], [120, 1, 3]] },
      volatile: { label: '剧烈波动', note: '收益率大幅起伏，多次出现较深的亏损和反弹，用来检验方案能否扛住极端行情。',
        points: [[20, 1, 0], [30, 1, 4], [33, 1, -8], [36, 1, 2], [40, 1, 6], [43, 1, -3], [47, 1, 1], [51, 1, 8], [54, 1, -12], [57, 1, 5], [61, 1, -2], [65, 1, 3], [69, 1, -6], [74, 1, 4], [80, 1, -1], [86, 1, 6], [120, 1, 2]] },
      crisis: { label: '危机冲击', note: '50 岁前后遭遇一次市场危机：当年收益率比参考值低约 30 个百分点，随后两年反弹约 25% 和 14%，其余时间等于参考值。',
        points: [[20, 1, 0], [49, 1, 0], [50, 0, -30], [51, 0, 25], [52, 0, 14], [53, 1, 0], [120, 1, 0]] },
      stagflation: { label: '长期低迷', note: '中年遇到持续十余年的低增长、低利率阶段，收益率从参考值逐步走低到接近零甚至为负，之后才缓慢回升。',
        points: [[20, 1, 0], [40, 1, -1], [45, 1, -3], [50, 1, -4], [55, 1, -2], [60, 1, 1], [65, 1, 3], [75, 1, 2], [120, 1, 0]] },
      rising: { label: '逐步走高', note: '收益率从参考值的一半起步，随年龄逐步升到两倍，适合预期利率长期上行。',
        points: [[20, .5, 0], [40, .8, 0], [55, 1.2, 0], [70, 1.6, 0], [85, 2, 0], [120, 2, 0]] },
      declining: { label: '逐步走低', note: '收益率从参考值的两倍逐步降到五分之一，适合预期利率长期下行的低利率环境。',
        points: [[20, 2, 0], [40, 1.6, 0], [55, 1.2, 0], [70, .8, 0], [85, .4, 0], [120, .2, 0]] }
    }
  };
  /** 逐年给出锚点（从起步年龄到退休年龄前一年），factor 为第 t 年相对当前工资的倍数。 */
  const yearly = (start, retirement, factor) => Array.from({ length: Math.max(0, Math.floor(retirement - start + 1e-6)) },
    (_, t) => [start + t, factor(t)]);
  const FREELANCE = [1.3, .7, 1.45, .8, 1.15];
  /**
   * 收入模板。build 返回工作阶段的锚点（年龄， 相对“工作月收入”的倍数）；
   * pensionScale 为退休收入相对“退休月收入”的倍数。工作阶段之后由 withPension 接上退休阶段。
   */
  const INCOME = {
    none: { label: '不计收入', note: '只靠已有存款和投资收益支撑支出。', build: null },
    salary: { label: '工资到退休', note: '退休前每月工资保持不变，到退休年龄停止；从开始领养老金的年龄起，每月领取退休收入。',
      build: start => [[start, 1]] },
    growth: { label: '工资逐步增长', note: '从当前工资出发，前 5 年每年增长约 5%，之后逐步放缓到每年 1.5%，逐年给出锚点；退休后转为退休收入。',
      build: (start, _end, retirement) => yearly(start, retirement, t => {
        let value = 1;
        for (let year = 0; year < t; year++) value *= 1 + (year < 5 ? .05 : year < 10 ? .04 : year < 15 ? .03 : .015);
        return value;
      }) },
    freelance: { label: '自由职业', note: '收入随项目周期逐年波动：旺季约为工作月收入的 1.3～1.45 倍，淡季只有 7～8 成；到龄后转为退休收入。',
      build: (start, _end, retirement) => yearly(start, retirement, t => FREELANCE[t % FREELANCE.length]) },
    early: { label: '提前退休', note: '把退休年龄设为 50 岁：之后到开始领养老金之前没有工资，靠存款支撑；到龄后领取退休收入。',
      build: start => [[start, 1]] },
    dual: { label: '双职工家庭', note: '按双职工家庭估算：30～36 岁一方减少工作照顾孩子，家庭收入降到约工作月收入的 1 倍，其余在业时间约为 1.8 倍；退休后两人退休收入合计约为退休月收入的 1.6 倍。',
      build: () => [[20, 1.8], [29, 1.8], [30, 1], [36, 1], [38, 1.8]], pensionScale: 1.6 },
    side: { label: '工资加副业', note: '固定工资之外有逐步做大的副业收入，45 岁前后达到工作月收入的 1.6 倍，之后副业逐步减少；退休后只拿退休收入。',
      build: () => [[20, 1.1], [35, 1.2], [45, 1.6], [52, 1.5], [60, 1.4]] },
    gap: { label: '职业空窗期', note: '工资保持不变，但 38～40 岁有一段空窗期（深造或调整），期间没有收入；重返岗位后工资略降，到 43 岁恢复。',
      build: () => [[20, 1], [38, 1], [38 + 1 / 12, 0], [40, 0], [40 + 1 / 12, .9], [43, 1]] },
    entrepreneur: { label: '创业起伏', note: '从现在开始创业：头两年几乎没有收入，随后随业务起伏，高峰期可达工作月收入的 2.5 倍；十几年后回归平稳，退休后转为退休收入。',
      build: (start, _end, retirement) => yearly(start, retirement, t => t < 2 ? .2 : t < 5 ? 1.5 : t < 10 ? 2.5 : t < 14 ? 1.5 : 1.2) },
    phased: { label: '逐步退休', note: '55 岁开始逐步减少工作，收入从全额工资线性过渡到退休年龄时的一半，之后转为退休收入。',
      build: (_start, _end, retirement) => retirement > 55 ? [[20, 1], [55, 1], [retirement, .5]] : [[20, 1]] }
  };
  TEMPLATES.income = INCOME;
  /**
   * 在工作收入之后接上退休阶段：到退休年龄停止工作，退休到开始领养老金之间没有收入，
   * 之后按退休收入领取。月份按“月底年龄”计，所以切换点落在下一个月。
   */
  function withPension(working, { startAge: start, expectedLifespan: end }, retirement, pensionAge, pension) {
    if (start >= retirement) return [[start, pension], [end, pension]];
    const from = Math.max(retirement, pensionAge), points = working.filter(([age]) => age < retirement - 1e-9);
    points.push([retirement, C.interpolateAge(working, retirement)]);
    if (from > retirement + 1 / 12) points.push([retirement + 1 / 12, 0], [from, 0]);
    if (from + 1 / 12 < end) points.push([from + 1 / 12, pension]);
    points.push([end, pension]);
    return points;
  }
  function preset(kind, name, config) {
    if (kind === 'income') {
      const base = V.nonnegative($('income-base').value, '工作月收入'), pension = V.nonnegative($('pension-income').value, '退休月收入');
      const template = INCOME[name] ?? INCOME.salary, retirement = V.nonnegative($('retirement-age').value, '退休年龄');
      if (!template.build) return [[config.startAge, 0], [config.expectedLifespan, 0]];
      const working = template.build(config.startAge, config.expectedLifespan, retirement).map(([age, factor]) => [age, base * factor]);
      return withPension(working, config, retirement, V.nonnegative($('pension-age').value, '开始领养老金年龄'), pension * (template.pensionScale ?? 1));
    }
    const base = kind === 'rate' ? window.CapitalRates.annualPercent($('rate-base').value) : V.nonnegative($('expense-base').value, '参考月支出');
    const template = TEMPLATES[kind][name] ?? TEMPLATES[kind].fixed;
    return template.points.map(([age, factor, offset = 0]) => [age, base * factor + offset]);
  }
  const CUSTOM_NOTE = '自定义曲线：按年龄手动设定数值，不对应任何模板。';
  /**
   * 更新模板说明。手动调整曲线后下拉框已显示“自定义曲线”，此时保留原模板的说明（keepTemplate）：
   * 说明文字位于图表上方，若在拖动的第一步改写，图表会随布局高度变化而位移。
   */
  function syncTemplateNote(kind, keepTemplate = false) {
    const note = $(kind + '-note'), template = TEMPLATES[kind][$(kind + '-preset').value];
    if (template) { note.textContent = template.note; note.dataset.template = '1'; }
    else if (!keepTemplate || !note.dataset.template) { note.textContent = CUSTOM_NOTE; delete note.dataset.template; }
  }
  const DEFAULT_TEMPLATE = { expense: 'aging', income: 'salary', rate: 'fixed' };
  const DEFAULT_REFERENCES = { 'expense-base': 8000, 'income-base': 12000, 'pension-income': 4000,
    'retirement-age': 60, 'pension-age': 60, 'rate-base': 2 };
  const referenceIds = Object.keys(DEFAULT_REFERENCES);
  for (const kind of kinds) {
    $(kind + '-preset').innerHTML = [...Object.entries(TEMPLATES[kind]).map(([name, template]) =>
      `<option value="${name}">${template.label}</option>`), '<option value="custom">自定义曲线</option>'].join('');
    $(kind + '-preset').value = DEFAULT_TEMPLATE[kind];
  }
  function defaults() {
    const config = { mode: 'capital', startAge: 35, expectedLifespan: 85,
      initialCapital: 1000000, terminalBalance: 100000, rateMode: 'effective' };
    for (const kind of kinds) config[`${kind}Points`] = preset(kind, $(kind + '-preset').value, config);
    return config;
  }
  function showError(error, retain = false) {
    $('planner-error').textContent = `${error.message}${retain ? '；保留上一次有效方案。' : ''}`;
    $('planner-error').hidden = false;
  }
  function clearError() { $('planner-error').hidden = true; }
  function invalidate(error) {
    valid = false; showError(error);
    $('result-value').textContent = '—'; $('result-detail').textContent = '请修正输入后查看计算结果';
    $('feasibility').textContent = '当前输入无效'; $('feasibility').classList.add('warning');
    for (const id of ['stat-balance', 'stat-target', 'stat-minimum', 'stat-expense', 'stat-income', 'stat-interest', 'stat-average']) $(id).textContent = '—';
    for (const id of ['cashflow-body', 'cashflow-foot', 'year-body']) $(id).replaceChildren();
    $('table-range').textContent = '—';
    $('overview-chart').style.visibility = 'hidden';
    $('cashflow-export').disabled = true; $('save-button').disabled = true;
  }
  function commit(config, { sync = false } = {}) {
    const computed = P.plan(config); // 校验与求解成功后，才更新当前方案。
    state = { ...config };
    for (const kind of kinds) state[`${kind}Points`] = computed.points[kind];
    result = computed; valid = true; clearError();
    if (sync) syncControls();
    // 正常预算模式把可支持金额作为下一次编辑起点，保持显示与保存一致。
    // 若预算为零，保留原分配权重，以便增加资金后恢复曲线。
    if (state.mode === 'budget' && result.summary.status === 'ok' && result.summary.totalExpense > 0) {
      state.expensePoints = result.expensePoints;
    }
    for (const kind of kinds) editors[kind].setPoints(state[`${kind}Points`]);
    updateResult();
    if (frame === null) frame = requestAnimationFrame(() => {
      frame = null;
      if (!valid) return;
      drawOverview(); drawTable(); if (ledgerView === 'year') drawYears();
    });
  }
  // 存款与遗产的输入默认以万元显示，可切换为元；方案数据和计算始终使用元。
  const amounts = { 'initial-capital': ['initialCapital', '已有存款'], 'terminal-balance': ['terminalBalance', '目标遗产'] };
  const unitFactor = () => Number($('amount-unit').value);
  const toYuan = id => Number((V.nonnegative($(id).value, amounts[id][1]) * unitFactor()).toFixed(6));
  function showAmounts() {
    for (const [id, [key]] of Object.entries(amounts)) {
      $(id).value = Number((state[key] / unitFactor()).toFixed(10));
      $(id).step = unitFactor() === 1 ? '100' : '1';
    }
    document.querySelectorAll('.amount-unit').forEach(node => { node.textContent = unitFactor() === 1 ? '元' : '万元'; });
  }
  function syncControls() {
    for (const [id, key] of [['start-age', 'startAge'], ['expected-lifespan', 'expectedLifespan'], ['rate-mode', 'rateMode']]) $(id).value = state[key];
    showAmounts();
    document.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode)));
  }
  function updateResult() {
    const s = result.summary, t = result.timeline, budget = state.mode === 'budget';
    $('age-range').textContent = `${ageText(t.startAge)} → ${ageText(t.expectedLifespan)}`;
    $('month-range').textContent = `未来 ${t.months.toLocaleString('zh-CN')} 个月`;
    document.querySelector('.budget-field').hidden = !budget;
    $('result-title').textContent = budget ? '可支持的平均月支出' : '当前至少需要存款';
    $('result-value').textContent = s.status === 'ok' ? money(budget ? s.averageExpense : s.initialCapital) : '—';
    $('result-unit').textContent = budget ? '元 / 月' : '元';
    $('result-detail').textContent = budget
      ? s.status === 'infeasible' ? `即使不支出，仍需补充存款 ${money(s.fundingGap)} 元以达到遗产目标`
        : s.status === 'empty_distribution' ? '支出曲线全为零，请拉高锚点以设定分配比例'
          : `已有存款 ${money(s.initialCapital)} 元 · 首月可支出 ${money(s.firstExpense)} 元`
      : `按当前收支曲线，覆盖未来 ${t.months} 个月`;
    $('mode-help').textContent = budget ? '拖动支出曲线改变年龄间的分配比例，模型自动计算已有存款可支持的金额。'
      : '先画出想要的生活支出，再反算当前需要的最低存款。';
    $('expense-help').textContent = budget
      ? s.totalExpense === 0 ? '当前没有可分配支出，显示保留的分配曲线；调整存款、遗产或锚点后重新计算。'
        : '由已有存款、收入和收益率算出。拖动某一阶段会改变各年龄的分配比例，整条曲线的金额随之重算。'
      : '圆点表示该年龄的每月支出，相邻年龄之间线性过渡。';
    // 预算模式下月支出是算出来的结果：支出板块排到收入和收益率之后（用 flex order 调整），
    // 作为结果展示；“参考月金额”和“应用模板”只影响绝对金额，此时没有意义，不再显示。
    document.body.classList.toggle('budget-mode', budget);
    $('expense-eyebrow').textContent = budget ? '04 / 可支持的月支出' : '02 / 生活支出';
    $('income-eyebrow').textContent = budget ? '02 / 可用收入' : '03 / 可用收入';
    $('rate-eyebrow').textContent = budget ? '03 / 投资收益' : '04 / 投资收益';
    $('expense-title').textContent = budget ? '这笔钱能支撑怎样的生活' : '每个年龄，想怎样生活';
    $('expense-tag').textContent = budget ? '可支持的月支出 · 元' : '月支出 · 元';
    $('expense-template-name').textContent = budget ? '分配模板' : '支出模板';
    for (const [id, value] of [['stat-balance', s.projectedTerminalBalance], ['stat-target', s.terminalBalance],
      ['stat-minimum', s.minimumBalance]]) $(id).textContent = money(value) + ' 元';
    for (const [id, value] of [['stat-expense', s.totalExpense], ['stat-income', s.totalIncome],
      ['stat-interest', s.totalInterest]]) $(id).textContent = compact(value) + '元';
    // 平均月支出使用完整金额，避免低于万元时显示为 0 万。
    $('stat-average').textContent = money(s.averageExpense) + '元';
    $('feasibility').textContent = s.status === 'infeasible' ? '遗产目标尚未达到 · 下方按零支出展示余额'
      : s.status === 'empty_distribution' ? '等待设置支出分配曲线'
        : s.meetsTarget ? '✓ 每月不透支 · 期末达到遗产下限' : '当前方案未达到目标';
    $('feasibility').classList.toggle('warning', s.status !== 'ok' || !s.meetsTarget);
    $('overview-chart').style.visibility = 'visible';
    $('cashflow-export').disabled = false; $('save-button').disabled = false;
  }
  function drawOverview() {
    const s = result.summary, t = result.timeline, flows = result.flows;
    const data = field => [[t.startAge, field === 'closing_balance' ? s.initialCapital
      : field === 'expense' ? result.expensePoints[0][1]
        : C.interpolateAge(state[field === 'income' ? 'incomePoints' : 'ratePoints'], t.startAge)],
    ...flows.map(flow => [flow.age, flow[field]])];
    const line = (name, field, color, axis, extra = {}) => ({ name, type: 'line', showSymbol: false,
      animation: false, data: data(field), xAxisIndex: axis === 2 ? 1 : 0, yAxisIndex: axis,
      lineStyle: { color, width: 2 }, itemStyle: { color }, ...extra });
    const unitTick = value => Math.abs(value) >= 10000 ? `${Number((value / 10000).toFixed(1))}万`
      : Math.abs(value) >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : value;
    const mobile = innerWidth <= 760;
    chart.setOption({
      animation: false, textStyle: { fontFamily: 'Instrument, -apple-system, PingFang SC, sans-serif' },
      legend: { top: 0, left: 'center', itemWidth: mobile ? 10 : 16, itemHeight: 7, itemGap: mobile ? 6 : 10,
        textStyle: { fontSize: mobile ? 9 : 11, color: '#777d90' },
        data: ['月支出', '月收入', '账户余额', '目标遗产', '年收益率'] },
      grid: [{ left: mobile ? 32 : 58, right: mobile ? 34 : 64, top: mobile ? 46 : 56, height: mobile ? 196 : 218 },
        { left: mobile ? 32 : 58, right: mobile ? 34 : 64, top: mobile ? 296 : 326, height: 60 }],
      tooltip: { trigger: 'axis', confine: true, backgroundColor: '#ffffffed', borderColor: '#e6e8f0',
        // 提示框层级低于顶部结果常驻栏（z-index 60），不遮挡规划结果。
        extraCssText: 'z-index:40;',
        textStyle: { fontSize: 11, color: '#24283d' },
        formatter(items) {
          if (!items.length) return '';
          const age = items[0].value[0], index = Math.max(0, Math.min(flows.length - 1, Math.round((age - t.startAge) * 12) - 1));
          const initial = Math.abs(age - t.startAge) < 1e-6, flow = flows[index];
          return `${ageText(age)} · 第 ${initial ? 0 : flow.month} 月<br>` +
            `月支出：${money(initial ? result.expensePoints[0][1] : flow.expense)} 元<br>` +
            `月收入：${money(initial ? state.incomePoints[0][1] : flow.income)} 元<br>` +
            `年收益率：${(initial ? state.ratePoints[0][1] : flow.annual_rate_percent).toFixed(3)}%<br>` +
            `账户余额：${money(initial ? s.initialCapital : flow.closing_balance)} 元<br>` +
            `目标遗产：${money(s.terminalBalance)} 元`;
        } },
      axisPointer: { link: [{ xAxisIndex: [0, 1] }], lineStyle: { color: '#b3afca' } },
      xAxis: [0, 1].map(index => ({ type: 'value', gridIndex: index, min: t.startAge, max: t.expectedLifespan,
        splitNumber: mobile ? 4 : 6, minInterval: mobile ? 10 : 0, axisLabel: { color: '#9398a7', fontSize: 10,
          // 窄屏隐藏贴近两端的中间刻度，避免“35岁/40岁”这类标签挤在一起。
          formatter: value => (mobile && value !== t.startAge && value !== t.expectedLifespan &&
            (value - t.startAge < 8 || t.expectedLifespan - value < 8)) ? '' : `${Number(value.toFixed(1))}岁`,
          showMinLabel: true, showMaxLabel: true, hideOverlap: true },
        axisLine: { lineStyle: { color: '#e0e3ed' } }, axisTick: { show: false }, splitLine: { show: false } })),
      yAxis: [{ type: 'value', name: '月收支 / 元', nameTextStyle: { fontSize: mobile ? 9 : 10, color: '#9398a7' }, min: 0,
        axisLabel: { color: '#9398a7', fontSize: mobile ? 9 : 10, formatter: unitTick }, splitLine: { lineStyle: { color: '#ebedf4' } } },
      { type: 'value', name: '余额 / 元', nameTextStyle: { fontSize: mobile ? 9 : 10, color: '#9398a7' }, min: value => Math.min(0, value.min),
        axisLabel: { color: '#9398a7', fontSize: mobile ? 9 : 10, formatter: unitTick }, splitLine: { show: false } },
      { type: 'value', gridIndex: 1, name: '年收益率 / %', nameTextStyle: { fontSize: mobile ? 9 : 10, color: '#9398a7' },
        axisLabel: { color: '#9398a7', fontSize: mobile ? 9 : 10, formatter: '{value}%' }, splitNumber: 2,
        splitLine: { lineStyle: { color: '#ebedf4' } } }],
      series: [line('月支出', 'expense', colors.expense, 0), line('月收入', 'income', colors.income, 0),
        line('账户余额', 'closing_balance', colors.balance, 1, { areaStyle: { color: colors.balance, opacity: .06 } }),
        { name: '目标遗产', type: 'line', showSymbol: false, xAxisIndex: 0, yAxisIndex: 1,
          data: [[t.startAge, s.terminalBalance], [t.expectedLifespan, s.terminalBalance]],
          lineStyle: { type: 'dashed', color: '#a9adbc', width: 1.5 }, itemStyle: { color: '#a9adbc' }, animation: false },
        line('年收益率', 'annual_rate_percent', colors.rate, 2)],
    }, true);
    $('overview-note').textContent = `上图：左轴为每月收支，右轴为账户余额；下图：对应年龄的年收益率。${s.status !== 'ok' ? '当前余额按零支出计算。' : '余额是计算结果，请在上方三条输入曲线上调整。'}`;
  }
  const cell = (tag, value, column) => `<${tag} class="col-${column}${value < -.005 ? ' negative' : ''}">${money(value)}</${tag}>`;
  /** 动用本金：当月支出超过收入与投资收益的部分，由账户余额补足。 */
  const drawn = flow => Math.max(0, flow.expense - flow.income - flow.interest);
  function totals(flows) {
    return flows.reduce((sum, flow) => {
      const used = drawn(flow);
      return { income: sum.income + flow.income, expense: sum.expense + flow.expense, interest: sum.interest + flow.interest,
        used: sum.used + (used > .005 ? used : 0), months: sum.months + (used > .005 ? 1 : 0) };
    }, { income: 0, expense: 0, interest: 0, used: 0, months: 0 });
  }
  const usedCells = (total, tag = 'td') => total.months
    ? `<${tag} class="col-drawn">是 · ${total.months} 个月</${tag}><${tag} class="col-drawn">${money(total.used)}</${tag}>`
    : `<${tag} class="col-muted">否</${tag}><${tag} class="col-muted">—</${tag}>`;
  /** 按岁分组：以每月月初的年龄为准，整岁起步时每岁恰好 12 个月。 */
  function ageYears() {
    const groups = [];
    result.flows.forEach((flow, index) => {
      const year = Math.floor(result.timeline.startAge + index / 12 + 1e-9), last = groups.at(-1);
      if (last && last.year === year) last.flows.push(flow); else groups.push({ year, flows: [flow] });
    });
    return groups;
  }
  /** 逐月明细每页一岁，表尾是这一岁的合计、年初与年末余额。 */
  function drawTable() {
    const groups = ageYears();
    page = Math.max(0, Math.min(page, groups.length - 1));
    const group = groups[page], rows = group.flows, total = totals(rows);
    $('cashflow-body').innerHTML = rows.map(flow => `<tr><td class="col-month">${flow.month}</td><td class="col-age">${ageText(flow.age)}</td>
      <td class="col-rate${flow.annual_rate_percent < 0 ? ' negative' : ''}">${flow.annual_rate_percent.toFixed(3)}%</td>
      ${cell('td', flow.opening_balance, 'opening')}${cell('td', flow.interest, 'interest')}${cell('td', flow.income, 'income')}${cell('td', flow.expense, 'expense')}
      ${drawn(flow) > .005 ? `<td class="drawn col-drawn">是</td>${cell('td', drawn(flow), 'drawn')}` : '<td class="col-muted">否</td><td class="col-muted">—</td>'}${cell('td', flow.closing_balance, 'closing')}</tr>`).join('');
    // 首格跨“月份、月底年龄、年收益率”三列，年初、年末余额分别对齐期初、期末两列。
    $('cashflow-foot').innerHTML = `<tr><th colspan="3" scope="row">${group.year} 岁合计 · ${rows.length} 个月</th>
      ${cell('th', rows[0].opening_balance, 'opening')}${cell('th', total.interest, 'interest')}${cell('th', total.income, 'income')}${cell('th', total.expense, 'expense')}${usedCells(total, 'th')}
      ${cell('th', rows.at(-1).closing_balance, 'closing')}</tr>`;
    $('table-range').textContent = `${group.year} 岁 · 第 ${rows[0].month}–${rows.at(-1).month} 月 / 共 ${result.flows.length} 月`;
    $('previous-page').disabled = page === 0;
    $('next-page').disabled = page === groups.length - 1;
  }
  /** 按岁汇总：每岁一行，给出合计、动用本金情况和年末余额；点某一岁可查看逐月明细。 */
  function drawYears() {
    $('year-body').innerHTML = ageYears().map((group, index) => {
      const total = totals(group.flows), flows = group.flows;
      return `<tr class="year-row${index === page ? ' active' : ''}" data-year="${index}"><th scope="row"><button type="button" class="link-button">${group.year} 岁</button></th>
        <td class="col-month">第 ${flows[0].month}–${flows.at(-1).month} 月</td>${cell('td', total.income, 'income')}${cell('td', total.expense, 'expense')}${cell('td', total.interest, 'interest')}
        ${usedCells(total)}${cell('td', flows.at(-1).closing_balance, 'closing')}</tr>`;
    }).join('');
  }
  function switchLedger(view) {
    ledgerView = view;
    $('year-view').hidden = view !== 'year'; $('month-view').hidden = view !== 'month';
    document.querySelectorAll('[data-ledger]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.ledger === view)));
    document.querySelector('.ledger-card .eyebrow').textContent = view === 'year' ? '按岁汇总' : '逐月明细';
    if (!valid) return;
    drawTable();
    if (view === 'year') {
      drawYears();
      $('year-view').querySelector('.active')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }
  function readControls() {
    return { ...state, startAge: V.nonnegative($('start-age').value, '起始年龄'),
      expectedLifespan: V.nonnegative($('expected-lifespan').value, '预期寿命'),
      initialCapital: toYuan('initial-capital'), terminalBalance: toYuan('terminal-balance'), rateMode: $('rate-mode').value };
  }
  function controlsChanged() {
    try { commit(readControls()); } catch (error) { invalidate(error); }
  }
  // 切换金额单位只换显示方式：先按新单位回填原金额，再照常重算。
  $('amount-unit').addEventListener('change', () => { showAmounts(); controlsChanged(); });
  function applyPreset(kind) {
    try {
      const config = readControls(), name = $(kind + '-preset').value;
      syncTemplateNote(kind, true);
      if (name === 'custom') { commit(config); return; }
      if (kind === 'income' && name === 'early') $('retirement-age').value = 50;
      config[`${kind}Points`] = preset(kind, name, config); page = 0; commit(config);
    } catch (error) { showError(error, true); }
  }
  for (const kind of kinds) {
    editors[kind] = new window.CapitalCurveEditor($(kind + '-editor'), { kind,
      name: { expense: '支出', income: '收入', rate: '收益率' }[kind],
      unit: kind === 'rate' ? '%' : '元 / 月', color: colors[kind],
      onChange(points) {
        try {
          const config = readControls();
          config[`${kind}Points`] = points; $(kind + '-preset').value = 'custom'; syncTemplateNote(kind, true);
          commit(config);
        } catch (error) { showError(error, true); }
      },
      onError: error => showError(error, true) });
    $(kind + '-preset').addEventListener('change', () => applyPreset(kind));
    $(kind + '-apply').addEventListener('click', () => applyPreset(kind));
  }
  for (const id of ['start-age', 'expected-lifespan', 'initial-capital', 'terminal-balance']) $(id).addEventListener('input', controlsChanged);
  $('rate-mode').addEventListener('change', controlsChanged);
  document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
    try { commit({ ...readControls(), mode: button.dataset.mode }, { sync: true }); }
    catch (error) { invalidate(error); }
  }));
  $('previous-page').addEventListener('click', () => { if (valid) { page--; drawTable(); } });
  $('next-page').addEventListener('click', () => { if (valid) { page++; drawTable(); } });
  $('last-month').addEventListener('click', () => { if (valid) { page = ageYears().length - 1; switchLedger('month'); } });
  document.querySelectorAll('[data-ledger]').forEach(button => button.addEventListener('click', () => switchLedger(button.dataset.ledger)));
  $('year-body').addEventListener('click', event => {
    const row = event.target.closest('[data-year]');
    if (row && valid) { page = Number(row.dataset.year); switchLedger('month'); }
  });
  function download(contents, name, type) {
    const url = URL.createObjectURL(new Blob([contents], { type })), anchor = document.createElement('a');
    anchor.href = url; anchor.download = name; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  $('cashflow-export').addEventListener('click', () => {
    if (valid) download(window.CapitalCSV.stringify(result.flows, P.plannerFields), '存款与收支规划器-逐月明细.csv', 'text/csv;charset=utf-8');
  });
  $('save-button').addEventListener('click', () => {
    if (!valid) return;
    const templates = Object.fromEntries(kinds.map(kind => [kind, $(kind + '-preset').value]));
    const references = Object.fromEntries(referenceIds.map(id => [id, $(id).value]));
    download(JSON.stringify({ format: 'life-capital', version: 1, config: state, templates, references }, null, 2),
      '存款与收支规划器-方案.json', 'application/json');
  });
  $('load-button').addEventListener('click', () => $('scenario-input').click());
  $('scenario-input').addEventListener('change', async event => {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error('方案文件不能超过 1 MB');
      const saved = JSON.parse(await file.text());
      if (saved?.format !== 'life-capital' || saved.version !== 1 || !saved.config || typeof saved.config !== 'object') {
        throw new Error('不是有效的存款与收支规划器方案文件');
      }
      const keys = ['mode', 'startAge', 'expectedLifespan', 'initialCapital', 'terminalBalance', 'rateMode',
        'expensePoints', 'incomePoints', 'ratePoints'];
      if (keys.some(key => saved.config[key] === undefined || saved.config[key] === null)) throw new Error('方案缺少完整参数或曲线');
      const config = Object.fromEntries(keys.map(key => [key, saved.config[key]]));
      V.nonnegative(config.initialCapital, '已有存款');
      // 先完成全部计算校验，再替换任何界面数据；无效导入不会破坏当前方案。
      commit(config, { sync: true }); page = 0;
      for (const kind of kinds) { editors[kind].reset();
        const value = saved.templates?.[kind];
        $(kind + '-preset').value = [...$(kind + '-preset').options].some(option => option.value === value) ? value : 'custom';
        syncTemplateNote(kind);
      }
      for (const [id, value] of Object.entries(saved.references ?? {})) {
        if (!referenceIds.includes(id)) continue;
        try {
          const number = id === 'rate-base' ? window.CapitalRates.annualPercent(value) : V.nonnegative(value, id);
          $(id).value = number;
        } catch (_) { /* 参考模板参数不影响已经验证的实际曲线。 */ }
      }
    } catch (error) { showError(error, true); }
    finally { event.target.value = ''; }
  });
  $('reset-button').addEventListener('click', () => {
    for (const kind of kinds) $(kind + '-preset').value = DEFAULT_TEMPLATE[kind];
    for (const [id, value] of Object.entries(DEFAULT_REFERENCES)) $(id).value = value;
    page = 0; commit(defaults(), { sync: true });
    for (const kind of kinds) { editors[kind].reset(); syncTemplateNote(kind); }
  });
  new ResizeObserver(() => { chart.resize(); if (result && valid) drawOverview(); }).observe($('overview-chart'));
  for (const kind of kinds) syncTemplateNote(kind); // 首次加载就显示默认模板的说明
  commit(defaults(), { sync: true });
})();
