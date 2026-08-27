CREATE UNIQUE INDEX IF NOT EXISTS news_item_source_title_time_uidx
  ON news_item(source,title,published_at);

CREATE TABLE IF NOT EXISTS marketing_banner (
  banner_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  district text NOT NULL,
  location_name text NOT NULL,
  priority smallint NOT NULL CHECK (priority BETWEEN 1 AND 2),
  status text NOT NULL CHECK (status IN ('available','reserved','posted','expired')),
  starts_on date,
  ends_on date,
  monthly_cost int NOT NULL DEFAULT 0 CHECK (monthly_cost >= 0),
  creative_version text,
  inquiries int NOT NULL DEFAULT 0 CHECK (inquiries >= 0),
  map_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (office_id,district,location_name)
);

CREATE TABLE IF NOT EXISTS marketing_news_watch (
  watch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  source text NOT NULL,
  keyword text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  last_checked_at timestamptz,
  created_by uuid NOT NULL REFERENCES actor,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (office_id,source,keyword)
);

CREATE TABLE IF NOT EXISTS marketing_candidate (
  candidate_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  kind text NOT NULL CHECK (kind IN ('content_idea','keyword')),
  news_id uuid NOT NULL REFERENCES news_item,
  label text NOT NULL,
  status text NOT NULL DEFAULT 'review' CHECK (status IN ('review','accepted','rejected')),
  created_by uuid NOT NULL REFERENCES actor,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (office_id,kind,news_id,label)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['marketing_banner','marketing_news_watch','marketing_candidate'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_office', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (office_id=current_setting(''app.office_id'')::uuid) WITH CHECK (office_id=current_setting(''app.office_id'')::uuid)', t || '_office', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON marketing_banner, marketing_news_watch TO chiyu_app;
GRANT SELECT, INSERT ON marketing_candidate TO chiyu_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO chiyu_app;
