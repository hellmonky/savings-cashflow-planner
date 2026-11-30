/**
 * 项目库入口：聚合纯计算接口和 Node.js 文件写入能力。
 * require('.') 不解析命令行、不写文件；浏览器直接加载 core/ 和 io/csv.js。
 */
'use strict';
const Model = require('./core/model.js');
const Planner = require('./core/planner.js');
const Curves = require('./core/curves.js');
const IncomeTemplates = require('./core/income-templates.js');
const Files = require('./io/files.js');

module.exports = { ...Model, ...Planner, ...Curves, ...IncomeTemplates, ...Files };
