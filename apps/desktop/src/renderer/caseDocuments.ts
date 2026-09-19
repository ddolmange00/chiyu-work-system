// 사건 정보로 관청 서식을 채운다.
//
// 서식 원본은 사무소가 준 「0. 직력자료 발급 서류.zip」 6종이고, 각 서식의 칸 이름과
// 사무소가 실제로 적어 온 값(관계·용도·수령방법 등)을 그대로 따른다. 여기서 서식을
// 새로 지어내지 않는다 — 없는 칸을 만들면 관청에서 반려된다.
//
// 만드는 것은 「채워진 글」이지 파일이 아니다. 요청은 "폼이 완성되어 복사할 수 있는 형태"다.

export type PersonInput = {
  name: string;
  phone: string;
  rrn: string;
  address: string;
};

export type AgentInput = PersonInput & {
  officeName: string;
  officePhone: string;
  officeFax: string;
};

export type DocumentInput = {
  victim: PersonInput;
  agent: AgentInput;
  comwelBranch: string;
};

/**
 * 사무소가 서식을 고치거나 새로 만들 때 쓰는 자리표시자.
 * 새 서식의 칸은 「무엇을 넣을 자리인가」로 정의한다. 값을 손으로 적어 두면
 * 사건마다 다시 고쳐야 하고, 결국 아무도 안 쓰게 된다.
 */
export const DOCUMENT_SOURCES = {
  text: '고정 문구',
  victimName: '재해자 성명',
  victimRrn: '재해자 주민등록번호',
  victimBirth: '재해자 생년월일',
  victimAddress: '재해자 주소',
  victimPhone: '재해자 연락처',
  agentName: '대리인 성명',
  agentRrn: '대리인 주민등록번호',
  agentAddress: '대리인 주소(사무소)',
  agentPhone: '대리인 연락처',
  officeName: '사무소 이름',
  officeFax: '사무소 팩스',
  comwelBranch: '근로복지공단 관할',
  today: '오늘 날짜'
} as const;
export type DocumentSource = keyof typeof DOCUMENT_SOURCES;

/** 기본 서식에 대한 사무소의 수정. 제목·근거·제출처 문구와 숨긴 칸을 담는다. */
export type DocumentOverride = {
  title?: string;
  formNumber?: string;
  submitTo?: string;
  hiddenFields?: string[];
  labels?: Record<string, string>;
};
/** 사무소가 새로 만든 서식. */
export type CustomDocument = {
  id: string;
  title: string;
  formNumber: string;
  submitTo: string;
  sections: { heading: string; fields: { label: string; source: DocumentSource; text?: string }[] }[];
};
export type DocumentSettings = { overrides?: Record<string, DocumentOverride>; custom?: CustomDocument[] };

export type DocumentField = { label: string; value: string; missing?: boolean };
export type DocumentSection = { heading: string; fields: DocumentField[] };
export type FilledDocument = {
  id: string;
  title: string;
  formNumber: string;
  submitTo: string;
  sections: DocumentSection[];
  missing: string[];
};

const MISSING = '(미입력)';

function present(value: string): string {
  const text = value.trim();
  return text || MISSING;
}

/** 주민등록번호 앞 7자리로 생년월일을 만든다. 7번째 자리가 세기를 가른다. */
export function birthDateFromRrn(rrn: string): string {
  const digits = rrn.replace(/\D/g, '');
  if (digits.length < 7) return '';
  const marker = digits[6]!;
  const century = '1256'.includes(marker) ? 1900 : '3478'.includes(marker) ? 2000 : '9'.includes(marker) ? 1800 : 0;
  if (!century) return '';
  const year = century + Number(digits.slice(0, 2));
  const month = digits.slice(2, 4); const day = digits.slice(4, 6);
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return '';
  return `${year}.${month}.${day}.`;
}

export function formatRrnValue(rrn: string): string {
  const digits = rrn.replace(/\D/g, '').slice(0, 13);
  return digits.length > 6 ? `${digits.slice(0, 6)}-${digits.slice(6)}` : digits;
}

function todayKorean(): string {
  const now = new Date();
  return `${now.getFullYear()}년 ${now.getMonth() + 1}월 ${now.getDate()}일`;
}

function field(label: string, value: string): DocumentField {
  const text = value.trim();
  return text ? { label, value: text } : { label, value: MISSING, missing: true };
}

function fixed(label: string, value: string): DocumentField {
  return { label, value };
}

export function fillCaseDocuments(input: DocumentInput, settings: DocumentSettings = {}): FilledDocument[] {
  const { victim, agent, comwelBranch } = input;
  const victimRrn = formatRrnValue(victim.rrn);
  const agentRrn = formatRrnValue(agent.rrn);
  const victimBirth = birthDateFromRrn(victim.rrn);
  const agentBirth = birthDateFromRrn(agent.rrn);
  const branch = comwelBranch.trim();
  const date = todayKorean();

  const documents: FilledDocument[] = [
    {
      id: 'comwel-certificate',
      title: '제증명발급신청서(근로자등·재해자용)',
      formNumber: '고용·산재보험 별지 제2호서식',
      submitTo: branch ? `근로복지공단 ${branch}장 귀하` : '근로복지공단 ○○지사장 귀하',
      sections: [
        {
          heading: '신청 구분',
          fields: [
            fixed('산재·고용보험 자격이력내역서', '1부 · [✔] 고용 · [✔] 전체 이력'),
            fixed('일용근로·단기노무제공내역', '[✔] 전체')
          ]
        },
        {
          heading: '신청인',
          fields: [
            field('성명', victim.name),
            field('주민등록번호', victimRrn),
            field('주소', agent.address),
            field('전화', agent.officePhone),
            fixed('관계', '[✔] 대리인[공인노무사]')
          ]
        },
        {
          heading: '용도·수령',
          fields: [
            fixed('용도', `[✔] 제출용(제출처: 근로복지공단${branch ? ` ${branch}` : ''})`),
            field('수령방법', agent.officeFax ? `[✔] 팩스(팩스번호: ${agent.officeFax})` : '')
          ]
        },
        {
          heading: '재해자',
          fields: [
            field('성명', victim.name),
            field('주민등록번호', victimRrn),
            field('연락처', victim.phone)
          ]
        },
        {
          heading: '작성',
          fields: [
            fixed('작성일', date),
            field('신청인', `${present(victim.name)} 대리인 공인노무사 ${present(agent.name)} (서명 또는 인)`)
          ]
        }
      ],
      missing: []
    },
    {
      id: 'info-disclosure-delegation',
      title: '정보공개 위임장',
      formNumber: '공공기관의 정보공개에 관한 법률 시행규칙 별지 제8호서식',
      submitTo: '정보공개 청구 기관 제출',
      sections: [
        {
          heading: '청구인(위임인)',
          fields: [
            field('성명', victim.name),
            field('주민등록번호', victimRrn),
            field('주소', victim.address)
          ]
        },
        {
          heading: '수임인',
          fields: [
            field('성명', agent.name ? `공인노무사 ${agent.name}` : ''),
            field('주민등록번호 등', agentRrn),
            field('주소', agent.officeName ? `${agent.address} ${agent.officeName}` : agent.address),
            field('위임인과의 관계', victim.name ? `${victim.name}의 대리인` : '')
          ]
        },
        {
          heading: '위임 내용',
          fields: [
            fixed('정보 내용', '정보공개청구에 관한 사항 일체'),
            fixed('작성일', date),
            field('위임인', `${present(victim.name)} (서명 또는 인)`)
          ]
        }
      ],
      missing: []
    },
    {
      id: 'nps-certificate',
      title: '국민연금 증명서 발급 신청서(가입자·수급자용)',
      formNumber: '국민연금법 시행규칙 별지 제1호의7서식',
      submitTo: '국민연금공단 ○○지사장 귀하',
      sections: [
        {
          heading: '신청인',
          fields: [
            field('성명', victim.name),
            field('주민등록번호', victimRrn),
            fixed('발급대상자와의 관계', '본인'),
            field('전화번호', victim.phone),
            field('주소', victim.address)
          ]
        },
        {
          heading: '발급대상자',
          fields: [
            field('성명', victim.name),
            field('주민등록번호', victimRrn),
            field('주소', victim.address)
          ]
        },
        {
          heading: '신청 내용',
          fields: [
            fixed('1. 국민연금 가입자 가입증명', '1통 · 전체'),
            fixed('2. 국민연금 가입자 가입내역 확인', '1통 · 전체'),
            fixed('3. 연금산정용가입내역확인서(개인)', '1통 · 전체')
          ]
        },
        {
          heading: '용도·수령',
          fields: [
            fixed('용도 및 목적', '[■] 제출용 · 제출처 근로복지공단'),
            field('수령방법', agent.officeFax ? `[■] 팩스(팩스번호: ${agent.officeFax}) · 전화번호 ${present(agent.officePhone)}` : '')
          ]
        },
        {
          heading: '작성',
          fields: [
            fixed('작성일', date),
            field('신청인', `${present(victim.name)} (서명 또는 날인)`)
          ]
        }
      ],
      missing: []
    },
    {
      id: 'anywhere-civil-application',
      title: '다른 행정기관 등을 이용한 민원사항 신청서(어디서나민원)',
      formNumber: '민원 처리에 관한 법률 시행규칙 별지 제4호서식',
      submitTo: '행정복지센터 접수기관의 장 귀하',
      sections: [
        {
          heading: '신청 민원사항',
          fields: [
            fixed('세정', '[✔] 소득금액증명'),
            fixed('기간', '1983년부터 ~ 현 기간까지')
          ]
        },
        {
          heading: '관련 민원사항 본인정보',
          fields: [
            field('성명', victim.name),
            field('생년월일', victimBirth),
            field('연락처', victim.phone),
            field('주소', victim.address)
          ]
        },
        {
          heading: '신청 장수 및 방법',
          fields: [fixed('신청 방법', '[✔] 방문')]
        },
        {
          heading: '신청인 정보(위임 신청 시)',
          fields: [
            field('성명', agent.name),
            field('생년월일', agentBirth),
            fixed('발급대상자와의 관계', '대리인'),
            field('연락처', agent.phone),
            field('주소', agent.address)
          ]
        },
        {
          heading: '작성',
          fields: [
            fixed('작성일', date),
            field('신청인', `${present(agent.name)} (서명 또는 인)`)
          ]
        }
      ],
      missing: []
    },
    {
      id: 'income-certificate-delegation',
      title: '위임장(소득금액증명원)',
      formNumber: '민원 처리에 관한 법률 시행규칙 별지 제3호서식',
      submitTo: '행정복지센터 제출',
      sections: [
        {
          heading: '위임하는 사람',
          fields: [
            field('이름', victim.name),
            field('생년월일', victimBirth),
            field('주소', victim.address),
            field('전화번호', victim.phone)
          ]
        },
        {
          heading: '위임받는 사람',
          fields: [
            field('이름', agent.name ? `${agent.name} (서명 또는 인)` : ''),
            field('생년월일', agentBirth),
            fixed('위임하는 사람과의 관계', '대리인'),
            field('전화번호', agent.phone),
            field('주소', agent.address)
          ]
        },
        {
          heading: '민원사항',
          fields: [
            fixed('민원명', '소득금액증명'),
            fixed('용도', '근로복지공단 제출'),
            fixed('작성일', date),
            field('위임하는 사람', `${present(victim.name)} (서명 또는 인)`)
          ]
        }
      ],
      missing: []
    },
    {
      id: 'nts-certificate',
      title: '국세 증명발급 등 민원신청서',
      formNumber: '국세청민원사무처리규정 제1호 서식',
      submitTo: '세무서장 귀하',
      sections: [
        {
          heading: '신청인',
          fields: [
            field('성명', victim.name),
            field('주민등록번호', victimRrn),
            field('전화번호', agent.officePhone),
            field('휴대전화번호', victim.phone),
            field('주소', victim.address)
          ]
        },
        {
          heading: '증명 종류',
          fields: [
            fixed('소득금액증명', '[✔] · 소득발생처공개 [✔]여'),
            fixed('일용근로소득 원천징수의무자 모두표기', '[✔]여')
          ]
        },
        {
          heading: '용도·공개여부',
          fields: [
            fixed('용도', '[✔] 관공서'),
            fixed('공개여부', '주민등록번호 [✔]공개 · 주소 [✔]공개'),
            fixed('제출처', branch ? `근로복지공단 ${branch}` : '근로복지공단')
          ]
        },
        {
          heading: '작성',
          fields: [
            fixed('작성일', date),
            field('신청인', `${present(victim.name)} (서명 또는 인)`)
          ]
        }
      ],
      missing: []
    }
  ];

  // 사무소가 새로 만든 서식을 뒤에 붙인다.
  const valueFor = (source: DocumentSource, text?: string): string => {
    const map: Record<DocumentSource, string> = {
      text: text ?? '', victimName: victim.name, victimRrn: victimRrn, victimBirth: victimBirth,
      victimAddress: victim.address, victimPhone: victim.phone, agentName: agent.name, agentRrn: agentRrn,
      agentAddress: agent.address, agentPhone: agent.phone, officeName: agent.officeName, officeFax: agent.officeFax,
      comwelBranch: branch, today: date
    };
    return map[source] || MISSING;
  };
  for (const custom of settings.custom ?? []) {
    documents.push({
      id: custom.id, title: custom.title, formNumber: custom.formNumber, submitTo: custom.submitTo,
      sections: custom.sections.map((section) => ({
        heading: section.heading,
        fields: section.fields.map((field) => {
          const value = valueFor(field.source, field.text);
          return { label: field.label, value, missing: value === MISSING };
        })
      })),
      missing: []
    });
  }

  // 사무소가 고친 문구와 숨긴 칸을 입힌다.
  for (const document of documents) {
    const override = settings.overrides?.[document.id];
    if (!override) continue;
    if (override.title) document.title = override.title;
    if (override.formNumber) document.formNumber = override.formNumber;
    if (override.submitTo) document.submitTo = override.submitTo;
    const hidden = new Set(override.hiddenFields ?? []);
    document.sections = document.sections
      .map((section) => ({
        heading: section.heading,
        fields: section.fields
          .filter((field) => !hidden.has(field.label))
          .map((field) => ({ ...field, label: override.labels?.[field.label] ?? field.label }))
      }))
      .filter((section) => section.fields.length > 0);
  }

  for (const document of documents) {
    document.missing = [...new Set(
      document.sections.flatMap((section) => section.fields.filter((item) => item.missing).map((item) => item.label))
    )];
  }
  return documents;
}

/** 복사해서 그대로 옮겨 적을 수 있는 글로 만든다. */
export function documentAsText(document: FilledDocument): string {
  const lines = [document.title, document.formNumber, ''];
  for (const section of document.sections) {
    lines.push(`[${section.heading}]`);
    for (const item of section.fields) lines.push(`  ${item.label}: ${item.value}`);
    lines.push('');
  }
  lines.push(document.submitTo);
  return lines.join('\n');
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 뽑아서 관청에 내는 종이 모양으로 만든다. 복합기로 뽑아 팩스로 보내는 것이 사무소 방식이라
 * 화면의 글이 아니라 A4 한 장이 되어야 한다(2026-09-08 판정).
 *
 * 관청 서식 원본의 칸 위치를 픽셀로 흉내 내지는 않는다. 칸 이름과 값, 제출처와 서명란이
 * 원본과 같은 순서로 들어간 문서 한 장을 만든다.
 */
export function documentSheetHtml(documents: FilledDocument[], meta: { caseTitle?: string } = {}): string {
  const sheets = documents.map((document) => `
    <article class="sheet">
      <header>
        <h1>${escapeHtml(document.title)}</h1>
        <p class="form-number">${escapeHtml(document.formNumber)}</p>
      </header>
      ${document.sections.map((section) => `
        <section>
          <h2>${escapeHtml(section.heading)}</h2>
          <table>
            <tbody>
              ${section.fields.map((field) => `
                <tr${field.missing ? ' class="missing"' : ''}>
                  <th>${escapeHtml(field.label)}</th>
                  <td>${escapeHtml(field.value)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </section>`).join('')}
      <footer>${escapeHtml(document.submitTo)}</footer>
    </article>`).join('');

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>${escapeHtml(documents[0]?.title ?? '관청 서식')}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #111; font-family: 'Malgun Gothic', 'Pretendard Variable', sans-serif; font-size: 10.5pt; line-height: 1.5; }
  .sheet { page-break-after: always; }
  .sheet:last-child { page-break-after: auto; }
  .sheet > header { margin-bottom: 10mm; text-align: center; }
  h1 { margin: 0; font-size: 16pt; font-weight: 700; letter-spacing: -.02em; }
  .form-number { margin: 3mm 0 0; color: #444; font-size: 9pt; }
  .case-line { margin: 0 0 6mm; color: #444; font-size: 9pt; text-align: right; }
  section { margin-bottom: 6mm; }
  h2 { margin: 0 0 2mm; padding-bottom: 1mm; border-bottom: 1px solid #111; font-size: 10.5pt; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 2.2mm 3mm; border: 1px solid #555; text-align: left; vertical-align: top; }
  th { width: 32%; color: #222; background: #f2f2f2; font-weight: 600; }
  tr.missing td { color: #8a1f1a; }
  footer { margin-top: 10mm; font-size: 11pt; font-weight: 600; text-align: right; }
  @media screen {
    html { background: #d9dcdb; }
    body { padding: 10mm 0; background: #d9dcdb; }
    .case-line { width: 210mm; margin: 0 auto 4mm; }
    .sheet { width: 210mm; min-height: 297mm; margin: 0 auto 10mm; padding: 18mm 16mm; background: #fff; box-shadow: 0 2px 12px rgba(0,0,0,.18); }
  }
</style></head>
<body>${meta.caseTitle ? `<p class="case-line">${escapeHtml(meta.caseTitle)}</p>` : ''}${sheets}</body></html>`;
}
