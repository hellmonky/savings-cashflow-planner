#!/usr/bin/env node
/**
 * 旧入口兼容层。库入口在 src/index.js，命令行实现在 src/cli/index.js。
 * 继续支持 node capital_model.js 和 require('./capital_model.js')。
 */
'use strict';
const Model = require('./src/index.js');
const CLI = require('./src/cli/index.js');

module.exports = { ...Model, ...CLI };
if (require.main === module) {
  try { CLI.main(); } catch (error) { console.error(`参数或计算错误：${error.message}`); process.exitCode = 1; }
}
