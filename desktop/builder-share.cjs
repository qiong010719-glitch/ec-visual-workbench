const base = require('./builder.cjs');
const productName = '予诺舫跨境工作台';

module.exports = {
  ...base,
  appId: 'com.yunuofang.crossborder.workbench',
  productName,
  extraMetadata: {productName, workbenchDistribution: 'windows-share'},
  directories: {output: 'dist/windows-share'},
  files: [
    'desktop/main.cjs', 'desktop/preload.cjs', 'desktop/profile.cjs', 'desktop/commerce/*.mjs',
    'src/**/*.mjs', 'public/**', 'package.json', '!**/*.map'
  ],
  extraResources: [{
    from: 'workspace-support/auto-listing/scripts', to: 'erp-scripts',
    filter: ['lib/*.mjs', 'inspect-draft.mjs']
  }],
  portable: {artifactName: '跨境工作台-${version}-Windows-x64.exe'}
};
