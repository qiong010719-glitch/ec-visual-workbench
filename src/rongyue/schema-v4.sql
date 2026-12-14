-- 按来源快照保留复议主单和明细。页签、店铺、筛选及时间由来源快照提供。
CREATE TABLE shein_exception_cases (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  case_kind TEXT NOT NULL CHECK(case_kind IN ('receipt','return')),
  case_key TEXT NOT NULL CHECK(length(trim(case_key)) > 0),
  order_no TEXT, delivery_no TEXT, return_order_no TEXT, skc TEXT, completed_at TEXT,
  PRIMARY KEY(snapshot_id,row_key),
  UNIQUE(snapshot_id,case_key),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES observed_record(snapshot_id,row_key)
) STRICT;

CREATE TABLE shein_exception_lines (
  snapshot_id INTEGER NOT NULL, row_key TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK(line_no > 0),
  sku TEXT, seller_sku TEXT, skc TEXT, attributes TEXT,
  review_target TEXT, related_document TEXT, supplemental_return_no TEXT, compensation_no TEXT,
  delivered_quantity INTEGER, accepted_quantity INTEGER, planned_return_quantity INTEGER,
  difference_quantity INTEGER, appeal_quantity INTEGER, review_quantity INTEGER, lost_quantity INTEGER,
  accepted_liability_quantity INTEGER, supplemental_return_quantity INTEGER, compensation_quantity INTEGER,
  PRIMARY KEY(snapshot_id,row_key,line_no),
  FOREIGN KEY(snapshot_id,row_key) REFERENCES shein_exception_cases(snapshot_id,row_key)
) STRICT;

-- 用同一白名单处理迁移前已有记录及后续入库记录。
CREATE VIEW v_shein_exception_source AS
SELECT r.snapshot_id,r.row_key,r.fields_json
FROM observed_record r JOIN source_snapshot s ON s.id=r.snapshot_id
WHERE r.record_type='shein_exception' AND s.platform='shein' AND s.module_code='SH02'
  AND s.purpose='reporting' AND s.status IN ('complete','partial')
  AND ((s.page_key='订单复议' AND r.fields_json ->> '$.caseKind'='receipt')
       OR (s.page_key='退货复议' AND r.fields_json ->> '$.caseKind'='return'))
  AND json_type(r.fields_json,'$.caseKey')='text' AND trim(r.fields_json ->> '$.caseKey')<>''
  AND json_type(r.fields_json,'$.lines')='array';

CREATE VIEW v_shein_exception_case_rows AS
SELECT snapshot_id,row_key,fields_json ->> '$.caseKind' AS case_kind,fields_json ->> '$.caseKey' AS case_key,
       CASE WHEN json_type(fields_json,'$.orderNo')='text' THEN fields_json ->> '$.orderNo' END AS order_no,
       CASE WHEN json_type(fields_json,'$.deliveryNo')='text' THEN fields_json ->> '$.deliveryNo' END AS delivery_no,
       CASE WHEN json_type(fields_json,'$.returnOrderNo')='text' THEN fields_json ->> '$.returnOrderNo' END AS return_order_no,
       CASE WHEN json_type(fields_json,'$.skc')='text' THEN fields_json ->> '$.skc' END AS skc,
       CASE WHEN json_type(fields_json,'$.completedAt')='text' THEN fields_json ->> '$.completedAt' END AS completed_at
FROM v_shein_exception_source;

CREATE VIEW v_shein_exception_line_rows AS
WITH detail AS (
  SELECT s.snapshot_id,s.row_key,CAST(detail.key AS INTEGER)+1 AS line_no,
         CASE WHEN detail.type='object' THEN detail.value ELSE '{}' END AS fields_json
  FROM v_shein_exception_source s JOIN json_each(s.fields_json,'$.lines') detail
  WHERE detail.type='object'
)
SELECT snapshot_id,row_key,line_no,
       CASE WHEN json_type(fields_json,'$.sku')='text' THEN fields_json ->> '$.sku' END AS sku,
       CASE WHEN json_type(fields_json,'$.sellerSku')='text' THEN fields_json ->> '$.sellerSku' END AS seller_sku,
       CASE WHEN json_type(fields_json,'$.skc')='text' THEN fields_json ->> '$.skc' END AS skc,
       CASE WHEN json_type(fields_json,'$.attributes')='text' THEN fields_json ->> '$.attributes' END AS attributes,
       CASE WHEN json_type(fields_json,'$.reviewTarget')='text' THEN fields_json ->> '$.reviewTarget' END AS review_target,
       CASE WHEN json_type(fields_json,'$.relatedDocument')='text' THEN fields_json ->> '$.relatedDocument' END AS related_document,
       CASE WHEN json_type(fields_json,'$.supplementalReturnNo')='text' THEN fields_json ->> '$.supplementalReturnNo' END AS supplemental_return_no,
       CASE WHEN json_type(fields_json,'$.compensationNo')='text' THEN fields_json ->> '$.compensationNo' END AS compensation_no,
       CASE WHEN json_type(fields_json,'$.deliveredQuantity')='integer'
             AND (fields_json ->> '$.deliveredQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.deliveredQuantity' END AS delivered_quantity,
       CASE WHEN json_type(fields_json,'$.acceptedQuantity')='integer'
             AND (fields_json ->> '$.acceptedQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.acceptedQuantity' END AS accepted_quantity,
       CASE WHEN json_type(fields_json,'$.plannedReturnQuantity')='integer'
             AND (fields_json ->> '$.plannedReturnQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.plannedReturnQuantity' END AS planned_return_quantity,
       CASE WHEN json_type(fields_json,'$.differenceQuantity')='integer'
             AND (fields_json ->> '$.differenceQuantity') BETWEEN -9007199254740991 AND 9007199254740991
            THEN fields_json ->> '$.differenceQuantity' END AS difference_quantity,
       CASE WHEN json_type(fields_json,'$.appealQuantity')='integer'
             AND (fields_json ->> '$.appealQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.appealQuantity' END AS appeal_quantity,
       CASE WHEN json_type(fields_json,'$.reviewQuantity')='integer'
             AND (fields_json ->> '$.reviewQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.reviewQuantity' END AS review_quantity,
       CASE WHEN json_type(fields_json,'$.lostQuantity')='integer'
             AND (fields_json ->> '$.lostQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.lostQuantity' END AS lost_quantity,
       CASE WHEN json_type(fields_json,'$.acceptedLiabilityQuantity')='integer'
             AND (fields_json ->> '$.acceptedLiabilityQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.acceptedLiabilityQuantity' END AS accepted_liability_quantity,
       CASE WHEN json_type(fields_json,'$.supplementalReturnQuantity')='integer'
             AND (fields_json ->> '$.supplementalReturnQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.supplementalReturnQuantity' END AS supplemental_return_quantity,
       CASE WHEN json_type(fields_json,'$.compensationQuantity')='integer'
             AND (fields_json ->> '$.compensationQuantity') BETWEEN 0 AND 9007199254740991
            THEN fields_json ->> '$.compensationQuantity' END AS compensation_quantity
FROM detail;

INSERT INTO shein_exception_cases SELECT * FROM v_shein_exception_case_rows;
INSERT INTO shein_exception_lines SELECT * FROM v_shein_exception_line_rows;

CREATE TRIGGER shein_write_exception AFTER INSERT ON observed_record
WHEN NEW.record_type='shein_exception'
BEGIN
  INSERT INTO shein_exception_cases
    SELECT * FROM v_shein_exception_case_rows
    WHERE snapshot_id=NEW.snapshot_id AND row_key=NEW.row_key;
  INSERT INTO shein_exception_lines
    SELECT * FROM v_shein_exception_line_rows
    WHERE snapshot_id=NEW.snapshot_id AND row_key=NEW.row_key;
END;

PRAGMA user_version = 4;
