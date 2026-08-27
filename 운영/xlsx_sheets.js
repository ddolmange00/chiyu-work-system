/* xlsx → { 시트명: [ {열이름: 값} ] }. 설치판 Node(zlib)만 쓴다. */
const zlib = require('node:zlib');

function unzip(buf) {
  const files = {};
  const b = Buffer.from(buf);
  let i = 0;
  while (i + 30 <= b.length) {
    if (b.readUInt32LE(i) !== 0x04034b50) break;
    const method = b.readUInt16LE(i + 8);
    const comp = b.readUInt32LE(i + 18);
    const raw = b.readUInt32LE(i + 22);
    const nameLen = b.readUInt16LE(i + 26);
    const extraLen = b.readUInt16LE(i + 28);
    const name = b.slice(i + 30, i + 30 + nameLen).toString('utf8');
    const start = i + 30 + nameLen + extraLen;
    const chunk = b.slice(start, start + comp);
    let data;
    if (method === 0) data = chunk;
    else if (method === 8) data = zlib.inflateRawSync(chunk);
    else throw new Error('지원하지 않는 zip 압축: ' + method);
    files[name] = data;
    i = start + comp;
  }
  return files;
}

function xmlAttr(tag, name) {
  const m = tag.match(new RegExp(name + '="([^"]*)"'));
  return m ? m[1] : '';
}
function decodeXml(s) {
  return String(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}
function parseSharedStrings(xml) {
  const out = [];
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml))) {
    const inner = m[1];
    const texts = [];
    const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(inner))) texts.push(decodeXml(t[1]));
    out.push(texts.join(''));
  }
  return out;
}
function colRow(ref) {
  const m = String(ref).match(/^([A-Z]+)(\d+)$/);
  if (!m) return { col: 0, row: 0 };
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(m[2]) };
}
function parseSheet(xml, strings) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const cells = {};
    const cRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let cm;
    while ((cm = cRe.exec(rm[1]))) {
      const attrs = cm[1] || cm[3] || '';
      const body = cm[2] || '';
      const r = xmlAttr(' ' + attrs, 'r');
      const t = xmlAttr(' ' + attrs, 't');
      const vMatch = body.match(/<v[^>]*>([\s\S]*?)<\/v>/);
      const isMatch = body.match(/<is[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/);
      let val = '';
      if (isMatch) val = decodeXml(isMatch[1]);
      else if (vMatch) {
        const raw = decodeXml(vMatch[1]);
        if (t === 's') val = strings[Number(raw)] || '';
        else if (t === 'b') val = raw === '1' ? 'TRUE' : 'FALSE';
        else if (raw !== '' && !Number.isNaN(Number(raw)) && t !== 'str') {
          const n = Number(raw);
          val = Number.isInteger(n) ? n : n;
        } else val = raw;
      }
      const pos = colRow(r);
      cells[pos.col] = val;
    }
    rows.push(cells);
  }
  if (!rows.length) return [];
  const header = rows[0];
  const maxCol = Math.max(0, ...Object.keys(header).map(Number));
  const names = [];
  for (let c = 0; c <= maxCol; c++) names[c] = String(header[c] ?? '').trim() || ('열' + (c + 1));
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const obj = {};
    let any = false;
    for (let c = 0; c <= maxCol; c++) {
      const v = rows[i][c];
      if (v == null || v === '') continue;
      obj[names[c]] = v;
      any = true;
    }
    if (any) out.push(obj);
  }
  return out;
}

function parseXlsxBuffer(buf) {
  const files = unzip(buf);
  const wb = (files['xl/workbook.xml'] || files['xl\\workbook.xml'] || '').toString('utf8');
  const rels = (files['xl/_rels/workbook.xml.rels'] || files['xl\\_rels\\workbook.xml.rels'] || '').toString('utf8');
  const ssXml = (files['xl/sharedStrings.xml'] || files['xl\\sharedStrings.xml'] || '').toString('utf8');
  const strings = ssXml ? parseSharedStrings(ssXml) : [];
  const relMap = {};
  rels.replace(/<Relationship\b([^>]*)\/?>/g, (_, attrs) => {
    relMap[xmlAttr(' ' + attrs, 'Id')] = xmlAttr(' ' + attrs, 'Target');
  });
  const sheets = {};
  wb.replace(/<sheet\b([^>]*)\/?>/g, (_, attrs) => {
    const name = xmlAttr(' ' + attrs, 'name');
    const rid = xmlAttr(' ' + attrs, 'r:id') || xmlAttr(' ' + attrs, 'id');
    let target = relMap[rid] || '';
    if (target.startsWith('/')) target = target.slice(1);
    if (target && !target.startsWith('xl/')) target = 'xl/' + target.replace(/^\.\.\//, '');
    const xml = (files[target] || files[target.replace(/\//g, '\\')] || Buffer.alloc(0)).toString('utf8');
    sheets[name] = parseSheet(xml, strings);
  });
  return sheets;
}

module.exports = { parseXlsxBuffer };
