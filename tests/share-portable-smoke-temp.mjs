import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { _electron as electron } from 'playwright';
const root = process.cwd();
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'crossborder-portable-'));
let app;
try {
  app = await electron.launch({
    executablePath: path.join(root, 'dist/windows-share/跨境工作台-1.0.0-Windows-x64.exe'),
    env: {...process.env, WORKBENCH_DESKTOP_DATA: directory, WORKBENCH_DESKTOP_TEST: 'true'},
    timeout: 120000
  });
  const page = await app.firstWindow({timeout: 60000});
  await page.waitForURL(/127\.0\.0\.1:4198/);
  if (!(await page.locator('body').innerText()).includes('工作台总览')) throw new Error('portable cockpit not visible');
  console.log(JSON.stringify({passed: true, title: await page.title(), url: page.url()}));
} finally {
  if (app) await app.close();
  fs.rmSync(directory, {recursive: true, force: true});
}
