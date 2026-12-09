import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createPace, withReadLimits } from '../tools/rongyue/pace.mjs';

function browserFixture() {
  const userPage = {};
  const taskPage = {};
  const context = new EventEmitter();
  context.pages = () => [userPage];
  const browser = { contexts: () => [context] };
  function respond(page, status, domain = 'seller.example.test') {
    context.emit('response', {
      status: () => status,
      url: () => 'https://' + domain + '/list',
      frame: () => ({page: () => page}),
    });
  }
  return { browser, context, userPage, taskPage, respond };
}

test('连续操作间隔累计达到每次规定的最小时间', async () => {
  const interval = 18;
  const pace = createPace(interval);
  const start = performance.now();
  for (let index = 0; index < 4; index++) await pace();
  assert.ok(performance.now() - start >= 3 * interval);
});

test('原有标签、其他域名和成功响应允许任务继续', async () => {
  const { browser, context, taskPage, userPage, respond } = browserFixture();
  const value = await withReadLimits(browser, ['example.test'], async () => {
    respond(userPage, 429);
    respond(taskPage, 429, 'otherexample.test');
    respond(taskPage, 429, 'example.test.other.test');
    respond(taskPage, 200);
    await createPace()();
    return '完成';
  });
  assert.equal(value, '完成');
  assert.equal(context.listenerCount('response'), 0);
});

test('等待下一次采集时收到任务标签的限流会停止，部分结果无法交付', async () => {
  const { browser, context, taskPage, respond } = browserFixture();
  let operations = 0;
  await assert.rejects(withReadLimits(browser, ['example.test'], async () => {
    const pace = createPace(25);
    await pace();
    operations++;
    const next = pace();
    respond(taskPage, 429);
    await assert.rejects(next, /限流/);
    await assert.rejects(pace(), /限流/);
    return '即使适配器处理过错误，整批也要停止';
  }), /限流/);
  assert.equal(operations, 1);
  assert.equal(context.listenerCount('response'), 0);
});
