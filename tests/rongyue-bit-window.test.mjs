import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { closeBitProfileWindow, connectOpenBitProfile } from '../tools/lib/open-bit-profile.mjs';

const profileId = 'shop-profile';
const profileName = '采集店铺';

async function bitFixture(t, { activePort, closeOnRead = false } = {}) {
  const ports = { 'other-profile': 17345 };
  if (activePort) ports[profileId] = activePort;
  const calls = [];
  let pendingClose = false;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    calls.push([request.url, body]);
    let data;
    switch (request.url) {
      case '/browser/list':
        data = { list: [{ id: profileId, name: profileName }], totalNum: 1 };
        break;
      case '/browser/ports':
        data = { ...ports };
        if (pendingClose) delete ports[profileId];
        break;
      case '/browser/open':
        ports[profileId] = server.address().port;
        data = { ws: `ws://127.0.0.1:${ports[profileId]}/devtools/browser/shop` };
        break;
      case '/browser/close':
        if (body?.id !== profileId) {
          response.writeHead(400).end();
          return;
        }
        if (closeOnRead) pendingClose = true;
        else delete ports[profileId];
        break;
      case '/json/version':
        response.writeHead(503).end();
        return;
      default:
        response.writeHead(404).end();
        return;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ success: true, data }));
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const port = server.address().port;
  return { api: `http://127.0.0.1:${port}`, port, ports, calls };
}

test('按窗口 ID 关闭并回读确认，保留其他店铺窗口', async t => {
  const port = 17346;
  const fixture = await bitFixture(t, { activePort: port, closeOnRead: true });
  await closeBitProfileWindow({ profileId, port }, fixture.api);

  assert.deepEqual(fixture.calls, [
    ['/browser/ports', {}],
    ['/browser/close', { id: profileId }],
    ['/browser/ports', {}],
    ['/browser/ports', {}],
  ]);
  assert.deepEqual(fixture.ports, { 'other-profile': 17345 });
});

test('窗口已关闭时只核对端口', async t => {
  const fixture = await bitFixture(t);
  await closeBitProfileWindow({ profileId, port: 17346 }, fixture.api);

  assert.deepEqual(fixture.calls, [['/browser/ports', {}]]);
});

test('同一店铺换端口后保留重新打开的窗口', async t => {
  const fixture = await bitFixture(t, { activePort: 17347 });
  await assert.rejects(closeBitProfileWindow({ profileId, port: 17346 }, fixture.api));

  assert.deepEqual(fixture.calls, [['/browser/ports', {}]]);
  assert.equal(fixture.ports[profileId], 17347);
});

test('窗口打开后即登记，调试连接失败仍可清理并在下次重新打开', async t => {
  const fixture = await bitFixture(t);
  for (let round = 0; round < 2; round++) {
    let window;
    await assert.rejects(connectOpenBitProfile(profileName, fixture.api, {
      openIfClosed: true,
      onWindow(value) {
        const lastCall = fixture.calls.at(-1)?.[0];
        assert.ok(lastCall === '/browser/open' || lastCall === '/browser/ports');
        window = value;
      },
    }), /HTTP 503/);
    assert.deepEqual(window, { profileId, port: fixture.port });

    await closeBitProfileWindow(window, fixture.api);
    assert.deepEqual(fixture.ports, { 'other-profile': 17345 });
  }
  assert.deepEqual(fixture.calls.filter(([route]) => route === '/browser/open' || route === '/browser/close'), [
    ['/browser/open', { id: profileId }],
    ['/browser/close', { id: profileId }],
    ['/browser/open', { id: profileId }],
    ['/browser/close', { id: profileId }],
  ]);
});
