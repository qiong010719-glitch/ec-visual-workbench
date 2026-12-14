-- 主单保留平台结算展示，服务项保留各行的数量和金额，均回溯到同一个观察快照。
CREATE TABLE shein_value_added_orders (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  order_no TEXT NOT NULL CHECK(length(trim(order_no)) > 0),
  service_no TEXT, purchase_order_no TEXT, new_purchase_order_no TEXT,
  skc TEXT, seller_style TEXT, service_point TEXT, order_quantity INTEGER,
  estimated_amount_text TEXT, total_actual_amount_text TEXT,
  warehouse_result TEXT, settlement_document_no TEXT,
  PRIMARY KEY(snapshot_id,row_key),
  UNIQUE(snapshot_id,order_no),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES observed_record(snapshot_id,row_key)
) STRICT;

CREATE TABLE shein_value_added_lines (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK(line_no > 0),
  service_name TEXT, unit_price_text TEXT,
  estimated_quantity INTEGER, estimated_amount_text TEXT,
  actual_quantity INTEGER, settlement_quantity INTEGER, actual_amount_text TEXT,
  PRIMARY KEY(snapshot_id,row_key,line_no),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES shein_value_added_orders(snapshot_id,row_key)
) STRICT;

CREATE VIEW v_shein_value_added_source AS
SELECT r.snapshot_id,r.row_key,r.fields_json
FROM observed_record r JOIN source_snapshot s ON s.id=r.snapshot_id
WHERE r.record_type='shein_value_added_service' AND s.platform='shein' AND s.module_code='SH02'
  AND s.purpose='reporting' AND s.status IN ('complete','partial')
  AND s.page_key='增值服务列表'
  AND json_type(r.fields_json,'$.orderNo')='text' AND trim(r.fields_json ->> '$.orderNo')<>''
  AND json_type(r.fields_json,'$.lines')='array';

CREATE VIEW v_shein_value_added_order_rows AS
SELECT snapshot_id,row_key,
       fields_json ->> '$.orderNo' AS order_no,
       CASE WHEN json_type(fields_json,'$.serviceNo')='text' THEN fields_json ->> '$.serviceNo' END AS service_no,
       CASE WHEN json_type(fields_json,'$.purchaseOrderNo')='text' THEN fields_json ->> '$.purchaseOrderNo' END AS purchase_order_no,
       CASE WHEN json_type(fields_json,'$.newPurchaseOrderNo')='text' THEN fields_json ->> '$.newPurchaseOrderNo' END AS new_purchase_order_no,
       CASE WHEN json_type(fields_json,'$.skc')='text' THEN fields_json ->> '$.skc' END AS skc,
       CASE WHEN json_type(fields_json,'$.sellerStyle')='text' THEN fields_json ->> '$.sellerStyle' END AS seller_style,
       CASE WHEN json_type(fields_json,'$.servicePoint')='text' THEN fields_json ->> '$.servicePoint' END AS service_point,
       CASE WHEN json_type(fields_json,'$.orderQuantity')='integer'
             AND (fields_json ->> '$.orderQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.orderQuantity' END AS order_quantity,
       CASE WHEN json_type(fields_json,'$.estimatedAmountText')='text' THEN fields_json ->> '$.estimatedAmountText' END AS estimated_amount_text,
       CASE WHEN json_type(fields_json,'$.totalActualAmountText')='text' THEN fields_json ->> '$.totalActualAmountText' END AS total_actual_amount_text,
       CASE WHEN json_type(fields_json,'$.warehouseResult')='text' THEN fields_json ->> '$.warehouseResult' END AS warehouse_result,
       CASE WHEN json_type(fields_json,'$.settlementDocumentNo')='text' THEN fields_json ->> '$.settlementDocumentNo' END AS settlement_document_no
FROM v_shein_value_added_source;

CREATE VIEW v_shein_value_added_line_rows AS
WITH service_lines AS (
  SELECT s.snapshot_id,s.row_key,CAST(line.key AS INTEGER)+1 AS line_no,
         CASE WHEN line.type='object' THEN line.value ELSE '{}' END AS fields_json
  FROM v_shein_value_added_source s JOIN json_each(s.fields_json,'$.lines') line
  WHERE line.type='object'
)
SELECT snapshot_id,row_key,line_no,
       CASE WHEN json_type(fields_json,'$.serviceName')='text' THEN fields_json ->> '$.serviceName' END AS service_name,
       CASE WHEN json_type(fields_json,'$.unitPriceText')='text' THEN fields_json ->> '$.unitPriceText' END AS unit_price_text,
       CASE WHEN json_type(fields_json,'$.estimatedQuantity')='integer'
             AND (fields_json ->> '$.estimatedQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.estimatedQuantity' END AS estimated_quantity,
       CASE WHEN json_type(fields_json,'$.estimatedAmountText')='text' THEN fields_json ->> '$.estimatedAmountText' END AS estimated_amount_text,
       CASE WHEN json_type(fields_json,'$.actualQuantity')='integer'
             AND (fields_json ->> '$.actualQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.actualQuantity' END AS actual_quantity,
       CASE WHEN json_type(fields_json,'$.settlementQuantity')='integer'
             AND (fields_json ->> '$.settlementQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.settlementQuantity' END AS settlement_quantity,
       CASE WHEN json_type(fields_json,'$.actualAmountText')='text' THEN fields_json ->> '$.actualAmountText' END AS actual_amount_text
FROM service_lines;

INSERT INTO shein_value_added_orders SELECT * FROM v_shein_value_added_order_rows;
INSERT INTO shein_value_added_lines SELECT * FROM v_shein_value_added_line_rows;

CREATE TRIGGER shein_write_value_added_service AFTER INSERT ON observed_record
WHEN NEW.record_type='shein_value_added_service'
BEGIN
  INSERT INTO shein_value_added_orders
    SELECT * FROM v_shein_value_added_order_rows
    WHERE snapshot_id=NEW.snapshot_id AND row_key=NEW.row_key;
  INSERT INTO shein_value_added_lines
    SELECT * FROM v_shein_value_added_line_rows
    WHERE snapshot_id=NEW.snapshot_id AND row_key=NEW.row_key;
END;

PRAGMA user_version = 5;
