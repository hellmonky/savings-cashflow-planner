/**
 * 可拖动的 SVG 年龄曲线。SVG 根节点捕获指针，重绘锚点不会中断拖动。
 * 拖动时固定坐标比例；预算重算仍以本次拖动起点的曲线为基准，避免逐帧放大。
 * 鼠标、触屏、键盘和数值表共用同一个 onChange 出口。
 * 编辑粒度默认每季，可选每年、每月：曲线图按粒度吸附和细化，表格视图按粒度逐行精确输入。
 * 横轴可缩放平移；空白处框选或 Shift 加选后，拖动任一选中锚点会带动整组。
 */
(function (root) {
  'use strict';
  const C = root.CapitalCurves;
  const WIDTH = 800, HEIGHT = 258, PLOT = { left: 65, right: 24, top: 34, bottom: 38 };
  const BOTTOM = HEIGHT - PLOT.bottom, MIN_SPAN = 2 / 12, STEPS = [1, 2, 3, 6, 12, 24, 60, 120, 300];
  const PERIODS = { 12: '年', 3: '季', 1: '月' }, PAGING = { 12: 25, 3: 10, 1: 4 };
  const round = (value, digits = 6) => Number(value.toFixed(digits));
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const label = value => Math.abs(value) >= 10000 ? `${round(value / 10000, 1)}万`
    : Math.abs(value) >= 1000 ? `${round(value / 1000, 1)}k` : String(round(value, 2));
  /** 年龄按日常习惯写作“40 岁 1 个月”，整岁省略月份；不是整月时保留两位小数。 */
  const ageText = age => {
    const months = Math.round(age * 12), years = Math.floor(months / 12), rest = months - years * 12;
    return Math.abs(age * 12 - months) < 1e-3 ? `${years} 岁${rest ? ` ${rest} 个月` : ''}` : `${round(age, 2)} 岁`;
  };
  /** 坐标轴上的紧凑写法：“40岁1个月”。 */
  const tickText = age => ageText(age).replace(/ /g, '');
  class CurveEditor {
    constructor(element, { kind, name, unit, color, onChange, onError }) {
      Object.assign(this, { element, kind, name, unit, color, onChange, onError, primary: 0, selection: new Set(),
        points: [], page: 0, pages: 1, view: [0, 1], period: 3 });
      this.width = Math.min(WIDTH, Math.max(340, element.clientWidth));
      element.innerHTML = `<svg class="curve-svg" viewBox="0 0 ${this.width} ${HEIGHT}" role="group"
        aria-label="${name}年龄曲线，可按所选粒度拖动锚点、框选多个锚点，支持缩放"></svg>
        <div class="editor-toolbar">
        <span class="chart-hint">悬停查看数值 · 拖动圆点 · 点击折线新增 · Shift 加选或空白处框选 · Ctrl+滚轮缩放 · 拖动横轴平移</span>
        <span class="table-hint">填写某期的数值即为该期设值；未设值的期按相邻锚点线性过渡。</span>
        <span class="editor-tools"><label class="period-step">粒度<select aria-label="${name}曲线编辑粒度"><option value="12">每年</option><option
          value="3" selected>每季</option><option value="1">每月</option></select></label>
        <span class="view-switch" role="group" aria-label="${name}曲线视图"><button type="button" data-view="chart" aria-pressed="true">曲线图</button><button
          type="button" data-view="table" aria-pressed="false">表格</button></span>
        <span class="chart-tools"><button type="button" class="button small zoom-out" title="缩小：显示更大的年龄范围">－</button><button
          type="button" class="button small zoom-in" title="放大：显示更小的年龄范围，放大后可逐期拖动">＋</button><button
          type="button" class="button small zoom-all" title="显示从起始年龄到预期寿命的完整范围">全程</button><button
          type="button" class="button small refine" title="为当前显示范围内的每一期插入锚点，曲线形状不变">按季细化</button><button
          type="button" class="button small add-point">＋ 添加锚点</button></span>
        <span class="table-tools"><button type="button" class="button small previous-rows">上一页</button><button
          type="button" class="button small next-rows">下一页</button></span></span></div>
        <div class="curve-table"><div class="table-bar"><span class="range-label"></span></div>
        <div class="point-table-wrap"><table class="point-table"><thead><tr><th>年龄</th><th>期次</th>
        <th>${kind === 'rate' ? '年收益率（%）' : `每月${name}（元）`}</th><th>操作</th></tr></thead>
        <tbody></tbody></table></div></div>`;
      this.svg = element.querySelector('svg');
      this.table = element.querySelector('tbody');
      this.tools = element.querySelector('.editor-tools');
      this.svg.addEventListener('pointerdown', event => this.begin(event));
      this.svg.addEventListener('pointermove', event => this.move(event));
      this.svg.addEventListener('pointerleave', () => this.clearHover());
      this.svg.addEventListener('pointerup', event => this.end(event));
      this.svg.addEventListener('pointercancel', event => this.end(event));
      this.svg.addEventListener('lostpointercapture', () => this.finish());
      this.svg.addEventListener('keydown', event => this.key(event));
      this.svg.addEventListener('wheel', event => this.wheel(event), { passive: false });
      element.querySelector('.add-point').addEventListener('click', () => this.addPoint());
      element.querySelector('.refine').addEventListener('click', () => this.refine());
      this.tools.querySelector('.zoom-in').addEventListener('click', () => this.zoom(.5));
      this.tools.querySelector('.zoom-out').addEventListener('click', () => this.zoom(2));
      this.tools.querySelector('.zoom-all').addEventListener('click', () => this.zoom(Infinity));
      this.tools.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => this.switchView(button.dataset.view)));
      element.querySelector('.period-step select').addEventListener('change', event => {
        this.period = Number(event.target.value); this.page = 0;
        element.querySelector('.refine').textContent = `按${PERIODS[this.period]}细化`;
        this.render(); this.renderTable();
      });
      element.querySelector('.previous-rows').addEventListener('click', () => { this.page--; this.renderTable(); });
      element.querySelector('.next-rows').addEventListener('click', () => { this.page++; this.renderTable(); });
      this.table.addEventListener('change', event => this.save(event.target));
      this.table.addEventListener('keydown', event => this.enter(event));
      this.table.addEventListener('click', event => {
        const button = event.target.closest('[data-remove]');
        if (button && button.dataset.remove !== '') this.remove([Number(button.dataset.remove)]);
      });
      new ResizeObserver(() => {
        if (this.drag) return;
        const width = Math.min(WIDTH, Math.max(340, element.clientWidth));
        // 只有宽度变化才需要重绘；切换视图等高度变化不重绘，避免打断键盘操作。
        if (width === this.width) return;
        const focused = this.svg.contains(document.activeElement) ? Number(document.activeElement.dataset.index) : null;
        this.width = width;
        this.svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
        this.render();
        this.svg.querySelector(`[data-index="${focused}"]`)?.focus({ preventScroll: true });
      }).observe(element);
    }
    setPoints(points) {
      const bounds = this.points.length ? [this.points[0][0], this.points.at(-1)[0]] : null;
      this.points = points.map(point => [...point]);
      const start = this.points[0][0], end = this.points.at(-1)[0];
      // 年龄范围变化时回到全程；仍有效的多选保留。
      if (!bounds || bounds[0] !== start || bounds[1] !== end) { this.view = [start, end]; this.page = 0; }
      this.selection = new Set([...this.selection].filter(index => index < this.points.length));
      if (!this.selection.has(this.primary)) { this.primary = Math.min(this.primary, this.points.length - 1); this.selection.add(this.primary); }
      if (!this.drag) this.fit();
      this.render();
      if (!this.drag) this.renderTable();
      this.element.dataset.points = JSON.stringify(this.points);
    }
    reset() {
      this.view = [this.points[0][0], this.points.at(-1)[0]];
      this.page = 0; this.select([0]); this.render(); this.renderTable();
    }
    fit() {
      const values = this.points.map(point => point[1]), min = Math.min(...values), max = Math.max(...values);
      this.range = this.kind === 'rate' ? [Math.max(-99.99, Math.min(-3, min - 2)), Math.max(6, max + 2)]
        : [0, Math.max(1000, max * 1.45)];
    }
    x(age) {
      return PLOT.left + (age - this.view[0]) / (this.view[1] - this.view[0])
        * (this.width - PLOT.left - PLOT.right);
    }
    y(value) {
      return BOTTOM - (value - this.range[0]) / (this.range[1] - this.range[0])
        * (HEIGHT - PLOT.top - PLOT.bottom);
    }
    local(event) {
      const matrix = this.svg.getScreenCTM();
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      return { x: point.x, y: point.y };
    }
    coordinates(event) {
      const position = this.local(event);
      const age = this.view[0] + (position.x - PLOT.left) / (this.width - PLOT.left - PLOT.right) * (this.view[1] - this.view[0]);
      const value = this.range[0] + (BOTTOM - position.y) / (HEIGHT - PLOT.top - PLOT.bottom)
        * (this.range[1] - this.range[0]);
      return { ...position, age, value };
    }
    /** 吸附到所选粒度的期末年龄；整月年龄与逐月计算使用的是同一个表达式。 */
    snap(age) {
      const start = this.points[0][0];
      return start + Math.round((age - start) * 12 / this.period) * this.period / 12;
    }
    /** 纵向网格间隔（月）：全程约 5 格，缩放后细到逐月。 */
    tick() {
      const months = (this.view[1] - this.view[0]) * 12;
      return STEPS.find(candidate => months / candidate <= (this.width < 500 ? 5 : 9)) ?? STEPS.at(-1);
    }
    switchView(mode) {
      this.element.classList.toggle('table-mode', mode === 'table');
      this.tools.querySelectorAll('[data-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.view === mode)));
      if (mode === 'table') {
        // 表格打开在曲线图当前显示范围所在的页。
        this.page = clamp(Math.floor((this.view[0] - this.points[0][0] + 1e-9) / PAGING[this.period]), 0, this.pages - 1);
        this.renderTable();
      }
    }
    /** 表格行：所选粒度的每一期一行（未设值的期按曲线取值），不在周期点上的锚点单独成行。 */
    rows() {
      const start = this.points[0][0], end = this.points.at(-1)[0], rows = [], last = this.points.length - 1;
      const push = (age, index, extra = false) => rows.push({ age, index,
        period: index === 0 ? '起点' : index === last ? '终点' : extra ? '锚点' : `第 ${Math.round((age - start) * 12 / this.period)} ${PERIODS[this.period]}`,
        value: index === null ? C.interpolateAge(this.points, age) : this.points[index][1] });
      push(start, 0);
      let cursor = 1;
      for (let month = this.period; start + month / 12 < end - 1e-6; month += this.period) {
        const age = start + month / 12;
        while (this.points[cursor][0] < age - 1e-5) push(this.points[cursor][0], cursor++, true);
        push(age, Math.abs(this.points[cursor][0] - age) < 1e-5 ? cursor++ : null);
      }
      while (cursor < this.points.length) push(this.points[cursor][0], cursor++, true);
      return rows;
    }
    rowHTML({ age, index, period, value }) {
      const removable = index !== null && index > 0 && index < this.points.length - 1;
      return `<tr data-age="${age}" class="${index === null ? 'derived' : 'anchor'}"><td>${ageText(age)}</td><td class="point-period">${period}</td>
        <td><input type="number" step="any" data-age="${age}" data-index="${index ?? ''}" value="${round(value)}"
          aria-label="${this.name}${ageText(age)}${this.kind === 'rate' ? '年收益率' : '月金额'}"></td>
        <td><button type="button" class="remove-point" data-remove="${removable ? index : ''}" aria-label="清除${this.name}${ageText(age)}的设值"${removable ? '' : ' hidden'}>清除</button></td></tr>`;
    }
    paintRow(row, { index, period, value }) {
      const removable = index !== null && index > 0 && index < this.points.length - 1;
      row.className = index === null ? 'derived' : `anchor${this.selection.has(index) ? ' selected' : ''}`;
      row.cells[1].textContent = period;
      const input = row.cells[2].firstElementChild;
      input.dataset.index = index ?? ''; input.value = round(value);
      const button = row.cells[3].firstElementChild;
      button.dataset.remove = removable ? index : ''; button.hidden = !removable;
    }
    renderTable() {
      const rows = this.rows(), start = this.points[0][0], years = PAGING[this.period];
      this.pages = Math.max(1, Math.ceil(((this.points.at(-1)[0] - start) * 12 - 1) / (years * 12)));
      this.page = clamp(this.page, 0, this.pages - 1);
      const shown = rows.filter(row => Math.min(Math.floor((row.age - start + 1e-9) / years), this.pages - 1) === this.page);
      const existing = [...this.table.rows];
      // 行结构不变时只更新单元格内容，保留正在编辑的输入框。
      if (existing.length === shown.length && existing.every((row, position) => Number(row.dataset.age) === shown[position].age)) {
        existing.forEach((row, position) => this.paintRow(row, shown[position]));
      } else this.table.innerHTML = shown.map(item => this.rowHTML(item)).join('');
      this.element.querySelector('.range-label').textContent = shown.length
        ? `第 ${this.page + 1}/${this.pages} 页 · ${ageText(shown[0].age)} ～ ${ageText(shown.at(-1).age)} · 共 ${this.points.length} 个锚点` : '';
    }
    /** 表格输入：未设值的期填入数值即新增锚点，留空保持原样；已有锚点不能为空。 */
    save(input) {
      if (!input.matches('input[data-age]')) return;
      const age = Number(input.dataset.age), text = input.value.trim(), index = input.dataset.index === '' ? null : Number(input.dataset.index);
      const points = this.points.map(point => [...point]);
      let target = index;
      if (index === null) {
        if (!text) { this.renderTable(); return; }
        if (points.length >= C.MAX_POINTS) { this.onError(new Error(`最多支持 ${C.MAX_POINTS} 个锚点`)); this.renderTable(); return; }
        target = points.findIndex(point => point[0] > age);
        points.splice(target, 0, [age, Number(text)]);
      } else {
        if (!text) { this.onError(new Error('锚点数值不能为空')); this.renderTable(); return; }
        points[index][1] = Number(text);
      }
      this.select([target]);
      this.notify(points);
    }
    /** 回车提交并把焦点移到下一行的数值框，便于连续录入。 */
    enter(event) {
      if (event.key !== 'Enter' || !event.target.matches('input[data-age]')) return;
      event.preventDefault();
      const input = event.target, position = [...this.table.rows].indexOf(input.closest('tr'));
      this.save(input);
      input.blur(); // 失焦时浏览器可能再触发一次 change，重复提交同一数值是无害的
      let next = this.table.rows[position + 1]?.cells[2].firstElementChild;
      if (!next && this.page < this.pages - 1) {
        this.page++; this.renderTable(); next = this.table.rows[0]?.cells[2].firstElementChild;
      }
      next?.focus(); next?.select(); // 全选原值，直接输入即覆盖
    }
    /** 当前显示范围内的折线顶点，视图边界处按曲线取值。 */
    visible() {
      const [from, to] = this.view, line = [];
      let previous = null;
      for (const point of this.points) {
        if (point[0] < from) { previous = point; continue; }
        if (point[0] > from && !line.length && previous) line.push([from, C.interpolateAge(this.points, from)]);
        if (point[0] > to) {
          if (line.at(-1)?.[0] !== to) line.push([to, C.interpolateAge(this.points, to)]);
          break;
        }
        line.push(point);
      }
      return line;
    }
    boxSelection(drag) {
      const x1 = Math.min(drag.from.x, drag.to.x) - 3, x2 = Math.max(drag.from.x, drag.to.x) + 3;
      const y1 = Math.min(drag.from.y, drag.to.y) - 3, y2 = Math.max(drag.from.y, drag.to.y) + 3;
      const found = [];
      this.points.forEach(([age, value], index) => {
        const x = this.x(age), y = this.y(value);
        if (x >= x1 && x <= x2 && y >= y1 && y <= y2) found.push(index);
      });
      return found;
    }
    render() {
      if (this.points.length < 2) return;
      const start = this.points[0][0], end = this.points.at(-1)[0], right = this.width - PLOT.right;
      const plotWidth = right - PLOT.left;
      const horizontal = Array.from({ length: 5 }, (_, index) => {
        const value = this.range[0] + index / 4 * (this.range[1] - this.range[0]), y = this.y(value);
        return `<line x1="${PLOT.left}" x2="${right}" y1="${y}" y2="${y}" class="editor-grid"/>
          <text x="${PLOT.left - 12}" y="${y + 4}" text-anchor="end" class="axis-label">${label(value)}${this.kind === 'rate' ? '%' : ''}</text>`;
      }).join('');
      // 纵向网格对齐规划月份；两端标出显示范围，标签过密时省略。
      const interval = this.tick() / 12, ticks = [];
      for (let k = Math.max(0, Math.ceil((this.view[0] - start) / interval - 1e-6)); start + k * interval <= this.view[1] + 1e-6; k++) {
        ticks.push(start + k * interval);
      }
      const marks = [];
      if (Math.abs(this.view[0] - ticks[0]) > 1e-6) marks.push(this.view[0]);
      marks.push(...ticks);
      if (Math.abs(this.view[1] - ticks.at(-1)) > 1e-6) marks.push(this.view[1]);
      let lastLabel = -Infinity;
      const vertical = marks.map(age => {
        const x = this.x(age), text = x - lastLabel >= (this.width < 500 ? 50 : 56) ? tickText(age) : '';
        if (text) lastLabel = x;
        return `${ticks.includes(age) ? `<line x1="${x}" x2="${x}" y1="${PLOT.top}" y2="${BOTTOM}" class="editor-grid vertical"/>` : ''}` +
          (text ? `<text x="${x}" y="${HEIGHT - 12}" text-anchor="middle" class="axis-label">${text}</text>` : '');
      }).join('');
      const line = this.visible();
      const path = line.map(([age, value], index) => `${index ? 'L' : 'M'}${this.x(age)},${this.y(value)}`).join(' ');
      const zero = this.y(0);
      const area = `${path} L${this.x(this.view[1])},${zero} L${this.x(this.view[0])},${zero} Z`;
      // 框选过程中先预览将选中的锚点，松开后才真正改变选择。
      const box = this.drag?.box && this.drag.to ? this.drag : null;
      const pending = new Set(box && !box.additive ? this.boxSelection(box) : this.selection);
      if (box?.additive) this.boxSelection(box).forEach(index => pending.add(index));
      const base = plotWidth / ((this.view[1] - this.view[0]) * 12) < 10 ? (this.width < 500 ? 4.5 : 2.5) : (this.width < 500 ? 7.5 : 5);
      const nodes = [];
      this.points.forEach(([age, value], index) => {
        const x = this.x(age);
        if (x < PLOT.left - 12 || x > right + 12) return;
        const chosen = pending.has(index);
        nodes.push(`<circle class="curve-point${chosen ? ' selected' : ''}" data-index="${index}"
          data-age="${age}" data-value="${value}" cx="${x}" cy="${this.y(value)}"
          r="${index === this.primary ? base + 1.5 : chosen ? base + .5 : base}" tabindex="${index === this.primary ? 0 : -1}"
          role="slider" aria-label="${this.name}锚点 ${round(age, 4)}岁" aria-valuemin="${this.kind === 'rate' ? -99.99 : 0}"
          aria-valuenow="${round(value)}" aria-valuetext="${round(age, 4)}岁 ${round(value, 2)}${this.unit}"><title>${round(age, 4)}岁 · ${round(value, 2)}${this.unit}</title></circle>`);
      });
      const left = clamp(Math.min(box?.from.x ?? 0, box?.to?.x ?? 0), PLOT.left, right);
      const rightEdge = clamp(Math.max(box?.from.x ?? 0, box?.to?.x ?? 0), PLOT.left, right);
      const top = clamp(Math.min(box?.from.y ?? 0, box?.to?.y ?? 0), PLOT.top, BOTTOM);
      const bottom = clamp(Math.max(box?.from.y ?? 0, box?.to?.y ?? 0), PLOT.top, BOTTOM);
      const selectionBox = box ? `<rect class="selection-box" x="${left}" y="${top}" width="${rightEdge - left}" height="${bottom - top}"/>` : '';
      const [age, value] = this.points[this.primary];
      this.svg.innerHTML = `${horizontal}${vertical}<path d="${area}" fill="${this.color}" opacity=".07"/>
        <rect class="plot-area" x="${PLOT.left}" y="${PLOT.top}" width="${plotWidth}" height="${BOTTOM - PLOT.top}"/>
        <path d="${path}" fill="none" stroke="${this.color}" stroke-width="2.5" class="curve-line"/>
        <path d="${path}" fill="none" stroke="transparent" stroke-width="22" class="curve-hit" aria-label="点击折线新增或拖动锚点"/>
        <rect class="axis-pan" x="${PLOT.left}" y="${BOTTOM}" width="${plotWidth}" height="${PLOT.bottom}"/>
        ${selectionBox}${nodes.join('')}<text x="${PLOT.left}" y="19" class="point-caption" fill="${this.color}">${pending.size > 1 ? `已选 ${pending.size} 个锚点 · ` : ''}${ageText(age)} · ${value.toLocaleString('zh-CN', { maximumFractionDigits: this.kind === 'rate' ? 3 : 2 })}${this.unit}</text>
        <g class="hover-layer" aria-hidden="true"></g>`;
      const span = this.view[1] - this.view[0];
      this.tools.querySelector('.zoom-all').disabled = this.tools.querySelector('.zoom-out').disabled = span >= end - start - 1e-9;
      this.tools.querySelector('.zoom-in').disabled = span <= MIN_SPAN + 1e-9;
    }
    notify(points) {
      try {
        const parsed = C.parsePoints(points, this.kind);
        this.onChange(parsed);
      } catch (error) { this.onError(error); this.setPoints(this.points); }
    }
    select(indices) {
      if (!indices.length) return;
      this.selection = new Set(indices);
      this.primary = indices.at(-1);
    }
    begin(event) {
      if (event.button !== 0 || this.drag || this.points.length < 2) return;
      const node = event.target.closest('[data-index]'), area = name => event.target.classList.contains(name);
      const drag = extra => ({ pointerId: event.pointerId, press: this.local(event), ...extra });
      if (node) {
        const index = Number(node.dataset.index);
        if (event.shiftKey) {
          if (this.selection.has(index)) {
            if (this.selection.size === 1) return;
            this.selection.delete(index);
            this.primary = [...this.selection].at(-1);
          } else { this.selection.add(index); this.primary = index; }
          this.render(); this.renderTable();
          if (!this.selection.has(index)) return;
        } else if (!this.selection.has(index)) this.select([index]);
        // 预算模式下显示的是缩放后的金额，整组位移以本次拖动起点的曲线为基准。
        this.drag = drag({ indices: [...this.selection], anchor: index, original: this.points.map(point => [...point]) });
      } else if (area('curve-hit')) {
        const snapped = this.snap(this.coordinates(event).age);
        let index = this.points.findIndex(point => Math.abs(point[0] - snapped) < 1e-5);
        if (index < 0) {
          if (this.points.length >= C.MAX_POINTS) { this.onError(new Error(`最多支持 ${C.MAX_POINTS} 个锚点`)); return; }
          index = this.points.findIndex(point => point[0] > snapped);
          if (index <= 0 || index >= this.points.length) return;
          const points = this.points.map(point => [...point]);
          points.splice(index, 0, [snapped, C.interpolateAge(this.points, snapped)]);
          this.notify(points); // 单击折线先按曲线原值新增锚点，曲线不变；拖动时再按步长调整
        }
        this.select([index]);
        this.drag = drag({ indices: [index], anchor: index, original: this.points.map(point => [...point]) });
      } else if (area('axis-pan')) this.drag = drag({ pan: true, x: this.local(event).x, view: [...this.view] });
      else if (area('plot-area')) this.drag = drag({ box: true, from: this.local(event), additive: event.shiftKey });
      else return;
      event.preventDefault();
      this.svg.setPointerCapture(event.pointerId);
      this.svg.classList.add('dragging');
      this.clearHover();
    }
    /** 未按下时悬停，显示鼠标所在月份的取值；拖动中或移出绘图区不显示。 */
    hover(event) {
      if (this.points.length < 2) return;
      const { x, y, age } = this.coordinates(event);
      if (x < PLOT.left || x > this.width - PLOT.right || y < PLOT.top || y > BOTTOM) { this.clearHover(); return; }
      const start = this.points[0][0], at = clamp(start + Math.round((age - start) * 12) / 12, start, this.points.at(-1)[0]);
      const value = C.interpolateAge(this.points, at), px = this.x(at), py = this.y(value);
      const layer = this.svg.querySelector('.hover-layer');
      layer.innerHTML = `<line x1="${px}" x2="${px}" y1="${PLOT.top}" y2="${BOTTOM}" class="hover-line"/>
        <circle cx="${px}" cy="${py}" r="4.5" class="hover-point"/>
        <g class="hover-tip"><rect height="22" rx="4"/><text x="8" y="15">${ageText(at)} · ${value.toLocaleString('zh-CN', { maximumFractionDigits: this.kind === 'rate' ? 3 : 2 })}${this.unit}</text></g>`;
      const tip = layer.querySelector('.hover-tip'), width = tip.querySelector('text').getBBox().width + 16;
      tip.querySelector('rect').setAttribute('width', width);
      tip.setAttribute('transform', `translate(${clamp(px - width / 2, PLOT.left, this.width - PLOT.right - width)} ${py - 34 < PLOT.top ? py + 12 : py - 34})`);
    }
    clearHover() {
      this.svg.querySelector('.hover-layer')?.replaceChildren();
    }
    move(event) {
      if (!this.drag || event.pointerId !== this.drag.pointerId) { if (!this.drag) this.hover(event); return; }
      const position = this.coordinates(event);
      if (this.drag.pan) {
        const start = this.points[0][0], end = this.points.at(-1)[0], span = this.drag.view[1] - this.drag.view[0];
        const left = clamp(this.drag.view[0] - (position.x - this.drag.x) / (this.width - PLOT.left - PLOT.right) * span, start, end - span);
        this.view = [left, left + span];
        this.render(); this.renderTable();
        return;
      }
      if (this.drag.box) { this.drag.to = position; this.render(); return; }
      const { indices, anchor, original, press } = this.drag;
      // 按下后移出锚点范围才算拖动：单纯点击不会改动数值或年龄。
      if (!this.drag.engaged && Math.hypot(position.x - press.x, position.y - press.y) < 6) return;
      this.drag.engaged = true;
      const minimum = this.kind === 'rate' ? Math.max(-99.99, this.range[0]) : 0, step = this.kind === 'rate' ? .1 : 500;
      // 被抓住的锚点按步长落在格点上；其余选中的锚点随之平移，保持整条曲线的相对形状。
      const shift = round(Math.round(position.value / step) * step - original[anchor][1]);
      const points = original.map(point => [...point]);
      for (const index of indices) points[index][1] = round(clamp(original[index][1] + shift, minimum, this.range[1]));
      // 单个锚点还可以沿年龄移动，且只落在所选粒度的周期点上；整组拖动只改数值。
      const index = indices[0], age = this.snap(position.age);
      if (indices.length === 1 && index > 0 && index < points.length - 1
        && age > points[index - 1][0] && age < points[index + 1][0] && Math.abs(age - points[index][0]) > 1e-5) points[index][0] = age;
      this.notify(points);
    }
    end(event) {
      if (!this.drag || event.pointerId !== this.drag.pointerId) return;
      this.move(event);
      this.finish();
      if (this.svg.hasPointerCapture(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
    }
    finish() {
      const drag = this.drag;
      if (!drag) return;
      this.drag = null;
      this.svg.classList.remove('dragging');
      if (drag.box && drag.to) this.select(drag.additive ? [...this.selection, ...this.boxSelection(drag)] : this.boxSelection(drag));
      this.fit(); this.render(); this.renderTable();
    }
    /** factor 小于 1 为放大；anchorAge 处保持原位，Infinity 回到全程。 */
    zoom(factor, anchorAge) {
      if (this.points.length < 2) return;
      const start = this.points[0][0], end = this.points.at(-1)[0], [from, to] = this.view, span = to - from;
      const center = anchorAge === undefined ? (from + to) / 2 : anchorAge;
      const next = clamp(span * factor, MIN_SPAN, end - start);
      const left = next >= end - start ? start : clamp(center - (center - from) * next / span, start, end - next);
      this.view = [left, left + next];
      this.page = 0;
      this.render(); this.renderTable();
    }
    wheel(event) {
      if (!event.ctrlKey && !event.metaKey) return; // 触控板双指缩放同样带 ctrlKey
      event.preventDefault();
      if (!this.drag) this.zoom(Math.exp((event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY) * .002), this.coordinates(event).age);
    }
    /** 为当前显示范围内的每一期补上锚点；取值来自原曲线，曲线形状不变。 */
    refine() {
      this.page = 0;
      try { this.notify(C.addPeriodPoints(this.points, this.view[0], this.view[1], this.period, this.kind)); }
      catch (error) { this.onError(error); }
    }
    addPoint() {
      if (this.points.length >= C.MAX_POINTS) { this.onError(new Error(`最多支持 ${C.MAX_POINTS} 个锚点`)); return; }
      let index = 1;
      for (let i = 2; i < this.points.length; i++) {
        if (this.points[i][0] - this.points[i - 1][0] > this.points[index][0] - this.points[index - 1][0]) index = i;
      }
      const [left, right] = [this.points[index - 1][0], this.points[index][0]], age = this.snap((left + right) / 2);
      if (!(age > left && age < right)) { this.onError(new Error(`相邻锚点已不足一个${PERIODS[this.period]}，无需再添加`)); return; }
      const points = this.points.map(point => [...point]);
      points.splice(index, 0, [age, C.interpolateAge(this.points, age)]);
      this.select([index]); this.notify(points);
    }
    remove(target) {
      const indices = target.filter(index => index > 0 && index < this.points.length - 1);
      if (!indices.length) return;
      const points = this.points.filter((_, index) => !indices.includes(index));
      this.select([Math.min(...indices) - 1]);
      this.notify(points);
    }
    key(event) {
      const node = event.target.closest('[data-index]');
      if (!node || !this.svg.contains(node)) return;
      const index = Number(node.dataset.index), points = this.points.map(point => [...point]), members = [...this.selection];
      const moves = { Home: 0, End: this.points.length - 1, PageUp: index - 1, PageDown: index + 1 };
      if (moves[event.key] !== undefined) {
        // 只有主选锚点在 Tab 顺序中；用翻页和首尾键在锚点间移动，Shift 扩展选择。
        const target = moves[event.key];
        if (target < 0 || target >= this.points.length) return;
        event.preventDefault();
        this.reveal(target);
        this.select(event.shiftKey ? [...members, target] : [target]);
        this.render(); this.renderTable();
      } else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); this.remove(members); return; }
      else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          const step = (this.kind === 'rate' ? .1 : 100) * (event.shiftKey ? 10 : 1), change = event.key === 'ArrowUp' ? step : -step;
          for (const member of members) points[member][1] = round(Math.max(this.kind === 'rate' ? -99.99 : 0, points[member][1] + change));
        } else if (index > 0 && index < points.length - 1) {
          const age = this.snap(points[index][0] + (event.key === 'ArrowRight' ? 1 : -1) * this.period / 12);
          if (age > points[index - 1][0] && age < points[index + 1][0]) points[index][0] = age;
        }
        this.notify(points);
      } else return;
      this.svg.querySelector(`[data-index="${this.primary}"]`)?.focus({ preventScroll: true });
    }
    /** 目标锚点在显示范围之外时，平移视图使其居中。 */
    reveal(index) {
      const age = this.points[index][0];
      if (this.x(age) >= PLOT.left && this.x(age) <= this.width - PLOT.right) return;
      const start = this.points[0][0], end = this.points.at(-1)[0], span = this.view[1] - this.view[0];
      const left = clamp(age - span / 2, start, end - span);
      this.view = [left, left + span]; this.page = 0;
    }
  }
  CurveEditor.ageText = ageText;
  root.CapitalCurveEditor = CurveEditor;
})(globalThis);
