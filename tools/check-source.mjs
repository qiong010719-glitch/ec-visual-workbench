import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = ['src','desktop','tools','public/local'].flatMap(directory =>
  fs.readdirSync(path.join(root,directory)).filter(name=>/\.(?:mjs|cjs|js)$/.test(name)).map(name=>path.join(directory,name)));
for (const file of files) execFileSync(process.execPath,['--check',path.join(root,file)],{stdio:'inherit'});

const html = fs.readFileSync(path.join(root,'public/rongyue-images.html'),'utf8');
for (const match of html.matchAll(/<(?:script|link|img)\b[^>]*(?:src|href)="(\/[^"#]+)"/g)) {
  if (!fs.existsSync(path.join(root,'public',match[1].slice(1)))) throw new Error('缺少本地资源 ' + match[1]);
}
console.log(`已检查 ${files.length} 个应用脚本和融悦生图页面资源。`);
