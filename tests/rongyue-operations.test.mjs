import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkbench } from '../src/server.mjs';

test('经营工作台停用生图，商品成品和上架流程保留', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rongyue-ops-'));
  let app;
  try {
    app = await startWorkbench(0, {dataDirectory:dir, configuration:{WORKBENCH_FRESH:'true'}});
    const base = 'http://127.0.0.1:' + app.server.address().port;
    for (const route of ['/content','/design','/temu','/temu.html','/index.html']) {
      assert.equal((await fetch(base + route)).status, 404, route);
    }
    const { token } = await (await fetch(base + '/api/session')).json();
    for (const route of ['/api/agent','/api/single-design','/api/generate','/api/inpaint','/api/ultra_generate',
      '/api/products/batch/generate','/api/multisets','/api/temu/multisets/group/generate']) {
      const response = await fetch(base + route,{method:'POST',headers:{'x-csrf-token':token}});
      assert.equal(response.status,404,route);
    }
    for (const route of ['/cockpit.html','/products','/products/versions','/settings','/tasks',
      '/listings?mode=images','/listings?platform=amazon','/sourcing','/rongyue-dashboard.html']) {
      const response = await fetch(base + route);
      assert.equal(response.status,200,route);
      const html = await response.text();
      assert.doesNotMatch(html,/href="\/(?:design|content)\b|id="(?:rawTab|startSingleDesign|generationWorkspace|imageApiKey)"|product-workflow\.js/);
      if (route==='/products/versions') assert.match(html,/id="platformVersions"/);
      if (route==='/listings?mode=images') assert.match(html,/id="folderTab"/);
    }
  } finally {
    if (app) await new Promise(resolve=>app.server.close(resolve));
    rmSync(dir,{recursive:true,force:true});
    assert.equal(existsSync(dir),false);
  }
});
