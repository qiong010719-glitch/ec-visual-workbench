# 予诺舫桌面账号接入 · 2026-11-29

本次在用户指定的新跨境工作台中实现账号接入。入口为桌面程序的“设置 → 予诺舫账号”。这是商业化第一个桌面集成里程碑，尚未代表全部业务计费或正式开售通过。

## 已实现

- 网页设备码与 PKCE 授权；主进程每3秒核对一次，5分钟过期；取消后停止。
- 网站账号、套餐有效状态、到期时间、AI点数、预留/冻结点数和草稿额度。
- 设备令牌经 Electron safeStorage 加密保存；系统加密不可用时拒绝明文。适配 Electron 45 的异步接口，并原子更新凭证文件。
- 退出/重启恢复；网站撤销后401清除本机令牌。网络异常隐藏旧余额，保留凭证供稍后刷新。
- IPC 仅允许当前主窗口的设置页面调用。渲染层无令牌、服务密钥、任意请求路径或可配置授权站点。
- 打包程序固定连接 `https://yunuofang.com`；开发验收才允许专用环境变量指定127.0.0.1模拟服务。
- 独立账号验收包使用独立应用标识、用户目录和4197端口，不复用4185/4196运行服务。

## 证据

运行：

```powershell
node --test tests/commercial-account.test.mjs tests/desktop-profile.test.mjs
node tests/desktop-commercial-smoke.mjs 'D:/agent合集/自动上架/commercial-platform'
npm run check
node node_modules/electron-builder/out/cli/cli.js --config desktop/builder-commercial.cjs --win portable
node tests/desktop-commercial-package.mjs
```

`tests/results/commercial-account/report.json` 为真实 Electron + 网站 dispatch + 内存 SQLite 的隔离验收结果，覆盖授权、同账本余额、预留/结算同步、加密存储、重启恢复、撤销、退出持久化、到期与越权IPC拒绝。它没有调用真实支付、邮件或收费AI。

本轮结果：工作台 `npm test` 1145项全部通过；网站 `npm test` 97项全部通过；源码检查、真实Electron账号流程、打包启动及214个包内源码文件一致性检查全部通过。

打包验收结果以 `tests/results/commercial-account/package-report.json` 为准，核对包内源码与当前源码一致、独立档案启动和生产域名锁定。发布物在 `dist/commercial-account-20261129/`，校验值见同目录 `SHA256.txt`。没有签名或新电脑验收，不能标记成正式商业安装包。

文件：`Yunuofang-Account-Preview-1.0.0-commercial.1-win-x64.exe`，426476865字节。SHA256：`a23b4b1cb3286866c382a7116414373c9e2e17e558827936ee2680db157bbf56`。

连接器源文件 `desktop/commerce/client.mjs`、`electron-store.mjs` 来自商业网站 `desktop-bridge/`；本轮同步修复了HTTPS/重定向/授权URL检查、401清除和异步加密。跨仓库验收会比较两个副本全文，后续变更须同步。

## 仍未完成

- 真实网站账号授权须由本人在网站确认，本次没有代为授予生产设备权限。
- 商品生成仍走用户配置的服务密钥，没有改用套餐扣费；本地模拟积分不迁入网站。
- 图片参考图/批量、文案构思、商品识别、下载恢复及ERP可核验回执尚未完整接入商业网关。不能将账号余额可见称为实际AI扣费验收。
- 退出本机只清除本机凭证。撤销服务器设备权限请使用“网页管理设备”。新设备授权会撤销此账号原有设备，授权前界面已说明。
- 正式销售、支付验收、AI服务、定价、经营资料及正式版本放行保持原状态。

支付接续：2026-11-29最初的电脑操作工具未发现Chrome，内置浏览器连接超时。随后用browser-skill的前台守护进程恢复Chrome连接，已实际打开微信支付商户平台，页面为“微信扫一扫”的未登录状态。需要本人扫码；尚未读取商户后台或提交任何授权/资金操作。登录后核对MCHID、产品权限和AppID授权，再验证企业付款、到账与退款。
