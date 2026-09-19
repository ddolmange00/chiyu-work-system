import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const productRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const expectedRecords = 149008;
const expectedVersion = 'source-parse-v15';

function argValue(name) {
  const exact = `--${name}`;
  const inline = process.argv.find((value) => value.startsWith(`${exact}=`));
  if (inline) return inline.slice(exact.length + 1);
  const index = process.argv.indexOf(exact);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function readJson(filename) {
  return JSON.parse(await readFile(filename, 'utf8'));
}

async function sha256(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

export async function promoteStructuredArchive({
  workDir = path.join(productRoot, '.runtime', 'archive-prestructure-full-v15'),
  output = path.join(productRoot, '.runtime', 'structured-archive-ready.json'),
  allowUnaudited = false,
  expectedRecordCount = expectedRecords
} = {}) {
  const resolvedWorkDir = path.resolve(workDir);
  const resolvedOutput = path.resolve(output);
  const productRuntime = `${path.resolve(productRoot, '.runtime').toLowerCase()}${path.sep}`;
  if (!`${resolvedWorkDir.toLowerCase()}${path.sep}`.startsWith(productRuntime)) {
    throw new Error(`STRUCTURED_ARCHIVE_WORK_DIR_OUTSIDE_RUNTIME:${resolvedWorkDir}`);
  }
  if (!resolvedOutput.toLowerCase().startsWith(productRuntime)) {
    throw new Error(`STRUCTURED_ARCHIVE_MANIFEST_OUTSIDE_RUNTIME:${resolvedOutput}`);
  }

  const finalizeFile = path.join(resolvedWorkDir, 'finalize-summary.json');
  const qualityFile = path.join(resolvedWorkDir, 'quality-final.json');
  const auditCandidateFile = path.join(resolvedWorkDir, 'owl_audit_candidate_summary.json');
  const auditSummaryFile = path.join(resolvedWorkDir, 'owl_audit_summary.json');
  const source = path.join(resolvedWorkDir, 'archive_structure.jsonl');
  const [finalized, quality, sourceStat] = await Promise.all([readJson(finalizeFile), readJson(qualityFile), stat(source)]);
  const [auditCandidates, auditSummary] = allowUnaudited
    ? [null, null]
    : await Promise.all([readJson(auditCandidateFile), readJson(auditSummaryFile)]);
  const finalOutput = path.resolve(String(finalized.output_file ?? ''));
  const qualityInput = path.resolve(String(quality.input_file ?? ''));
  if (finalOutput !== source || qualityInput !== source) throw new Error('STRUCTURED_ARCHIVE_SOURCE_CONTRACT_INVALID');
  if (finalized.expected_version !== expectedVersion || quality.expected_version !== expectedVersion) {
    throw new Error(`STRUCTURED_ARCHIVE_VERSION_INVALID:${finalized.expected_version}/${quality.expected_version}`);
  }
  if (Number(finalized.manifest) !== expectedRecordCount
    || Number(finalized.written) !== expectedRecordCount
    || Number(finalized.completed_keys) !== expectedRecordCount
    || Number(finalized.unresolved_failures) !== 0
    || Number(finalized.invalid_lines) !== 0
    || Number(finalized.duplicates_skipped) !== 0
    || Number(finalized.wrong_version_skipped) !== 0) {
    throw new Error(`STRUCTURED_ARCHIVE_FINALIZE_INVALID:${JSON.stringify(finalized)}`);
  }
  if (Number(quality.expected_records) !== expectedRecordCount
    || Number(quality.coverage?.records) !== expectedRecordCount
    || Number(quality.unique_keys) !== expectedRecordCount
    || quality.record_count_matches !== true
    || Number(quality.violation_total) !== 0) {
    throw new Error(`STRUCTURED_ARCHIVE_QUALITY_INVALID:${JSON.stringify({ expected_records: quality.expected_records, records: quality.coverage?.records, unique_keys: quality.unique_keys, record_count_matches: quality.record_count_matches, violation_total: quality.violation_total })}`);
  }

  let expectedAuditRecords = 0;
  let auditResults = null;
  let auditText = '';
  if (!allowUnaudited) {
  expectedAuditRecords = Math.min(1000, Number(auditCandidates.eligible ?? 0));
  auditResults = path.resolve(String(auditSummary.result_file ?? ''));
  if (auditCandidates.selection !== 'deterministic-source-risk-stratified-v1'
    || Number(auditCandidates.selected) !== expectedAuditRecords
    || expectedAuditRecords !== 1000
    || auditSummary.status !== 'complete'
    || Number(auditSummary.valid_completed_records) !== expectedAuditRecords
    || !String(auditSummary.model ?? '').trim()
    || !auditResults.toLowerCase().startsWith(`${resolvedWorkDir.toLowerCase()}${path.sep}`)) {
    throw new Error(`STRUCTURED_ARCHIVE_AUDIT_SUMMARY_INVALID:${JSON.stringify({ candidates: auditCandidates, audit: auditSummary })}`);
  }
  auditText = await readFile(auditResults, 'utf8');
  const auditRows = auditText.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const auditKeys = new Set();
  let auditFixes = 0;
  let auditUncertain = 0;
  for (const row of auditRows) {
    const key = `${String(row.source ?? '')}:${String(row.source_id ?? '')}`;
    const validVerdict = ['ok', 'fix', 'uncertain'].includes(row.verdict);
    const validExplanation = row.verdict === 'ok'
      ? row.issue === '없음' && row.rule_hint === '없음'
      : String(row.issue ?? '').trim() && String(row.rule_hint ?? '').trim() && row.issue !== '없음' && row.rule_hint !== '없음';
    if (!key.includes(':') || auditKeys.has(key) || !validVerdict || !validExplanation || row.model !== auditSummary.model) {
      throw new Error(`STRUCTURED_ARCHIVE_AUDIT_RESULT_INVALID:${key}`);
    }
    auditKeys.add(key);
    if (row.verdict === 'fix') auditFixes += 1;
    if (row.verdict === 'uncertain') auditUncertain += 1;
  }
  if (auditRows.length !== expectedAuditRecords || auditFixes || auditUncertain) {
    throw new Error(`STRUCTURED_ARCHIVE_AUDIT_REVIEW_REQUIRED:${auditRows.length}/${expectedAuditRecords}:fix=${auditFixes}:uncertain=${auditUncertain}`);
  }

  }
  const digest = await sha256(source);
  const auditDigest = allowUnaudited ? null : createHash('sha256').update(auditText).digest('hex');
  const auditStat = allowUnaudited ? null : await stat(auditResults);
  const manifest = {
    schema_version: 2,
    status: allowUnaudited ? 'quality-verified-unaudited' : 'quality-and-ox-audited',
    release_channel: allowUnaudited ? 'v1-unaudited' : 'audited',
    ready_at: new Date().toISOString(),
    structure_version: expectedVersion,
    records: expectedRecordCount,
    bytes: sourceStat.size,
    sha256: digest,
    input_file: source,
    finalize_report: finalizeFile,
    quality_report: qualityFile,
    quality_violation_total: 0,
    record_count_matches: true,
    audit_candidate_summary: allowUnaudited ? null : auditCandidateFile,
    audit_summary: allowUnaudited ? null : auditSummaryFile,
    audit_results: auditResults,
    audit_model: allowUnaudited ? null : auditSummary.model,
    audit_records: expectedAuditRecords,
    audit_fix_records: 0,
    audit_uncertain_records: 0,
    audit_results_bytes: auditStat ? auditStat.size : null,
    audit_results_sha256: auditDigest,
    coverage: quality.coverage,
    by_source: quality.by_source
  };
  await mkdir(path.dirname(resolvedOutput), { recursive: true });
  const temporary = `${resolvedOutput}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  if (existsSync(resolvedOutput)) await rm(resolvedOutput, { force: true });
  await rename(temporary, resolvedOutput);
  return { manifest: resolvedOutput, ...manifest };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const result = await promoteStructuredArchive({
    workDir: argValue('work-dir') || path.join(productRoot, '.runtime', 'archive-prestructure-full-v15'),
    allowUnaudited: process.argv.includes('--allow-unaudited'),
    expectedRecordCount: Number(argValue('expected-records') || expectedRecords),
    output: argValue('output') || path.join(productRoot, '.runtime', 'structured-archive-ready.json')
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
