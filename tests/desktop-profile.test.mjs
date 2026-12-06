import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import profileModule from '../desktop/profile.cjs';

const {APP_ID, desktopProfile, dataProfileId, loadConfiguration} = profileModule;

test('桌面和后台的默认数据、浏览器资料和日志位于融悦专用目录', () => {
  const appData = path.resolve('fixture-local-app-data');
  const profile = desktopProfile({env: {LOCALAPPDATA: appData, XDG_DATA_HOME: appData}});
  const directory = path.join(appData, 'Rongyue', 'ImageWorkbench');
  assert.equal(APP_ID, 'com.rongyue.imageworkbench');
  assert.equal(profile.port, 4197);
  assert.equal(profile.profileDirectory, directory);
  assert.equal(profile.dataDirectory, path.join(directory, 'workspace'));
  assert.equal(profile.userDataDirectory, path.join(directory, 'electron'));
  assert.equal(profile.logDirectory, path.join(directory, 'logs'));
  assert.equal(profile.profileId, dataProfileId(profile.dataDirectory));
});

test('隔离配置使用专用环境变量，忽略通用工作台目录、端口及凭据', () => {
  const profile = desktopProfile({env: {
    RONGYUE_IMAGE_DATA: 'fixture-rongyue',
    RONGYUE_IMAGE_PORT: '4297',
    WORKBENCH_DESKTOP_DATA: 'fixture-general',
    WORKBENCH_DESKTOP_PORT: '4196',
    PLANNER_API_KEY: 'fixture-planner-key',
    SUANZHOU_IMAGE_API_KEY: 'fixture-image-key',
  }});
  assert.equal(profile.port, 4297);
  assert.equal(profile.dataDirectory, path.resolve('fixture-rongyue', 'workspace'));
  assert.notEqual(profile.profileId, dataProfileId(path.resolve('fixture-general', 'workspace')));
  assert.equal(profile.configuration, undefined);
  if (process.platform === 'win32') assert.equal(profile.profileId, dataProfileId(profile.dataDirectory.toUpperCase()));
});

test('高级配置只读取专用目录内的生图与构思设置', () => {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tempRoot, 'rongyue-profile-'));
  const file = path.join(directory, '.env');
  try {
    assert.deepEqual(loadConfiguration(directory), {WORKBENCH_FRESH: 'true'});
    fs.writeFileSync(file, 'IMAGE_DOWNLOAD_PROXY=http://127.0.0.1:5888\nPLANNER_API_KEY=fixture-only\nAPIFY_API_TOKEN=ignored\nWORKBENCH_FRESH=false\n');
    assert.deepEqual(loadConfiguration(directory), {
      WORKBENCH_FRESH: 'true',
      IMAGE_DOWNLOAD_PROXY: 'http://127.0.0.1:5888',
      PLANNER_API_KEY: 'fixture-only',
    });
  } finally {
    fs.rmSync(file, {force: true});
    fs.rmdirSync(directory);
    assert.ok(!fs.existsSync(directory));
  }
});

test('拒绝无效端口，只在指定隔离数据目录时允许测试使用随机端口', () => {
  for (const port of ['0', 'NaN', '4197.1', '65536']) {
    assert.throws(() => desktopProfile({env: {RONGYUE_IMAGE_PORT: port}}), /端口/);
  }
  assert.throws(() => desktopProfile({env: {RONGYUE_IMAGE_TEST: 'true'}}), /数据目录/);
  const testProfile = desktopProfile({env: {RONGYUE_IMAGE_TEST: 'true', RONGYUE_IMAGE_DATA: 'fixture-rongyue'}});
  assert.equal(testProfile.port, 0);
});
