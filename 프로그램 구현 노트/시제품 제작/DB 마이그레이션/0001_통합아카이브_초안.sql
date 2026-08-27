BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE form_status AS ENUM ('draft', 'published', 'retired');
CREATE TYPE import_status AS ENUM ('uploaded', 'parsed', 'reviewing', 'committed', 'failed', 'reverted');
CREATE TYPE import_row_status AS ENUM ('invalid', 'ambiguous', 'no_match', 'ready', 'committed', 'reverted');
CREATE TYPE sensitivity_tier AS ENUM ('A', 'B1', 'B2', 'C');
CREATE TYPE review_status AS ENUM ('draft', 'validated', 'reviewed', 'rejected', 'revoked');
CREATE TYPE network_zone AS ENUM ('office', 'vpn', 'external', 'unknown');

CREATE TABLE office (
  office_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_account (
  user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid REFERENCES office(office_id),
  auth_subject text NOT NULL UNIQUE,
  display_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('invited', 'active', 'suspended', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

CREATE TABLE role_assignment (
  assignment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office(office_id),
  user_id uuid NOT NULL REFERENCES user_account(user_id),
  role_code text NOT NULL CHECK (role_code IN ('office_owner', 'office_admin', 'staff', 'reviewer', 'auditor')),
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz,
  granted_by uuid REFERENCES user_account(user_id),
  UNIQUE (office_id, user_id, role_code, valid_from)
);

CREATE TABLE device (
  device_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office(office_id),
  user_id uuid REFERENCES user_account(user_id),
  label text NOT NULL,
  public_key text NOT NULL,
  certificate_fingerprint text,
  app_version text,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'revoked')),
  approved_at timestamptz,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  UNIQUE (office_id, public_key)
);

CREATE TABLE user_session (
  session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office(office_id),
  user_id uuid NOT NULL REFERENCES user_account(user_id),
  device_id uuid NOT NULL REFERENCES device(device_id),
  token_digest bytea NOT NULL UNIQUE,
  issued_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason text
);

CREATE TABLE login_event (
  login_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid REFERENCES office(office_id),
  user_id uuid REFERENCES user_account(user_id),
  device_id uuid REFERENCES device(device_id),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  succeeded boolean NOT NULL,
  ip_ciphertext bytea,
  ip_prefix_hash bytea,
  network_zone network_zone NOT NULL DEFAULT 'unknown',
  coarse_region text,
  user_agent_summary text,
  failure_code text
);

CREATE TABLE schema_registry (
  office_id uuid NOT NULL REFERENCES office(office_id),
  schema_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  kind text NOT NULL,
  title text NOT NULL,
  status form_status NOT NULL DEFAULT 'draft',
  definition jsonb NOT NULL,
  definition_sha256 bytea NOT NULL,
  created_by uuid NOT NULL REFERENCES user_account(user_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_by uuid REFERENCES user_account(user_id),
  published_at timestamptz,
  retired_at timestamptz,
  PRIMARY KEY (office_id, schema_id, version),
  CHECK ((status = 'published') = (published_at IS NOT NULL))
);

CREATE TABLE form_submission (
  submission_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office(office_id),
  schema_id text NOT NULL,
  schema_version integer NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  payload jsonb NOT NULL,
  sensitivity sensitivity_tier NOT NULL,
  review_status review_status NOT NULL DEFAULT 'draft',
  content_sha256 bytea NOT NULL,
  submitted_by uuid NOT NULL REFERENCES user_account(user_id),
  device_id uuid NOT NULL REFERENCES device(device_id),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (office_id, schema_id, schema_version)
    REFERENCES schema_registry(office_id, schema_id, version),
  UNIQUE (office_id, entity_type, entity_id, schema_id, schema_version, content_sha256)
);

CREATE TABLE import_batch (
  batch_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office(office_id),
  original_filename text NOT NULL,
  source_sha256 bytea NOT NULL,
  source_size bigint NOT NULL CHECK (source_size >= 0),
  source_format text NOT NULL CHECK (source_format IN ('xlsx', 'csv', 'json', 'ndjson')),
  mapping_profile text NOT NULL,
  parser_version text NOT NULL,
  status import_status NOT NULL DEFAULT 'uploaded',
  total_rows integer NOT NULL DEFAULT 0,
  ready_rows integer NOT NULL DEFAULT 0,
  error_rows integer NOT NULL DEFAULT 0,
  ambiguous_rows integer NOT NULL DEFAULT 0,
  uploaded_by uuid NOT NULL REFERENCES user_account(user_id),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  UNIQUE (office_id, source_sha256)
);

CREATE TABLE import_row (
  row_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office(office_id),
  batch_id uuid NOT NULL REFERENCES import_batch(batch_id),
  sheet_name text,
  row_number integer NOT NULL CHECK (row_number > 0),
  raw_payload jsonb NOT NULL,
  normalized_payload jsonb,
  row_fingerprint bytea NOT NULL,
  status import_row_status NOT NULL,
  validation_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  match_candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
  committed_entity_type text,
  committed_entity_id uuid,
  UNIQUE (batch_id, sheet_name, row_number),
  UNIQUE (office_id, row_fingerprint)
);

CREATE TABLE llm_document (
  document_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid REFERENCES office(office_id),
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version > 0),
  title text NOT NULL,
  summary text NOT NULL,
  facts jsonb NOT NULL,
  reason_codes text[] NOT NULL DEFAULT '{}',
  outcome_code text,
  text_for_search text NOT NULL,
  source_refs jsonb NOT NULL,
  content_sha256 bytea NOT NULL,
  review_status review_status NOT NULL,
  sensitivity sensitivity_tier NOT NULL CHECK (sensitivity = 'C'),
  embedding_model text,
  embedding_version integer,
  reviewed_by uuid NOT NULL REFERENCES user_account(user_id),
  reviewed_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (source_type, source_id, content_sha256)
);

CREATE TABLE operator_action (
  action_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid REFERENCES office(office_id),
  actor_id uuid NOT NULL REFERENCES user_account(user_id),
  action_code text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  reason text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX login_event_office_time_idx ON login_event (office_id, occurred_at DESC);
CREATE INDEX session_office_active_idx ON user_session (office_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX submission_entity_idx ON form_submission (office_id, entity_type, entity_id, submitted_at DESC);
CREATE INDEX import_row_review_idx ON import_row (batch_id, status, row_number);
CREATE INDEX llm_document_search_idx ON llm_document USING gin (to_tsvector('simple', text_for_search));
CREATE INDEX llm_document_codes_idx ON llm_document USING gin (reason_codes);

ALTER TABLE user_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE device ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE form_submission ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_row ENABLE ROW LEVEL SECURITY;
ALTER TABLE llm_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE operator_action ENABLE ROW LEVEL SECURITY;

ALTER TABLE user_account FORCE ROW LEVEL SECURITY;
ALTER TABLE role_assignment FORCE ROW LEVEL SECURITY;
ALTER TABLE device FORCE ROW LEVEL SECURITY;
ALTER TABLE user_session FORCE ROW LEVEL SECURITY;
ALTER TABLE login_event FORCE ROW LEVEL SECURITY;
ALTER TABLE schema_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE form_submission FORCE ROW LEVEL SECURITY;
ALTER TABLE import_batch FORCE ROW LEVEL SECURITY;
ALTER TABLE import_row FORCE ROW LEVEL SECURITY;
ALTER TABLE llm_document FORCE ROW LEVEL SECURITY;
ALTER TABLE operator_action FORCE ROW LEVEL SECURITY;

COMMIT;

-- 후속 마이그레이션에서 런타임 역할을 만든 뒤 office_id 정책과 capability 정책을 추가한다.
-- 이 초안은 정책 없는 FORCE RLS 상태이므로 테이블 소유자가 아닌 런타임 역할에는 default deny다.
