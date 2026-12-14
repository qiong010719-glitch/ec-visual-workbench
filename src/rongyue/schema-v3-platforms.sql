-- 平台专表按来源行留存每次观察，业务编号及平台口径由各表独立定义。
-- 正式采集子页在同一事务保存白名单原记录与平台字段，审计记录和无效来源只保留原记录。
CREATE VIEW v_platform_record_input AS
 SELECT r.snapshot_id, r.row_key, r.record_type, r.fields_json, s.platform, s.module_code, s.page_key, s.source_path
 FROM observed_record r JOIN source_snapshot s ON s.id = r.snapshot_id
 WHERE s.purpose = 'reporting' AND s.status IN ('complete', 'partial');

CREATE TABLE temu_product_styles (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  product_id TEXT NOT NULL,
  skc_id TEXT NOT NULL,
  product_name TEXT,
  seller_code TEXT,
  skc_status TEXT,
  created_at_raw TEXT,
  PRIMARY KEY(snapshot_id, row_key),
  FOREIGN KEY(snapshot_id, row_key) REFERENCES observed_record(snapshot_id, row_key)
) STRICT;

CREATE VIEW v_input_temu_product_styles AS
 SELECT snapshot_id, row_key, product_id, skc_id, product_name, seller_code, skc_status, created_at_raw
 FROM (
   SELECT snapshot_id, row_key,
    CASE WHEN json_type(fields_json, '$.productId') = 'text' AND trim((fields_json ->> '$.productId')) <> ''
      AND trim((fields_json ->> '$.productId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productId')) END AS product_id,
    CASE WHEN json_type(fields_json, '$.productSkcId') = 'text' AND trim((fields_json ->> '$.productSkcId')) <> ''
      AND trim((fields_json ->> '$.productSkcId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productSkcId')) END AS skc_id,
    CASE WHEN json_type(fields_json, '$.productName') = 'text' THEN NULLIF(trim((fields_json ->> '$.productName')), '') END AS product_name,
    CASE WHEN json_type(fields_json, '$.extCode') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.extCode') AS TEXT) END AS seller_code,
    CASE WHEN json_type(fields_json, '$.skcStatus') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.skcStatus') AS TEXT) END AS skc_status,
    CASE WHEN json_type(fields_json, '$.createdAt') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.createdAt') AS TEXT) END AS created_at_raw
   FROM v_platform_record_input
   WHERE platform = 'temu' AND module_code = 'TM03' AND record_type = 'product_skc'
 )
 WHERE product_id IS NOT NULL AND skc_id IS NOT NULL;

CREATE TABLE temu_product_skus (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  product_id TEXT NOT NULL,
  skc_id TEXT NOT NULL,
  sku_id TEXT NOT NULL,
  seller_code TEXT,
  real_stock INTEGER,
  virtual_stock INTEGER,
  supplier_price_raw TEXT,
  currency TEXT,
  price_unit TEXT,
  today_sales_volume INTEGER,
  PRIMARY KEY(snapshot_id, row_key),
  FOREIGN KEY(snapshot_id, row_key) REFERENCES observed_record(snapshot_id, row_key)
) STRICT;

CREATE VIEW v_input_temu_product_skus AS
 SELECT snapshot_id, row_key, product_id, skc_id, sku_id, seller_code, real_stock, virtual_stock, supplier_price_raw, currency, price_unit, today_sales_volume
 FROM (
   SELECT snapshot_id, row_key,
    CASE WHEN json_type(fields_json, '$.productId') = 'text' AND trim((fields_json ->> '$.productId')) <> ''
      AND trim((fields_json ->> '$.productId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productId')) END AS product_id,
    CASE WHEN json_type(fields_json, '$.productSkcId') = 'text' AND trim((fields_json ->> '$.productSkcId')) <> ''
      AND trim((fields_json ->> '$.productSkcId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productSkcId')) END AS skc_id,
    CASE WHEN json_type(fields_json, '$.productSkuId') = 'text' AND trim((fields_json ->> '$.productSkuId')) <> ''
      AND trim((fields_json ->> '$.productSkuId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productSkuId')) END AS sku_id,
    CASE WHEN json_type(fields_json, '$.extCode') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.extCode') AS TEXT) END AS seller_code,
    CASE WHEN json_type(fields_json, '$.realStock') = 'integer' AND typeof((fields_json ->> '$.realStock')) = 'integer' AND (fields_json ->> '$.realStock') >= 0 THEN (fields_json ->> '$.realStock')
      WHEN json_type(fields_json, '$.realStock') = 'text' AND trim((fields_json ->> '$.realStock')) GLOB '[0-9]*'
        AND trim((fields_json ->> '$.realStock')) NOT GLOB '*[^0-9]*' AND length(trim((fields_json ->> '$.realStock'))) <= 15 THEN CAST((fields_json ->> '$.realStock') AS INTEGER) END AS real_stock,
    CASE WHEN json_type(fields_json, '$.virtualStock') = 'integer' AND typeof((fields_json ->> '$.virtualStock')) = 'integer' AND (fields_json ->> '$.virtualStock') >= 0 THEN (fields_json ->> '$.virtualStock')
      WHEN json_type(fields_json, '$.virtualStock') = 'text' AND trim((fields_json ->> '$.virtualStock')) GLOB '[0-9]*'
        AND trim((fields_json ->> '$.virtualStock')) NOT GLOB '*[^0-9]*' AND length(trim((fields_json ->> '$.virtualStock'))) <= 15 THEN CAST((fields_json ->> '$.virtualStock') AS INTEGER) END AS virtual_stock,
    CASE WHEN json_type(fields_json, '$.supplierPrice') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.supplierPrice') AS TEXT) END AS supplier_price_raw,
    CASE WHEN json_type(fields_json, '$.currencyType') = 'text' AND trim((fields_json ->> '$.currencyType')) GLOB '[A-Z][A-Z][A-Z]' THEN trim((fields_json ->> '$.currencyType')) END AS currency,
    CASE WHEN json_type(fields_json, '$.priceUnit') = 'text' THEN NULLIF(trim((fields_json ->> '$.priceUnit')), '') END AS price_unit,
    CASE WHEN json_type(fields_json, '$.todaySalesVolume') = 'integer' AND typeof((fields_json ->> '$.todaySalesVolume')) = 'integer' AND (fields_json ->> '$.todaySalesVolume') >= 0 THEN (fields_json ->> '$.todaySalesVolume')
      WHEN json_type(fields_json, '$.todaySalesVolume') = 'text' AND trim((fields_json ->> '$.todaySalesVolume')) GLOB '[0-9]*'
        AND trim((fields_json ->> '$.todaySalesVolume')) NOT GLOB '*[^0-9]*' AND length(trim((fields_json ->> '$.todaySalesVolume'))) <= 15 THEN CAST((fields_json ->> '$.todaySalesVolume') AS INTEGER) END AS today_sales_volume
   FROM v_platform_record_input
   WHERE platform = 'temu' AND module_code = 'TM03' AND record_type = 'sku'
 )
 WHERE product_id IS NOT NULL AND skc_id IS NOT NULL AND sku_id IS NOT NULL;

CREATE TABLE temu_media_tasks (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  task_id TEXT NOT NULL,
  product_id TEXT,
  skc_id TEXT,
  review_type TEXT,
  task_status TEXT,
  rejection_count INTEGER,
  created_at_raw TEXT,
  PRIMARY KEY(snapshot_id, row_key),
  FOREIGN KEY(snapshot_id, row_key) REFERENCES observed_record(snapshot_id, row_key)
) STRICT;

CREATE VIEW v_input_temu_media_tasks AS
 SELECT snapshot_id, row_key, task_id, product_id, skc_id, review_type, task_status, rejection_count, created_at_raw
 FROM (
   SELECT snapshot_id, row_key,
    CASE WHEN json_type(fields_json, '$.taskId') = 'text' AND trim((fields_json ->> '$.taskId')) <> ''
      AND trim((fields_json ->> '$.taskId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.taskId')) END AS task_id,
    CASE WHEN json_type(fields_json, '$.productId') = 'text' AND trim((fields_json ->> '$.productId')) <> ''
      AND trim((fields_json ->> '$.productId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productId')) END AS product_id,
    CASE WHEN json_type(fields_json, '$.productSkcId') = 'text' AND trim((fields_json ->> '$.productSkcId')) <> ''
      AND trim((fields_json ->> '$.productSkcId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productSkcId')) END AS skc_id,
    CASE WHEN json_type(fields_json, '$.reviewType') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.reviewType') AS TEXT) END AS review_type,
    CASE WHEN json_type(fields_json, '$.taskStatus') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.taskStatus') AS TEXT) END AS task_status,
    CASE WHEN json_type(fields_json, '$.rejectionTimes') = 'integer' AND typeof((fields_json ->> '$.rejectionTimes')) = 'integer' AND (fields_json ->> '$.rejectionTimes') >= 0 THEN (fields_json ->> '$.rejectionTimes')
      WHEN json_type(fields_json, '$.rejectionTimes') = 'text' AND trim((fields_json ->> '$.rejectionTimes')) GLOB '[0-9]*'
        AND trim((fields_json ->> '$.rejectionTimes')) NOT GLOB '*[^0-9]*' AND length(trim((fields_json ->> '$.rejectionTimes'))) <= 15 THEN CAST((fields_json ->> '$.rejectionTimes') AS INTEGER) END AS rejection_count,
    CASE WHEN json_type(fields_json, '$.createdAt') IN ('text', 'integer', 'real') THEN CAST((fields_json ->> '$.createdAt') AS TEXT) END AS created_at_raw
   FROM v_platform_record_input
   WHERE platform = 'temu' AND module_code = 'TM03' AND record_type = 'media_task'
 )
 WHERE task_id IS NOT NULL;

CREATE TABLE shopee_lifecycle_products (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT,
  category TEXT,
  supplier_price_text TEXT,
  PRIMARY KEY(snapshot_id, row_key),
  FOREIGN KEY(snapshot_id, row_key) REFERENCES observed_record(snapshot_id, row_key)
) STRICT;

CREATE VIEW v_input_shopee_lifecycle_products AS
 SELECT snapshot_id, row_key, product_id, product_name, category, supplier_price_text
 FROM (
   SELECT snapshot_id, row_key,
    CASE WHEN json_type(fields_json, '$.productId') = 'text' AND trim((fields_json ->> '$.productId')) <> ''
      AND trim((fields_json ->> '$.productId')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.productId')) END AS product_id,
    CASE WHEN json_type(fields_json, '$.name') = 'text' THEN NULLIF(trim((fields_json ->> '$.name')), '') END AS product_name,
    CASE WHEN json_type(fields_json, '$.category') = 'text' THEN NULLIF(trim((fields_json ->> '$.category')), '') END AS category,
    CASE WHEN json_type(fields_json, '$.priceText') = 'text' THEN NULLIF(trim((fields_json ->> '$.priceText')), '') END AS supplier_price_text
   FROM v_platform_record_input
   WHERE platform = 'shopee' AND module_code = 'SP02'
     AND (page_key = '商品生命周期看板' OR source_path = '/product/lifecycle')
 )
 WHERE product_id IS NOT NULL;

CREATE TABLE tiktok_products (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  spu_id TEXT NOT NULL,
  product_name TEXT,
  seller_code TEXT,
  sku_ids_json TEXT CHECK(json_type(sku_ids_json) = 'array'),
  PRIMARY KEY(snapshot_id, row_key),
  FOREIGN KEY(snapshot_id, row_key) REFERENCES observed_record(snapshot_id, row_key)
) STRICT;

CREATE VIEW v_input_tiktok_products AS
 SELECT snapshot_id, row_key, spu_id, product_name, seller_code, sku_ids_json
 FROM (
   SELECT snapshot_id, row_key,
    coalesce(
     CASE WHEN json_type(fields_json, '$.values.spu') = 'text' AND trim((fields_json ->> '$.values.spu')) <> ''
      AND trim((fields_json ->> '$.values.spu')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.values.spu')) END,
     CASE WHEN json_type(fields_json, '$.values.SPU') = 'text' AND trim((fields_json ->> '$.values.SPU')) <> ''
      AND trim((fields_json ->> '$.values.SPU')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.values.SPU')) END
    ) AS spu_id,
    coalesce(
     CASE WHEN json_type(fields_json, '$.values.name') = 'text' THEN NULLIF(trim((fields_json ->> '$.values.name')), '') END,
     CASE WHEN json_type(fields_json, '$.values."商品名称"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."商品名称"')), '') END
    ) AS product_name,
    CASE WHEN json_type(fields_json, '$.values."商品货号"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."商品货号"')), '') END AS seller_code,
    CASE WHEN json_type(fields_json, '$.values.skus') = 'array' THEN
      (SELECT json_group_array(value) FROM json_each(fields_json, '$.values.skus')
       WHERE type = 'text' AND trim(value) <> '' AND value NOT GLOB '*[^a-zA-Z0-9_-]*') END AS sku_ids_json
   FROM v_platform_record_input
   WHERE platform = 'tiktok' AND module_code = 'TK02'
     AND (page_key = '商品列表' OR source_path = '/product-supply/product/list')
 )
 WHERE spu_id IS NOT NULL;

CREATE TABLE tiktok_payments (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  settlement_id TEXT,
  payment_status TEXT,
  settlement_currency TEXT,
  settlement_amount_text TEXT,
  final_payment_amount_text TEXT,
  paid_at TEXT,
  PRIMARY KEY(snapshot_id, row_key),
  FOREIGN KEY(snapshot_id, row_key) REFERENCES observed_record(snapshot_id, row_key)
) STRICT;

CREATE VIEW v_input_tiktok_payments AS
 SELECT snapshot_id, row_key, payment_id, settlement_id, payment_status, settlement_currency, settlement_amount_text, final_payment_amount_text, paid_at
 FROM (
   SELECT snapshot_id, row_key,
    CASE WHEN json_type(fields_json, '$.values."付款单号"') = 'text' AND trim((fields_json ->> '$.values."付款单号"')) <> ''
      AND trim((fields_json ->> '$.values."付款单号"')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.values."付款单号"')) END AS payment_id,
    CASE WHEN json_type(fields_json, '$.values."对应结算单号"') = 'text' AND trim((fields_json ->> '$.values."对应结算单号"')) <> ''
      AND trim((fields_json ->> '$.values."对应结算单号"')) NOT GLOB '*[^a-zA-Z0-9_-]*' THEN trim((fields_json ->> '$.values."对应结算单号"')) END AS settlement_id,
    coalesce(
     CASE WHEN json_type(fields_json, '$.values."状态"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."状态"')), '') END,
     CASE WHEN json_type(fields_json, '$.values."单据状态"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."单据状态"')), '') END
    ) AS payment_status,
    CASE WHEN json_type(fields_json, '$.values."结算币种"') = 'text' AND trim((fields_json ->> '$.values."结算币种"')) GLOB '[A-Z][A-Z][A-Z]' THEN trim((fields_json ->> '$.values."结算币种"')) END AS settlement_currency,
    CASE WHEN json_type(fields_json, '$.values."结算金额"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."结算金额"')), '') END AS settlement_amount_text,
    CASE WHEN json_type(fields_json, '$.values."最终付款金额"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."最终付款金额"')), '') END AS final_payment_amount_text,
    coalesce(
     CASE WHEN json_type(fields_json, '$.values."实际付款时间"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."实际付款时间"')), '') END,
     CASE WHEN json_type(fields_json, '$.values."付款成功时间"') = 'text' THEN NULLIF(trim((fields_json ->> '$.values."付款成功时间"')), '') END
    ) AS paid_at
   FROM v_platform_record_input
   WHERE platform = 'tiktok' AND module_code = 'TK08'
     AND (page_key = '收付款管理' OR source_path = '/finance-settlement/payment-summary/collection')
 )
 WHERE payment_id IS NOT NULL;

-- 存量数据和后续采集共用上面的字段映射。
INSERT INTO temu_product_styles SELECT * FROM v_input_temu_product_styles;
INSERT INTO temu_product_skus SELECT * FROM v_input_temu_product_skus;
INSERT INTO temu_media_tasks SELECT * FROM v_input_temu_media_tasks;
INSERT INTO shopee_lifecycle_products SELECT * FROM v_input_shopee_lifecycle_products;
INSERT INTO tiktok_products SELECT * FROM v_input_tiktok_products;
INSERT INTO tiktok_payments SELECT * FROM v_input_tiktok_payments;

CREATE TRIGGER record_platform_fields AFTER INSERT ON observed_record BEGIN
  INSERT INTO temu_product_styles SELECT * FROM v_input_temu_product_styles
    WHERE snapshot_id = NEW.snapshot_id AND row_key = NEW.row_key;
  INSERT INTO temu_product_skus SELECT * FROM v_input_temu_product_skus
    WHERE snapshot_id = NEW.snapshot_id AND row_key = NEW.row_key;
  INSERT INTO temu_media_tasks SELECT * FROM v_input_temu_media_tasks
    WHERE snapshot_id = NEW.snapshot_id AND row_key = NEW.row_key;
  INSERT INTO shopee_lifecycle_products SELECT * FROM v_input_shopee_lifecycle_products
    WHERE snapshot_id = NEW.snapshot_id AND row_key = NEW.row_key;
  INSERT INTO tiktok_products SELECT * FROM v_input_tiktok_products
    WHERE snapshot_id = NEW.snapshot_id AND row_key = NEW.row_key;
  INSERT INTO tiktok_payments SELECT * FROM v_input_tiktok_payments
    WHERE snapshot_id = NEW.snapshot_id AND row_key = NEW.row_key;
END;

-- 商品目录保留各平台的原始商品粒度和来源键。
CREATE VIEW v_temu_product_source AS
 SELECT snapshot_id, row_key, skc_id AS product_id, product_name, 'SKC' AS product_level
 FROM temu_product_styles;
CREATE VIEW v_shopee_product_source AS
 SELECT snapshot_id, row_key, product_id, product_name, '商品' AS product_level
 FROM shopee_lifecycle_products;
CREATE VIEW v_tiktok_product_source AS
 SELECT snapshot_id, row_key, spu_id AS product_id, product_name, 'SPU' AS product_level
 FROM tiktok_products;
