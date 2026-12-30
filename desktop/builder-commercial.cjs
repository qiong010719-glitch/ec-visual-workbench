const base=require('./builder.cjs');
module.exports={...base,
  compression:'store',
  appId:'com.yunuofang.workbench.accountpreview',productName:'Yunuofang Account Preview',
  directories:{output:'dist/commercial-account-20261129'},
  extraMetadata:{version:'1.0.0-commercial.1',workbenchDistribution:'commercial-account-preview'},
  portable:{artifactName:'Yunuofang-Account-Preview-${version}-win-x64.exe'}
};
