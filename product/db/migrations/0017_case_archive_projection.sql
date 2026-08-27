WITH archive_fields(fields) AS (
  VALUES (jsonb_build_array(
    jsonb_build_object('fieldKey','archive.procedure_stage','label','판단이 나온 절차 단계','type','code','group','판단 아카이브 기록','requiredAt','case_close','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'options',jsonb_build_array('최초 신청','질병판정','심사','재심사','행정소송','사건 운영'),'description','공공 판례·판정례와 같은 절차 축으로 비교합니다.'),
    jsonb_build_object('fieldKey','archive.outcome','label','최종 처분·판단 결과','type','code','group','판단 아카이브 기록','requiredAt','case_close','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'options',jsonb_build_array('인정','일부인정','변경인정','취소','일부취소','불인정','불승인','부지급','기각','각하','파기환송','기타'),'description','결과를 저장하면 비식별 자체 아카이브 기록이 생성됩니다.'),
    jsonb_build_object('fieldKey','archive.decided_on','label','처분·선고일','type','date','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb),
    jsonb_build_object('fieldKey','archive.case_title','label','비식별 사례 제목','type','short_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'placeholder','예: 12년 반복 중량물 작업과 회전근개 파열 인정 사례','description','고객 이름·연락처·사업장명은 적지 않습니다.'),
    jsonb_build_object('fieldKey','archive.body_part','label','비교 신체 부위','type','short_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','예: 양측 어깨'),
    jsonb_build_object('fieldKey','archive.occupation','label','비교 직종','type','short_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','예: 요양보호사'),
    jsonb_build_object('fieldKey','archive.tenure_band','label','직력 구간','type','code','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'options',jsonb_build_array('1년 미만','1–5년','5–10년','10–20년','20년 이상','미확인')),
    jsonb_build_object('fieldKey','archive.benefit_type','label','보험급여·청구 유형','type','short_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'placeholder','예: 요양급여 최초 신청'),
    jsonb_build_object('fieldKey','archive.summary','label','비식별 사실·쟁점 요약','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','업무 내용, 노출 기간, 상병과 핵심 쟁점을 개인 식별정보 없이 요약','description','검색 결과의 사례 요약으로 사용합니다.'),
    jsonb_build_object('fieldKey','archive.decision_reason','label','처분기관·법원의 판단 이유','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','어떤 사실과 증거를 근거로 결론이 났는지 기록','description','결론 문구가 아니라 판단 논리를 기록합니다.'),
    jsonb_build_object('fieldKey','archive.favorable_factors','label','인정·유리 요인','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','인정요건을 충족한 사실과 증거를 항목별로 기록'),
    jsonb_build_object('fieldKey','archive.unfavorable_factors','label','불인정·불리 요인','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','반대사실, 누락 자료, 처분기관의 배척 논리를 기록'),
    jsonb_build_object('fieldKey','archive.evidence_strategy','label','입증 전략·확보 증거','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','작업영상, 공정표, 동료 진술, 의무기록 등 실제 효력이 있었던 자료'),
    jsonb_build_object('fieldKey','archive.medical_issue','label','의학 쟁점','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','진단 근거, 기왕증, 자연경과, 업무상 악화 판단'),
    jsonb_build_object('fieldKey','archive.reason_codes','label','판단 키워드·코드','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'placeholder','예: WORK_LOAD, MEDICAL_EVIDENCE (쉼표 또는 줄바꿈 구분)'),
    jsonb_build_object('fieldKey','archive.legal_citations','label','관련 법률 조항','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'placeholder',E'산업재해보상보험법 제37조\n산업재해보상보험법 시행령 제34조'),
    jsonb_build_object('fieldKey','archive.next_check','label','다음 착수에서 먼저 확인할 점','type','long_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags',jsonb_build_array('health_context'),'placeholder','다음 유사 사건의 상담·착수 전에 확인할 질문과 자료'),
    jsonb_build_object('fieldKey','archive.source_reference','label','결정문·자료 참조 위치','type','short_text','group','판단 아카이브 기록','requiredAt','never','sensitivityTier','C','llmAllowed',true,'retentionPolicy','case_plus_3y','analysisAllowed',true,'legalTags','[]'::jsonb,'placeholder','예: 공단 결정서 4쪽, 사건철 문서명 (외부 공개 URL은 제외)')
  ))
), source_forms AS (
  SELECT DISTINCT ON (office_id,schema_id)
    office_id,schema_id,title,definition,created_by
  FROM form_schema
  WHERE schema_id IN ('case.hearing','case.musculoskeletal','case.pneumoconiosis','case.copd','case.occupational_cancer','case.other')
    AND version<3
  ORDER BY office_id,schema_id,version DESC
), prepared AS (
  SELECT source_forms.*,
    jsonb_set(
      jsonb_set(
        jsonb_set(definition,'{version}','3'::jsonb,true),
        '{status}','"published"'::jsonb,true
      ),
      '{fields}',coalesce(definition->'fields','[]'::jsonb)||archive_fields.fields,true
    ) next_definition
  FROM source_forms CROSS JOIN archive_fields
)
INSERT INTO form_schema(office_id,schema_id,version,title,status,definition,content_hash,created_by)
SELECT office_id,schema_id,3,title,'published',next_definition,
  encode(digest(convert_to(next_definition::text,'UTF8'),'sha256'),'hex'),created_by
FROM prepared
ON CONFLICT (office_id,schema_id,version) DO NOTHING;

DROP POLICY IF EXISTS archive_office_insert ON archive_item;
CREATE POLICY archive_office_insert ON archive_item FOR INSERT WITH CHECK (
  source_layer='office' AND office_id=current_setting('app.office_id')::uuid
  AND (
    current_setting('app.role') IN ('owner','reviewer')
    OR (
      current_setting('app.role')='staff'
      AND EXISTS (
        SELECT 1 FROM case_record c
        WHERE c.case_id=(archive_item.source_payload->>'case_id')::uuid
          AND c.office_id=archive_item.office_id
          AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
      )
    )
  )
);

DROP POLICY IF EXISTS archive_office_update ON archive_item;
CREATE POLICY archive_office_update ON archive_item FOR UPDATE USING (
  source_layer='office' AND office_id=current_setting('app.office_id')::uuid
  AND (
    current_setting('app.role') IN ('owner','reviewer')
    OR (
      current_setting('app.role')='staff'
      AND EXISTS (
        SELECT 1 FROM case_record c
        WHERE c.case_id=(archive_item.source_payload->>'case_id')::uuid
          AND c.office_id=archive_item.office_id
          AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
      )
    )
  )
) WITH CHECK (
  source_layer='office' AND office_id=current_setting('app.office_id')::uuid
  AND (
    current_setting('app.role') IN ('owner','reviewer')
    OR (
      current_setting('app.role')='staff'
      AND EXISTS (
        SELECT 1 FROM case_record c
        WHERE c.case_id=(archive_item.source_payload->>'case_id')::uuid
          AND c.office_id=archive_item.office_id
          AND c.assigned_actor_id=current_setting('app.actor_id')::uuid
      )
    )
  )
);

CREATE INDEX IF NOT EXISTS archive_office_case_idx
  ON archive_item((source_payload->>'case_id')) WHERE source_layer='office';
