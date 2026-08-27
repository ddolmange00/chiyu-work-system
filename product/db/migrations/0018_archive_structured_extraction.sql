-- LLM 판독·통계용 구조화 필드를 1급 컬럼으로 승격한다.
-- keywords/occupation은 기존 source_payload에 흩어져 있던 값을 백필한다.
ALTER TABLE archive_item
  ADD COLUMN IF NOT EXISTS keywords text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS issues text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS occupation text;

UPDATE archive_item
SET keywords=(
  SELECT coalesce(array_agg(DISTINCT trim(value)) FILTER (WHERE trim(value)<>''),'{}')
  FROM jsonb_array_elements_text(source_payload->'keywords') value
)
WHERE jsonb_typeof(source_payload->'keywords')='array' AND cardinality(keywords)=0;

UPDATE archive_item
SET occupation=nullif(trim(source_payload->>'occupation'),'')
WHERE occupation IS NULL AND nullif(trim(source_payload->>'occupation'),'') IS NOT NULL;

CREATE INDEX IF NOT EXISTS archive_keywords_idx ON archive_item USING gin(keywords);
CREATE INDEX IF NOT EXISTS archive_issues_idx ON archive_item USING gin(issues);
CREATE INDEX IF NOT EXISTS archive_occupation_idx ON archive_item(occupation) WHERE occupation IS NOT NULL;
