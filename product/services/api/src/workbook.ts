import * as XLSX from 'xlsx';

export type LegacyWorkbookRow = {
  sheetName:string; rowNumber:number; displayName:string; phone:string; rrn:string;
  caseReference:string; caseTitle:string; diseaseId:string; source:string; contractDate:string|null;
  headers:string[];
  agencyStage:string; columns:Array<{index:number;header:string;value:string|number|boolean|null}>;
  errors:string[];
};

const sheetMeta:Record<string,{headerRow:number;diseaseId:string}>={
  '난청':{headerRow:6,diseaseId:'hl'},'근골격계':{headerRow:5,diseaseId:'msk'},
  '진폐최초':{headerRow:5,diseaseId:'pneu'},'COPD':{headerRow:5,diseaseId:'copd'},
  '직업성 암':{headerRow:5,diseaseId:'ca'},'기타':{headerRow:5,diseaseId:'acc'}
};

const cleanHeader=(value:unknown)=>String(value??'').replace(/[\s·/]+/g,'').trim();
const cleanPhone=(value:unknown)=>String(value??'').replace(/\D/g,'');
const displayValue=(value:unknown):string|number|boolean|null=>{
  if(value===undefined||value===null||value==='')return null;
  if(value instanceof Date)return value.toISOString().slice(0,10);
  if(typeof value==='number'||typeof value==='boolean')return value;
  return String(value).trim();
};
const dateValue=(value:unknown):string|null=>{
  if(value instanceof Date&&!Number.isNaN(value.valueOf()))return value.toISOString().slice(0,10);
  if(typeof value==='number'){const parsed=XLSX.SSF.parse_date_code(value);if(parsed)return `${parsed.y}-${String(parsed.m).padStart(2,'0')}-${String(parsed.d).padStart(2,'0')}`;}
  const raw=String(value??'').trim().replace(/[./]/g,'-').replace(/-+$/,'');
  const match=raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(!match)return null;
  const[,year,month,day]=match;if(!year||!month||!day)return null;
  return`${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`;
};

function findColumn(headers:unknown[],...aliases:string[]):number{
  const normalized=headers.map(cleanHeader);return normalized.findIndex((header)=>aliases.some((alias)=>header===cleanHeader(alias)||header.includes(cleanHeader(alias))));
}

export function parseLegacyWorkbook(bytes:Uint8Array):{rows:LegacyWorkbookRow[];sheetSummary:Array<{sheet:string;rows:number;ready:number;invalid:number}>}{
  const workbook=XLSX.read(bytes,{type:'array',cellDates:true,cellFormula:false,cellHTML:false,bookVBA:false,dense:true});
  const rows:LegacyWorkbookRow[]=[];const sheetSummary=[];const diagnostics:Array<{sheet:string;found:boolean;matrixRows:number;headerCells:number}>=[];
  for(const [sheetName,meta] of Object.entries(sheetMeta)){
    const sheet=workbook.Sheets[sheetName];if(!sheet){sheetSummary.push({sheet:sheetName,rows:0,ready:0,invalid:1});diagnostics.push({sheet:sheetName,found:false,matrixRows:0,headerCells:0});continue;}
    // Keep physical row indexes: the supplied workbook intentionally has blank title rows above each header.
    const matrix=XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,raw:true,defval:null,blankrows:true});
    const headers=matrix[meta.headerRow-1]??[];
    diagnostics.push({sheet:sheetName,found:true,matrixRows:matrix.length,headerCells:headers.filter((value)=>value!==null&&value!==undefined&&value!=='').length});
    const nameIndex=findColumn(headers,'성명','재해자명');const phoneIndex=findColumn(headers,'연락처');
    const rrnIndex=findColumn(headers,'주민번호');const referenceIndex=findColumn(headers,'연번');
    const caseKindIndex=findColumn(headers,'사건종류','사건명');const sourceIndex=findColumn(headers,'영업경로');
    const contractIndex=findColumn(headers,'약정일자');const stageIndex=findColumn(headers,'진행상황','진행경과');
    let sheetRows=0;let ready=0;let invalid=0;
    for(let index=meta.headerRow;index<matrix.length;index++){
      const values=matrix[index]??[];const displayName=String(values[nameIndex]??'').trim();const phone=cleanPhone(values[phoneIndex]);
      const reference=String(values[referenceIndex]??'').trim();if(!displayName&&!phone&&!reference)continue;
      const rrn=String(values[rrnIndex]??'').replace(/\s/g,'').trim();const errors:string[]=[];
      if(!displayName)errors.push('성명 누락');if(!/^0\d{8,10}$/.test(phone))errors.push('연락처 형식 오류');
      if(rrn)errors.push('주민번호가 있는 행은 데스크톱 B1 봉투가 필요합니다.');
      const physicalHeaders=headers.map((header)=>String(header??'').trim()).filter(Boolean);
      const columns=headers.map((header,columnIndex)=>({index:columnIndex+1,header:String(header??'').trim(),value:displayValue(values[columnIndex])})).filter((column)=>column.header&&column.value!==null);
      rows.push({sheetName,rowNumber:index+1,displayName,phone,rrn,caseReference:reference,
        caseTitle:String(values[caseKindIndex]??`${sheetName} ${reference||'사건'}`).trim(),diseaseId:meta.diseaseId,
        source:String(values[sourceIndex]??'기타').trim()||'기타',contractDate:dateValue(values[contractIndex]),
        headers:physicalHeaders,
        agencyStage:String(values[stageIndex]??'약정완료').trim()||'약정완료',columns,errors});
      sheetRows++;if(errors.length)invalid++;else ready++;
    }
    sheetSummary.push({sheet:sheetName,rows:sheetRows,ready,invalid});
  }
  if(!rows.length)throw new Error(`NO_IMPORTABLE_ROWS:${JSON.stringify({sheetNames:workbook.SheetNames,diagnostics})}`);
  return {rows,sheetSummary};
}

export function maskImportPreview(row:LegacyWorkbookRow){
  const chars=[...row.displayName];const name=chars.length>1?`${chars[0]}${'○'.repeat(chars.length-1)}`:'○';
  return {sheet:row.sheetName,rowNumber:row.rowNumber,displayName:name,phone:`010-****-${row.phone.slice(-4)}`,
    caseReference:row.caseReference,caseTitle:row.caseTitle,diseaseId:row.diseaseId,stage:row.agencyStage,errors:row.errors};
}
