ALTER TABLE case_record
  ADD COLUMN IF NOT EXISTS agreement_at timestamptz,
  ADD COLUMN IF NOT EXISTS intake_at timestamptz;

UPDATE case_record AS c
SET agreement_at = i.created_at,
    intake_at = COALESCE(i.converted_at, c.created_at)
FROM inquiry AS i
WHERE i.converted_case_id = c.case_id
  AND (c.agreement_at IS NULL OR c.intake_at IS NULL);

UPDATE case_record
SET agreement_at = COALESCE(
      agreement_at,
      contract_date::timestamp AT TIME ZONE 'Asia/Seoul',
      created_at
    ),
    intake_at = COALESCE(intake_at, created_at)
WHERE agreement_at IS NULL OR intake_at IS NULL;

ALTER TABLE case_record
  ALTER COLUMN agreement_at SET NOT NULL,
  ALTER COLUMN intake_at SET NOT NULL,
  ALTER COLUMN agreement_at SET DEFAULT now(),
  ALTER COLUMN intake_at SET DEFAULT now();

COMMENT ON COLUMN case_record.agreement_at IS '최초 문의를 접수해 약정 검토를 시작한 시각(화면: 약정일자)';
COMMENT ON COLUMN case_record.intake_at IS '문의에서 정식 고객·사건으로 전환한 시각(화면: 접수일자)';
