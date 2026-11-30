# 存款与收支规划器

设定未来收支，测算所需存款与可承受支出。

在线使用：<https://hellmonky.github.io/savings-cashflow-planner/>

英文名为 **Savings & Cash Flow Planner**，npm 包名为 `savings-cashflow-planner`。这是一个按年龄设定收入、生活支出与收益率假设的纯 JavaScript 规划工具，可反算所需存款，或测算已有存款能够支持的支出。编辑曲线后实时重算逐月余额。页面、Node.js 库和命令行复用 `src/core/` 中的计算模块。

| 计算方向 | 输入 | 结果 |
|---|---|---|
| 反算所需存款 | 年龄范围、收入曲线、支出曲线、收益率曲线、目标遗产 | 保证每月不透支且期末达到遗产下限的最小初始存款 |
| 按已有存款算支出 | 已有存款、年龄范围、收入曲线、收益率曲线、支出分配形状、目标遗产 | 各年龄可支持的最大月支出，以及平均月支出和完整余额轨迹 |

## 本地使用

直接打开 [web/index.html](web/index.html)，无需安装依赖或启动服务器。图表库 ECharts 和字体均随项目提供，页面支持离线使用。移动源码页面时需保持 `web/` 与 `src/` 的相对位置；需要独立移动的站点请使用静态构建产物。

所有计算在当前浏览器内完成。页面没有后端、账户系统、网络数据请求或浏览器持久化；刷新后恢复默认方案，需要保留输入时使用“保存方案”。

## 页面功能

- 三条曲线均支持图表和表格录入，编辑粒度可选每年、每季（默认）或每月，计算始终逐月进行。
- 图表支持锚点拖动、悬停读数、按周期补点、缩放、平移、框选、Shift 多选与整组拖动。收入和支出的拖动步长为 500 元，收益率为 0.1 个百分点；键盘方向键分别微调 100 元和 0.1 个百分点。
- 表格逐期填写精确数值，未单独设值的时期沿相邻锚点线性插值；清除设值后恢复插值。修改年龄范围会裁剪或延长曲线，保留重叠区间的锚点。
- 支出、收入、收益率提供阶段模板。收入模板可配置工作月收入、退休年龄、养老金开始年龄和退休月收入，实际取值可继续编辑。
- 收入模板保留退休后至领取养老金前的空窗期，支持规划在退休前结束、终点与退休年龄重合，以及不足一年即退休。
- 已有存款模式按“收入 → 收益率 → 可支持的月支出”排列。支出模板和拖动用于调整各年龄的分配比例，整条曲线的金额由模型重算。
- 已有存款与目标遗产默认按万元录入，可切换为元；曲线金额、方案数据和计算均使用元。
- 资金轨迹展示月收入、月支出、账户余额、遗产目标和年收益率。逐月明细按岁分页并带合计，也可切换到按岁汇总并点击某岁查看明细。
- 明细中“本金减少值”为 `max(0, 支出 − 收入 − 投资收益)`；“动用本金”指由账户余额补足差额，账户不区分最初存入本金与累积收益。
- 默认预设按 2024 年统计口径取整：工作月收入 8,000 元、参考月支出 6,000 元、退休与领取养老金年龄 65 岁、退休月收入 3,200 元、参考年收益率 1.2%、已有存款 30 万元。
- “你的规划结果”固定在页头下方的常驻栏，向下滚动调整任何设置都能看到实时结果；窄屏为精简的一行，宽屏展开为横向信息栏，同时展示期末余额、目标遗产和全过程最低余额。

详细操作见 [用户指南](docs/user-guide.md)。

## 静态部署

构建需要 Node.js 和 npm，使用标准库，无需 `npm install`：

```sh
npm run build
```

产物生成到 `dist/`，每次构建替换上次产物。构建将页面依赖的计算模块复制到站点内部，并调整首页引用：

```text
dist/
├── index.html
├── assets/
│   ├── css/
│   ├── fonts/
│   └── js/
├── vendor/
│   └── echarts.min.js
└── src/
    ├── core/
    └── io/
        └── csv.js
```

将 **`dist/` 的全部内容** 上传到静态托管目录，首页为 `index.html`。产物包含所需脚本、字体和图表库，可以独立复制、离线打开，也可部署在 `/planner/` 等网站子目录。资源采用相对路径，无需设置基础路径或配置路由重写。

托管平台的构建命令设为 `npm run build`，发布目录设为 `dist`。部署目录包含浏览器所需文件，命令行、Node.js 文件写入模块、测试和文档不进入产物。`dist/` 已加入 Git 忽略规则。

如果本机提供 Python，可预览：

```sh
python3 -m http.server 8080 --directory dist
```

访问 `http://localhost:8080/`。

### Linux 服务器部署（Nginx）

以下以 Ubuntu/Debian 和公网 IPv4 地址为例。将 `PUBLIC_IP` 替换为服务器公网 IP，将 `user` 替换为 SSH 登录用户。所有计算在访问者的浏览器中完成，服务器只需提供静态文件；Node.js 和 npm 仅用于构建，可以在本地完成。

1. 在**本地项目根目录**构建：

    ```sh
    npm run build
    ```

2. 通过 SSH 登录服务器，在**服务器上**安装 Nginx 并准备站点目录：

    ```sh
    sudo apt update
    sudo apt install -y nginx

    sudo mkdir -p /var/www/savings-cashflow-planner
    sudo chown "$USER:$(id -gn)" /var/www/savings-cashflow-planner
    sudo systemctl enable --now nginx
    ```

3. 回到**本地项目根目录**，上传 `dist/` 的全部内容：

    ```sh
    scp -r dist/. user@PUBLIC_IP:/var/www/savings-cashflow-planner/
    ```

    上传后，服务器首页应位于 `/var/www/savings-cashflow-planner/index.html`。

4. 在**服务器上**创建 Nginx 配置文件：

    ```sh
    sudo nano /etc/nginx/sites-available/savings-cashflow-planner
    ```

    填入以下配置，并将 `PUBLIC_IP` 替换为实际公网 IP：

    ```nginx
    server {
        listen 80;
        server_name PUBLIC_IP;

        root /var/www/savings-cashflow-planner;
        index index.html;

        # 每次访问重新验证资源，便于更新未带版本号的静态文件。
        add_header Cache-Control "no-cache" always;

        location / {
            try_files $uri $uri/ =404;
        }
    }
    ```

    设置文件读取权限，启用配置，检查并重载 Nginx：

    ```sh
    sudo chmod -R a+rX /var/www/savings-cashflow-planner

    sudo ln -s /etc/nginx/sites-available/savings-cashflow-planner \
        /etc/nginx/sites-enabled/savings-cashflow-planner

    sudo nginx -t && sudo systemctl reload nginx
    ```

5. 在云服务器控制台的**安全组**中允许入站 **TCP 80**。如果服务器启用了 UFW，再在服务器上执行：

    ```sh
    sudo ufw allow 80/tcp
    ```

    浏览器访问 `http://PUBLIC_IP/`。也可在本地检查响应：

    ```sh
    curl -I http://PUBLIC_IP/
    ```

    正常应返回 `200 OK`；打开页面后确认图表显示、修改输入后可以重新计算。

有域名时，可以配置 HTTPS：先将域名的 A 记录指向公网 IP，把 Nginx 的 `server_name` 改为该域名，在安全组中放行 **TCP 443**，然后在服务器上执行：

```sh
sudo nginx -t && sudo systemctl reload nginx

# 服务器启用了 UFW 时执行。
sudo ufw allow 443/tcp

sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d planner.example.com
```

将 `planner.example.com` 替换为实际域名，按 Certbot 提示完成证书配置。

后续更新时，在本地重新执行 `npm run build`，再用上述 `scp` 命令上传 `dist/` 的全部内容。仅更新静态文件不需要重启 Nginx；修改 Nginx 配置后需重新检查并重载。

### GitHub Pages 部署

本仓库通过 GitHub Actions 自动构建并发布到 GitHub Pages，在线地址：

```text
https://hellmonky.github.io/savings-cashflow-planner/
```

工作流定义在 `.github/workflows/deploy-pages.yml`：推送到 `main` 或手动触发后，先运行 `npm test`，再执行 `npm run build`，然后把 `dist/` 作为 Pages 产物发布。`dist/` 不进入仓库，由工作流每次构建生成，因此推送源码即可完成更新。

仓库的 **Settings → Pages → Source** 需设为 `GitHub Actions`。页面资源使用相对路径，可直接在带仓库名的子路径下访问，无需配置基础路径。

如果只想手动托管构建产物，也可以执行 `npm run build`，将 `dist/` 的全部内容上传到 `main` 分支根目录，并把 Source 改为 `Deploy from a branch`（分支 `main`、目录 `/ (root)`）；此时需在根目录保留一个空的 `.nojekyll` 文件。使用 GitHub Free 时需创建**公开仓库**才能启用 Pages。

## 计算规则

模型只计算起始年龄到预期寿命之间的完整月份，至少 1 个月，最多 1200 个月。每条规划曲线最多 1201 个锚点。三条曲线在**月底年龄**线性插值，超出锚点范围时保持最近端点数值。

每月先计息，再入账收入、扣除支出：

```text
期末余额 = 期初余额 × (1 + 月收益率) + 当月收入 − 当月支出
```

有效年收益率采用 `(1 + 年收益率)^(1/12) − 1` 换算；名义年收益率采用 `年收益率 ÷ 12`。输入与曲线使用百分数，例如 `2` 表示 2%；年收益率可以为负，须大于 −100%。计算内部不按月舍入，页面金额显示到分。

反算存款同时约束每个月的余额和期末遗产，未来收入不能抵消更早的透支。已有存款模式保留支出曲线的相对形状，求满足这些约束的最大公共倍数；拉高某阶段的分配比例可能减少其他阶段的预算。

遗产是余额下限，最终余额可能更高。即使零支出也无法达到遗产目标时，模型返回 `infeasible` 并给出资金缺口；支出分配全为零且遗产可达时返回 `empty_distribution`，提示先设置分配形状。

求解后验证完整余额轨迹，每个时点允许的浮点残差最多半分。可控误差通过增加本金或降低支出保守修正；收益率、金额与期限组合导致数值不可靠时明确报错。

收益率、寿命、收入和支出均是输入假设。模型不预测寿命或市场收益，税费、通胀和其他开支需要反映在用户填写的曲线中。推导与接口说明见 [模型文档](docs/model.md)。

## Node.js 接口

库入口为 `src/index.js`，通过 `require('.')` 使用。`plan()` 是页面使用的完整寿命规划接口：

```js
const { plan } = require('.');

const config = {
  startAge: 35,
  expectedLifespan: 85,
  terminalBalance: 100000,
  rateMode: 'effective',
  expensePoints: [[35, 8000], [60, 9000], [85, 12000]],
  incomePoints: [[35, 12000], [60, 18000], [60 + 1 / 12, 4000], [85, 4000]],
  ratePoints: [[35, 3], [50, -2], [60, 2], [85, 1]],
};

const capital = plan({ ...config, mode: 'capital' });
console.log(capital.summary.initialCapital);

const budget = plan({ ...config, mode: 'budget', initialCapital: 1500000 });
console.log(budget.summary.averageExpense);
console.log(budget.expensePoints); // 各年龄实际可支持的月支出
```

| 返回值 | 内容 |
|---|---|
| `timeline` | 起始年龄、寿命、计算月份和实际终点年龄 |
| `points` | 裁剪后的三条输入曲线；预算模式的支出曲线为原始分配权重 |
| `expensePoints` | 实际支出曲线，预算模式已乘以计算出的公共倍数 |
| `summary` | 所需或已有存款、支出倍数、平均和首月支出、累计收支与收益、最低余额、期末余额、状态和资金缺口 |
| `flows` | 每月年龄、年/月收益率、期初余额、利息、收入、支出、净支出和期末余额 |

库也提供 `calculate()`、`calculateGrid()` 和 `simulateCashflow()`，用于固定年收益率下的单方案、期限与收益率扫描及余额模拟。这组接口支持固定、增长或年龄曲线收支，以及自定义收支函数。动态收益率曲线和已有存款求支出使用 `plan()`。

`normalizePoints()`、`parsePoints()`、`addPeriodPoints()` 可用于曲线处理；`incomeTemplatePoints()` 按年龄及退休参数生成收入模板曲线；`writeResultsCSV()` 将扫描结果写入 CSV。底层 `monthlyRate()` 接受小数利率，例如 `0.02` 表示 2%，与配置中的百分数输入区分。

## 命令行

命令行扫描固定年收益率与期限组合，输出所需存款的汇总 CSV：

```sh
npm run calculate -- --help

npm run calculate -- \
  --start-age 35 --expected-lifespan 85 \
  --age-curve "35:8000,60:9000,85:12000" \
  --income-mode retirement --monthly-income 12000 \
  --retirement-age 60 --pension-income 4000 \
  --annual-rates 0 1.2 2 \
  --terminal-balance 100000 \
  --min-months 12 --max-months 600 --step-months 12 \
  --output capital_results.csv
```

可选支出方式为固定金额、`--annual-expense-growth` 增长或 `--age-curve` 年龄曲线；收入支持无收入、固定、退休切换或 `--income-age-curve`。全部参数以 `--help` 为准。默认扫描到预期寿命，扫描期限不能超过剩余寿命。

退休切换规则在这组接口中按月初年龄判断；页面与 `plan()` 则统一使用月底年龄的曲线插值。命令行没有动态收益率曲线或预算方向参数。

命令行入口为 `src/cli/index.js`。安装或链接 npm 包后，可使用 `savings-cashflow-planner` 命令，原 `capital-model` 命令保留兼容。根目录 `capital_model.js` 保留 `node capital_model.js ...` 与 `require('./capital_model.js')` 的兼容用法。

## 方案与数据导出

“保存方案”下载 `存款与收支规划器-方案.json`，格式标识为 `life-capital`、版本为 `1`，包含计算方向、年龄、存款、遗产、收益率口径、三条完整输入曲线，以及模板选择和参考参数。格式标识保持兼容，改名前保存的方案仍可载入。载入时先验证并计算，失败保留原方案；文件最大 1 MB。编辑视图、缩放、多选状态和金额显示单位不写入方案。

“导出月度明细”下载 `存款与收支规划器-逐月明细.csv`，包含当前完整方案的全部月份，字段为：

```text
month, age, annual_rate_percent, monthly_rate_percent,
opening_balance, interest, income, expense, net_expense, closing_balance
```

CSV 中的年龄为数值，金额为元，数值保留可往返的完整精度；页面的“是否动用本金”和“本金减少值”由明细计算，不追加到 CSV。命令行 CSV 为各扫描组合的汇总结果，与页面的逐月 CSV 不同。汇总 CSV 解析兼容旧小数位格式，并检查年、月收益率符合有效或名义口径。CSV 均是计算结果，恢复输入使用方案 JSON。

## 验证

```sh
npm test
npm run test:browser
npm run test:deploy
```

单元测试只依赖 Node.js 标准库，覆盖年金解析式、独立反向递推、动态与负收益率、预算最大值、每月资金约束、输入校验、收入模板年龄边界、权重缩放不变性、数值可靠性、年龄裁剪、按周期锚点、CSV 往返与收益口径校验，以及静态资源完整性和重复构建。

浏览器测试需要测试环境提供 Playwright 与 Chromium。可通过 `NODE_PATH` 提供 Playwright，通过 `CAPITAL_TEST_BROWSER` 指定 Chromium 可执行文件；脚本默认使用 macOS 上的 Google Chrome。应用运行和静态构建不依赖 Playwright。

`test:browser` 验证源码页面的真实拖动、表格录入、多选、模板、金额单位、两种方向、JSON/CSV、离线和移动端交互。`test:deploy` 先构建，再以 `dist/` 为唯一站点目录执行同一套回归，并验证子目录部署和本地字体加载。结果与截图写入系统临时目录的 `capital-model/browser-results/`。

## 项目结构

```text
src/
├── core/             # 输入校验、现金流、利率、曲线与求解
├── io/               # CSV 编解码与 Node.js 文件输出
├── cli/              # 命令行参数和入口
└── index.js          # Node.js 库入口
web/
├── index.html        # 源码页面入口
├── assets/           # 页面样式、交互与字体
└── vendor/           # 本地图表库
scripts/
└── build-static.js   # 独立静态站点构建
tests/
├── unit/             # 数值、校验和构建测试
└── browser/          # 页面与部署产物回归
docs/                 # 操作指南与模型说明
capital_model.js      # 兼容入口
package.json          # 库、命令行、构建与测试命令
```
