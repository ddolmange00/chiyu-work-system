-- 상세 사건 보조 결과는 case_outcome_assessment.assessment_enc 한 곳에만 둔다.
-- 기존 파일럿 case_assist 실행 결과는 재생성 가능한 운영 로그이므로 메타데이터만 남긴다.
UPDATE ai_run
SET result=jsonb_build_object('redacted',true,'reason','moved_to_encrypted_case_assessment')
WHERE purpose='case_assist';
