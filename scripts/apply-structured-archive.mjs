import { createReadStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import pg from 'pg';
import { archiveBodyPartsFromDisease } from '../packages/domain/src/archiveKnowledge.ts';

/**
 * 구조화 산출물(finalize 결과)을 이미 적재된 공개 아카이브 행에 덮어씌운다.
 * 크롤 단계가 만든 행에는 직종·근속·요약이 비어 있어 검색이 걸리지 않으므로,
 * 이 스크립트가 생산자(구조화 파이프라인)와 소비자(아카이브 검색) 사이의 배선을 담당한다.
 */

const productRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL_REQUIRED');

function argValue(name) {
  const exact = `--${name}`;
  const inline = process.argv.find((value) => value.startsWith(`${exact}=`));
  if (inline) return inline.slice(exact.length + 1);
  const index = process.argv.indexOf(exact);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const inputFile = resolve(argValue('input') || join(productRoot, '.runtime', 'archive-db-v1', 'archive_structure.jsonl'));
const releaseLabel = argValue('release') || 'db-v1';
const batchSize = Math.max(1, Math.min(2000, Number(argValue('batch-size') || 500)));
const dryRun = process.argv.includes('--dry-run');

const text = (value, max = 1800) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const longText = (value, max = 48000) => String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max) || null;
const monthsOf = (value) => (Number.isInteger(value) && value >= 1 && value <= 960 ? value : null);
const monthList = (value) => (Array.isArray(value) ? [...new Set(value.filter((item) => Number.isInteger(item) && item >= 1 && item <= 960))] : []);

const pool = new pg.Pool({ connectionString, max: 4 });
const stats = { lines: 0, matched: 0, missing: 0, updated: 0, withOccupation: 0, withTenure: 0, withSummary: 0, withBodyPart: 0 };
const missingKeys = [];

async function flush(batch) {
  if (!batch.length || dryRun) {
    stats.matched += batch.length;
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('begin');
    for (const row of batch) {
      const result = await client.query(
        `update archive_item set
           -- 직종·근속·요약은 구조화 파이프라인이 유일한 출처다. 추출이 취소된 값은
           -- 옛 값을 남기지 않고 비워야 화면과 검색이 최신 판정을 따른다.
           summary = nullif($3,''),
           occupation = nullif($4,''),
           tenure_months = $5,
           tenure_month_values = $6::integer[],
           body_part = case
             when coalesce(array_length($10::text[],1),0) = 0 then body_part
             when body_part = any($10::text[]) then body_part
             else $10[1] end,
           decision_order = coalesce(nullif($7,''), decision_order),
           decision_reason = coalesce(nullif($8,''), decision_reason),
           source_payload = coalesce(source_payload,'{}'::jsonb) || $9::jsonb
         where source_layer='public' and source_type=$1 and source_id=$2`,
        [row.sourceType, row.sourceId, row.summary, row.occupation, row.tenureMonths, row.tenureMonthValues,
          row.decisionOrder, row.decisionReason, JSON.stringify(row.payload), row.bodyParts]
      );
      if (result.rowCount > 0) {
        stats.matched += 1;
        stats.updated += result.rowCount;
      } else {
        stats.missing += 1;
        if (missingKeys.length < 20) missingKeys.push(`${row.sourceType}:${row.sourceId}`);
      }
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

const input = readline.createInterface({ input: createReadStream(inputFile, { encoding: 'utf8' }), crlfDelay: Infinity });
let batch = [];
for await (const line of input) {
  if (!line.trim()) continue;
  let record;
  try { record = JSON.parse(line); } catch { continue; }
  stats.lines += 1;
  const sourceType = text(record.source, 80);
  const rawId = text(record.source_id, 180);
  if (!sourceType || !rawId) continue;
  const summary = text(record.summary, 2400);
  const occupation = text(record.occupation, 300);
  const tenureMonths = monthsOf(record.tenure_months);
  if (occupation) stats.withOccupation += 1;
  if (tenureMonths) stats.withTenure += 1;
  if (summary) stats.withSummary += 1;
  const bodyParts = archiveBodyPartsFromDisease(record.disease_name_ko ?? record.disease_name);
  if (bodyParts.length) stats.withBodyPart += 1;
  batch.push({
    sourceType,
    // 적재 시점에 아카이브는 "source:id" 형태의 결합 키를 쓴다.
    sourceId: `${sourceType}:${rawId}`,
    summary,
    occupation,
    tenureMonths,
    tenureMonthValues: monthList(record.tenure_month_values),
    bodyParts,
    decisionOrder: longText(record.decision_order, 6000),
    decisionReason: longText(record.decision_reason, 48000),
    payload: {
      structure_version: record.structure_version ?? null,
      structure_release: releaseLabel,
      structured_at: record.structured_at ?? null,
      occupation: occupation,
      tenure_text: text(record.tenure_text, 200),
      tenure_band: text(record.tenure_band, 60),
      tenure_kind: text(record.tenure_kind, 60),
      occupation_confidence: text(record.occupation_confidence, 20),
      tenure_confidence: text(record.tenure_confidence, 20),
      disease_name: text(record.disease_name, 400),
      disease_name_ko: text(record.disease_name_ko, 400),
      disease_profile: record.disease_profile ?? null,
      work_profile: record.work_profile ?? null,
      extraction_warnings: Array.isArray(record.extraction_warnings) ? record.extraction_warnings.slice(0, 40) : []
    }
  });
  if (batch.length >= batchSize) {
    await flush(batch);
    batch = [];
    if (stats.lines % 5000 === 0) process.stdout.write(`applied ${stats.matched}/${stats.lines}\n`);
  }
}
await flush(batch);
await pool.end();

process.stdout.write(`${JSON.stringify({ input_file: inputFile, release: releaseLabel, dry_run: dryRun, ...stats, missing_examples: missingKeys })}\n`);
if (stats.missing > 0 && !dryRun) process.exitCode = 0;
