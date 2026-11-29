/** Node.js 文件输出。文件系统依赖集中在本模块，不进入浏览器计算内核。 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const CSV = require('./csv.js');

function writeResultsCSV(rows, output) {
  const destination = path.resolve(output);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, CSV.stringify(rows), 'utf8');
  return destination;
}

module.exports = { writeResultsCSV };
