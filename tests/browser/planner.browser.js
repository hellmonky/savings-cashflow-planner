/**
 * 真实浏览器回归：拖动三条曲线、两种计算方向、范围变化、JSON/CSV、离线和手机。
 * 另覆盖周期编辑：按季细化、缩放平移、框选与 Shift 多选、整组拖动、键盘，以及表格视图的逐期精确输入。
 * 还覆盖金额单位切换、曲线悬停读数，以及拖动按 500 元 / 0.1% 步长落点。
 * Playwright 仅为开发验证工具，不是应用依赖；可通过 NODE_PATH 提供。
 * CAPITAL_TEST_BROWSER 可指定 Chromium。--dist 验证独立构建产物与子目录部署。
 * 全部结果保存在系统临时目录。
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { chromium } = require('playwright');
const M = require('../..');
const root = path.resolve(__dirname, '../..');
const deployment = process.argv.includes('--dist');
const siteRoot = deployment ? path.join(root, 'dist') : root;
const entry = deployment ? 'index.html' : 'web/index.html';
const output = path.join(os.tmpdir(), 'capital-model', 'browser-results');
fs.mkdirSync(output, { recursive: true });
const results = { checks: [], errors: [], externalRequests: [], failedRequests: [] };
function check(name, condition) {
  assert.ok(condition, name); results.checks.push(name); console.log('PASS:', name);
}
const money = text => Number(text.replaceAll(',', '').replace(/元.*$/, '').trim());
async function set(page, id, value) {
  await page.locator('#' + id).fill(String(value));
  await page.locator('#' + id).press('Enter');
}
async function download(page, id, filename) {
  const pending = page.waitForEvent('download');
  await page.locator('#' + id).click();
  const file = await pending, target = path.join(output, filename);
  await file.saveAs(target); return fs.readFileSync(target, 'utf8');
}
/** 锚点读自编辑器的完整数据，不受缩放后只渲染可见圆点的影响。 */
async function points(page, kind) {
  return page.locator('#' + kind + '-editor').evaluate(node =>
    JSON.parse(node.dataset.points).map(([age, value]) => ({ age, value })));
}
async function configFromPage(page) {
  const config = await page.evaluate(() => {
    const value = id => document.getElementById(id).value;
    return { mode: document.querySelector('[data-mode][aria-pressed="true"]').dataset.mode,
      startAge: Number(value('start-age')), expectedLifespan: Number(value('expected-lifespan')),
      // 存款与遗产的输入按“金额单位”选择显示为万元或元，方案里始终是元。
      initialCapital: Number(value('initial-capital')) * Number(value('amount-unit')),
      terminalBalance: Number(value('terminal-balance')) * Number(value('amount-unit')),
      rateMode: value('rate-mode') };
  });
  for (const kind of ['expense', 'income', 'rate']) config[kind + 'Points'] = (await points(page, kind)).map(point => [point.age, point.value]);
  return config;
}
async function verify(page, name) {
  const config = await configFromPage(page), expected = M.plan(config), s = expected.summary;
  const value = s.mode === 'capital' ? s.initialCapital : s.averageExpense;
  check(name, Math.abs(money(await page.locator('#result-value').innerText()) - value) <= .0051);
  check(name + ' terminal', Math.abs(money(await page.locator('#stat-balance').innerText()) - s.projectedTerminalBalance) <= .0051);
  check(name + ' solvent', s.meetsTarget);
  return config;
}
/** 编辑器 SVG 坐标换算为页面坐标；即时滚入视口，避免页面平滑滚动让落点漂移。 */
async function at(page, kind, x, y) {
  return page.locator(`#${kind}-editor svg`).evaluate((svg, [x, y]) => {
    svg.scrollIntoView({ block: 'center', behavior: 'instant' });
    const box = svg.getBoundingClientRect(), scale = box.width / svg.viewBox.baseVal.width;
    return [box.x + x * scale, box.y + y * scale];
  }, [x, y]);
}
async function dragMouse(page, from, to) {
  await page.mouse.move(...from); await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 }); await page.mouse.up();
}
/** 显式按住 Shift，保证指针事件带 shiftKey。 */
async function shiftClick(page, [x, y]) {
  await page.keyboard.down('Shift'); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.up();
  await page.keyboard.up('Shift');
}
async function drag(page, kind, index, dx, dy) {
  const selector = `#${kind}-editor circle[data-index="${index}"]`;
  // 即时滚动：页面启用了平滑滚动，若在滚动动画中取坐标，拖动落点会漂移。
  await page.locator(selector).evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const box = await page.locator(selector).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}
function observe(page) {
  page.on('pageerror', error => results.errors.push(String(error)));
  page.on('response', response => {
    if (response.status() >= 400) results.failedRequests.push(`${response.status()} ${response.url()}`);
  });
  page.on('request', request => {
    if (/^https?:/.test(request.url()) && !request.url().startsWith('http://127.0.0.1:')) results.externalRequests.push(request.url());
  });
}
async function main() {
  const server = http.createServer((request, response) => {
    let pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (deployment && pathname.startsWith('/nested/planner/')) pathname = pathname.slice('/nested/planner'.length);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.resolve(siteRoot, '.' + pathname);
    if (!file.startsWith(siteRoot + path.sep)) { response.writeHead(403).end(); return; }
    fs.readFile(file, (error, data) => {
      if (error) { response.writeHead(404).end(); return; }
      const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.ttf': 'font/ttf' };
      response.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream'); response.end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CAPITAL_TEST_BROWSER || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true,
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    page.setDefaultTimeout(15000); observe(page);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = deployment ? origin + '/' : `${origin}/${entry}`;
    await page.goto(url, { waitUntil: 'networkidle' });
    await verify(page, 'default capital solve');
    // 预设按 2024 年统计局与央行数据取整，避免以后回退成任意数值。
    check('default presets follow published averages', await page.evaluate(() => {
      const value = id => document.getElementById(id).value;
      return value('income-base') === '8000' && value('retirement-age') === '65' && value('pension-age') === '65' &&
        value('pension-income') === '3200' && value('expense-base') === '6000' && value('rate-base') === '1.2' &&
        value('initial-capital') === '30' && value('terminal-balance') === '10';
    }));
    // 桌面端结果卡也固定在页头下方，侧栏在常驻栏下方避让；宽屏展开三项明细。
    await page.evaluate(() => scrollTo({ top: 500, behavior: 'instant' }));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check('desktop result dock stays pinned above the sidebar', await page.evaluate(() => {
      const dock = document.querySelector('.result-dock'), card = document.querySelector('.result-card');
      const box = dock.getBoundingClientRect(), sidebar = document.querySelector('.planning-sidebar').getBoundingClientRect();
      return dock.contains(card) && getComputedStyle(dock).position === 'sticky' && Math.abs(box.top) <= 1 &&
        box.height > 60 && sidebar.top >= box.bottom - 1 &&
        getComputedStyle(document.querySelector('.result-stats')).display !== 'none';
    }));
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    // 反算模式：支出是输入，排在收入和收益率之前。
    const cardTops = page => page.evaluate(() => Object.fromEntries(['expense', 'income', 'rate', 'overview'].map(kind =>
      [kind, document.querySelector('.' + kind + '-card').getBoundingClientRect().top + scrollY])));
    let tops = await cardTops(page);
    check('capital mode lists spending first as an input', tops.expense < tops.income && tops.income < tops.rate && tops.rate < tops.overview &&
      (await page.locator('#expense-eyebrow').innerText()) === '02 / 生活支出' && (await page.locator('#expense-tag').innerText()) === '月支出 · 元' &&
      await page.locator('#expense-base').isVisible() && await page.locator('#expense-apply').isVisible());
    check('all 600 months computed', (await page.locator('#month-range').innerText()).includes('600'));
    check('three SVG input curves and derived chart present', await page.locator('.curve-svg').count() === 3 &&
      await page.locator('#overview-chart canvas').count() > 0);
    check('surface assets absent', !await page.evaluate(() => [...document.scripts].some(script => /three|viewer/.test(script.src))));
    await page.screenshot({ path: path.join(output, 'desktop-default.png'), fullPage: true });

    let agingNote;
    for (const kind of ['expense', 'income', 'rate']) {
      // 所需存款以 0 为下限；这里只验证拖动后的结果与模型一致，“结果确实变化”在不计收入的页面单独检查。
      const before = await points(page, kind);
      if (kind === 'expense') agingNote = await page.locator('#expense-note').innerText();
      await drag(page, kind, 0, 0, kind === 'rate' ? 65 : -28);
      const after = await points(page, kind);
      check(kind + ' endpoint drag changes value and fixes age', before[0].value !== after[0].value && before[0].age === after[0].age);
      if (kind === 'rate') check('return can be dragged below zero', after[0].value < 0);
      const grid = kind === 'rate' ? .1 : 500;
      check(kind + ' drag lands on its step grid', Math.abs(after[0].value / grid - Math.round(after[0].value / grid)) < 1e-6);
      await verify(page, kind + ' drag matches model');
    }
    check('manual edit switches the select to custom and keeps the template note', (await page.locator('#expense-preset').inputValue()) === 'custom' &&
      (await page.locator('#expense-note').innerText()) === agingNote);
    const rateBeforeInsert = await points(page, 'rate');
    const firstRate = await page.locator('#rate-editor circle[data-index="0"]').boundingBox();
    const lastRate = await page.locator('#rate-editor circle[data-index="1"]').boundingBox();
    await page.mouse.click(firstRate.x + firstRate.width / 2 + (lastRate.x - firstRate.x) * .4,
      firstRate.y + firstRate.height / 2 + (lastRate.y - firstRate.y) * .4);
    check('clicking return line inserts a draggable point', (await points(page, 'rate')).length === rateBeforeInsert.length + 1);
    await verify(page, 'line insertion');
    const showView = (page, kind, mode) => page.locator(`#${kind}-editor [data-view="${mode}"]`).click();
    const tableInput = (kind, index) => page.locator(`#${kind}-editor .curve-table input[data-index="${index}"]`);
    await showView(page, 'rate', 'table');
    const savedRateValue = (await points(page, 'rate'))[0].value;
    await tableInput('rate', 0).fill('-100'); await tableInput('rate', 0).press('Enter');
    check('invalid rate edit keeps prior curve and reports error', await page.locator('#planner-error').isVisible() &&
      (await points(page, 'rate'))[0].value === savedRateValue);
    await tableInput('rate', 0).fill('2.1234'); await tableInput('rate', 0).press('Enter');
    check('custom return numeric edit works', (await points(page, 'rate'))[0].value === 2.1234);
    await showView(page, 'rate', 'chart');
    await showView(page, 'income', 'table');
    await tableInput('income', 0).fill('13000'); await tableInput('income', 0).press('Enter');
    check('custom income numeric edit works', (await points(page, 'income'))[0].value === 13000);
    await showView(page, 'income', 'chart');
    const beforeInterior = await points(page, 'expense');
    await drag(page, 'expense', 1, 22, 15);
    const afterInterior = await points(page, 'expense');
    check('interior point supports both age and amount drag', beforeInterior[1].age !== afterInterior[1].age &&
      beforeInterior[1].value !== afterInterior[1].value);
    check('dragged age snaps to a quarter', Math.abs((afterInterior[1].age - afterInterior[0].age) * 4 - Math.round((afterInterior[1].age - afterInterior[0].age) * 4)) < 1e-9);
    await page.locator('#expense-editor .add-point').click();
    check('add point button increases node count', (await points(page, 'expense')).length === afterInterior.length + 1);
    await showView(page, 'expense', 'table');
    await tableInput('expense', 0).fill('10000'); await tableInput('expense', 0).press('Enter');
    check('numeric input updates curve', (await points(page, 'expense'))[0].value === 10000);
    // 每页十年：拖动后的锚点在 46 岁 3 个月，位于第 2 页；添加锚点在它前面插入了一个新锚点，所以下标是 2。
    await page.locator('#expense-editor .next-rows').click();
    await page.locator('#expense-editor .curve-table [data-remove="2"]').click();
    check('interior point removal works', (await points(page, 'expense')).length === afterInterior.length);
    await showView(page, 'expense', 'chart');
    // 方向键调整的是当前选中的锚点（删除后选中了它前面的那一个）。
    const selectedAnchor = await page.evaluate(() => Number(document.querySelector('#expense-editor circle.selected')?.dataset.index ?? 0));
    const selectedBefore = (await points(page, 'expense'))[selectedAnchor].value;
    await page.locator(`#expense-editor circle[data-index="${selectedAnchor}"]`).focus();
    await page.keyboard.press('ArrowUp');
    check('keyboard input updates value', Math.abs((await points(page, 'expense'))[selectedAnchor].value - selectedBefore - 100) < 1e-5);

    await set(page, 'start-age', 40); await set(page, 'expected-lifespan', 80);
    for (const kind of ['expense', 'income', 'rate']) {
      const current = await points(page, kind);
      check(kind + ' age range follows controls', current[0].age === 40 && current.at(-1).age === 80);
    }
    check('range becomes 480 months', (await page.locator('#month-range').innerText()).includes('480'));
    await verify(page, 'new age range');
    await set(page, 'expected-lifespan', 90);
    check('range extension preserves old end amount', (await points(page, 'expense')).at(-2).value === (await points(page, 'expense')).at(-1).value);
    await set(page, 'expected-lifespan', 40);
    check('invalid lifespan rejected', await page.locator('#planner-error').isVisible() &&
      await page.locator('#cashflow-export').isDisabled() && (await page.locator('#result-value').innerText()) === '—');
    await set(page, 'expected-lifespan', 85);
    await verify(page, 'invalid input recovery');
    // 全部策略模板都能套用且带有说明，计算结果与独立运行的模型一致。
    for (const kind of ['income', 'expense', 'rate']) {
      const names = (await page.locator('#' + kind + '-preset option').evaluateAll(options => options.map(option => option.value))).filter(name => name !== 'custom');
      for (const name of names) {
        await page.locator('#' + kind + '-preset').selectOption(name);
        const expected = M.plan(await configFromPage(page)).summary;
        check(`${kind} template ${name} applies with a note`, !await page.locator('#planner-error').isVisible() &&
          (await page.locator('#' + kind + '-note').innerText()).length > 10 &&
          Math.abs(money(await page.locator('#result-value').innerText()) - expected.initialCapital) <= .0051);
      }
    }
    await page.locator('#income-preset').selectOption('none');
    check('no income template zeroes the whole curve', (await points(page, 'income')).every(point => point.value === 0));
    await page.locator('#income-preset').selectOption('early');
    check('early retirement stops salary at 50 and starts pension at 65', await page.locator('#retirement-age').inputValue() === '50' &&
      (await points(page, 'income')).some(point => point.age === 50 + 1 / 12 && point.value === 0) &&
      (await points(page, 'income')).some(point => point.age === 65 + 1 / 12 && point.value === 3200));
    await page.locator('#rate-preset').selectOption('volatile');
    check('volatile preset includes negative returns', (await points(page, 'rate')).some(point => point.value < 0));
    await verify(page, 'volatile returns');
    await page.locator('#income-preset').selectOption('salary'); await page.locator('#expense-preset').selectOption('aging');
    await page.locator('#rate-mode').selectOption('nominal');
    await verify(page, 'nominal returns');

    await page.locator('[data-mode="budget"]').click();
    check('existing deposit input revealed', await page.locator('#initial-capital').isVisible());
    // 预算模式：月支出是算出来的结果，支出板块排到收入和收益率之后，作为结果展示。
    tops = await cardTops(page);
    check('budget mode presents spending as a result after income and return', tops.income < tops.rate && tops.rate < tops.expense && tops.expense < tops.overview &&
      (await page.locator('#expense-eyebrow').innerText()) === '04 / 可支持的月支出' && (await page.locator('#income-eyebrow').innerText()).startsWith('02') &&
      (await page.locator('#rate-eyebrow').innerText()).startsWith('03') && (await page.locator('#expense-tag').innerText()) === '可支持的月支出 · 元' &&
      (await page.locator('#expense-template-name').innerText()) === '分配模板' && !await page.locator('#expense-base').isVisible() &&
      !await page.locator('#expense-apply').isVisible());
    check('deposit and inheritance default to ten-thousands', await page.locator('#amount-unit').inputValue() === '10000' &&
      await page.locator('#initial-capital').inputValue() === '30' && await page.locator('#terminal-balance').inputValue() === '10' &&
      (await page.locator('.amount-unit').allTextContents()).join() === '万元,万元');
    await set(page, 'initial-capital', 300);
    const unitResult = await page.locator('#result-value').innerText();
    await page.locator('#amount-unit').selectOption('1');
    check('switching to yuan keeps both amounts and result', await page.locator('#initial-capital').inputValue() === '3000000' &&
      await page.locator('#terminal-balance').inputValue() === '100000' && (await page.locator('.amount-unit').allTextContents()).join() === '元,元' &&
      await page.locator('#result-value').innerText() === unitResult);
    await page.locator('#amount-unit').selectOption('10000');
    check('switching back to ten-thousands restores the display', await page.locator('#initial-capital').inputValue() === '300' &&
      await page.locator('#terminal-balance').inputValue() === '10' && await page.locator('#result-value').innerText() === unitResult);
    const budgetConfig = await verify(page, 'budget solve');
    const beforeBudget = await points(page, 'expense');
    await drag(page, 'expense', 1, 0, -30);
    const afterBudget = await points(page, 'expense');
    check('budget drag changes expense distribution', Math.abs(beforeBudget[1].value / beforeBudget[0].value -
      afterBudget[1].value / afterBudget[0].value) > .001);
    await verify(page, 'budget redistribution');
    check('budget result remains finite', Number.isFinite(money(await page.locator('#result-value').innerText())));
    await page.screenshot({ path: path.join(output, 'desktop-budget.png'), fullPage: true });
    const csv = await download(page, 'cashflow-export', 'monthly.csv');
    const lines = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    check('export includes returns and all months', lines[0] === M.plannerFields.join(',') && lines.length === 541);
    const rows = lines.slice(1).map(line => Object.fromEntries(M.plannerFields.map((field, index) => [field, Number(line.split(',')[index])])));
    check('exported balances solvent and reach inheritance', rows.every(row => row.closing_balance >= -1e-5) && rows.at(-1).closing_balance >= 100000 - 1e-5);
    await page.locator('#last-month').click();
    check('last month in ledger ends at lifespan', (await page.locator('#cashflow-body tr').last().innerText()).includes('85 岁'));
    // 逐月明细：每页一岁，表尾合计；“动用本金”是支出超过收入与投资收益的部分。
    const ledgerFlows = M.plan(await configFromPage(page)).flows, startAge = Number(await page.locator('#start-age').inputValue());
    const ageYear = index => Math.floor(startAge + index / 12 + 1e-9), used = flow => Math.max(0, flow.expense - flow.income - flow.interest);
    const near = (text, value) => text === '—' ? value < .005 : Math.abs(Number(text.replaceAll(',', '')) - value) <= .011;
    const add = (flows, field) => flows.reduce((total, flow) => total + flow[field], 0);
    const usedTotal = flows => flows.reduce((total, flow) => total + used(flow), 0), usedMonths = flows => flows.filter(flow => used(flow) > .005).length;
    const groups = [];
    ledgerFlows.forEach((flow, index) => {
      const year = ageYear(index), last = groups.at(-1);
      if (last && last.year === year) last.flows.push(flow); else groups.push({ year, flows: [flow] });
    });
    const lastYear = groups.at(-1).flows;
    const monthRows = await page.locator('#cashflow-body tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
    check('monthly ledger pages by age with principal columns', await page.locator('#month-view thead th').count() === 10 && monthRows.length === lastYear.length &&
      monthRows.every((cells, index) => { const flow = lastYear[index]; return Number(cells[0]) === flow.month &&
        cells[7] === (used(flow) > .005 ? '是' : '否') && near(cells[8], used(flow)) && near(cells[9], flow.closing_balance); }));
    const foot = await page.locator('#cashflow-foot tr').evaluate(row => ({
      cells: [...row.cells].map(cell => cell.textContent), columns: [...row.cells].reduce((count, cell) => count + cell.colSpan, 0) }));
    // 合计行的列数必须与表头一致，否则数值会错位到相邻列。
    check('monthly ledger foot aligns with header columns', foot.columns === 10 && foot.cells.length === 8);
    check('monthly ledger foot totals the age year', foot.cells[0].startsWith(`${groups.at(-1).year} 岁合计`) && near(foot.cells[1], lastYear[0].opening_balance) &&
      near(foot.cells[2], add(lastYear, 'interest')) && near(foot.cells[3], add(lastYear, 'income')) && near(foot.cells[4], add(lastYear, 'expense')) &&
      foot.cells[5] === `是 · ${usedMonths(lastYear)} 个月` && near(foot.cells[6], usedTotal(lastYear)) && near(foot.cells[7], lastYear.at(-1).closing_balance));
    await page.locator('[data-ledger="year"]').click();
    const yearRows = await page.locator('#year-body tr').evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
    check('yearly table has one row per age year', await page.locator('#year-view').isVisible() && yearRows.length === groups.length &&
      yearRows[0].slice(0, 2).join() === `${startAge} 岁,第 1–12 月`);
    check('yearly table matches the model', groups.every((group, index) => {
      const cells = yearRows[index], flows = group.flows, months = usedMonths(flows);
      return cells[0] === `${group.year} 岁` && cells[1] === `第 ${flows[0].month}–${flows.at(-1).month} 月` && near(cells[2], add(flows, 'income')) &&
        near(cells[3], add(flows, 'expense')) && near(cells[4], add(flows, 'interest')) && cells[5] === (months ? `是 · ${months} 个月` : '否') &&
        near(cells[6], usedTotal(flows)) && near(cells[7], flows.at(-1).closing_balance);
    }));
    check('some age years draw on principal', yearRows.some(cells => cells[5].startsWith('是')));
    await page.locator('#year-body tr', { hasText: `${startAge + 20} 岁` }).click();
    check('clicking an age year opens its months', await page.locator('#month-view').isVisible() &&
      (await page.locator('#table-range').innerText()).startsWith(`${startAge + 20} 岁`));
    await page.locator('#previous-page').click();
    check('ledger pagination changes month range', (await page.locator('#table-range').innerText()).startsWith(`${startAge + 19} 岁`));

    await download(page, 'save-button', 'roundtrip.json');
    const savedValue = await page.locator('#result-value').innerText();
    await page.locator('#reset-button').click();
    await page.locator('#scenario-input').setInputFiles(path.join(output, 'roundtrip.json'));
    await page.waitForFunction(expected => document.querySelector('#result-value').textContent === expected, savedValue);
    check('complete JSON roundtrip restores budget and curves', await page.locator('[data-mode="budget"]').getAttribute('aria-pressed') === 'true');
    await verify(page, 'JSON restored plan');
    fs.writeFileSync(path.join(output, 'invalid.json'), JSON.stringify({ format: 'life-capital', version: 1, config: { ...budgetConfig, ratePoints: [[40, -100], [85, 1]] } }));
    await page.locator('#scenario-input').setInputFiles(path.join(output, 'invalid.json'));
    await page.locator('#planner-error').waitFor({ state: 'visible' });
    check('invalid JSON preserves valid plan', await page.locator('#planner-error').isVisible() &&
      (await page.locator('#result-value').innerText()) === savedValue);
    await set(page, 'initial-capital', 0); await set(page, 'terminal-balance', 10000);
    check('unreachable inheritance clearly reported', (await page.locator('#result-value').innerText()) === '—' &&
      (await page.locator('#result-detail').innerText()).includes('补充存款'));
    const infeasibleCSV = await download(page, 'cashflow-export', 'infeasible.csv');
    const expenseIndex = M.plannerFields.indexOf('expense');
    check('infeasible plan exports actual zero spending', infeasibleCSV.replace(/^\uFEFF/, '').trim().split(/\r?\n/).slice(1)
      .every(line => Number(line.split(',')[expenseIndex]) === 0));
    await page.locator('#reset-button').click();
    await page.locator('[data-mode="budget"]').click();
    await set(page, 'initial-capital', 0); await set(page, 'terminal-balance', 0);
    await page.locator('#income-preset').selectOption('none');
    check('zero available funds do not erase retained distribution', (await points(page, 'expense')).some(point => point.value > 0));
    await set(page, 'initial-capital', 100);
    await verify(page, 'spending recovers when funds are added');
    // 预算模式下“参考月金额”和“应用模板”不再显示：把两个端点都拖到底线，使分配全为零。
    await page.locator('#expense-preset').selectOption('fixed');
    await drag(page, 'expense', 0, 0, 500); await drag(page, 'expense', 1, 0, 500);
    check('all zero distribution produces actionable message', (await points(page, 'expense')).every(point => point.value === 0) &&
      (await page.locator('#result-detail').innerText()).includes('全为零'));

    // 模板边界直接对照业务预期金额，避免只比较页面与同一个求解器。
    const boundary = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); observe(boundary);
    await boundary.goto(url, { waitUntil: 'networkidle' });
    const firstIncome = async () => {
      // 结果卡同步更新，明细表在下一帧绘制，读取前先等该帧完成。
      await boundary.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      return boundary.locator('#cashflow-body .col-income').first().evaluate(cell =>
        Number(cell.textContent.replaceAll(',', '')));
    };
    await set(boundary, 'start-age', 62); await set(boundary, 'retirement-age', 60);
    await boundary.locator('#income-apply').click();
    check('retired before pension age keeps the income gap', !await boundary.locator('#planner-error').isVisible() &&
      await firstIncome() === 0 && (await points(boundary, 'income')).some(point => point.age === 65 && point.value === 0) &&
      Math.abs(money(await boundary.locator('#result-value').innerText()) - 1221586.40) <= .0051);
    await boundary.locator('#reset-button').click();
    await set(boundary, 'expected-lifespan', 60); await boundary.locator('#income-apply').click();
    check('plan ending before retirement retains full salary', !await boundary.locator('#planner-error').isVisible() &&
      (await points(boundary, 'income')).every(point => point.value === 8000) && await firstIncome() === 8000 &&
      money(await boundary.locator('#result-value').innerText()) === 0);
    await set(boundary, 'expected-lifespan', 65); await boundary.locator('#income-apply').click();
    check('plan ending at retirement has distinct anchors and full salary', !await boundary.locator('#planner-error').isVisible() &&
      (await points(boundary, 'income')).every(point => point.value === 8000));
    await boundary.locator('#reset-button').click(); await set(boundary, 'start-age', 64.5);
    for (const [name, amount] of [['growth', 8000], ['freelance', 10400], ['entrepreneur', 1600]]) {
      await boundary.locator('#income-preset').selectOption(name);
      check(name + ' supports less than a year before retirement', !await boundary.locator('#planner-error').isVisible() &&
        await firstIncome() === amount &&
        (await points(boundary, 'income')).some(point => point.age === 65 + 1 / 12 && point.value === 3200));
    }
    await boundary.locator('#reset-button').click();
    const safeValue = await boundary.locator('#result-value').innerText(), safeRate = await points(boundary, 'rate');
    await set(boundary, 'rate-base', 100); await boundary.locator('#rate-apply').click();
    check('unreliable compounding reports an error and retains the valid plan',
      (await boundary.locator('#planner-error').innerText()).includes('超出可可靠计算的数值范围') &&
      (await boundary.locator('#result-value').innerText()) === safeValue &&
      JSON.stringify(await points(boundary, 'rate')) === JSON.stringify(safeRate));
    fs.writeFileSync(path.join(output, 'large-weights.json'), JSON.stringify({ format: 'life-capital', version: 1,
      config: { mode: 'budget', rateMode: 'effective', startAge: 35, expectedLifespan: 36, initialCapital: 100, terminalBalance: 200,
        incomePoints: [[35, 0], [36, 0]], expensePoints: [[35, 1e11], [36, 1e11]], ratePoints: [[35, 0], [36, 0]] } }));
    await boundary.locator('#scenario-input').setInputFiles(path.join(output, 'large-weights.json'));
    await boundary.waitForFunction(() => document.querySelector('#result-detail').textContent.includes('补充存款'));
    check('large distribution weights cannot conceal an inheritance shortfall',
      (await boundary.locator('#result-value').innerText()) === '—' &&
      money(await boundary.locator('#stat-balance').innerText()) === 100);
    await boundary.close();

    // 周期编辑：按季细化、缩放、框选多选、整组拖动、表格精确输入与键盘。
    const dense = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); observe(dense);
    await dense.goto(url, { waitUntil: 'networkidle' });
    const expense = '#expense-editor', selected = () => dense.locator(expense + ' circle.selected').count();
    const result = () => dense.locator('#result-value').innerText();
    const rowsOf = kind => dense.locator(`#${kind}-editor tbody tr`), labelOf = kind => dense.locator(`#${kind}-editor .range-label`).innerText();
    await dense.locator('#income-preset').selectOption('none');
    let sparse = await result();
    check('default curve keeps a sparse set of anchors', (await points(dense, 'expense')).length === 8);
    // 不计收入时所需存款为正，拖动任一输入曲线都必须改变结果。
    await drag(dense, 'expense', 0, 0, -28);
    check('dragging an expense anchor changes the required capital', await result() !== sparse);
    await verify(dense, 'expense drag changes result'); sparse = await result();
    await drag(dense, 'rate', 0, 0, 65);
    check('dragging a return anchor changes the required capital', await result() !== sparse);
    await verify(dense, 'return drag changes result'); sparse = await result();
    // 收入全为 0 时纵轴范围只有 1000，一个 500 步长约需 115 像素，所以拖得远一些。
    await drag(dense, 'income', 0, 0, -120);
    check('dragging an income anchor changes the required capital', await result() !== sparse);
    await verify(dense, 'income drag changes result'); sparse = await result();
    check('default granularity is quarterly', await dense.locator(expense + ' .period-step select').inputValue() === '3' &&
      (await dense.locator(expense + ' .refine').innerText()) === '按季细化');
    await dense.locator(expense + ' .refine').click();
    check('quarterly refinement adds one anchor per quarter', (await points(dense, 'expense')).length === 201);
    check('quarterly refinement keeps curve shape and result', await result() === sparse);
    await verify(dense, 'quarterly anchors match model');
    // 悬停读数：不按下即可查看所在月份的取值。
    const hoverTip = kind => dense.locator(`#${kind}-editor .hover-tip text`).textContent();
    await dense.mouse.move(...await at(dense, 'expense', 300, 120));
    check('hovering a curve shows the month and its value', /岁( \d+ 个月)? · [\d,.]+元 \/ 月$/.test(await hoverTip('expense')) &&
      await dense.locator(expense + ' .hover-line').count() === 1);
    const hovered = await hoverTip('expense');
    await dense.mouse.move(...await at(dense, 'expense', 600, 120));
    check('hover readout follows the pointer', await hoverTip('expense') !== hovered);
    await dense.mouse.move(...await at(dense, 'rate', 400, 130));
    check('hovering the return curve shows a percentage', /[\d.]+%$/.test(await hoverTip('rate')));
    await dense.mouse.move(...await at(dense, 'expense', 300, 250));
    check('hover readout clears outside the plot', await dense.locator(expense + ' .hover-tip').count() === 0);
    // 悬停后直接在圆点上按下：悬停层不能拦截操作；轻微抖动不改动数值。
    const anchor = await dense.locator(expense + ' circle[data-index="2"]').boundingBox(), kept = (await points(dense, 'expense'))[2].value;
    await dense.mouse.move(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2);
    await dense.mouse.down(); await dense.mouse.move(anchor.x + anchor.width / 2 + 2, anchor.y + anchor.height / 2 + 2, { steps: 2 }); await dense.mouse.up();
    check('hover layer does not block pressing, small jitter keeps value', (await points(dense, 'expense'))[2].value === kept);
    for (let i = 0; i < 4; i++) await dense.locator(expense + ' .zoom-in').click();
    check('zoomed axis labels show single months',
      (await dense.locator(expense + ' .axis-label').allTextContents()).some(text => /岁\d+个月/.test(text)));
    check('zoom enables zoom-out and full-range buttons',
      await dense.locator(expense + ' .zoom-out').isEnabled() && await dense.locator(expense + ' .zoom-all').isEnabled());
    const visible = await dense.locator(expense + ' circle').count();
    check('zoom renders only visible anchors', visible > 10 && visible < 201);
    await dense.keyboard.down('Control');
    await dense.mouse.move(...await at(dense, 'expense', 400, 120)); await dense.mouse.wheel(0, -200);
    await dense.keyboard.up('Control');
    check('ctrl+wheel zooms in further', await dense.locator(expense + ' circle').count() < visible);
    const boxFrom = await at(dense, 'expense', 70, 40), boxTo = await at(dense, 'expense', 770, 218);
    await dense.mouse.move(...boxFrom); await dense.mouse.down(); await dense.mouse.move(...boxTo, { steps: 6 });
    check('box selection previews anchors while dragging', (await dense.locator(expense + ' .point-caption').textContent()).includes('已选'));
    await dense.mouse.up();
    const picked = await dense.locator(expense + ' circle.selected').evaluateAll(nodes => nodes.map(node => Number(node.dataset.index)));
    // 选框 (67～773, 37～221) 之外的圆点不应被选中。
    const inside = await dense.locator(expense + ' circle').evaluateAll(nodes => nodes.filter(node =>
      node.cx.baseVal.value >= 67 && node.cx.baseVal.value <= 773 && node.cy.baseVal.value >= 37 && node.cy.baseVal.value <= 221).length);
    check('box selection selects exactly the anchors inside rectangle', picked.length > 3 && picked.length === inside);
    const beforeDrag = await points(dense, 'expense');
    const grab = await dense.locator(expense + ' circle.selected').nth(1).boundingBox();
    await dragMouse(dense, [grab.x + grab.width / 2, grab.y + grab.height / 2], [grab.x + grab.width / 2 + 2, grab.y + grab.height / 2 - 30]);
    const afterDrag = await points(dense, 'expense'), deltas = picked.map(index => afterDrag[index].value - beforeDrag[index].value);
    check('group drag moves every selected anchor by the same amount', deltas[0] > 0 && deltas.every(delta => Math.abs(delta - deltas[0]) < 1e-6));
    check('group drag leaves other anchors unchanged', afterDrag.every((point, index) => picked.includes(index) || point.value === beforeDrag[index].value));
    check('selection survives group drag', await selected() === picked.length);
    await verify(dense, 'group drag matches model');
    const member = await dense.locator(expense + ' circle.selected').first().boundingBox(), spot = [member.x + member.width / 2, member.y + member.height / 2];
    await shiftClick(dense, spot);
    check('shift-click removes anchor from selection', await selected() === picked.length - 1);
    await shiftClick(dense, spot);
    check('shift-click adds anchor back to selection', await selected() === picked.length);
    await dense.locator(expense + ' .zoom-out').click(); // 缩小后视图内出现未选中的锚点
    const loose = await dense.locator(expense + ' circle:not(.selected)').first().boundingBox();
    await dense.mouse.click(loose.x + loose.width / 2, loose.y + loose.height / 2);
    check('plain click selects a single anchor', await selected() === 1);
    const firstAge = () => dense.locator(expense + ' circle').first().getAttribute('data-age').then(Number);
    const beforePan = await firstAge();
    await dragMouse(dense, await at(dense, 'expense', 500, 246), await at(dense, 'expense', 150, 246));
    check('dragging the axis pans the view', await firstAge() > beforePan + .2);
    for (let i = 0; i < 3; i++) await dense.locator('#rate-editor .zoom-in').click();
    const beforeRate = await result();
    await dense.locator('#rate-editor .refine').click();
    const rate = await points(dense, 'rate');
    check('quarterly refinement only fills the displayed range', rate.length > 2 && rate.length < 100 && rate[0].age === 35 && rate.at(-1).age === 85);
    check('quarterly refinement on flat return keeps result', await result() === beforeRate);
    await dense.locator(expense + ' .zoom-all').click();
    check('full-range button restores every anchor', await dense.locator(expense + ' circle').count() === 201 && await dense.locator(expense + ' .zoom-all').isDisabled());
    // 表格视图：按季逐行列出，每页十年。
    await dense.locator(expense + ' [data-view="table"]').click();
    check('table view replaces the chart', !await dense.locator(expense + ' svg').isVisible() && await dense.locator(expense + ' .curve-table').isVisible());
    check('quarterly table lists ten years per page', await rowsOf('expense').count() === 40 &&
      await labelOf('expense') === '第 1/5 页 · 35 岁 ～ 44 岁 9 个月 · 共 201 个锚点');
    check('table rows show age in years and months', (await dense.locator(expense + ' tbody tr td:first-child').allTextContents()).slice(0, 3).join('|') === '35 岁|35 岁 3 个月|35 岁 6 个月');
    await dense.locator(expense + ' .next-rows').click();
    check('table next page lists later quarters', (await labelOf('expense')).startsWith('第 2/5 页 · 45 岁') &&
      await dense.locator(expense + ' tbody td:nth-child(2)').first().innerText() === '第 40 季');
    await dense.locator(expense + ' [data-view="chart"]').click();
    // 表格精确输入：未设值的期显示过渡值，填数即成为锚点。收入恢复为含退休切换的默认曲线。
    await dense.locator('#income-preset').selectOption('salary');
    await dense.locator('#income-editor [data-view="table"]').click();
    check('unset periods show interpolated values', await rowsOf('income').nth(3).evaluate(row => row.classList.contains('derived')) &&
      (await points(dense, 'income')).length === 4);
    const cell = dense.locator('#income-editor .curve-table input').nth(3);
    await cell.fill('7777'); await cell.press('Enter');
    check('typing a value turns the period into an anchor', (await points(dense, 'income')).length === 5 && (await points(dense, 'income'))[1].value === 7777);
    check('Enter moves focus to the next row input', await dense.evaluate(() =>
      [...document.activeElement.closest('tbody').rows].indexOf(document.activeElement.closest('tr'))) === 4);
    await verify(dense, 'table input matches model');
    await dense.keyboard.type('8888'); await dense.keyboard.press('Enter');
    check('typing replaces the selected value of the next row', (await points(dense, 'income'))[2].value === 8888);
    await dense.locator('#income-editor .curve-table [data-remove="1"]').click();
    check('clear button removes the anchor and restores interpolation', (await points(dense, 'income')).length === 5 &&
      await rowsOf('income').nth(3).evaluate(row => row.classList.contains('derived')));
    const unset = dense.locator('#income-editor .curve-table input').nth(5);
    await unset.fill(''); await unset.press('Tab');
    check('leaving an unset period empty changes nothing', (await points(dense, 'income')).length === 5 && !await dense.locator('#planner-error').isVisible());
    // 粒度切换：每年时，不在年初的锚点（退休切换）单独成行。
    await dense.locator('#income-editor .period-step select').selectOption('12');
    check('yearly granularity changes rows and refine label', await rowsOf('income').count() === 25 &&
      (await dense.locator('#income-editor .refine').innerText()) === '按年细化');
    await dense.locator('#income-editor .next-rows').click();
    check('anchors between periods keep their own row', await rowsOf('income').count() === 27 &&
      (await rowsOf('income').evaluateAll(rows => rows.map(row => row.innerText.replace(/\s+/g, ' ')))).some(text => text.includes('65 岁 1 个月 锚点')));
    await dense.locator('#income-editor .period-step select').selectOption('3');
    await dense.locator('#income-editor [data-view="chart"]').click();
    await dense.locator(expense + ' circle[data-index="5"]').focus();
    check('only the primary anchor is in tab order', await dense.locator(expense + ' circle[tabindex="0"]').count() === 1);
    await dense.keyboard.press('PageDown');
    check('PageDown moves focus to next anchor', await dense.evaluate(() => document.activeElement.dataset.index) === '6');
    await dense.keyboard.down('Shift'); await dense.keyboard.press('PageDown'); await dense.keyboard.up('Shift');
    check('Shift+PageDown extends selection', await selected() === 2);
    const beforeKey = await points(dense, 'expense');
    await dense.keyboard.press('ArrowUp');
    const afterKey = await points(dense, 'expense');
    check('arrow key adjusts every selected anchor', afterKey[6].value - beforeKey[6].value === 100 && afterKey[7].value - beforeKey[7].value === 100);
    await dense.keyboard.press('Delete');
    check('Delete removes every selected interior anchor', (await points(dense, 'expense')).length === 199);
    await verify(dense, 'keyboard editing matches model');
    await dense.locator(expense + ' .zoom-in').click();
    await set(dense, 'expected-lifespan', 90);
    // 延长寿命时原终点保留为内部锚点：199 个锚点加新的终点。
    check('age range change returns to full range', await dense.locator(expense + ' circle').count() === 200 && await dense.locator(expense + ' .zoom-all').isDisabled());
    const savedCounts = await Promise.all(['expense', 'rate'].map(kind => points(dense, kind).then(list => list.length)));
    await download(dense, 'save-button', 'dense.json');
    const denseValue = await result();
    await dense.locator('#reset-button').click();
    check('reset restores the sparse default curve', (await points(dense, 'expense')).length === 8 &&
      (await points(dense, 'income')).length === 4 && (await points(dense, 'rate')).length === 2 &&
      (await dense.locator('#expense-note').innerText()).includes('医疗'));
    await dense.locator('#scenario-input').setInputFiles(path.join(output, 'dense.json'));
    await dense.waitForFunction(expected => document.querySelector('#result-value').textContent === expected, denseValue);
    const restored = await Promise.all(['expense', 'rate'].map(kind => points(dense, kind).then(list => list.length)));
    check('JSON roundtrip restores quarterly anchors', restored[0] === 200 && restored[0] === savedCounts[0] && restored[1] === savedCounts[1]);
    await verify(dense, 'restored quarterly plan');
    await set(dense, 'start-age', 35.5);
    // 明细表在下一帧重绘，先等标签更新再断言。
    await dense.waitForFunction(() => document.querySelector('#table-range').textContent.includes('654'));
    check('ledger groups months by the age in progress', (await dense.locator('#table-range').innerText()).startsWith('35 岁 · 第 1–6 月'));

    const offline = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); observe(offline);
    await offline.goto('file://' + path.join(siteRoot, entry), { waitUntil: 'networkidle' });
    await verify(offline, 'offline file computes full plan');
    await drag(offline, 'rate', 0, 0, 50);
    await verify(offline, 'offline drag works');
    await offline.screenshot({ path: path.join(output, 'offline.png'), fullPage: true });

    const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true,
      hasTouch: true, deviceScaleFactor: 1 });
    const mobile = await mobileContext.newPage(); observe(mobile);
    await mobile.goto(url, { waitUntil: 'networkidle' }); await verify(mobile, 'mobile calculation');
    check('mobile has no horizontal page overflow', await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    // 窄屏结果卡移入顶部常驻栏：滚动到任意位置都应可见，并随输入实时更新。
    check('mobile moves the result card into a sticky dock', await mobile.evaluate(() => {
      const dock = document.querySelector('.result-dock'), card = document.querySelector('.result-card');
      return !!dock && !!card && dock.contains(card) && getComputedStyle(dock).position === 'sticky' &&
        dock.getBoundingClientRect().height > 40;
    }));
    const dockedBefore = await mobile.locator('#result-value').innerText();
    await set(mobile, 'terminal-balance', 20);
    await mobile.waitForFunction(before => document.querySelector('#result-value').textContent !== before, dockedBefore);
    await mobile.evaluate(() => scrollTo({ top: document.body.scrollHeight * 0.6, behavior: 'instant' }));
    await mobile.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check('mobile dock stays pinned and live while scrolling', await mobile.evaluate(before => {
      const dock = document.querySelector('.result-dock'), card = document.querySelector('.result-card');
      if (!dock || !card || !dock.contains(card)) return false;
      const box = dock.getBoundingClientRect();
      return Math.abs(box.top) <= 1 && box.height > 40 && document.getElementById('result-value').textContent !== before;
    }, dockedBefore));
    await set(mobile, 'terminal-balance', 10);
    await mobile.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    // 轨迹图在窄屏应占满卡片宽度，图例不再折行压住轴名；明细列按含义着色。
    check('mobile overview chart uses the full card width', await mobile.evaluate(() => {
      const card = document.querySelector('.overview-card').getBoundingClientRect().width;
      const chart = document.getElementById('overview-chart').getBoundingClientRect().width;
      return chart >= card - 2;
    }));
    check('mobile ledger colors distinguish income, expense, balance and rate', await mobile.evaluate(() => {
      const color = selector => getComputedStyle(document.querySelector(selector)).color;
      const colors = ['.col-income', '.col-expense', '.col-closing', '.col-rate', '.col-interest']
        .map(selector => color('#cashflow-body tr ' + selector));
      return new Set(colors).size === colors.length;
    }));
    // 图表提示框层级要低于顶部结果栏；页面滚动时提示应收起，避免压住规划结果。
    await mobile.evaluate(() => document.querySelector('.overview-card').scrollIntoView({ block: 'center', behavior: 'instant' }));
    const chartBox = await mobile.locator('#overview-chart').boundingBox();
    await mobile.touchscreen.tap(chartBox.x + chartBox.width * 0.5, chartBox.y + chartBox.height * 0.3);
    await mobile.waitForTimeout(300);
    const tooltip = await mobile.evaluate(() => {
      const chart = document.getElementById('overview-chart');
      const tip = [...chart.querySelectorAll('div')].find(node =>
        getComputedStyle(node).position === 'absolute' && node.textContent.includes('账户余额'));
      return tip && { z: Number(getComputedStyle(tip).zIndex), opacity: Number(getComputedStyle(tip).opacity),
        dockZ: Number(getComputedStyle(document.querySelector('.result-dock')).zIndex) };
    });
    check('overview tooltip stays below the result dock', !!tooltip && tooltip.opacity > .5 && tooltip.z < tooltip.dockZ);
    await mobile.evaluate(() => scrollBy({ top: 300, behavior: 'instant' }));
    await mobile.waitForTimeout(600);
    check('overview tooltip hides when scrolling', await mobile.evaluate(() => {
      const chart = document.getElementById('overview-chart');
      const tip = [...chart.querySelectorAll('div')].find(node =>
        getComputedStyle(node).position === 'absolute' && node.textContent.includes('账户余额'));
      return !tip || Number(getComputedStyle(tip).opacity) < .05;
    }));
    await mobile.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await mobile.locator('[data-mode="budget"]').click(); await verify(mobile, 'mobile budget mode');
    const touchPoint = mobile.locator('#expense-editor circle[data-index="0"]');
    await touchPoint.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const touchBox = await touchPoint.boundingBox(), priorTouch = await points(mobile, 'expense');
    const session = await mobileContext.newCDPSession(mobile);
    const x = touchBox.x + touchBox.width / 2, y = touchBox.y + touchBox.height / 2;
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 25 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    check('touch drag changes expense point', (await points(mobile, 'expense'))[0].value !== priorTouch[0].value);
    await verify(mobile, 'mobile touch model');
    await mobile.locator('#expense-editor .refine').click();
    for (let i = 0; i < 5; i++) await mobile.locator('#expense-editor .zoom-in').click();
    const touchFrom = await at(mobile, 'expense', 70, 40), touchTo = await at(mobile, 'expense', 330, 210);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchFrom[0], y: touchFrom[1] }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touchTo[0], y: touchTo[1] }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    check('touch box selection selects multiple anchors', await mobile.locator('#expense-editor circle.selected').count() > 1);
    await verify(mobile, 'mobile quarterly model');
    await mobile.locator('#expense-editor [data-view="table"]').click();
    check('mobile table view fits the screen', await mobile.locator('#expense-editor .curve-table').isVisible() &&
      await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await mobile.screenshot({ path: path.join(output, 'mobile.png'), fullPage: true });
    if (deployment) {
      const nested = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); observe(nested);
      await nested.goto(origin + '/nested/planner/', { waitUntil: 'networkidle' });
      await verify(nested, 'subdirectory deployment capital solve');
      await nested.locator('[data-mode="budget"]').click();
      await verify(nested, 'subdirectory deployment budget solve');
      check('subdirectory deployment renders all charts', await nested.locator('.curve-svg').count() === 3 &&
        await nested.locator('#overview-chart canvas').count() > 0);
      await nested.evaluate(() => document.fonts.ready);
      check('subdirectory deployment loads bundled font', await nested.evaluate(() =>
        [...document.fonts].some(font => font.family === 'Instrument' && font.status === 'loaded')));
    }
    check('no JavaScript errors', results.errors.length === 0);
    check('all resources remain local', results.externalRequests.length === 0);
    check('all page resources load successfully', results.failedRequests.length === 0);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
  }
  console.log(`Verified ${results.checks.length} browser checks.`);
  console.log(`Results: ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
