import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const filename = path.resolve(process.argv[2] || '.runtime/local/public-archive.sqlite3');
const db = new DatabaseSync(filename, { readOnly: true });
const one = (sql) => db.prepare(sql).get();
const all = (sql) => db.prepare(sql).all();

try {
  const result = {
    filename,
    quickCheck: one('PRAGMA quick_check').quick_check,
    counts: one(`SELECT
      count(*) AS total,
      count(tenure_text) AS tenure_text,
      count(tenure_band) AS tenure_band,
      count(tenure_months) AS tenure_months,
      sum(CASE WHEN json_array_length(tenure_month_values_json)>0 THEN 1 ELSE 0 END) AS month_values,
      sum(CASE WHEN json_array_length(json_extract(work_profile_json, '$.tenureCandidates'))>0 THEN 1 ELSE 0 END) AS profile_candidates,
      sum(CASE WHEN tenure_text IS NULL AND json_array_length(json_extract(work_profile_json, '$.tenureCandidates'))>0 THEN 1 ELSE 0 END) AS candidates_without_primary,
      sum(CASE WHEN tenure_text IS NULL AND (decision_reason LIKE '%년%' OR decision_reason LIKE '%개월%') THEN 1 ELSE 0 END) AS unparsed_duration_text
      FROM archive_item`),
    bySource: all(`SELECT source_type,count(*) AS total,count(tenure_text) AS parsed,
      sum(CASE WHEN tenure_text IS NULL AND (decision_reason LIKE '%년%' OR decision_reason LIKE '%개월%') THEN 1 ELSE 0 END) AS unparsed
      FROM archive_item GROUP BY source_type ORDER BY total DESC`),
    bands: all(`SELECT tenure_band,count(*) AS count FROM archive_item
      WHERE tenure_band IS NOT NULL GROUP BY tenure_band ORDER BY count DESC`),
    candidateSamples: all(`SELECT source_id,title,tenure_text,tenure_band,tenure_month_values_json,
      json_extract(work_profile_json, '$.tenureText') AS profile_text,
      json_extract(work_profile_json, '$.tenureMonths') AS profile_months,
      json_extract(work_profile_json, '$.tenureCandidates[0].text') AS candidate_text,
      json_extract(work_profile_json, '$.tenureCandidates[0].months') AS candidate_months
      FROM archive_item WHERE json_array_length(json_extract(work_profile_json, '$.tenureCandidates'))>0 LIMIT 10`),
    missingSamples: all(`SELECT source_id,title,substr(decision_reason,1,500) AS reason
      FROM archive_item WHERE tenure_text IS NULL AND (decision_reason LIKE '%년%' OR decision_reason LIKE '%개월%') LIMIT 10`)
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} finally {
  db.close();
}
