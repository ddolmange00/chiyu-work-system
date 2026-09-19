const ARCHIVE_COLUMNS=[
  'office_id','source_layer','source_type','source_id','title','summary','disease_id','body_part','outcome','reason_codes','reviewed','sensitivity_tier',
  'source_url','case_no','decided_on','court','benefit_type','license','collected_at','decision_order','decision_reason','legal_citations','content_status','content_hash',
  'occupation','tenure_months','tenure_month_values','source_payload'
];

const STRUCTURED_PAYLOAD_KEYS=[
  'source_title','disease_name','disease_name_ko','disease_type','disease_group','disease_profile','claimant_name_status',
  'occupation','tenure_band','tenure_text','tenure_months','tenure_month_values','tenure_kind','occupation_confidence','tenure_confidence',
  'document_sections','major_content_text','work_profile','extraction_warnings','structure_version','structured_at','structure_origin','document_type',
  'source_content_hash','source_bytes','fetch_status','source_http_status'
];

export function buildArchiveUpsert(rows){
  if(!Array.isArray(rows)||!rows.length)return null;
  const values=[];
  const tuples=rows.map((row,rowIndex)=>`(${ARCHIVE_COLUMNS.map((column,columnIndex)=>{
    values.push(column==='source_payload'?JSON.stringify(row[column]):row[column]);
    return`$${rowIndex*ARCHIVE_COLUMNS.length+columnIndex+1}${column==='source_payload'?'::jsonb':''}`;
  }).join(',')})`);
  const incomingCurrent=`excluded.source_payload->>'structure_version'='source-parse-v15'`;
  const clearedPayload=`archive_item.source_payload-array[${STRUCTURED_PAYLOAD_KEYS.map(key=>`'${key}'`).join(',')}]::text[]`;
  const sql=`insert into archive_item(${ARCHIVE_COLUMNS.join(',')}) values ${tuples.join(',')}
    on conflict(source_layer,source_id) do update set title=case when ${incomingCurrent} then excluded.title when length(excluded.title)>length(archive_item.title) then excluded.title else archive_item.title end,
    summary=case when length(excluded.summary)>length(archive_item.summary) then excluded.summary else archive_item.summary end,disease_id=coalesce(excluded.disease_id,archive_item.disease_id),
    body_part=coalesce(excluded.body_part,archive_item.body_part),outcome=coalesce(excluded.outcome,archive_item.outcome),
    reason_codes=case when ${incomingCurrent} then excluded.reason_codes else array(select distinct code from unnest(archive_item.reason_codes||excluded.reason_codes) code) end,
    reviewed=archive_item.reviewed or excluded.reviewed,
    source_url=coalesce(excluded.source_url,archive_item.source_url),case_no=coalesce(excluded.case_no,archive_item.case_no),decided_on=coalesce(excluded.decided_on,archive_item.decided_on),court=coalesce(excluded.court,archive_item.court),
    benefit_type=coalesce(excluded.benefit_type,archive_item.benefit_type),license=coalesce(excluded.license,archive_item.license),collected_at=coalesce(excluded.collected_at,archive_item.collected_at),
    decision_order=case when ${incomingCurrent} then excluded.decision_order else coalesce(excluded.decision_order,archive_item.decision_order) end,
    decision_reason=case when ${incomingCurrent} then excluded.decision_reason else coalesce(excluded.decision_reason,archive_item.decision_reason) end,
    legal_citations=case when ${incomingCurrent} then excluded.legal_citations when cardinality(excluded.legal_citations)>0 then excluded.legal_citations else archive_item.legal_citations end,
    content_status=case when archive_item.reviewed then 'human_reviewed' when ${incomingCurrent} then excluded.content_status when archive_item.content_status in ('human_reviewed','source_extracted') then archive_item.content_status else excluded.content_status end,
    content_hash=excluded.content_hash,
    occupation=case when ${incomingCurrent} then excluded.occupation else coalesce(excluded.occupation,archive_item.occupation) end,
    tenure_months=case when ${incomingCurrent} then excluded.tenure_months else coalesce(excluded.tenure_months,archive_item.tenure_months) end,
    tenure_month_values=case when ${incomingCurrent} then excluded.tenure_month_values when cardinality(excluded.tenure_month_values)>0 then excluded.tenure_month_values else archive_item.tenure_month_values end,
    source_payload=case when ${incomingCurrent} then (${clearedPayload})||jsonb_strip_nulls(excluded.source_payload) else archive_item.source_payload||jsonb_strip_nulls(excluded.source_payload) end`;
  return{sql,values};
}

export async function insertArchiveBatch(client,rows){
  const query=buildArchiveUpsert(rows);if(query)await client.query(query.sql,query.values);
}

export const publicArchiveImportContract={columns:[...ARCHIVE_COLUMNS],structuredPayloadKeys:[...STRUCTURED_PAYLOAD_KEYS]};
