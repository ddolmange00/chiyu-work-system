UPDATE archive_item
SET source_payload=source_payload||jsonb_build_object(
      'card_type',coalesce(nullif(source_payload->>'card_type',''),CASE WHEN summary ~ '(확인|체크)' THEN '절차 체크리스트' ELSE '입증 전략' END),
      'procedure_stage',coalesce(nullif(source_payload->>'procedure_stage',''),'사건 운영'),
      'watch',coalesce(nullif(source_payload->>'watch',''),summary)
    ),
    decision_reason=coalesce(decision_reason,nullif(source_payload->>'why_win',''),nullif(source_payload->>'why_lose',''),summary),
    content_status=CASE WHEN reviewed THEN 'human_reviewed' ELSE 'review_pending' END
WHERE source_layer='office'
  AND (nullif(source_payload->>'card_type','') IS NULL
    OR nullif(source_payload->>'procedure_stage','') IS NULL
    OR decision_reason IS NULL);

CREATE INDEX IF NOT EXISTS archive_office_card_type_idx
  ON archive_item((source_payload->>'card_type')) WHERE source_layer='office';
CREATE INDEX IF NOT EXISTS archive_office_stage_idx
  ON archive_item((source_payload->>'procedure_stage')) WHERE source_layer='office';
