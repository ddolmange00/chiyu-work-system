import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { decisionOutcomeFromOrder } from '../packages/domain/src/archiveKnowledge.ts';
import { loadStructuredArchiveManifest } from './build-local-public-archive.mjs';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filename = path.resolve(process.env.CHIIYU_PUBLIC_ARCHIVE_OUTPUT || path.join(productRoot, '.runtime', 'local', 'public-archive.sqlite3'));
if (!existsSync(filename)) throw new Error(`PUBLIC_ARCHIVE_MISSING:${filename}`);
const manifestFile = path.resolve(process.env.CHIIYU_STRUCTURED_ARCHIVE_MANIFEST || path.join(productRoot, '.runtime', 'structured-archive-ready.json'));
const manifest = loadStructuredArchiveManifest(manifestFile);
const expectedRecords = Number(manifest.records);
const expectedVersion = String(manifest.structure_version);
const expectedCoverage = manifest.coverage ?? {};
const db = new DatabaseSync(filename, { readOnly: true });
try {
  const quickCheck = db.prepare('PRAGMA quick_check').get().quick_check;
  const reasonItemIndex = (db.prepare('PRAGMA index_info(archive_reason_item_code_idx)').all())
    .map((row) => String(row.name)).join(',');
  const total = Number(db.prepare('SELECT COUNT(*) AS count FROM archive_item').get().count);
  const unique = Number(db.prepare('SELECT COUNT(DISTINCT source_id) AS count FROM archive_item').get().count);
  const office = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE source_layer<>'public'").get().count);
  const shoulder = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_fts WHERE archive_fts MATCH '어깨'").get().count);
  const tenure = Number(db.prepare('SELECT COUNT(*) AS count FROM archive_item WHERE tenure_months IS NOT NULL').get().count);
  const tenureSearchable = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE json_array_length(tenure_month_values_json)>0").get().count);
  const structuredRows = Number(db.prepare('SELECT COUNT(*) AS count FROM archive_item WHERE structure_version=?').get(expectedVersion).count);
  const occupation = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE NULLIF(occupation,'') IS NOT NULL").get().count);
  const disease = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE NULLIF(COALESCE(disease_name_ko,disease_name),'') IS NOT NULL").get().count);
  const bodyPart = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE NULLIF(body_part,'') IS NOT NULL").get().count);
  const outcome = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE NULLIF(outcome,'') IS NOT NULL").get().count);
  const decisionReason = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE NULLIF(decision_reason,'') IS NOT NULL").get().count);
  const decisionFactors = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE NULLIF(why_win,'') IS NOT NULL OR NULLIF(why_lose,'') IS NOT NULL").get().count);
  const metadataOnly = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE content_status='metadata_only'").get().count);
  const knownTenure = db.prepare("SELECT tenure_text,tenure_band,tenure_months,tenure_month_values_json FROM archive_item WHERE source_id='law_iaciac:12743'").get();
  const knownTenureValues = JSON.parse(String(knownTenure?.tenure_month_values_json ?? '[]'));
  const knownSourceMetadata = db.prepare("SELECT court,payload_json FROM archive_item WHERE source_id='law_prec:240641'").get();
  const knownSourcePayload = JSON.parse(String(knownSourceMetadata?.payload_json ?? '{}'));
  const diseaseTenure = db.prepare("SELECT title,occupation,tenure_text,tenure_band,tenure_months,content_status,work_profile_json FROM archive_item WHERE source_id='comwel_jilbyung_web:240020210001371'").get();
  const diseaseProfile = JSON.parse(String(diseaseTenure?.work_profile_json ?? '{}'));
  const longDiseaseTitles = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE source_type='comwel_jilbyung_web' AND length(title)>120").get().count);
  const duplicateDiseaseSummaries = Number(db.prepare("SELECT COUNT(*) AS count FROM archive_item WHERE source_type='comwel_jilbyung_web' AND title=summary").get().count);
  const diseaseCaseSearch = db.prepare("SELECT a.source_id FROM archive_item a JOIN archive_fts ON archive_fts.rowid=a.rowid WHERE archive_fts MATCH '\"서울남부-2021\" AND \"판정\" AND \"제\" AND \"1371호\"'").get();
  // 재발 감사 — 2026-09-02 에 149,008건 중 23,510건의 결과가 실제 주문과 반대로 저장돼 있었다.
  // 원인은 사건명(「○○처분취소」)에서 결과를 뽑은 것이다.
  // 저장된 결과가 주문 판정 함수의 출력과 한 건이라도 다르면, 어딘가가 주문 아닌 것에서 결과를 만든 것이다.
  const outcomeContradictsOrder = db.prepare('SELECT outcome,decision_order FROM archive_item').all()
    .filter((row) => (String(row.outcome ?? '') || null) !== (decisionOutcomeFromOrder(row.decision_order) || null)).length;
  // 불리한 결과에 「승인 사유」가 붙으면 상담 화면이 기각된 건을 이긴 건처럼 보여 준다.
  const favorableOnRejected = Number(db.prepare(`SELECT COUNT(*) AS count FROM archive_item
    WHERE source_layer='public' AND outcome IN ('기각','각하','불인정') AND NULLIF(why_win,'') IS NOT NULL`).get().count);
  const sourceCounts = Object.fromEntries(db.prepare('SELECT source_type,COUNT(*) AS count FROM archive_item GROUP BY source_type').all().map((row) => [row.source_type, Number(row.count)]));
  const expectedSourceCounts = Object.fromEntries(Object.entries(manifest.by_source ?? {}).map(([source, value]) => [source, Number(value?.records ?? 0)]));
  const sourceCoverageMatches = Object.entries(expectedSourceCounts).every(([source, count]) => sourceCounts[source] === count);
  if (quickCheck !== 'ok') throw new Error(`PUBLIC_ARCHIVE_QUICK_CHECK_FAILED:${quickCheck}`);
  if (reasonItemIndex !== 'archive_id,code') throw new Error(`PUBLIC_ARCHIVE_REASON_INDEX_INVALID:${reasonItemIndex || 'missing'}`);
  const unauditedRelease = manifest.release_channel === 'v1-unaudited';
  // 부분 발행 채널에서는 전량 149,008건 대신 매니페스트가 약속한 구조화 건수만 보증한다.
  const countsOk = unauditedRelease
    ? (total === 149008 && total === unique && office === 0 && structuredRows >= expectedRecords)
    : (total === expectedRecords && total === 149008 && total === unique && office === 0 && structuredRows === expectedRecords && sourceCoverageMatches);
  if (!countsOk
    || shoulder < 1 || tenure < Number(expectedCoverage.withTenure ?? 0) || tenureSearchable < tenure
    || occupation < Number(expectedCoverage.withOccupation ?? 0) || disease < Number(expectedCoverage.diseaseRecords ?? 0)
    || bodyPart < 38000 || outcome < 130000 || decisionReason < Number(expectedCoverage.withDecisionReason ?? 0)
    || decisionFactors < Math.floor(decisionReason * 0.25) || metadataOnly > total - Number(expectedCoverage.withDecisionReason ?? 0)
    || knownTenure?.tenure_text !== '35년' || knownTenure?.tenure_band !== '20년 이상'
    || Number(knownTenure?.tenure_months) !== 420 || !knownTenureValues.includes(420)
    || knownSourceMetadata?.court !== '대법원' || knownSourcePayload.data_from !== '대법원'
    || diseaseTenure?.title !== '(우) 견관절 회전근개 파열 외 16개 상병'
    || diseaseTenure?.occupation !== '보항후산원, 굴진후산원'
    || diseaseTenure?.tenure_text !== '18년 10개월' || diseaseTenure?.tenure_band !== '10–19년'
    || Number(diseaseTenure?.tenure_months) !== 226 || diseaseTenure?.content_status !== 'source_extracted'
    || diseaseProfile.tenureKind !== 'current_employment' || diseaseProfile.tenureConfidence !== 'high'
    || diseaseProfile.tenureCandidates?.find((candidate) => candidate.isPrimary)?.basis !== 'source_stated'
    || longDiseaseTitles !== 0 || duplicateDiseaseSummaries !== 0
    || outcomeContradictsOrder !== 0 || favorableOnRejected !== 0
    || diseaseCaseSearch?.source_id !== 'comwel_jilbyung_web:240020210001371') {
    throw new Error(`PUBLIC_ARCHIVE_ASSERTION_FAILED:${JSON.stringify({ total, unique, office, structuredRows, sourceCoverageMatches, sourceCounts, expectedSourceCounts, shoulder, tenure, tenureSearchable, occupation, disease, bodyPart, outcome, outcomeContradictsOrder, favorableOnRejected, decisionReason, decisionFactors, metadataOnly, expectedCoverage, knownTenure, knownSourceMetadata, knownSourcePayload, diseaseTenure, longDiseaseTitles, duplicateDiseaseSummaries, diseaseCaseSearch })}`);
  }
  process.stdout.write(`${JSON.stringify({ filename, manifest: manifestFile, bytes: statSync(filename).size, total, unique, office, structureVersion: expectedVersion, structuredRows, sourceCounts, shoulder, tenure, tenureSearchable, occupation, disease, bodyPart, outcome, outcomeContradictsOrder, favorableOnRejected, decisionReason, decisionFactors, metadataOnly, knownTenure: { text: knownTenure.tenure_text, band: knownTenure.tenure_band, months: knownTenure.tenure_months }, knownSourceMetadata: { court: knownSourceMetadata.court, dataFrom: knownSourcePayload.data_from }, diseaseTenure: { title: diseaseTenure.title, occupation: diseaseTenure.occupation, text: diseaseTenure.tenure_text, months: diseaseTenure.tenure_months, confidence: diseaseProfile.tenureConfidence, basis: diseaseProfile.tenureCandidates.find((candidate) => candidate.isPrimary)?.basis, caseSearch: diseaseCaseSearch.source_id }, longDiseaseTitles, duplicateDiseaseSummaries })}\n`);
} finally {
  db.close();
}
