ALTER TABLE collection_run ADD COLUMN summary_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(summary_json));
CREATE INDEX collection_runs_by_store ON collection_run(store_id, planned_hour DESC, id DESC);
PRAGMA user_version = 2;
