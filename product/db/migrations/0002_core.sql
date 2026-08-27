CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS office (
  office_id uuid PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS actor (
  actor_id uuid PRIMARY KEY,
  office_id uuid NOT NULL REFERENCES office,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','staff','reviewer')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS device (
  device_id uuid PRIMARY KEY,
  office_id uuid NOT NULL REFERENCES office,
  actor_id uuid REFERENCES actor,
  name text NOT NULL,
  token_hash text UNIQUE NOT NULL,
  pairing_code_hash text,
  pairing_expires_at timestamptz,
  status text NOT NULL CHECK (status IN ('pending','active','revoked')),
  network_zone text NOT NULL DEFAULT 'unknown' CHECK (network_zone IN ('office','vpn','external','unknown')),
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inquiry (
  inquiry_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  display_name_enc jsonb NOT NULL,
  display_alias text NOT NULL,
  phone_enc jsonb NOT NULL,
  phone_last4 char(4) NOT NULL,
  phone_bidx text NOT NULL,
  source text NOT NULL,
  occupation_hint text,
  disease_hint text,
  consultation_note_enc jsonb,
  status text NOT NULL CHECK (status IN ('new','scheduled','consulted','engagement_review','converted','not_engaged','closed')),
  next_contact_at timestamptz,
  assigned_actor_id uuid REFERENCES actor,
  converted_customer_id uuid,
  converted_case_id uuid,
  converted_at timestamptz,
  created_by uuid NOT NULL REFERENCES actor,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (office_id, phone_bidx, created_at)
);

CREATE TABLE IF NOT EXISTS customer (
  customer_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  legal_name_enc jsonb NOT NULL,
  display_alias text NOT NULL,
  phone_enc jsonb NOT NULL,
  phone_last4 char(4) NOT NULL,
  phone_bidx text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (office_id, phone_bidx)
);

CREATE TABLE IF NOT EXISTS case_record (
  case_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  customer_id uuid NOT NULL REFERENCES customer,
  title text NOT NULL,
  disease_id text NOT NULL,
  stage text NOT NULL DEFAULT '초기 검토',
  assigned_actor_id uuid NOT NULL REFERENCES actor,
  next_action text,
  due_at timestamptz,
  facts jsonb NOT NULL DEFAULT '{}',
  conditions jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

ALTER TABLE inquiry DROP CONSTRAINT IF EXISTS inquiry_converted_customer_fk;
ALTER TABLE inquiry ADD CONSTRAINT inquiry_converted_customer_fk FOREIGN KEY (converted_customer_id) REFERENCES customer;
ALTER TABLE inquiry DROP CONSTRAINT IF EXISTS inquiry_converted_case_fk;
ALTER TABLE inquiry ADD CONSTRAINT inquiry_converted_case_fk FOREIGN KEY (converted_case_id) REFERENCES case_record;

CREATE TABLE IF NOT EXISTS case_event (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  case_id uuid NOT NULL REFERENCES case_record,
  kind text NOT NULL,
  payload_enc jsonb NOT NULL,
  actor_id uuid NOT NULL REFERENCES actor,
  device_id uuid NOT NULL REFERENCES device,
  idempotency_key text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  prev_hash text,
  self_hash text NOT NULL,
  UNIQUE (actor_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS idempotency_record (
  actor_id uuid NOT NULL REFERENCES actor,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS archive_item (
  archive_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid REFERENCES office,
  source_layer text NOT NULL CHECK (source_layer IN ('public','office')),
  source_type text NOT NULL,
  source_id text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  disease_id text,
  body_part text,
  outcome text,
  reason_codes text[] NOT NULL DEFAULT '{}',
  reviewed boolean NOT NULL DEFAULT false,
  sensitivity_tier text NOT NULL DEFAULT 'C',
  source_url text,
  search_document tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, title || ' ' || summary)) STORED,
  UNIQUE (source_layer, source_id)
);
CREATE INDEX IF NOT EXISTS archive_search_idx ON archive_item USING gin(search_document);
CREATE INDEX IF NOT EXISTS archive_filter_idx ON archive_item(source_layer,disease_id,body_part,outcome);

CREATE TABLE IF NOT EXISTS marketing_keyword (
  keyword_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  keyword text NOT NULL,
  group_name text NOT NULL,
  impressions int NOT NULL DEFAULT 0,
  clicks int NOT NULL DEFAULT 0,
  cost int NOT NULL DEFAULT 0,
  inquiries int NOT NULL DEFAULT 0,
  engagements int NOT NULL DEFAULT 0,
  status text NOT NULL,
  UNIQUE (office_id, keyword)
);

CREATE TABLE IF NOT EXISTS news_item (
  news_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  keywords text[] NOT NULL DEFAULT '{}',
  published_at timestamptz NOT NULL,
  source_url text,
  content_idea boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS form_schema (
  office_id uuid NOT NULL REFERENCES office,
  schema_id text NOT NULL,
  version int NOT NULL,
  title text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','published','retired')),
  definition jsonb NOT NULL,
  content_hash text NOT NULL,
  created_by uuid NOT NULL REFERENCES actor,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (office_id,schema_id,version)
);

CREATE TABLE IF NOT EXISTS audit_log (
  audit_id bigserial PRIMARY KEY,
  office_id uuid NOT NULL REFERENCES office,
  actor_id uuid,
  device_id uuid,
  action text NOT NULL,
  object_type text NOT NULL,
  object_id text,
  reason text,
  request_id text,
  at timestamptz NOT NULL DEFAULT now(),
  prev_hash text,
  self_hash text NOT NULL
);

CREATE OR REPLACE FUNCTION reject_append_only_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'append-only table cannot be changed'; END $$;

DROP TRIGGER IF EXISTS case_event_append_only ON case_event;
CREATE TRIGGER case_event_append_only BEFORE UPDATE OR DELETE ON case_event FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
DROP TRIGGER IF EXISTS audit_log_append_only ON audit_log;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();

CREATE OR REPLACE FUNCTION reject_published_form_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' THEN RAISE EXCEPTION 'published form version is immutable'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS form_immutable ON form_schema;
CREATE TRIGGER form_immutable BEFORE UPDATE OR DELETE ON form_schema FOR EACH ROW EXECUTE FUNCTION reject_published_form_mutation();
