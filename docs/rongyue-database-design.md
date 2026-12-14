# 融悦四平台经营看板数据库设计

版本 5，2026-12-14。Windows 专机上的单个 SQLite 数据库供全店总览、平台总览和单店详情使用。按平台保存业务数据，共用店铺和采集基础表，经口径核对后提供统一查询。设计范围依据客户基线第 5.3 节的 31 个分组和第 6 节的同步、身份、汇率约定。首轮样本为四家全托管店。Temu 半托管及其他 45 家店需另验。

## 实测字段与店铺归属

第一次连接按比特环境名精确匹配，业务归属以商家后台身份为准。所有外部编号统一用文本存储，避免 JavaScript 对长整数取整。店名、窗口号、登录账号、平台业务 ID 分别保留。

| 平台 | 经核验的商家身份 | 实测对数据库设计的影响 |
|---|---|---|
| SHEIN | 右上角菜单的店铺 ID。展示名尚未独立确认，允许为空。 | 发货订单按单据头与 SKU 行拆分。实时财务卡可能使用 k 等缩写，要保留原文、时点、精度。 |
| Shopee | 右上角名称与全托管后台的供应商 ID。同一编号也出现在商品页的卖家列。 | 同一件商品有多个规格。销售库存、虚拟库存分别存，销量件数、订单笔数分别定义。 |
| Temu | 右上角店名与当前会话店铺列表唯一匹配得到 mallId。 | 商品按 SPU、SKC、SKU 三层。商品清单按 SKC 分页，一个 SPU 可以出现在多行。SKU 的实物库存、虚拟库存和不同价格各有口径。 |
| TikTok | 右上角店名，再进入商家资料核对 Global Seller ID、Supplier ID 和各站点 Shop ID。 | 一家全托管商家关联多个站点。商家级指标只存一次，站点指标带独立站点键。全店覆盖率按客户经营店数计算。 |

平台逐项字段、明确空态、权限限制和未验证项见 [SHEIN](rongyue-shein-audit.md)、[Temu](rongyue-temu-audit.md)、[Shopee](rongyue-shopee-audit.md)、[TikTok](rongyue-tiktok-audit.md)。真实 ID、业务值和分页证据保存在专机数据目录。正式需求见[客户分支规划](https://github.com/qiong010719-glitch/ec-visual-workbench/blob/5b89ec1a4f7e0b5650850d795d0f12ecf9537cb6/docs/rongyue-项目需求与开发规划.md#L125-L178)。

## 表结构与复用

### 共用基础表与历史兼容

| 表 | 一条记录代表什么 | 主键、字段与用途 |
|---|---|---|
| platform、store | 平台、客户经营店 | 内部 store.id 贯穿全库。平台、标识类型、外部 ID 联合唯一。店的站点、托管模式、时区、常用币种可待确认。 |
| store_identifier、store_site | 商家别名、下属站点店铺 | 保留编号类型、来源、核验时间。站点以平台和 Shop ID 唯一，可附地区、Shop Code、币种及日界时区。 |
| browser_binding、identity_check | 可追溯的窗口绑定和身份核验 | 窗口变更保留旧绑定的结束时间。身份未知时，其诊断可记录在 identity_check，业务数据暂不归店。 |
| module、collection_run | 平台功能分组、每次采集尝试 | 模块代码共 31 个。任务记录计划小时、尝试序号、实际起止时间、店铺和结果。同店运行中的任务有唯一索引。 |
| source_snapshot、observed_record | 指定查询范围的一次结果和其中的白名单业务行 | 分开保存模块、子页、筛选、时点、已读页数、源总数、实际行数、可见字段和原因。原始业务记录与快照关联，允许平台特有字段演进。 |
| product、product_style、sku、price_observation | 商品、SKC、SKU、一次价格观察 | 编号按店隔离，SKC 为可选层。价格带对象层级、价格类型、原文、币种、原单位和变动时间所在快照；区间价格保留下限和上限。 |
| business_document、document_line、document_link | 单据头、单据行、业务关联 | 按店、种类、平台单号去重。关联支持采购单到 ASN、结算到付款、退货到原单。源行缺少可靠业务键时先保留在观察记录中。 |
| inventory_position、business_event | SKU 在指定仓、指定库存类型的时点数量；一项事件的状态 | 区分在库、虚拟、锁定、在途。生命周期、质检、预警、活动及合规记录按对象、状态、原因、起止时间保留历史。 |
| metric_definition、metric_observation | 指标定义、一个区间和维度的读数 | 存平台原标签、区间、时区、单位或币种、维度、精确值及可选分子分母。可比性要逐项确认。 |
| fx_quote、reporting_conversion | 某版汇率和采用该报价的金额 | 原币与人民币分开，精确十进制文本保存。报价保存时间、方向、来源和版本。计算使用十进制定点，展示时按分舍入。 |

单号在商家范围内唯一时，`id_scope` 取 `merchant`。平台只保证站点内唯一时，单据、明细和关联使用同一站点键。店铺、站点、同步、身份和汇率表继续共用。V1、V2 的通用业务表继续承担现有读写兼容。新增平台字段通过来源快照和专表提供，等指标定义和统计范围核对一致后再提供跨平台查询。 [基础建表脚本](../src/rongyue/schema-v1.sql)

### 平台业务专表

平台独立采集和维护字段映射。先按需求和真实页面确定字段、业务键、层级、金额单位及状态含义，核实后再确定列和约束。待验证字段先记录在字段清单里，已取得的白名单数据可从来源快照回查。第一批专表覆盖已有正式样本或已核对的专项归档。

| 平台 | V3 首批表 | 记录粒度及字段语义 |
|---|---|---|
| SHEIN | `shein_products`、`shein_shipping_order_lines` | 前者按 SKC 保留供方货号、上架状态和页面供货价原文。后者按来源保留发货 SKU 行，一个订单可有多条 SKU 行 |
| SHEIN | `shein_return_orders`、`shein_return_details`、`shein_return_detail_lines` | 按退货单号保留预计与执行数量及预计货值原文。明细按商品、包裹区分，对账状态与明细行一起保存。同一 SKU 可在多个包裹出现 |
| Temu | `temu_product_styles`、`temu_product_skus`、`temu_media_tasks` | 保留商品、款色、规格的归属，分别存实物库存、虚拟库存和申报价的原值、币种、单位。素材按任务编号登记 |
| Shopee | `shopee_lifecycle_products` | 保存生命周期看板的商品编号、名称、类目和价格原文。阶段停留时间等字段在取得可核验样本后扩展 |
| TikTok | `tiktok_products`、`tiktok_payments` | 按商品 SPU 保留关联规格。付款单分别保留结算币种、结算金额原文及最终付款金额原文 |

专表记录与 `observed_record` 通过快照和行键关联，由来源快照确定平台、店铺、站点、查询范围及采集时间。商品及发货等已接通的正式来源，在写白名单业务行的同一事务生成专表记录，历史正式快照用同一套映射回填。快照行是观测记录，统计业务单量时按店铺、适用的站点范围和稳定业务编号去重。退货商品和包裹行在各自快照内保留行序和全部核验结果。 [SHEIN 专表](../src/rongyue/schema-v3-shein.sql) · [其他平台专表](../src/rongyue/schema-v3-platforms.sql)

### 统一查询和看板

V4 新增 `shein_exception_cases` 和 `shein_exception_lines`。订单复议和退货复议各有独立来源快照，同一主单可关联多条 SKU。平台分页总数按主单核对。复议数量、复核数量和补退、补款数量分别存储，合计行从业务明细中排除。当前查询明确为空时，只保存页签级空快照。 [复议专表迁移](../src/rongyue/schema-v4.sql)

V5 新增 `shein_value_added_orders` 和 `shein_value_added_lines`。增值服务订单号在同一快照内唯一，每条服务项按原表行序关联主单。主单保留跨行共享的预估金额与平台展示的实际总额，服务项保留各项数量、单价和实际金额。未展示的金额保存为空，明确不收费的原文单独保留。 [增值服务专表迁移](../src/rongyue/schema-v5.sql)

统一视图 `v_product_catalog` 提供平台、店铺、站点、来源、状态、时间、商品标识、名称和层级。调用方按需求选择快照范围。SHEIN 与 Temu 当前目录为 SKC，Shopee 为商品，TikTok 为 SPU。跨平台商品数量需要先统一层级和覆盖范围。价格、库存及资金合计通过对应明细和经过对账的指标定义查询。

`v_shein_return_orders_latest` 和 `v_shein_return_details_latest` 按实际观测时间提供各单及各类明细的最新结果。较早的成功明细仍可通过历史快照追溯。包裹数量与列表执行量有差异时，保留两边原值及核对状态。归档数据的时间为实际采集时间，范围为对应的筛选及抽样范围。 [统一查询视图](../src/rongyue/schema-v3-views.sql)

前端共用店铺选择、日期筛选、表格、排序、状态提示和指标卡。按平台配置字段、筛选项及来源链接，退供预警、退货包裹等特殊关系可有独立详情组件。

## 读写与三级看板

审计 JSON 仍可导入独立试点库。正式采集由 Windows 任务计划启动脚本，按已登记的店铺身份写入正式库，工作台从同一数据目录只读查询。正式库保留每轮页面快照与观察记录，同时把已核对的商品、库存和单据字段映射到业务表。跨平台销售额进入合计前，仍需逐来源对账并确认币种和汇率。

正式发布按店铺、业务子页、站点、统计区间、筛选条件生成稳定的 scope_key。只有取得完整结果或确认空表的该范围才推进游标。部分采集保留本轮证据及上次成功读数，并在界面标明两种时间。查询已发布数据使用 current_complete_snapshot。来源变化而未核对的指标留空。

| 看板层级 | 读取方式 | 汇总口径 |
|---|---|---|
| 总览 | 针对同区间的已发布指标，先按店、维度和指标选最新观察，再跨平台汇总。 | 展示已覆盖店数、最近成功时间和缺数原因。仅合并可比指标。金额统一采用同版有效人民币报价。 |
| 分平台 | 按 platform 筛选同一批快照，再按经营店、模式或站点查看。 | 站点合计与商家总计二选一作为该指标的来源。销售单、备货单和付款单各有独立计数。 |
| 分店铺 | 由内部 store.id 下钻至商品、SKU、事件、单据行、业务发生时间和来源快照。 | 能返回上一层相同时间和筛选。金额可展开原币与报价，库存可展开各仓及种类。 |

例如，SHEIN 实测默认查询有 4 张发货订单、6 条 SKU 行。该范围的订单数为 4，按数量列累计才能得到件数。Shopee 的「今日销量」和「过去 7 日销量（不含今日）」需要各自的统计区间。同一自然日内反复采集累计销量取最近一次。余额取时点，转化率按分子和分母重新计算。不同时间区间与未知币种不混合计算。

## 本机复用与验收

本次用四个指定窗口分别做了一次真实审计。试点库包含 4 个经营主体、17 个 TikTok 站点、61 条来源快照和 404 条观察记录。记录包括商品、指标、单据行等不同粒度。当前报告支持逐店、逐页核对，页面采样数不能解释为销售笔数或功能完成率。

在项目根目录运行。可将示例中的平台、指定环境和目的文件换成相应店铺。加入 `--expected-id` 可在读业务数据之前核对指定 ID。采集器在店铺自己的登录环境中使用临时标签。每个任务以至少 3 秒的间隔切换业务页或翻页，并等待页面加载。平台返回 429 时终止本轮，需人工验证的范围单列。Temu 列表默认读第一页，`--max-pages` 可指定正整数限制本轮读取页数。

```powershell
node tools/rongyue/audit.mjs shopee --profile "Shopee-店铺2" --output "../desktop-preview-data/exports/rongyue-audit/shopee.json"
node tools/rongyue/import-audit.mjs "../desktop-preview-data/exports/rongyue-audit/pilot-v1.sqlite" "../desktop-preview-data/exports/rongyue-audit/shopee.json"
```

首轮对账要保留平台显示的业务总数和原始计量单位。同一筛选下的部分列表、未知权限、没有历史样本、缺有效汇率分别展示。扩到每小时调度前需核对每店同步耗时、平台页数、增量条件和授权状态。历史补读、备份留存周期及容量按试点日增量定，备份用 SQLite 在线备份接口或停写后的完整副本，并验证恢复。

## 在试点库中检查三级查询

下列查询可在 SQLite 中直接执行。前两条展示试点覆盖，第三条列出某店最近一次审计中每个来源的取数范围，可用于核对看板的下钻路径。

```sql
SELECT (SELECT COUNT(*) FROM store) AS 已核实经营店,
       (SELECT SUM(planned_stores) FROM platform) AS 计划经营店;

SELECT p.name AS 平台, COUNT(s.id) AS 已核实经营店, p.planned_stores AS 计划经营店
FROM platform p LEFT JOIN store s ON s.platform = p.code
GROUP BY p.code ORDER BY p.code;

SELECT m.title AS 模块, snap.page_key AS 来源, snap.status AS 状态,
       snap.pages_read AS 已读页, snap.rows_read AS 观察记录, snap.source_total AS 后台总数,
       snap.reason AS 范围说明
FROM source_snapshot snap JOIN module m
  ON (m.platform, m.code) = (snap.platform, snap.module_code)
WHERE snap.run_id = (
  SELECT id FROM collection_run WHERE store_id = :store_id
  ORDER BY finished_at DESC, id DESC LIMIT 1
) ORDER BY m.code, snap.page_key;
```

## 每小时采集部署

正式库位于工作台数据目录下的 `rongyue/dashboard.sqlite`，与试点库分别保存。正式采集和审计导入共用 SQLite 初始化入口，在事务中按版本升级至 V5。升级回填平台专表，保留原有业务表、快照和采集状态。运行中备份使用 SQLite 一致副本，同步任务锁用于协调升级和专项导入。同行数据按已核验的店铺和站点保存，同一小时同一店铺只领取一次。进程中断后下次运行会记录未完成的批次。

SHEIN 退货专项归档可从已完成的归档目录导入已登记的店铺。导入按文件内容去重，保留原采集时间、抽样状态和白名单字段。专项归档以审计批次保存。退货列表的每小时同步和看板详情需要分别接入。

```powershell
node tools/rongyue/import-shein-returns.mjs "../desktop-preview-data/rongyue/dashboard.sqlite" "../desktop-preview-data/exports/rongyue-shein-archive/2026-12-14T09-58-15.544Z"
```

同目录的 `sync-config.json` 保存四家试点的 `platform`、`profile`、`externalId`、`idKind`、可选 `name` 和 `operatingMode`，外部店铺 ID 用字符串。比特浏览器须在同一个 Windows 用户的登录会话下可用。Windows 任务 `Rongyue Store Dashboard Sync` 注册后在每个整点运行，工作台窗口关闭期间也由系统运行。本机已于 2026 年 12 月 14 日移除该计划任务并关闭看板的下次同步时间提示，按客户要求恢复时再注册。

整点任务按配置顺序逐店执行，轮到一家店时打开对应的比特窗口。采集结束后先保存本轮结果或失败状态，再关闭这家店的窗口并回读确认，随后处理下一家。

```powershell
pwsh -NoProfile -File tools/rongyue/register-hourly.ps1 -ConfigPath ../desktop-preview-data/rongyue/sync-config.json -StartNow
```

采集使用已登录窗口，只读取可见的已授权业务数据。当前适配器按各自已验证的字段和筛选范围运行。银行账户、推广权限、未完成全分页和未对账口径等状态随本轮结果展示。查看入口为工作台侧栏「经营看板」。
