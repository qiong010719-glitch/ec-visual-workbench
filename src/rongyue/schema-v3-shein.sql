-- 按原有快照键保留历史。一条来源记录可派生一条专用记录。
CREATE TABLE shein_products (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL, skc TEXT NOT NULL,
  name TEXT, seller_style TEXT, listing_status TEXT, supply_price_text TEXT,
  PRIMARY KEY(snapshot_id,row_key),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES observed_record
) STRICT;

CREATE VIEW v_shein_product_rows AS
SELECT r.snapshot_id,r.row_key,
       json_extract(r.fields_json,'$.skc') AS skc,
       CASE WHEN json_type(r.fields_json,'$.name')='text' THEN r.fields_json ->> '$.name' END AS name,
       CASE WHEN json_type(r.fields_json,'$.sellerStyle')='text' THEN r.fields_json ->> '$.sellerStyle' END AS seller_style,
       CASE WHEN json_type(r.fields_json,'$.listingStatus')='text' THEN r.fields_json ->> '$.listingStatus' END AS listing_status,
       CASE WHEN json_type(r.fields_json,'$.priceText')='text' THEN r.fields_json ->> '$.priceText' END AS supply_price_text
FROM observed_record r JOIN source_snapshot s ON s.id=r.snapshot_id
WHERE s.platform='shein' AND s.module_code='SH03' AND s.page_key='商品列表'
  AND s.purpose='reporting' AND s.status IN ('complete','partial')
  AND json_type(r.fields_json,'$.skc')='text' AND trim(r.fields_json ->> '$.skc')<>'';

INSERT INTO shein_products SELECT * FROM v_shein_product_rows;
CREATE TRIGGER shein_write_product AFTER INSERT ON observed_record
WHEN NEW.record_type='SH03'
BEGIN
  INSERT INTO shein_products
    SELECT * FROM v_shein_product_rows
    WHERE snapshot_id=NEW.snapshot_id AND row_key=NEW.row_key;
END;

CREATE VIEW v_shein_product_source AS
SELECT snapshot_id,row_key,skc AS product_id,name AS product_name,'SKC' AS product_level
FROM shein_products;

CREATE TABLE shein_shipping_order_lines (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL, order_no TEXT NOT NULL,
  skc TEXT, platform_sku TEXT NOT NULL, ordered_at TEXT, quantity_text TEXT,
  delivery_text TEXT, available_days_text TEXT, amount_text TEXT,
  PRIMARY KEY(snapshot_id,row_key),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES observed_record
) STRICT;

CREATE VIEW v_shein_shipping_rows AS
SELECT r.snapshot_id,r.row_key,
       r.fields_json ->> '$.orderId' AS order_no,
       CASE WHEN json_type(r.fields_json,'$.skc')='text' THEN r.fields_json ->> '$.skc' END AS skc,
       r.fields_json ->> '$.platformSku' AS platform_sku,
       CASE WHEN json_type(r.fields_json,'$.orderedAt')='text' THEN r.fields_json ->> '$.orderedAt' END AS ordered_at,
       CASE WHEN json_type(r.fields_json,'$.quantityText')='text' THEN r.fields_json ->> '$.quantityText' END AS quantity_text,
       CASE WHEN json_type(r.fields_json,'$.deliveryText')='text' THEN r.fields_json ->> '$.deliveryText' END AS delivery_text,
       CASE WHEN json_type(r.fields_json,'$.availableDaysText')='text' THEN r.fields_json ->> '$.availableDaysText' END AS available_days_text,
       CASE WHEN json_type(r.fields_json,'$.amountText')='text' THEN r.fields_json ->> '$.amountText' END AS amount_text
FROM observed_record r JOIN source_snapshot s ON s.id=r.snapshot_id
WHERE s.platform='shein' AND s.module_code='SH02' AND s.page_key IN ('发货订单','发货订单（已送货）')
  AND s.purpose='reporting' AND s.status IN ('complete','partial')
  AND json_type(r.fields_json,'$.orderId')='text' AND trim(r.fields_json ->> '$.orderId')<>''
  AND json_type(r.fields_json,'$.platformSku')='text' AND trim(r.fields_json ->> '$.platformSku')<>'';

INSERT INTO shein_shipping_order_lines SELECT * FROM v_shein_shipping_rows;
CREATE TRIGGER shein_write_shipping_order_line AFTER INSERT ON observed_record
WHEN NEW.record_type='SH02'
BEGIN
  INSERT INTO shein_shipping_order_lines
    SELECT * FROM v_shein_shipping_rows
    WHERE snapshot_id=NEW.snapshot_id AND row_key=NEW.row_key;
END;

CREATE TABLE shein_return_orders (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL, return_order_no TEXT NOT NULL,
  plan_no TEXT, status TEXT, return_type TEXT, reason TEXT, skc_count INTEGER NOT NULL CHECK(skc_count>=0),
  expected_quantity INTEGER NOT NULL CHECK(expected_quantity>=0),
  executed_quantity INTEGER NOT NULL CHECK(executed_quantity>=0),
  estimated_amount_text TEXT, warehouse TEXT, method TEXT, created_at TEXT, updated_at TEXT,
  picked_up_at TEXT, signed_at TEXT, box_count INTEGER NOT NULL CHECK(box_count>=0),
  goods_entry INTEGER NOT NULL CHECK(goods_entry IN (0,1)),
  package_entry TEXT NOT NULL CHECK(package_entry IN ('available','no-entry','no-box')),
  PRIMARY KEY(snapshot_id,row_key), UNIQUE(snapshot_id,return_order_no),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES observed_record
) STRICT;

-- 核验状态以单据和明细类型区分。实际观测时间可以早于归档结束时间。
CREATE TABLE shein_return_details (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL, return_order_no TEXT NOT NULL,
  detail_kind TEXT NOT NULL CHECK(detail_kind IN ('goods','packages')),
  status TEXT NOT NULL CHECK(status IN ('complete','quantity-mismatch','unverified','no-box','no-entry')),
  observed_at TEXT NOT NULL, quantity INTEGER CHECK(quantity>=0), reason TEXT,
  PRIMARY KEY(snapshot_id,row_key), UNIQUE(snapshot_id,return_order_no,detail_kind),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES observed_record
) STRICT;

CREATE TABLE shein_return_detail_lines (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL, line_no INTEGER NOT NULL CHECK(line_no>0),
  skc TEXT, sku TEXT NOT NULL, seller_sku TEXT, variant TEXT,
  quantity INTEGER NOT NULL CHECK(quantity>=0), expected_quantity INTEGER CHECK(expected_quantity>=0),
  seller_order_no TEXT, delivery_no TEXT, unit_price_raw TEXT, currency TEXT, box_no TEXT, waybill TEXT,
  PRIMARY KEY(snapshot_id,row_key,line_no),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES shein_return_details
) STRICT;

CREATE INDEX shein_return_order_history ON shein_return_orders(return_order_no,snapshot_id);
CREATE INDEX shein_return_details_history ON shein_return_details(return_order_no,detail_kind,observed_at);
