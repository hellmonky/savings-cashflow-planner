/** 检查静态产物独立部署时的资源完整性和重复构建行为。 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildStatic } = require('../../scripts/build-static.js');
const root = path.resolve(__dirname, '../..');

test('静态产物资源均位于站点内，独立复制与重复构建均可用', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'capital-model-deploy-test-'));
  try {
    const output = path.join(temporary, 'dist');
    const source = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
    buildStatic(output);
    if (process.platform !== 'win32') assert.equal(fs.statSync(output).mode & 0o777, 0o755);
    fs.writeFileSync(path.join(output, 'stale.js'), 'obsolete');
    buildStatic(output);
    assert.equal(fs.existsSync(path.join(output, 'stale.js')), false);
    const deployed = path.join(temporary, 'copied-site');
    fs.cpSync(output, deployed, { recursive: true });
    function resource(base, reference) {
      const file = path.resolve(base, reference);
      assert.ok(file.startsWith(deployed + path.sep), `资源不能依赖站点外文件：${reference}`);
      assert.ok(fs.statSync(file).isFile(), `缺少资源：${reference}`);
      return file;
    }
    const html = fs.readFileSync(path.join(deployed, 'index.html'), 'utf8');
    for (const [, reference] of html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
      if (reference.startsWith('#') || reference.startsWith('data:')) continue;
      const file = resource(deployed, reference);
      if (path.extname(file) === '.css') {
        for (const [, asset] of fs.readFileSync(file, 'utf8').matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) {
          resource(path.dirname(file), asset);
        }
      }
    }
    for (const excluded of ['src/index.js', 'src/cli', 'src/io/files.js', 'tests', 'docs', 'package.json']) {
      assert.equal(fs.existsSync(path.join(deployed, excluded)), false, `无需部署 ${excluded}`);
    }
    assert.equal(fs.readFileSync(path.join(root, 'web/index.html'), 'utf8'), source);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('静态构建拒绝覆盖项目源目录或其祖先', () => {
  for (const output of [root, path.dirname(root), path.join(root, 'src'), path.join(root, 'web')]) {
    assert.throws(() => buildStatic(output), /不能覆盖/);
  }
});
