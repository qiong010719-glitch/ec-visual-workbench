const {app, BrowserWindow, ipcMain, dialog, shell} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const {pathToFileURL} = require('node:url');
const {APP_ID, WORKBENCH_TITLE, desktopProfile, loadConfiguration, matchingService} = require('./profile.cjs');

let window;
let workbench;

function showWorkbenchWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

async function localService(profile) {
  const {startWorkbench, WORKSPACE_REVISION} = await import(pathToFileURL(path.resolve(__dirname, '../src/server.mjs')).href);
  const {dataDirectory, profileDirectory, port, profileId} = profile;
  const configuration = loadConfiguration(profileDirectory);
  try {
    workbench = await startWorkbench(port, {dataDirectory, configuration});
    return 'http://127.0.0.1:' + workbench.server.address().port;
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
  }

  const origin = 'http://127.0.0.1:' + port;
  if (await matchingService(origin, {profileId, revision: WORKSPACE_REVISION})) return origin;
  throw new Error(`端口 ${port} 已被其他应用或其他工作台占用。`);
}

async function setup() {
  const profile = desktopProfile();
  app.setName(WORKBENCH_TITLE);
  app.setAppUserModelId(APP_ID);
  fs.mkdirSync(profile.userDataDirectory, {recursive: true});
  app.setPath('userData', profile.userDataDirectory);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  app.on('second-instance', showWorkbenchWindow);
  app.on('window-all-closed', () => app.quit());
  await app.whenReady();
  fs.mkdirSync(profile.logDirectory, {recursive: true});
  app.setAppLogsPath(profile.logDirectory);
  const origin = await localService(profile);
  const isLocal = url => {
    try { return new URL(url).origin === origin; } catch { return false; }
  };
  ipcMain.handle('choose-folder', async event => {
    if (event.sender !== window?.webContents || !isLocal(event.senderFrame?.url)) {
      throw new Error('无效窗口');
    }
    const result = await dialog.showOpenDialog(window, {
      title: '选择素材文件夹',
      properties: ['openDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  window = new BrowserWindow({
    width: 1440,
    height: 1000,
    minWidth: 800,
    minHeight: 620,
    show: false,
    title: WORKBENCH_TITLE,
    backgroundColor: '#f8fafc',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.on('page-title-updated', event => event.preventDefault());
  const openExternal = url => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
  };
  window.webContents.setWindowOpenHandler(({url}) => {
    if (isLocal(url) && new URL(url).pathname.startsWith('/media/')) {
      const preview = new BrowserWindow({
        width: 900, height: 900, parent: window, autoHideMenuBar: true,
        webPreferences: {sandbox: true, nodeIntegration: false, contextIsolation: true},
      });
      preview.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
      preview.webContents.on('will-navigate', event => event.preventDefault());
      preview.loadURL(url).catch(error => console.error(error.message));
    } else if (!isLocal(url)) {
      openExternal(url);
    }
    return {action: 'deny'};
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (isLocal(url)) return;
    event.preventDefault();
    openExternal(url);
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.on('close', event => {
    if (!workbench?.isBusy()) return;
    event.preventDefault();
    dialog.showMessageBox(window, {
      type: 'info',
      message: '生图任务还在运行',
      detail: '请等当前任务结束后再关闭窗口。',
      buttons: ['继续查看'],
    });
  });
  const readyFile = path.join(profile.profileDirectory, 'desktop-ready.json');
  window.on('closed', () => {
    window = null;
    // 页面可能取消关窗，只有窗口实际关闭后才停止自启服务。
    workbench?.server.close();
    try { fs.rmSync(readyFile, {force: true}); } catch (error) { console.error(error.message); }
  });
  await window.loadURL(origin + '/');
  showWorkbenchWindow();
  fs.writeFileSync(readyFile, JSON.stringify({
    origin, packaged: app.isPackaged, pid: process.pid, profileId: profile.profileId,
  }));
}

setup().catch(error => {
  workbench?.server.close();
  dialog.showErrorBox('融悦生图工作台启动失败', error.message);
  app.exit(1);
});
