-- 15만 건 구조화 원문의 제목·직종·판단·주요 본문을 한 인덱스로 검색한다.
ALTER TABLE archive_item
  ADD COLUMN IF NOT EXISTS archive_content_search tsvector
  GENERATED ALWAYS AS (
    to_tsvector(
      'simple'::regconfig,
      coalesce(title,'') || ' ' ||
      coalesce(summary,'') || ' ' ||
      coalesce(case_no,'') || ' ' ||
      coalesce(body_part,'') || ' ' ||
      coalesce(occupation,'') || ' ' ||
      coalesce(decision_order,'') || ' ' ||
      coalesce(decision_reason,'') || ' ' ||
      coalesce(source_payload->>'major_content_text','')
    )
  ) STORED;

CREATE INDEX IF NOT EXISTS archive_content_search_idx
  ON archive_item USING gin(archive_content_search);
CREATE INDEX IF NOT EXISTS archive_occupation_trgm_idx
  ON archive_item USING gin(occupation gin_trgm_ops) WHERE occupation IS NOT NULL;
CREATE INDEX IF NOT EXISTS archive_case_no_trgm_idx
  ON archive_item USING gin(case_no gin_trgm_ops) WHERE case_no IS NOT NULL;
