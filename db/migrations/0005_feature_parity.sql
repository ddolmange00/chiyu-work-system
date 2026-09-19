ALTER TABLE news_item
  ADD COLUMN IF NOT EXISTS collected_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS source_query text;

CREATE UNIQUE INDEX IF NOT EXISTS news_item_source_url_uidx
  ON news_item(source_url) WHERE source_url IS NOT NULL;

CREATE TABLE IF NOT EXISTS news_collection_run (
  run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  status text NOT NULL CHECK (status IN ('completed','partial','failed')),
  watch_count int NOT NULL DEFAULT 0 CHECK (watch_count >= 0),
  fetched_count int NOT NULL DEFAULT 0 CHECK (fetched_count >= 0),
  inserted_count int NOT NULL DEFAULT 0 CHECK (inserted_count >= 0),
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  requested_by uuid NOT NULL REFERENCES actor,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_record (
  payment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  case_id uuid NOT NULL REFERENCES case_record,
  kind text NOT NULL CHECK (kind IN ('invoice','receipt','refund')),
  amount int NOT NULL CHECK (amount > 0),
  due_on date,
  paid_on date,
  status text NOT NULL CHECK (status IN ('scheduled','due','paid','overdue','refunded')),
  method text,
  memo text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_record_office_dates_idx
  ON payment_record(office_id,paid_on,due_on);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['news_collection_run','payment_record'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_office', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (office_id=current_setting(''app.office_id'')::uuid) WITH CHECK (office_id=current_setting(''app.office_id'')::uuid)', t || '_office', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON news_collection_run, payment_record TO chiyu_app;
GRANT UPDATE(last_checked_at) ON marketing_news_watch TO chiyu_app;
GRANT INSERT, SELECT ON news_item TO chiyu_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO chiyu_app;
