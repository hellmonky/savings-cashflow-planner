/** 生成可独立托管的静态站点；只使用 Node.js 标准库，不修改源文件。 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function buildStatic(output = path.join(root, 'dist')) {
  const destination = path.resolve(output);
  // 防止调用者把源目录或其祖先误作构建输出目录。
  if (contains(destination, root) || (contains(root, destination) && !contains(path.join(root, 'dist'), destination))) {
    throw new Error('构建输出不能覆盖项目源目录');
  }
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'capital-model-build-'));
  try {
    fs.chmodSync(staging, 0o755);
    for (const directory of ['assets', 'vendor']) {
      fs.cpSync(path.join(root, 'web', directory), path.join(staging, directory), {
        recursive: true, filter: source => !path.basename(source).startsWith('.'),
      });
    }
    const modules = new Set();
    const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8')
      .replace(/(\bsrc=["'])\.\.\/(src\/[^"']+)(["'])/g, (_, before, modulePath, after) => {
        modules.add(modulePath);
        return `${before}./${modulePath}${after}`;
      });
    for (const modulePath of modules) {
      const source = path.resolve(root, modulePath);
      if (!source.startsWith(path.join(root, 'src') + path.sep)) throw new Error('计算模块路径超出 src 目录');
      const target = path.join(staging, modulePath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
    }
    fs.writeFileSync(path.join(staging, 'index.html'), html, 'utf8');
    // 所有源文件读取成功后再替换产物，避免保留上次构建的过期资源。
    fs.rmSync(destination, { recursive: true, force: true });
    fs.cpSync(staging, destination, { recursive: true });
    return destination;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { buildStatic };
if (require.main === module) {
  try {
    buildStatic();
    console.log('静态站点已生成到 dist/，部署该目录全部内容即可。');
  } catch (error) {
    console.error(`静态构建失败：${error.message}`);
    process.exitCode = 1;
  }
}
