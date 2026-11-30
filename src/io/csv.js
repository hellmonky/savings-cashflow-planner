/** CSV 序列化与输入校验，浏览器和 Node.js 共用；兼容原九列汇总文件。 */
(function (root) {
  'use strict';
  const M = typeof module !== 'undefined' && module.exports ? require('../core/model.js') : root.CapitalModel;
  const key = row => `${row.annual_rate_percent}|${row.months}`;
  function stringify(rows, fields = M.fields) {
    // Number 的最短往返表示保留原计算值；显示精度由表格软件决定。
    const format = (value, field) => String(M.finite(value, field));
    return '\uFEFF' + fields.join(',') + '\r\n' +
      rows.map(row => fields.map(field => format(row[field], field)).join(',')).join('\r\n') + '\r\n';
  }

  function matchingRates(annual, monthly) {
    M.monthlyRate(annual / 100); // 校验年收益率定义域。
    // 兼容旧 CSV：年利率保留八位、月利率保留十二位小数。
    const annualError = 5e-9 + 8 * Number.EPSILON * Math.abs(annual);
    const monthlyError = 5e-13 + 8 * Number.EPSILON * Math.abs(monthly);
    return ['effective', 'nominal'].some(mode => {
      const lower = annual - annualError <= -100 ? (mode === 'effective' ? -100 : -100 / 12)
        : M.monthlyRate((annual - annualError) / 100, mode) * 100;
      const upper = M.monthlyRate((annual + annualError) / 100, mode) * 100;
      return monthly >= lower - monthlyError && monthly <= upper + monthlyError;
    });
  }

  function parse(text) {
    if (!text.trim()) throw new Error('CSV 为空');
    text = text.replace(/^\uFEFF/, '');
    const records = []; let row = [], cell = '', quoted = false;
    for (let index = 0; index < text.length; index++) {
      const ch = text[index];
      if (ch === '"') {
        if (quoted && text[index + 1] === '"') { cell += '"'; index++; }
        else if (!quoted && cell.length) throw new Error('CSV 引号格式错误'); else quoted = !quoted;
      } else if (ch === ',' && !quoted) { row.push(cell); cell = ''; }
      else if ((ch === '\r' || ch === '\n') && !quoted) {
        if (ch === '\r' && text[index + 1] === '\n') index++;
        row.push(cell); if (row.some(value => value.trim())) records.push(row);
        row = []; cell = '';
      } else cell += ch;
    }
    if (quoted) throw new Error('CSV 引号未闭合');
    row.push(cell); if (row.some(value => value.trim())) records.push(row);
    const headers = records.shift()?.map(value => value.trim()) ?? [];
    if (new Set(headers).size !== headers.length) throw new Error('CSV 字段重复');
    // 年龄/收入字段出现即视为新格式，不能把缺列的收支模型当作旧模型接受。
    const modern = headers.some(field => M.fields.slice(M.legacyFields.length).includes(field));
    const fields = modern ? M.fields : M.legacyFields;
    const missing = fields.filter(field => !headers.includes(field));
    if (missing.length) throw new Error('CSV 缺少字段：' + missing.join(', '));
    if (!records.length || records.length > 100000) throw new Error('CSV 数据行数须为 1–100,000');
    const seen = new Set(), close = (a, b) => Math.abs(a - b) <= Math.max(.01, Math.abs(a) * 1e-8, Math.abs(b) * 1e-8);
    return records.map((values, index) => {
      if (values.length !== headers.length) throw new Error(`第 ${index + 2} 行列数不一致`);
      const result = Object.fromEntries(fields.map(field => [field,
        (['net_expense_present_value', 'annual_rate_percent', 'monthly_rate_percent'].includes(field)
          ? M.finite : M.nonnegative)(values[headers.indexOf(field)].trim(), field)]));
      if (result.monthly_rate_percent <= -100) throw new Error('月收益率必须大于 -100%');
      if (!matchingRates(result.annual_rate_percent, result.monthly_rate_percent)) {
        throw new Error('年收益率与月收益率不符合有效或名义收益率口径');
      }
      M.positiveInteger(result.months, '总输出月数');
      if (Math.abs(result.years - result.months / 12) > 1e-6) throw new Error('years 与 months 不一致');
      if (modern) {
        const time = M.timeline({ startAge: result.start_age, expectedLifespan: result.expected_lifespan, months: result.months });
        if (result.lifespan_months !== time.lifespanMonths || Math.abs(result.end_age - time.endAge) > 1e-6) throw new Error('年龄与期限不一致');
        if (!close(result.net_expense_present_value, result.expense_present_value - result.income_present_value) ||
            !close(result.initial_capital, Math.max(0, result.liquidity_present_value,
              result.net_expense_present_value + result.terminal_present_value))) throw new Error('收支现值与总本金关系错误');
        const discount = Math.exp(-result.months * Math.log1p(result.monthly_rate_percent / 100));
        // 在同一现值尺度内校验，不能把旧文件六位小数的误差除以极小折现因子。
        const rateError = Math.expm1(result.months * 5e-15 / (1 + result.monthly_rate_percent / 100));
        const matchesPv = (pv, future, cancellation = 0) => {
          const discounted = future * discount;
          const tolerance = 1e-6 * (1 + discount) + Math.abs(discounted) * rateError +
            16 * Number.EPSILON * (Math.abs(pv) + Math.abs(discounted) + cancellation);
          return Number.isFinite(discounted) && Number.isFinite(tolerance) && Math.abs(pv - discounted) <= tolerance;
        };
        if (discount === 0 || !Number.isFinite(discount) ||
            !matchesPv(result.terminal_present_value, result.terminal_balance) ||
            !matchesPv(result.initial_capital - result.net_expense_present_value, result.projected_terminal_balance,
              result.initial_capital + Math.abs(result.net_expense_present_value))) {
          throw new Error('期末余额与现值关系错误');
        }
      } else if (!close(result.initial_capital, result.expense_present_value + result.terminal_present_value)) {
        throw new Error('总本金不等于两项现值之和');
      }
      if (seen.has(key(result))) throw new Error('同一 CSV 中的利率与月数组合重复');
      seen.add(key(result)); return result;
    });
  }
  const api = { stringify, parse };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CapitalCSV = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
