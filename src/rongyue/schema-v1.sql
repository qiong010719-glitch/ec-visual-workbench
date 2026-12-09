-- SQLite 3，本机客户数据目录下独立数据库。每次打开连接都启用外键。
PRAGMA foreign_keys = ON;
BEGIN;
CREATE TABLE platform (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, planned_stores INTEGER NOT NULL CHECK(planned_stores >= 0)
) STRICT;
INSERT INTO platform VALUES ('shein','SHEIN',27),('temu','Temu',10),('shopee','Shopee',2),('tiktok','TikTok',10);
CREATE TABLE store (
  id INTEGER PRIMARY KEY, platform TEXT NOT NULL REFERENCES platform(code),
  external_id TEXT NOT NULL CHECK(length(trim(external_id))>0), id_kind TEXT NOT NULL, name TEXT,
  site TEXT, operating_mode TEXT, timezone TEXT, currency TEXT,
  UNIQUE(platform, id_kind, external_id), UNIQUE(id, platform)
) STRICT;
CREATE TABLE store_identifier (
  platform TEXT NOT NULL, id_kind TEXT NOT NULL, external_id TEXT NOT NULL, store_id INTEGER NOT NULL,
  source TEXT NOT NULL, verified_at TEXT NOT NULL,
  PRIMARY KEY(platform,id_kind,external_id), FOREIGN KEY(store_id,platform) REFERENCES store(id,platform)
) STRICT;
-- 全托管商家可有多个站点 Shop ID。商家汇总与站点明细分别归属。
CREATE TABLE store_site (
  id INTEGER PRIMARY KEY, store_id INTEGER NOT NULL, platform TEXT NOT NULL, external_shop_id TEXT NOT NULL,
  region TEXT, shop_code TEXT, name TEXT, timezone TEXT, currency TEXT,
  UNIQUE(platform,external_shop_id), UNIQUE(id,store_id),
  FOREIGN KEY(store_id,platform) REFERENCES store(id,platform)
) STRICT;
CREATE TABLE browser_binding (
  id INTEGER PRIMARY KEY, store_id INTEGER NOT NULL REFERENCES store(id), profile_id TEXT NOT NULL,
  profile_label TEXT NOT NULL, verified_at TEXT NOT NULL, ended_at TEXT, identity_source TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX active_profile ON browser_binding(profile_id) WHERE ended_at IS NULL;
CREATE TABLE identity_check (
  id INTEGER PRIMARY KEY, platform TEXT NOT NULL REFERENCES platform(code), profile_label TEXT NOT NULL,
  checked_at TEXT NOT NULL, display_name TEXT, id_kind TEXT, external_id TEXT, result TEXT NOT NULL, reason TEXT
) STRICT;
CREATE TABLE module (
  platform TEXT NOT NULL REFERENCES platform(code), code TEXT NOT NULL, title TEXT NOT NULL,
  PRIMARY KEY(platform, code)
) STRICT;
INSERT INTO module VALUES
 ('shein','SH01','首页'),('shein','SH02','订单'),('shein','SH03','商品'),('shein','SH04','营销'),
 ('shein','SH05','经营分析'),('shein','SH06','财务'),('shein','SH07','合规'),('shein','SH08','店铺'),
 ('temu','TM01','首页'),('temu','TM02','备货'),('temu','TM03','商品'),('temu','TM04','流量'),
 ('temu','TM05','营销'),('temu','TM06','资金'),('temu','TM07','合规'),('temu','TM08','推广'),
 ('shopee','SP01','数据看板'),('shopee','SP02','商品生命周期'),('shopee','SP03','备货'),
 ('shopee','SP04','库存'),('shopee','SP05','付款'),
 ('tiktok','TK01','首页'),('tiktok','TK02','商品'),('tiktok','TK03','计划'),('tiktok','TK04','备货订单'),
 ('tiktok','TK05','库存'),('tiktok','TK06','销售与排行'),('tiktok','TK07','成长'),
 ('tiktok','TK08','结算'),('tiktok','TK09','涉税数据'),('tiktok','TK10','合规');
CREATE TABLE collection_run (
  id INTEGER PRIMARY KEY, store_id INTEGER NOT NULL, platform TEXT NOT NULL, planned_hour TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt>0), started_at TEXT NOT NULL, finished_at TEXT,
  evidence_key TEXT UNIQUE,
  status TEXT NOT NULL, UNIQUE(store_id, planned_hour, attempt), UNIQUE(id,store_id,platform),
  FOREIGN KEY(store_id,platform) REFERENCES store(id,platform)
) STRICT;
CREATE UNIQUE INDEX one_running_per_store ON collection_run(store_id) WHERE status='running';
-- 一条结果是一项子页面在一次采集、一个明确查询范围内的快照。
CREATE TABLE source_snapshot (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, store_id INTEGER NOT NULL, platform TEXT NOT NULL,
  module_code TEXT NOT NULL, page_key TEXT NOT NULL, source_path TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'audit' CHECK(purpose IN ('audit','reporting')),
  fields_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(fields_json)),
  scope_key TEXT NOT NULL, site_id INTEGER, filters_json TEXT NOT NULL CHECK(json_valid(filters_json)), observed_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('complete','partial','empty','blocked','unverified','failed')),
  pages_read INTEGER CHECK(pages_read>=0), rows_read INTEGER CHECK(rows_read>=0), source_total INTEGER CHECK(source_total>=0),
  cursor_after TEXT, reason TEXT, UNIQUE(id,store_id),
  FOREIGN KEY(run_id,store_id,platform) REFERENCES collection_run(id,store_id,platform),
  FOREIGN KEY(platform,module_code) REFERENCES module(platform,code),
  FOREIGN KEY(site_id,store_id) REFERENCES store_site(id,store_id)
) STRICT;
CREATE UNIQUE INDEX snapshot_range ON source_snapshot(run_id,module_code,page_key,scope_key,ifnull(site_id,0));
CREATE INDEX snapshot_lookup ON source_snapshot(store_id,module_code,page_key,scope_key,observed_at DESC);
CREATE VIEW current_complete_snapshot AS
 SELECT s.* FROM source_snapshot s WHERE s.purpose='reporting' AND s.status IN ('complete','empty') AND s.id=(
   SELECT n.id FROM source_snapshot n WHERE n.store_id=s.store_id AND n.module_code=s.module_code
   AND n.purpose='reporting' AND n.page_key=s.page_key AND n.scope_key=s.scope_key AND n.site_id IS s.site_id AND n.status IN ('complete','empty')
   ORDER BY n.observed_at DESC,n.id DESC LIMIT 1);
-- 白名单原始业务字段，保存平台特有信息及来源；原始响应、凭据、身份文件不入库。
CREATE TABLE observed_record (
  snapshot_id INTEGER NOT NULL REFERENCES source_snapshot(id), row_key TEXT NOT NULL,
  record_type TEXT NOT NULL, fields_json TEXT NOT NULL CHECK(json_valid(fields_json)),
  PRIMARY KEY(snapshot_id, row_key)
) STRICT;
CREATE TABLE product (
  store_id INTEGER NOT NULL, product_id TEXT NOT NULL, title TEXT, category TEXT, status TEXT,
  source_snapshot INTEGER NOT NULL, PRIMARY KEY(store_id,product_id),
  FOREIGN KEY(source_snapshot,store_id) REFERENCES source_snapshot(id,store_id)
) STRICT;
CREATE TABLE product_style (
  store_id INTEGER NOT NULL, product_id TEXT NOT NULL, skc_id TEXT NOT NULL, seller_code TEXT, status TEXT,
  PRIMARY KEY(store_id,product_id,skc_id), FOREIGN KEY(store_id,product_id) REFERENCES product
) STRICT;
CREATE TABLE sku (
  store_id INTEGER NOT NULL, product_id TEXT NOT NULL, sku_id TEXT NOT NULL, seller_sku TEXT,
  skc_id TEXT,
  attributes_json TEXT CHECK(json_valid(attributes_json)), PRIMARY KEY(store_id,product_id,sku_id),
  FOREIGN KEY(store_id,product_id) REFERENCES product(store_id,product_id),
  FOREIGN KEY(store_id,product_id,skc_id) REFERENCES product_style
) STRICT;
CREATE TABLE price_observation (
  snapshot_id INTEGER NOT NULL, store_id INTEGER NOT NULL, product_id TEXT NOT NULL,
  subject_type TEXT NOT NULL, subject_id TEXT NOT NULL, price_kind TEXT NOT NULL, currency TEXT NOT NULL,
  amount_decimal TEXT, upper_decimal TEXT, original_text TEXT NOT NULL, source_unit TEXT,
  PRIMARY KEY(snapshot_id,product_id,subject_type,subject_id,price_kind,currency),
  FOREIGN KEY(snapshot_id,store_id) REFERENCES source_snapshot(id,store_id),
  FOREIGN KEY(store_id,product_id) REFERENCES product
) STRICT;
CREATE TABLE business_document (
  store_id INTEGER NOT NULL, kind TEXT NOT NULL, document_id TEXT NOT NULL, status TEXT,
  id_scope TEXT NOT NULL DEFAULT 'merchant',
  business_at TEXT, amount_decimal TEXT, currency TEXT, source_snapshot INTEGER NOT NULL,
  PRIMARY KEY(store_id,id_scope,kind,document_id), FOREIGN KEY(source_snapshot,store_id) REFERENCES source_snapshot(id,store_id)
) STRICT;
CREATE TABLE document_line (
  store_id INTEGER NOT NULL, kind TEXT NOT NULL, document_id TEXT NOT NULL, line_id TEXT NOT NULL,
  id_scope TEXT NOT NULL DEFAULT 'merchant',
  product_id TEXT, sku_id TEXT, quantity_decimal TEXT, amount_decimal TEXT, currency TEXT,
  PRIMARY KEY(store_id,id_scope,kind,document_id,line_id), FOREIGN KEY(store_id,id_scope,kind,document_id) REFERENCES business_document
) STRICT;
CREATE TABLE document_link (
  store_id INTEGER NOT NULL, from_kind TEXT NOT NULL, from_id TEXT NOT NULL, relation TEXT NOT NULL,
  to_kind TEXT NOT NULL, to_id TEXT NOT NULL, from_scope TEXT NOT NULL DEFAULT 'merchant', to_scope TEXT NOT NULL DEFAULT 'merchant',
  PRIMARY KEY(store_id,from_scope,from_kind,from_id,relation,to_scope,to_kind,to_id),
  FOREIGN KEY(store_id,from_scope,from_kind,from_id) REFERENCES business_document
) STRICT;
CREATE TABLE inventory_position (
  snapshot_id INTEGER NOT NULL REFERENCES source_snapshot(id), warehouse_key TEXT NOT NULL,
  sku_key TEXT NOT NULL, stock_kind TEXT NOT NULL, quantity_decimal TEXT NOT NULL,
  PRIMARY KEY(snapshot_id,warehouse_key,sku_key,stock_kind)
) STRICT;
CREATE TABLE business_event (
  snapshot_id INTEGER NOT NULL REFERENCES source_snapshot(id), event_key TEXT NOT NULL, kind TEXT NOT NULL,
  subject_type TEXT, subject_id TEXT, status TEXT, reason TEXT, occurred_at TEXT, due_at TEXT,
  PRIMARY KEY(snapshot_id,event_key)
) STRICT;
-- 平台原名映射到业务定义。只有同一可比定义、时间、单位和维度能汇总。
CREATE TABLE metric_definition (
  code TEXT PRIMARY KEY, title TEXT NOT NULL, unit TEXT NOT NULL,
  aggregation TEXT NOT NULL CHECK(aggregation IN ('sum','as_of','ratio','separate')),
  cross_platform INTEGER NOT NULL CHECK(cross_platform IN (0,1)), definition TEXT NOT NULL
) STRICT;
CREATE TABLE metric_observation (
  snapshot_id INTEGER NOT NULL REFERENCES source_snapshot(id), metric TEXT NOT NULL REFERENCES metric_definition(code),
  source_label TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL, timezone TEXT NOT NULL,
  dimension_key TEXT NOT NULL, unit_currency TEXT NOT NULL, value_decimal TEXT NOT NULL,
  numerator_decimal TEXT, denominator_decimal TEXT,
  PRIMARY KEY(snapshot_id,metric,period_start,period_end,timezone,dimension_key,unit_currency)
) STRICT;
CREATE TABLE fx_quote (
  id INTEGER PRIMARY KEY, version TEXT NOT NULL, currency TEXT NOT NULL, quote_currency TEXT NOT NULL CHECK(quote_currency='CNY'),
  rate_decimal TEXT NOT NULL, provider TEXT NOT NULL, quoted_at TEXT NOT NULL, fetched_at TEXT NOT NULL,
  UNIQUE(version,currency)
) STRICT;
CREATE TABLE reporting_conversion (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL, amount_field TEXT NOT NULL, quote_id INTEGER NOT NULL REFERENCES fx_quote(id),
  original_decimal TEXT NOT NULL, cny_decimal TEXT NOT NULL,
  PRIMARY KEY(snapshot_id,row_key,amount_field,quote_id), FOREIGN KEY(snapshot_id,row_key) REFERENCES observed_record
) STRICT;
CREATE INDEX documents_by_time ON business_document(store_id,kind,business_at,status);
CREATE INDEX metrics_by_time ON metric_observation(metric,period_start,period_end);
PRAGMA user_version = 1;
COMMIT;
