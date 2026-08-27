-- 원문에서 구조화한 대표 근속기간과 모든 근속 후보를 숫자로 검색한다.
ALTER TABLE archive_item
  ADD COLUMN IF NOT EXISTS tenure_months integer,
  ADD COLUMN IF NOT EXISTS tenure_month_values integer[] NOT NULL DEFAULT '{}';

UPDATE archive_item
SET tenure_months=(source_payload->'work_profile'->>'tenureMonths')::integer
WHERE tenure_months IS NULL
  AND source_payload->'work_profile'->>'tenureMonths' ~ '^\d{1,3}$'
  AND (source_payload->'work_profile'->>'tenureMonths')::integer BETWEEN 1 AND 960;

UPDATE archive_item
SET tenure_month_values=ARRAY[tenure_months]
WHERE cardinality(tenure_month_values)=0 AND tenure_months BETWEEN 1 AND 960;

ALTER TABLE archive_item
  DROP CONSTRAINT IF EXISTS archive_tenure_months_range,
  ADD CONSTRAINT archive_tenure_months_range CHECK (tenure_months IS NULL OR tenure_months BETWEEN 1 AND 960);

CREATE INDEX IF NOT EXISTS archive_tenure_months_idx
  ON archive_item(tenure_months) WHERE tenure_months IS NOT NULL;
CREATE INDEX IF NOT EXISTS archive_tenure_month_values_idx
  ON archive_item USING gin(tenure_month_values);
