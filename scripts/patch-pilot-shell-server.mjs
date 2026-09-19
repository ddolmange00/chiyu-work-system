import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const argValue=(name)=>{const index=process.argv.indexOf(`--${name}`);return index>=0?process.argv[index+1]:undefined};
const basePath=path.resolve(argValue('base')??'');
const currentPath=path.resolve(argValue('current')??'');
const outputPath=path.resolve(argValue('output')??'');
if(!argValue('base')||!argValue('current')||!argValue('output'))throw new Error('USAGE: --base <0.5.1 app.js> --current <0.5.2 app.js> --output <staged app.js>');

const [base,current]=await Promise.all([readFile(basePath,'utf8'),readFile(currentPath,'utf8')]);
const sliceBetween=(source,start,end)=>{const from=source.indexOf(start);const to=source.indexOf(end,from+start.length);if(from<0||to<0)throw new Error(`PATCH_ANCHOR_NOT_FOUND:${start}`);return source.slice(from,to)};
const occurrenceCount=(source,value)=>source.split(value).length-1;
const insertBefore=(source,anchor,value)=>{if(occurrenceCount(source,anchor)!==1)throw new Error(`PATCH_ANCHOR_COUNT:${anchor}:${occurrenceCount(source,anchor)}`);return source.replace(anchor,`${value}${anchor}`)};

let patched=base;
const contractsImport=/import \{ ([^}]+) \} from '@chiyu\/contracts';/;
const importMatch=contractsImport.exec(patched);
if(!importMatch)throw new Error('CONTRACT_IMPORT_NOT_FOUND');
const contractNames=new Set(importMatch[1].split(',').map(value=>value.trim()).filter(Boolean));
for(const name of ['DeleteRecordSchema','UpdateCaseSchema','UpdateInquirySchema'])contractNames.add(name);
patched=patched.replace(contractsImport,`import { ${[...contractNames].sort().join(', ')} } from '@chiyu/contracts';`);

const inquiryRoutes=sliceBetween(current,"    app.patch('/v1/inquiries/:id'","    app.patch('/v1/inquiries/:id/status'");
patched=insertBefore(patched,"    app.patch('/v1/inquiries/:id/status'",inquiryRoutes);
const caseRoutes=sliceBetween(current,"    app.patch('/v1/cases/:id'","    app.post('/v1/cases/:id/form-submissions'");
patched=insertBefore(patched,"    app.post('/v1/cases/:id/form-submissions'",caseRoutes);

patched=patched.replace("'GET,POST,PATCH,OPTIONS'","'GET,POST,PATCH,DELETE,OPTIONS'");
for(const route of ["app.patch('/v1/inquiries/:id'","app.delete('/v1/inquiries/:id'","app.patch('/v1/cases/:id'","app.delete('/v1/cases/:id'"]){if(occurrenceCount(patched,route)!==1)throw new Error(`PATCHED_ROUTE_COUNT:${route}:${occurrenceCount(patched,route)}`)}
if(!patched.includes("'GET,POST,PATCH,DELETE,OPTIONS'"))throw new Error('DELETE_CORS_METHOD_NOT_ADDED');
for(const archiveChange of ['archive_content_search','tenure_month_values'])if(patched.includes(archiveChange))throw new Error(`ARCHIVE_RUNTIME_CHANGED:${archiveChange}`);
await writeFile(outputPath,patched,'utf8');
process.stdout.write(JSON.stringify({ready:true,baseBytes:Buffer.byteLength(base),patchedBytes:Buffer.byteLength(patched),recordRoutes:4,archiveRuntime:'preserved-0.5.1'})+'\n');
