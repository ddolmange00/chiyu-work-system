import { describe, expect, it } from 'vitest';
import { birthDateFromRrn, documentAsText, documentSheetHtml, fillCaseDocuments, formatRrnValue, type AgentInput, type DocumentSettings } from '../src/renderer/caseDocuments.js';

const agent: AgentInput = {
  name: '김노무', phone: '010-1111-2222', rrn: '9510191853511',
  address: '서울 구로구 시흥대로 557 2층', officeName: '노동법률사무소 예시',
  officePhone: '02-000-0000', officeFax: '0303-000-0000'
};
const victim = { name: '박재해', phone: '010-3333-4444', rrn: '6403051234567', address: '서울 관악구 조원로10길 31-1' };

describe('서식 자동 작성', () => {
  it('주민등록번호 7번째 자리로 세기를 가른다', () => {
    expect(birthDateFromRrn('6403051234567')).toBe('1964.03.05.');   // 1 → 1900년대
    expect(birthDateFromRrn('0503053234567')).toBe('2005.03.05.');   // 3 → 2000년대
    expect(birthDateFromRrn('640305')).toBe('');                      // 세기 자리가 없다
    expect(birthDateFromRrn('6413051234567')).toBe('');               // 13월은 없다
  });

  it('주민등록번호를 여섯 자리 뒤에서 끊는다', () => {
    expect(formatRrnValue('6403051234567')).toBe('640305-1234567');
    expect(formatRrnValue('640305')).toBe('640305');
  });

  it('zip 으로 받은 서식 6종을 모두 만든다', () => {
    const documents = fillCaseDocuments({ victim, agent, comwelBranch: '서울관악지사' });
    expect(documents.map((item) => item.id)).toEqual([
      'comwel-certificate', 'info-disclosure-delegation', 'nps-certificate',
      'anywhere-civil-application', 'income-certificate-delegation', 'nts-certificate'
    ]);
    expect(documents.every((item) => item.missing.length === 0)).toBe(true);
  });

  it('공단 관할을 넣으면 제출처와 수신처에 그대로 반영된다', () => {
    const [certificate] = fillCaseDocuments({ victim, agent, comwelBranch: '서울관악지사' });
    expect(certificate!.submitTo).toBe('근로복지공단 서울관악지사장 귀하');
    const text = documentAsText(certificate!);
    expect(text).toContain('제출처: 근로복지공단 서울관악지사');
    expect(text).toContain('640305-1234567');
    expect(text).toContain('박재해 대리인 공인노무사 김노무 (서명 또는 인)');

    const [withoutBranch] = fillCaseDocuments({ victim, agent, comwelBranch: '' });
    expect(withoutBranch!.submitTo).toBe('근로복지공단 ○○지사장 귀하');
  });

  it('제증명신청서는 재해자 주소가 아니라 사무소 주소로 접수한다', () => {
    // 사무소가 실제로 적어 온 방식이다. 여기를 재해자 주소로 바꾸면 회신이 사무소로 오지 않는다.
    const [certificate] = fillCaseDocuments({ victim, agent, comwelBranch: '서울관악지사' });
    const applicant = certificate!.sections.find((section) => section.heading === '신청인');
    expect(applicant?.fields.find((item) => item.label === '주소')?.value).toBe(agent.address);

    // 위임장은 반대다. 위임인 주소는 재해자 본인 주소여야 한다.
    const delegation = fillCaseDocuments({ victim, agent, comwelBranch: '' })[1]!;
    const client = delegation.sections.find((section) => section.heading === '청구인(위임인)');
    expect(client?.fields.find((item) => item.label === '주소')?.value).toBe(victim.address);
  });

  it('비어 있는 칸을 숨기지 않고 어디가 비었는지 이름으로 알린다', () => {
    const documents = fillCaseDocuments({
      victim: { ...victim, rrn: '', address: '' }, agent: { ...agent, name: '', officeFax: '' }, comwelBranch: ''
    });
    const certificate = documents[0]!;
    expect(certificate.missing).toContain('주민등록번호');
    expect(certificate.missing).toContain('수령방법');
    expect(documentAsText(certificate)).toContain('(미입력)');

    const anywhere = documents[3]!;
    expect(anywhere.missing).toContain('생년월일');   // 주민번호가 없으면 생년월일도 못 만든다
  });

  // 뽑아서 관청에 내는 종이. 화면의 글이 아니라 A4 한 장이 되어야 한다.
  it('builds a printable sheet with every field and escapes the values', () => {
    const documents = fillCaseDocuments({ victim, agent, comwelBranch: '창원지사' });
    const html = documentSheetHtml(documents, { caseTitle: '김도현 · 근골격계' });

    expect(html).toContain('@page');
    expect(html).toContain('size: A4');
    // 서식 6종이 모두 한 묶음에 들어가고 장이 나뉜다.
    for (const document of documents) expect(html).toContain(document.title);
    expect(html.match(/class="sheet"/g)).toHaveLength(documents.length);
    // 칸 이름과 값이 표로 들어간다.
    expect(html).toContain('<th>성명</th>');
    expect(html).toContain(victim.name);
    expect(html).toContain('창원지사');
    expect(html).toContain('김도현 · 근골격계');

    // 값에 태그가 들어와도 문서를 깨뜨리지 못한다.
    const injected = documentSheetHtml(fillCaseDocuments({
      victim: { ...victim, name: '<script>bad</script>' }, agent, comwelBranch: '창원지사'
    }));
    expect(injected).not.toContain('<script>bad</script>');
    expect(injected).toContain('&lt;script&gt;bad&lt;/script&gt;');
  });
});

describe('사무소가 고친 서식', () => {
  const victim = { name: '김도현', phone: '010-2345-6789', rrn: '7203151234567', address: '경남 창원시 성산구 중앙대로 100' };
  const agent: AgentInput = {
    name: '김노무', phone: '010-1111-2222', rrn: '9510191853511',
    address: '서울 구로구 시흥대로 557 2층', officeName: '노동법률사무소 예시',
    officePhone: '02-000-0000', officeFax: '0303-000-0000'
  };

  it('문구를 바꾸고 안 쓰는 칸을 숨긴다', () => {
    const base = fillCaseDocuments({ victim, agent, comwelBranch: '창원지사' });
    const target = base[0]!;
    const hiddenLabel = target.sections[0]!.fields[0]!.label;
    const settings: DocumentSettings = {
      overrides: {
        [target.id]: { title: '제증명 신청(사무소)', submitTo: '창원지사 접수담당 귀하', hiddenFields: [hiddenLabel], labels: { 성명: '재해자 성명' } }
      }
    };
    const edited = fillCaseDocuments({ victim, agent, comwelBranch: '창원지사' }, settings)[0]!;
    expect(edited.title).toBe('제증명 신청(사무소)');
    expect(edited.submitTo).toBe('창원지사 접수담당 귀하');
    expect(edited.sections.flatMap((section) => section.fields).some((field) => field.label === hiddenLabel)).toBe(false);
    expect(edited.sections.flatMap((section) => section.fields).some((field) => field.label === '재해자 성명')).toBe(true);
    // 다른 서식은 건드리지 않는다.
    expect(fillCaseDocuments({ victim, agent, comwelBranch: '창원지사' }, settings)[1]!.title).toBe(base[1]!.title);
  });

  it('새로 만든 서식을 사건 값으로 채운다', () => {
    const settings: DocumentSettings = {
      custom: [{
        id: 'office-1', title: '사업장 확인 요청서', formNumber: '사무소 서식 1호', submitTo: '사업주 귀하',
        sections: [{
          heading: '요청 내용',
          fields: [
            { label: '재해자', source: 'victimName' },
            { label: '관할', source: 'comwelBranch' },
            { label: '요청일', source: 'today' },
            { label: '요청 사항', source: 'text', text: '근무이력 확인서를 발급해 주시기 바랍니다.' }
          ]
        }]
      }]
    };
    const documents = fillCaseDocuments({ victim, agent, comwelBranch: '창원지사' }, settings);
    const custom = documents.at(-1)!;
    expect(custom.title).toBe('사업장 확인 요청서');
    const values = custom.sections[0]!.fields.map((field) => field.value);
    expect(values).toContain('김도현');
    expect(values).toContain('창원지사');
    expect(values).toContain('근무이력 확인서를 발급해 주시기 바랍니다.');
    expect(custom.missing).toHaveLength(0);
    // 뽑는 종이에도 함께 들어간다.
    expect(documentSheetHtml(documents)).toContain('사업장 확인 요청서');
  });
});
