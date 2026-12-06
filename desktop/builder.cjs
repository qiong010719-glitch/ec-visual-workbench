const {APP_ID, WORKBENCH_TITLE} = require('./profile.cjs');

module.exports = {
  appId: APP_ID,
  productName: WORKBENCH_TITLE,
  directories: {output: 'dist'},
  electronDist: 'node_modules/electron/dist',
  asar: true,
  files: [
    'desktop/main.cjs',
    'desktop/preload.cjs',
    'desktop/profile.cjs',
    'src/**/*.mjs',
    'public/rongyue-images.html',
    'public/local/rongyue-images.css',
    'public/local/rongyue-images.js',
    'public/vendor/jszip.min.js',
    'package.json',
  ],
  asarUnpack: ['**/node_modules/sharp/**', '**/node_modules/@img/**'],
  win: {target: [{target: 'portable', arch: ['x64']}], signAndEditExecutable: false},
  portable: {artifactName: 'Rongyue-Image-Workbench-${version}-win-x64.exe'},
  npmRebuild: false,
};
