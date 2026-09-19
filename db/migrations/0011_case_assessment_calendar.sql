CREATE TABLE IF NOT EXISTS case_outcome_assessment (
  assessment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  case_id uuid NOT NULL REFERENCES case_record,
  actor_id uuid NOT NULL REFERENCES actor,
  device_id uuid NOT NULL REFERENCES device,
  model_version text NOT NULL,
  target_stage text NOT NULL,
  input_hash text NOT NULL,
  estimate smallint NOT NULL CHECK (estimate BETWEEN 0 AND 100),
  lower_bound smallint NOT NULL CHECK (lower_bound BETWEEN 0 AND 100),
  upper_bound smallint NOT NULL CHECK (upper_bound BETWEEN 0 AND 100),
  observed_rate smallint NOT NULL CHECK (observed_rate BETWEEN 0 AND 100),
  sample_size int NOT NULL CHECK (sample_size >= 0),
  evidence_coverage smallint NOT NULL CHECK (evidence_coverage BETWEEN 0 AND 100),
  assessment jsonb NOT NULL,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','reviewed','superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (office_id,case_id,input_hash,model_version)
);

CREATE INDEX IF NOT EXISTS case_outcome_assessment_case_idx
  ON case_outcome_assessment(case_id,created_at DESC);

CREATE TABLE IF NOT EXISTS calendar_event (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES office,
  case_id uuid REFERENCES case_record,
  title_enc jsonb NOT NULL,
  memo_enc jsonb,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  all_day boolean NOT NULL DEFAULT false,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','high','critical')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  created_by uuid NOT NULL REFERENCES actor,
  device_id uuid NOT NULL REFERENCES device,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);

CREATE INDEX IF NOT EXISTS calendar_event_office_time_idx
  ON calendar_event(office_id,starts_at) WHERE status='active';

ALTER TABLE case_outcome_assessment ENABLE ROW LEVEL SECURITY;
ALTER TABLE case_outcome_assessment FORCE ROW LEVEL SECURITY;
ALTER TABLE calendar_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_event FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS case_outcome_assessment_access ON case_outcome_assessment;
CREATE POLICY case_outcome_assessment_access ON case_outcome_assessment USING (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR EXISTS (
    SELECT 1 FROM case_record c WHERE c.case_id=case_outcome_assessment.case_id
      AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
  ))
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND
  actor_id=current_setting('app.actor_id')::uuid AND
  device_id=current_setting('app.device_id')::uuid
);

DROP POLICY IF EXISTS calendar_event_select ON calendar_event;
CREATE POLICY calendar_event_select ON calendar_event FOR SELECT USING (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR created_by=current_setting('app.actor_id')::uuid OR EXISTS (
    SELECT 1 FROM case_record c WHERE c.case_id=calendar_event.case_id
      AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
  ))
);

DROP POLICY IF EXISTS calendar_event_insert ON calendar_event;
CREATE POLICY calendar_event_insert ON calendar_event FOR INSERT WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND
  created_by=current_setting('app.actor_id')::uuid AND
  device_id=current_setting('app.device_id')::uuid
);

DROP POLICY IF EXISTS calendar_event_update ON calendar_event;
CREATE POLICY calendar_event_update ON calendar_event FOR UPDATE USING (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR created_by=current_setting('app.actor_id')::uuid)
) WITH CHECK (
  office_id=current_setting('app.office_id')::uuid AND
  (current_setting('app.role')='owner' OR created_by=current_setting('app.actor_id')::uuid)
);

GRANT SELECT,INSERT ON case_outcome_assessment TO chiyu_app;
GRANT SELECT,INSERT,UPDATE(status,cancelled_at,updated_at) ON calendar_event TO chiyu_app;

DROP TRIGGER IF EXISTS case_outcome_assessment_append_only ON case_outcome_assessment;
CREATE TRIGGER case_outcome_assessment_append_only BEFORE UPDATE OR DELETE ON case_outcome_assessment
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();

