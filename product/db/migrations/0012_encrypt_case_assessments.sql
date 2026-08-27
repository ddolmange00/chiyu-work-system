-- 0011 직후 파일럿 검수에서 파생 분석 JSON에 A층 사건 근거가 평문으로
-- 중복 저장되는 것을 발견했다. 아직 배포 전 생성된 분석 초안만 제거하고
-- 이후 모든 분석 본문을 애플리케이션 A층 봉투로 저장한다.
DROP TRIGGER IF EXISTS case_outcome_assessment_append_only ON case_outcome_assessment;
TRUNCATE TABLE case_outcome_assessment;
ALTER TABLE case_outcome_assessment DROP COLUMN assessment;
ALTER TABLE case_outcome_assessment ADD COLUMN assessment_enc jsonb NOT NULL;
CREATE TRIGGER case_outcome_assessment_append_only BEFORE UPDATE OR DELETE ON case_outcome_assessment
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();
