import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {extractArchiveDocumentSections,lawOpenDataJsonToArchiveHtml,parseArchiveDecisionHtml} from '../packages/domain/src/archiveKnowledge.ts';

function valueOf(flag:string):string|null{const index=process.argv.indexOf(flag);return index>=0?process.argv[index+1]??null:null;}
const fileValue=valueOf('--file')??process.argv[2]??'';if(!fileValue)throw new Error('ARCHIVE_PROBE_FILE_REQUIRED');
const file=resolve(fileValue);
const lawKind=valueOf('--law-kind');if(lawKind!==null&&lawKind!=='prec'&&lawKind!=='iaciac')throw new Error('ARCHIVE_PROBE_LAW_KIND_INVALID');
const decidedOn=valueOf('--decided-on');
const raw=await readFile(file,'utf8');
const html=lawKind===null?raw:lawOpenDataJsonToArchiveHtml(raw,lawKind);
const parsed=parseArchiveDecisionHtml(html,null,{decidedOn});
process.stdout.write(`${JSON.stringify({documentType:parsed.documentType,decidedOn:parsed.decidedOn,diseaseName:parsed.diseaseProfile.diseaseName,koreanDiseaseName:parsed.diseaseProfile.koreanDiseaseName,diseaseCandidates:parsed.diseaseProfile.candidates,occupation:parsed.occupation,tenureText:parsed.tenureText,tenureMonths:parsed.workProfile.tenureMonths,tenureKind:parsed.workProfile.tenureKind,occupationEvidence:parsed.workProfile.occupationEvidence,tenureEvidence:parsed.workProfile.tenureEvidence,employmentHistory:parsed.workProfile.employmentHistory,tenureCandidates:parsed.workProfile.tenureCandidates,warnings:parsed.extractionWarnings,...(process.argv.includes('--include-sections')?{sections:extractArchiveDocumentSections(html)}:{})},null,2)}\n`);
