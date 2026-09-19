import { HEADER_XML } from './hwpxHeader.js';
import type { FilledDocument } from './caseDocuments.js';

/* ──────────────────────────────────────────────────────────────
   HWPX 생성기 — 입력값으로 실제 한글 문서 파일을 만든다.
   의존성 없이 동작한다. ZIP 무압축 저장 + HWPX XML 조립까지 손으로 한다.

   검증 기준: python-hwpx blank 템플릿 골격 재사용
   (mimetype 첫 엔트리·container·content.hpf·header·section).
   header.xml은 검증된 blank 원본 + 공문서용 정의 6종
   (제목 21pt·중간 11pt·가운데/오른쪽 정렬·실선 테두리·회색 바탕).
   표는 병합 셀 없이 격자로만 짜서 스키마 위험을 피한다.

   DOM을 쓰지 않는다. 다운로드는 호출 측(브라우저)이 맡는다.
   ────────────────────────────────────────────────────────────── */

/* ── 단위: HWPUNIT (1/7200인치). A4 59528×84186, 여백 좌우 18mm ── */
const PAGE_WIDTH = 59528;
const MARGIN_SIDE = 5103;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_SIDE * 2;

const NS =
  'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" ' +
  'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" ' +
  'xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" ' +
  'xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" ' +
  'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" ' +
  'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" ' +
  'xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" ' +
  'xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" ' +
  'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" ' +
  'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:opf="http://www.idpf.org/2007/opf/" ' +
  'xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" ' +
  'xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" ' +
  'xmlns:epub="http://www.idpf.org/2007/ops" ' +
  'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';

const SEC_PR =
  '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" ' +
  'tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" ' +
  'textVerticalWidthHead="0" masterPageCnt="0">' +
  '<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>' +
  '<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>' +
  '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" ' +
  'border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>' +
  '<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>' +
  '<hp:pagePr landscape="WIDELY" width="59528" height="84186" gutterType="LEFT_ONLY">' +
  '<hp:margin header="4252" footer="4252" gutter="0" left="5103" right="5103" top="4252" bottom="4252"/>' +
  '</hp:pagePr>' +
  '<hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/>' +
  '<hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/>' +
  '<hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/>' +
  '<hp:numbering type="CONTINUOUS" newNum="1"/>' +
  '<hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>' +
  '<hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/>' +
  '<hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/>' +
  '<hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/>' +
  '<hp:numbering type="CONTINUOUS" newNum="1"/>' +
  '<hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>' +
  '</hp:secPr>';

const COL_CTRL =
  '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';

/** 글자 모양: 0 본문 10pt · 2 작은글 9pt · 100 제목 21pt · 101 표머리 11pt */
export type HChar = 0 | 2 | 100 | 101;
/** 문단 모양: 0 양쪽정렬 · 11 왼쪽 · 100 가운데 · 101 오른쪽 */
export type HPara = 0 | 11 | 100 | 101;

export type HCell = {
  text: string[];
  header?: boolean;
  align?: HPara;
  char?: HChar;
};
export type HTable = { widths: number[]; rows: HCell[][] };
export type HBlock =
  | { para: string[]; align?: HPara; char?: HChar; pageBreak?: boolean }
  | { table: HTable };

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

let uid = 1000;
const nextId = () => ++uid;

function paraXml(lines: string[], align: HPara = 0, char: HChar = 0, pageBreak = false): string {
  const id = nextId();
  const runs = lines.length
    ? lines.map((line) => `<hp:run charPrIDRef="${char}"><hp:t>${esc(line)}</hp:t></hp:run>`).join('')
    : `<hp:run charPrIDRef="${char}"><hp:t/></hp:run>`;
  return `<hp:p id="${id}" paraPrIDRef="${align}" styleIDRef="0" pageBreak="${pageBreak ? 1 : 0}" ` +
    `columnBreak="0" merged="0">${runs}</hp:p>`;
}

function tableXml(table: HTable): string {
  const id = nextId();
  const colCnt = table.widths.length;
  const rowCnt = table.rows.length;
  const rows = table.rows.map((row, r) => {
    const cells = row.map((cell, c) => {
      const cellId = nextId();
      const align = cell.align ?? (cell.header ? 100 : 11);
      const char: HChar = cell.char ?? (cell.header ? 101 : 0);
      const paras = cell.text.length
        ? cell.text.map((line) => paraXml([line], align, char)).join('')
        : paraXml([], align, char);
      return `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="1" ` +
        `borderFillIDRef="${cell.header ? 101 : 100}">` +
        `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" ` +
        `linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
        `${paras}</hp:subList>` +
        `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/>` +
        `<hp:cellSpan colSpan="1" rowSpan="1"/>` +
        `<hp:cellSz width="${table.widths[c]}" height="1400"/>` +
        `<hp:cellMargin left="0" right="0" top="0" bottom="0"/>` +
        `</hp:tc>`;
    }).join('');
    return `<hp:tr>${cells}</hp:tr>`;
  }).join('');
  const height = rowCnt * 1400;
  return `<hp:p id="${nextId()}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">` +
    `<hp:run charPrIDRef="0">` +
    `<hp:tbl id="${id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" ` +
    `lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rowCnt}" colCnt="${colCnt}" ` +
    `cellSpacing="0" borderFillIDRef="100" noAdjust="0">` +
    `<hp:sz width="${CONTENT_WIDTH}" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" ` +
    `vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
    `<hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
    `${rows}</hp:tbl></hp:run></hp:p>`;
}

function sectionXml(blocks: HBlock[]): string {
  const head =
    `<hp:p id="1" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">` +
    `<hp:run charPrIDRef="0">${SEC_PR}${COL_CTRL}</hp:run>` +
    `<hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p>`;
  const body = blocks.map((block) => {
    if ('table' in block) return tableXml(block.table);
    return paraXml(block.para, block.align ?? 0, block.char ?? 0, block.pageBreak ?? false);
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>` +
    `<hs:sec ${NS}>${head}${body}</hs:sec>`;
}

/* ── ZIP 무압축 저장 ─────────────────────────────────────────── */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = (CRC_TABLE[(crc ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

function zipStore(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const push = (bytes: Uint8Array) => chunks.push(bytes);
  const u16 = (v: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; };
  const u32 = (v: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
  // MS-DOS 시간 (고정값이어도 된다)
  const dosTime = u16((10 << 11) | (9 << 5) | 10);
  const dosDate = u16(((2026 - 1980) << 9) | (9 << 5) | 10);

  for (const entry of entries) {
    const name = enc.encode(entry.name);
    const crc = crc32(entry.data);
    const len = entry.data.length;
    const local = concat(
      u32(0x04034b50), u16(20), u16(0x0800), u16(0),
      dosTime, dosDate, u32(crc), u32(len), u32(len),
      u16(name.length), u16(0), name
    );
    push(local);
    push(entry.data);
    central.push(concat(
      u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0),
      dosTime, dosDate, u32(crc), u32(len), u32(len),
      u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name
    ));
    offset += local.length + len;
  }
  const centralStart = offset;
  let centralLen = 0;
  for (const c of central) { push(c); centralLen += c.length; }
  push(concat(
    u32(0x06054b50), u16(0), u16(0),
    u16(entries.length), u16(entries.length),
    u32(centralLen), u32(centralStart), u16(0)
  ));
  return concat(...chunks);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/* ── 고정 파트 ───────────────────────────────────────────────── */
const CONTAINER_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>` +
  `<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" ` +
  `xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles>` +
  `<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>` +
  `<ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/>` +
  `</ocf:rootfiles></ocf:container>`;

const CONTAINER_RDF =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>` +
  `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
  `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" ` +
  `rdf:resource="Contents/header.xml"/></rdf:Description>` +
  `<rdf:Description rdf:about="Contents/header.xml">` +
  `<rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile"/></rdf:Description>` +
  `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" ` +
  `rdf:resource="Contents/section0.xml"/></rdf:Description>` +
  `<rdf:Description rdf:about="Contents/section0.xml">` +
  `<rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile"/></rdf:Description>` +
  `<rdf:Description rdf:about=""><rdf:type ` +
  `rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document"/></rdf:Description></rdf:RDF>`;

const MANIFEST_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>` +
  `<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`;

const SETTINGS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>` +
  `<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" ` +
  `xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0">` +
  `<ha:CaretPosition listIDRef="0" paraIDRef="0" pos="16"/></ha:HWPApplicationSetting>`;

const VERSION_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>` +
  `<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" ` +
  `tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" ` +
  `xmlVersion="1.5" application="Hancom Office Hangul" appVersion="13, 0, 0, 1408 WIN32LEWindows_10"/>`;

function contentHpf(title: string, now: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>` +
    `<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">` +
    `<opf:metadata><opf:title>${esc(title)}</opf:title><opf:language>ko</opf:language>` +
    `<opf:meta name="CreatedDate" content="text">${now}</opf:meta>` +
    `<opf:meta name="ModifiedDate" content="text">${now}</opf:meta></opf:metadata>` +
    `<opf:manifest>` +
    `<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>` +
    `<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>` +
    `<opf:item id="settings" href="settings.xml" media-type="application/xml"/>` +
    `<opf:item id="version" href="version.xml" media-type="application/xml"/>` +
    `</opf:manifest><opf:spine>` +
    `<opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/>` +
    `</opf:spine></opf:package>`;
}

/* ── 옛 화면 서식(FilledDocument) → HWPX 블록 ─────────────────────
   인쇄 미리보기(documentSheetHtml)와 같은 순서로 짠다:
   사건 이름 · 서식 제목 · 서식번호 · 절마다 「칸 이름 | 값」 표 · 제출처.
   서식이 여럿이면 서식마다 새 쪽에서 시작한다. */
export function filledDocumentsToBlocks(documents: FilledDocument[], caseTitle?: string): HBlock[] {
  const label = Math.round(CONTENT_WIDTH * 0.32);
  const blocks: HBlock[] = [];
  documents.forEach((document, index) => {
    if (index === 0 && caseTitle) blocks.push({ para: [caseTitle], align: 101, char: 2 });
    blocks.push({ para: [document.title], align: 100, char: 100, pageBreak: index > 0 });
    if (document.formNumber) blocks.push({ para: [document.formNumber], align: 100, char: 2 });
    for (const section of document.sections) {
      if (!section.fields.length) continue;
      blocks.push({ para: [section.heading], align: 11, char: 101 });
      blocks.push({ table: {
        widths: [label, CONTENT_WIDTH - label],
        rows: section.fields.map((field) => [
          { text: [field.label], header: true, align: 11 },
          { text: [field.value] }
        ])
      } });
    }
    if (document.submitTo) blocks.push({ para: [document.submitTo], align: 101, char: 0 });
  });
  return blocks;
}

/** 저장 통로(saveBase64)가 받는 모양으로. 큰 파일도 스택이 넘치지 않게 나눠 바꾼다 */
export function bytesToBase64(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/* ── 파일 조립 ───────────────────────────────────────────────── */
export function buildHwpx(title: string, blocks: HBlock[], now = new Date().toISOString()): Uint8Array {
  const section = sectionXml(blocks);
  const files: { name: string; data: Uint8Array }[] = [
    { name: 'mimetype', data: enc.encode('application/hwp+zip') },
    { name: 'META-INF/container.xml', data: enc.encode(CONTAINER_XML) },
    { name: 'META-INF/container.rdf', data: enc.encode(CONTAINER_RDF) },
    { name: 'META-INF/manifest.xml', data: enc.encode(MANIFEST_XML) },
    { name: 'Contents/content.hpf', data: enc.encode(contentHpf(title, now)) },
    { name: 'Contents/header.xml', data: enc.encode(HEADER_XML) },
    { name: 'Contents/section0.xml', data: enc.encode(section) },
    { name: 'settings.xml', data: enc.encode(SETTINGS_XML) },
    { name: 'version.xml', data: enc.encode(VERSION_XML) },
    { name: 'Preview/PrvText.txt', data: enc.encode(title + '\n') }
  ];
  return zipStore(files);
}

