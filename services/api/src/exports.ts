import * as XLSX from 'xlsx';

const safeCell=(value:unknown)=>{const text=String(value??'');return /^[=+\-@]/.test(text)?`'${text}`:text};
const csvCell=(value:unknown)=>{const text=safeCell(value);return /[",\r\n]/.test(text)?`"${text.replace(/"/g,'""')}"`:text};

export function toCsv(rows:Record<string,unknown>[],headers:string[]):Buffer{
  const lines=[headers.map(csvCell).join(','),...rows.map((row)=>headers.map((header)=>csvCell(row[header])).join(','))];
  return Buffer.from(`\uFEFF${lines.join('\r\n')}`,'utf8');
}

export function toWorkbook(sheets:Array<{name:string;rows:Record<string,unknown>[];headers:string[]}>):Buffer{
  const workbook=XLSX.utils.book_new();
  for(const sheet of sheets){
    const rows=sheet.rows.map((row)=>Object.fromEntries(sheet.headers.map((header)=>[header,safeCell(row[header])])));
    const worksheet=XLSX.utils.json_to_sheet(rows,{header:sheet.headers});worksheet['!cols']=sheet.headers.map((header)=>({wch:Math.min(38,Math.max(12,[header,...rows.map((row)=>String(row[header]??''))].reduce((max,value)=>Math.max(max,value.length),0)+2))}));
    XLSX.utils.book_append_sheet(workbook,worksheet,sheet.name.replace(/[\\/?*\[\]:]/g,' ').slice(0,31)||'자료');
  }
  return Buffer.from(XLSX.write(workbook,{type:'buffer',bookType:'xlsx',compression:true,cellDates:true}));
}

export function exportPayload(filename:string,mime:string,bytes:Buffer){return{filename,mime,base64:bytes.toString('base64'),size:bytes.length};}
