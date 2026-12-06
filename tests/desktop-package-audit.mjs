import * as asar from '@electron/asar';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const packageMetadata = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const release = path.resolve(process.argv[2] || 'dist');
const resources = path.join(release, 'win-unpacked', 'resources');
const archive = path.join(resources, 'app.asar');
const executable = path.join(release, `Rongyue-Image-Workbench-${packageMetadata.version}-win-x64.exe`);
const entries = asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''));
const hash = data => createHash('sha256').update(data).digest('hex');
const publicFiles = [
  'public/rongyue-images.html',
  'public/local/rongyue-images.css',
  'public/local/rongyue-images.js',
  'public/vendor/jszip.min.js',
];
const sourceFiles = entries.filter(name => /^(desktop\/.*\.cjs|src\/.*\.mjs)$/.test(name));
const packagedMetadata = JSON.parse(asar.extractFile(archive, 'package.json'));

assert.equal(packagedMetadata.name, 'rongyue-image-workbench');
assert.equal(packagedMetadata.version, packageMetadata.version);
assert.deepEqual([...new Set(entries.map(name => name.split('/')[0]))].sort(), ['desktop', 'node_modules', 'package.json', 'public', 'src']);
assert.deepEqual(entries.filter(name => name.startsWith('public/') && path.extname(name)).sort(), publicFiles.toSorted());
assert.ok(!fs.existsSync(path.join(resources, 'erp-scripts')));
assert.ok(!entries.some(name => /^(src|public)\/.*(?:listing-destinations|sourcing|dxm-|erp\.mjs|browser-connections)/.test(name)), '分发包仍有非生图业务模块');

for (const file of [...sourceFiles, ...publicFiles]) {
  const current = new URL('../' + file, import.meta.url);
  assert.equal(hash(asar.extractFile(archive, path.normalize(file))), hash(fs.readFileSync(current)), file + ' 与当前源码不一致');
}

assert.ok(fs.existsSync(executable));
console.log(JSON.stringify({
  artifact: path.basename(executable),
  bytes: fs.statSync(executable).size,
  sha256: hash(fs.readFileSync(executable)),
  sourceFilesCompared: sourceFiles.length + publicFiles.length,
}, null, 2));
