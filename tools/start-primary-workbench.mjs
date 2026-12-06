import profileModule from '../desktop/profile.cjs';
import {startWorkbench, WORKSPACE_REVISION} from '../src/server.mjs';

const {APP_ID, WORKBENCH_TITLE, desktopProfile, loadConfiguration, matchingService} = profileModule;
const profile = desktopProfile();

if (process.argv.includes('--profile')) {
  const {profileDirectory, profileId, port} = profile;
  console.log(JSON.stringify({appId: APP_ID, revision: WORKSPACE_REVISION, profileDirectory, profileId, port}));
} else {
  try {
    const configuration = loadConfiguration(profile.profileDirectory);
    const app = await startWorkbench(profile.port, {dataDirectory: profile.dataDirectory, configuration});
    console.log(`${WORKBENCH_TITLE}：http://127.0.0.1:${app.server.address().port}/`);
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const origin = 'http://127.0.0.1:' + profile.port;
    if (!await matchingService(origin, {profileId: profile.profileId, revision: WORKSPACE_REVISION})) {
      throw new Error(`端口 ${profile.port} 已被其他应用或其他工作台占用。`, {cause: error});
    }
    console.log(`${WORKBENCH_TITLE}已在运行：${origin}/`);
  }
}
