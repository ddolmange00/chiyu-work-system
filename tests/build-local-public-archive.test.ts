import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLocalPublicArchive, conciseDiseaseTitle, extractArchiveDecisionFactors, inferArchiveBodyPart, normalizeArchive, structuredConflictAssignment } from '../scripts/build-local-public-archive.mjs';
import { promoteStructuredArchive } from '../scripts/promote-structured-archive.mjs';

describe('로컬 공개 아카이브 조립', () => {
  it('질병판정 장문 제목을 줄이되 척추 레벨의 슬래시는 상병 구분으로 세지 않는다', () => {
    expect(conciseDiseaseTitle('요추 L4/5 추간판 탈출증 / 우측 어깨 파열')).toBe('요추 L4/5 추간판 탈출증 외 1개 상병');
  });

  it('질병판정 원문 섹션에서 근무기간과 직종을 구조화한다', () => {
    const normalized = normalizeArchive({
      source: 'comwel_jilbyung_web',
      source_id: '240020210001371',
      title: '우측 견관절 회전근개 파열 / 좌측 손목 파열 / 경추 C4/5 추간판 탈출증',
      case_no: '서울남부-2021 판정 제 1371호',
      result: '일부인정',
      disease_group: '근골격계',
      body_part: '어깨',
      document_sections: [
        { heading: '주문', text: '일부 상병은 업무상 질병으로 인정한다.' },
        { heading: '인정 사실', text: '가. 근로관계\n1) 소속 사업장\n○ 근무 기간: 2002. 10. 31.∼2020. 12. 31.(18년 10개월)\n○ 담당 업무: 보항후산원, 굴진후산원\n2) 소속 사업장 내 근무경력\n○ 2002. 2. 19.∼2002. 10. 31. 굴진후산원 8개월\n○ 2002. 11. 1.∼2020. 12. 31. 보항후산원 18년 2개월' },
        { heading: '위원회 판단 및 결론', text: '약 18년 10개월간 신체부담작업을 수행하였다.' }
      ]
    }, 'jilbyung_reason.jsonl');

    expect(normalized).toMatchObject({
      title: '우측 견관절 회전근개 파열 외 2개 상병',
      disease_name_ko: '우측 견관절 회전근개 파열 / 좌측 손목 파열 / 경추 C4/5 추간판 탈출증',
      occupation: '보항후산원, 굴진후산원',
      tenure_text: '18년 10개월',
      tenure_band: '10–19년',
      tenure_months: 226,
      content_status: 'source_extracted',
      structure_version: 'source-parse-v15'
    });
    expect(JSON.parse(normalized.payload_json)).not.toHaveProperty('major_content_text');
    expect(JSON.parse(normalized.document_sections_json).map((section: { key?: string }) => section.key)).not.toContain('reasoning');
  });

  it('명시 부위가 없어도 상병명과 원문에서 산재 부위를 추출한다', () => {
    expect(inferArchiveBodyPart({
      title: '회전근개 파열 및 제4-5요추 추간판 탈출증',
      decision_reason: '신청인은 우측 견관절과 허리 부위에 지속적인 부담이 있었다.'
    })).toBe('허리·어깨');
  });

  it('판정 이유의 근거 문장을 결과 방향에 맞춰 승인·거절 사유로 보존한다', () => {
    const favorable = extractArchiveDecisionFactors(
      '장기간 반복작업으로 신체부담이 상당하고 업무상 질병으로 인정된다.',
      '',
      '인정'
    );
    expect(favorable.favorable).toContain('업무상 질병으로 인정된다');
    expect(favorable.unfavorable).toBeNull();
    const unfavorable = extractArchiveDecisionFactors(
      '업무와 상병 사이 상당인과관계를 인정하기 어렵고 객관적인 입증 자료가 부족하다.',
      '',
      '불승인'
    );
    expect(unfavorable.unfavorable).toContain('상당인과관계를 인정하기 어렵고');
    expect(unfavorable.favorable).toBeNull();
    const mixed = extractArchiveDecisionFactors(
      '우측 어깨 상병은 업무상 질병으로 인정된다. 좌측 손목 상병은 업무관련성이 낮아 인정하기 어렵다.',
      '',
      '일부인정'
    );
    expect(mixed.favorable).toContain('업무상 질병으로 인정된다');
    expect(mixed.unfavorable).toContain('업무관련성이 낮아');
  });

  it('품질검사를 통과한 v12 구조화 레코드는 로컬 조립 중 다시 추측해 덮어쓰지 않는다', () => {
    const normalized = normalizeArchive({
      source: 'law_prec',
      source_id: 'authoritative-empty',
      title: '구조화 권위 검증',
      structure_version: 'source-parse-v15',
      work_profile: { occupation: null, tenureMonths: null, tenureCandidates: [] },
      document_sections: [{ heading: '주장', text: '신청인은 실제로 99년을 근무했다고 주장하였다.' }],
      extraction_warnings: ['근무 관련 내용은 있으나 대표 근무기간을 확정할 직접 근거가 없습니다.']
    }, 'archive_structure.jsonl');

    expect(normalized.tenure_months).toBeNull();
    expect(normalized.tenure_text).toBeNull();
    expect(normalized.structure_version).toBe('source-parse-v15');
  });

  it('구조화 병합에서 원자료 전용 법원·사건 메타데이터를 보존한다', () => {
    const normalized = normalizeArchive({
      source: 'law_prec',
      source_id: 'metadata-preservation',
      title: '구조화 결과',
      structure_version: 'source-parse-v15',
      work_profile: {},
      tenure_month_values: [],
      extraction_warnings: []
    }, 'archive_structure.jsonl');

    expect(JSON.parse(normalized.payload_json)).not.toHaveProperty('category');
    expect(structuredConflictAssignment('court')).toContain('ELSE archive_item.court');
    expect(structuredConflictAssignment('payload_json')).toBe('payload_json=json_patch(archive_item.payload_json,excluded.payload_json)');
    expect(structuredConflictAssignment('tenure_text')).toBe('tenure_text=excluded.tenure_text');
  });

  it('검증 manifest가 건수를 거짓으로 표시해도 실제 JSONL 전수 건수에서 조립을 중단한다', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'chiyu-structured-manifest-'));
    try {
      const input = path.join(root, 'archive_structure.jsonl');
      const qualityReport = path.join(root, 'quality-final.json');
      const auditSummary = path.join(root, 'owl_audit_summary.json');
      const auditResults = path.join(root, 'owl_audit_results.jsonl');
      const manifestFile = path.join(root, 'structured-archive-ready.json');
      const output = path.join(root, 'public-archive.sqlite3');
      const body = `${JSON.stringify({ source: 'law_prec', source_id: 'only-one', title: '한 건', structure_version: 'source-parse-v15', work_profile: {}, tenure_month_values: [], extraction_warnings: ['official-source-has-no-decision-body'] })}\n`;
      await writeFile(input, body, 'utf8');
      await writeFile(qualityReport, JSON.stringify({ input_file: input, expected_version: 'source-parse-v15', expected_records: 149008, unique_keys: 149008, record_count_matches: true, violation_total: 0, coverage: { records: 149008 } }), 'utf8');
      const auditModel = 'openrouter/z-ai/glm-5.3-flash';
      const auditBody = `${Array.from({ length: 1000 }, (_, index) => JSON.stringify({ source: 'law_prec', source_id: `audit-${index}`, verdict: 'ok', issue: '없음', rule_hint: '없음', model: auditModel })).join('\n')}\n`;
      await writeFile(auditResults, auditBody, 'utf8');
      await writeFile(auditSummary, JSON.stringify({ status: 'complete', model: auditModel, valid_completed_records: 1000, result_file: auditResults }), 'utf8');
      await writeFile(manifestFile, JSON.stringify({ schema_version: 2, status: 'quality-and-ox-audited', structure_version: 'source-parse-v15', records: 149008, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex'), input_file: input, quality_report: qualityReport, quality_violation_total: 0, record_count_matches: true, audit_summary: auditSummary, audit_results: auditResults, audit_model: auditModel, audit_records: 1000, audit_fix_records: 0, audit_uncertain_records: 0, audit_results_bytes: Buffer.byteLength(auditBody), audit_results_sha256: createHash('sha256').update(auditBody).digest('hex') }), 'utf8');

      await expect(buildLocalPublicArchive({ sourceRoot: root, output, structuredManifest: manifestFile })).rejects.toThrow('STRUCTURED_ARCHIVE_COUNT_MISMATCH:1/149008');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('Ox 감사가 끝나기 전에는 준비 manifest를 만들지 않고 1,000건 ok 감사 후에만 승격한다', async () => {
    const root = await mkdtemp(path.resolve('.runtime', 'promotion-gate-'));
    try {
      const source = path.join(root, 'archive_structure.jsonl');
      const finalizeReport = path.join(root, 'finalize-summary.json');
      const qualityReport = path.join(root, 'quality-final.json');
      const auditCandidates = path.join(root, 'owl_audit_candidate_summary.json');
      const auditSummary = path.join(root, 'owl_audit_summary.json');
      const auditResults = path.join(root, 'owl_audit_results.jsonl');
      const output = path.join(root, 'ready.json');
      const body = `${JSON.stringify({ source: 'law_prec', source_id: 'fixture', structure_version: 'source-parse-v15' })}\n`;
      await writeFile(source, body, 'utf8');
      await writeFile(finalizeReport, JSON.stringify({ output_file: source, expected_version: 'source-parse-v15', manifest: 149008, written: 149008, completed_keys: 149008, unresolved_failures: 0, invalid_lines: 0, duplicates_skipped: 0, wrong_version_skipped: 0 }), 'utf8');
      await writeFile(qualityReport, JSON.stringify({ input_file: source, expected_version: 'source-parse-v15', expected_records: 149008, unique_keys: 149008, record_count_matches: true, violation_total: 0, coverage: { records: 149008 }, by_source: {} }), 'utf8');
      await writeFile(auditCandidates, JSON.stringify({ selection: 'deterministic-source-risk-stratified-v1', eligible: 1000, selected: 1000 }), 'utf8');

      await expect(promoteStructuredArchive({ workDir: root, output })).rejects.toThrow();

      const auditModel = 'openrouter/z-ai/glm-5.3-flash';
      const auditBody = `${Array.from({ length: 1000 }, (_, index) => JSON.stringify({ source: 'law_prec', source_id: `audit-${index}`, verdict: 'ok', issue: '없음', rule_hint: '없음', model: auditModel })).join('\n')}\n`;
      await writeFile(auditResults, auditBody, 'utf8');
      await writeFile(auditSummary, JSON.stringify({ status: 'complete', model: auditModel, valid_completed_records: 1000, result_file: auditResults }), 'utf8');
      const promoted = await promoteStructuredArchive({ workDir: root, output });
      expect(promoted).toMatchObject({ schema_version: 2, status: 'quality-and-ox-audited', audit_records: 1000, audit_fix_records: 0, audit_uncertain_records: 0 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
