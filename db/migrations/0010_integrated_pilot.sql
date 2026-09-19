CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE archive_item
  ADD COLUMN IF NOT EXISTS case_no text,
  ADD COLUMN IF NOT EXISTS decided_on date,
  ADD COLUMN IF NOT EXISTS court text,
  ADD COLUMN IF NOT EXISTS benefit_type text,
  ADD COLUMN IF NOT EXISTS license text,
  ADD COLUMN IF NOT EXISTS collected_at timestamptz,
  ADD COLUMN IF NOT EXISTS content_hash text,
  ADD COLUMN IF NOT EXISTS source_payload jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS archive_title_trgm_idx ON archive_item USING gin(title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS archive_summary_trgm_idx ON archive_item USING gin(summary gin_trgm_ops);
CREATE INDEX IF NOT EXISTS archive_source_type_idx ON archive_item(source_type);

CREATE TABLE IF NOT EXISTS case_form_submission (
  submission_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  case_id uuid NOT NULL REFERENCES case_record,
  schema_id text NOT NULL,
  schema_version int NOT NULL,
  payload_enc jsonb NOT NULL,
  content_hash text NOT NULL,
  status text NOT NULL DEFAULT 'saved' CHECK (status IN ('saved','superseded','voided')),
  created_by uuid NOT NULL REFERENCES actor,
  device_id uuid NOT NULL REFERENCES device,
  created_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key text NOT NULL,
  UNIQUE (created_by,idempotency_key),
  FOREIGN KEY (office_id,schema_id,schema_version) REFERENCES form_schema(office_id,schema_id,version)
);

CREATE INDEX IF NOT EXISTS case_form_submission_case_idx
  ON case_form_submission(case_id,schema_id,created_at DESC);

CREATE TABLE IF NOT EXISTS sealed_vault_record (
  vault_record_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  subject_type text NOT NULL CHECK (subject_type IN ('customer','case','import_row')),
  subject_id uuid NOT NULL,
  schema_id text NOT NULL,
  schema_version int NOT NULL DEFAULT 1,
  envelope jsonb NOT NULL,
  content_hash text NOT NULL,
  key_id text NOT NULL,
  created_by uuid NOT NULL REFERENCES actor,
  device_id uuid NOT NULL REFERENCES device,
  created_at timestamptz NOT NULL DEFAULT now(),
  supersedes_id uuid REFERENCES sealed_vault_record,
  UNIQUE (office_id,subject_type,subject_id,schema_id,content_hash)
);

CREATE INDEX IF NOT EXISTS sealed_vault_subject_idx
  ON sealed_vault_record(office_id,subject_type,subject_id,created_at DESC);

CREATE TABLE IF NOT EXISTS banner_spot (
  spot_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  source_id text NOT NULL,
  name text NOT NULL,
  sido text NOT NULL,
  sigungu text NOT NULL,
  address text,
  latitude double precision NOT NULL CHECK (latitude BETWEEN 32 AND 39.5),
  longitude double precision NOT NULL CHECK (longitude BETWEEN 124 AND 132),
  price_krw int CHECK (price_krw IS NULL OR price_krw >= 0),
  faces int CHECK (faces IS NULL OR faces >= 0),
  usage text,
  institution text,
  telephone text,
  data_as_of date,
  source_url text,
  content_hash text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source,source_id)
);

CREATE INDEX IF NOT EXISTS banner_spot_region_idx ON banner_spot(sido,sigungu);
CREATE INDEX IF NOT EXISTS banner_spot_name_trgm_idx ON banner_spot USING gin(name gin_trgm_ops);

ALTER TABLE marketing_banner
  ADD COLUMN IF NOT EXISTS spot_id uuid REFERENCES banner_spot,
  ADD COLUMN IF NOT EXISTS latitude double precision,
  ADD COLUMN IF NOT EXISTS longitude double precision,
  ADD COLUMN IF NOT EXISTS recommendation_reason text;

ALTER TABLE import_batch
  ADD COLUMN IF NOT EXISTS file_format text,
  ADD COLUMN IF NOT EXISTS mapping_profile text,
  ADD COLUMN IF NOT EXISTS parser_version text,
  ADD COLUMN IF NOT EXISTS sheet_summary jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE import_row
  ADD COLUMN IF NOT EXISTS sheet_name text,
  ADD COLUMN IF NOT EXISTS raw_payload_enc jsonb,
  ADD COLUMN IF NOT EXISTS normalized_payload_enc jsonb,
  ADD COLUMN IF NOT EXISTS row_fingerprint text,
  ADD COLUMN IF NOT EXISTS preview jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_customer_id uuid REFERENCES customer,
  ADD COLUMN IF NOT EXISTS created_case_id uuid REFERENCES case_record;

ALTER TABLE import_row DROP CONSTRAINT IF EXISTS import_row_batch_id_row_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS import_row_batch_sheet_row_uidx ON import_row(batch_id,coalesce(sheet_name,''),row_number);

CREATE INDEX IF NOT EXISTS import_row_batch_state_idx ON import_row(batch_id,state,row_number);

CREATE TABLE IF NOT EXISTS ai_run (
  ai_run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  actor_id uuid NOT NULL REFERENCES actor,
  device_id uuid NOT NULL REFERENCES device,
  purpose text NOT NULL CHECK (purpose IN ('daily_briefing','case_assist','news_ideas','banner_reason')),
  provider text NOT NULL,
  model text NOT NULL,
  prompt_hash text NOT NULL,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  result jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('completed','fallback','failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE case_form_submission ENABLE ROW LEVEL SECURITY;
ALTER TABLE case_form_submission FORCE ROW LEVEL SECURITY;
ALTER TABLE sealed_vault_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE sealed_vault_record FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_run FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS case_form_submission_access ON case_form_submission;
CREATE POLICY case_form_submission_access ON case_form_submission USING (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR EXISTS (
    SELECT 1 FROM case_record c WHERE c.case_id=case_form_submission.case_id
      AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
  ))
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND
  created_by=current_setting('app.actor_id')::uuid AND
  device_id=current_setting('app.device_id')::uuid
);

DROP POLICY IF EXISTS sealed_vault_owner ON sealed_vault_record;
CREATE POLICY sealed_vault_owner ON sealed_vault_record USING (
  office_id=current_setting('app.office_id')::uuid AND current_setting('app.role')='owner'
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND current_setting('app.role')='owner' AND
  created_by=current_setting('app.actor_id')::uuid AND device_id=current_setting('app.device_id')::uuid
);

DROP POLICY IF EXISTS ai_run_office ON ai_run;
CREATE POLICY ai_run_office ON ai_run USING (
  office_id=current_setting('app.office_id')::uuid
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND actor_id=current_setting('app.actor_id')::uuid
  AND device_id=current_setting('app.device_id')::uuid
);

GRANT SELECT,INSERT ON case_form_submission, sealed_vault_record, ai_run TO chiyu_app;
GRANT SELECT ON banner_spot TO chiyu_app;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO chiyu_app;

DROP TRIGGER IF EXISTS case_form_submission_append_only ON case_form_submission;
CREATE TRIGGER case_form_submission_append_only BEFORE UPDATE OR DELETE ON case_form_submission
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
DROP TRIGGER IF EXISTS sealed_vault_record_append_only ON sealed_vault_record;
CREATE TRIGGER sealed_vault_record_append_only BEFORE UPDATE OR DELETE ON sealed_vault_record
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
