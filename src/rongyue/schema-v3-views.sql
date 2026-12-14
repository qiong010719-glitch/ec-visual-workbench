-- 统一商品查询只对齐标识、名称、层级及来源。查询方按站点、筛选和快照状态选择范围。
CREATE VIEW v_product_catalog AS
WITH products AS (
  SELECT * FROM v_shein_product_source
  UNION ALL SELECT * FROM v_temu_product_source
  UNION ALL SELECT * FROM v_shopee_product_source
  UNION ALL SELECT * FROM v_tiktok_product_source
)
SELECT s.platform,s.store_id,s.site_id,s.scope_key,s.page_key,s.observed_at,s.status,
       p.snapshot_id,p.row_key,p.product_id,p.product_name,p.product_level
FROM products p JOIN source_snapshot s ON s.id=p.snapshot_id;

CREATE VIEW v_shein_return_orders_latest AS
WITH ranked AS (
  SELECT s.store_id,s.observed_at,s.status AS snapshot_status,r.*,
         row_number() OVER (
           PARTITION BY s.store_id,r.return_order_no ORDER BY s.observed_at DESC,s.id DESC
         ) AS rank
  FROM shein_return_orders r JOIN source_snapshot s ON s.id=r.snapshot_id
  WHERE s.platform='shein' AND s.status IN ('complete','partial')
)
SELECT store_id,observed_at,snapshot_status,snapshot_id,row_key,return_order_no,plan_no,status,
       return_type,reason,skc_count,expected_quantity,executed_quantity,estimated_amount_text,
       warehouse,method,created_at,updated_at,picked_up_at,signed_at,box_count,goods_entry,package_entry
FROM ranked WHERE rank=1;

CREATE VIEW v_shein_return_details_latest AS
WITH ranked AS (
  SELECT d.snapshot_id,d.row_key,s.store_id,d.return_order_no,d.detail_kind,d.status,
         d.observed_at,d.quantity,d.reason,
         row_number() OVER (
           PARTITION BY s.store_id,d.return_order_no,d.detail_kind
           ORDER BY d.observed_at DESC,s.id DESC
         ) AS recency
  FROM shein_return_details d JOIN source_snapshot s ON s.id=d.snapshot_id
  WHERE s.platform='shein'
)
SELECT snapshot_id,row_key,store_id,return_order_no,detail_kind,status,observed_at,quantity,reason
FROM ranked WHERE recency=1;

PRAGMA user_version = 3;
