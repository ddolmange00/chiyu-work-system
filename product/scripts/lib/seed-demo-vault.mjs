// 시연 자료를 만드는 한 벌. 앱 열기(open-demo-app)와 화면 촬영(shoot-screens)이 함께 쓴다.
//
// 두 곳에 같은 절차를 복사해 두면 한쪽만 고쳐져 어긋난다. 어디서 멈췄는지 알 수 있도록
// 단계마다 기록을 남긴다 — 기록이 없어 원인을 못 찾은 적이 있다(2026-09-03).

/** 질병 코드는 App.tsx 의 diseaseLabels 와 같아야 한다: msk·hl·cva·pneu·copd·ca·acc·mh */
export const DEMO_INQUIRIES = [
  ['김도현', '01023456789', '용접공', 'msk', '12년 용접 작업 후 양측 어깨 통증. 반복 작업과 중량물 취급이 많았습니다.'],
  ['박서준', '01034567890', '광부', 'pneu', '갱내 착암 작업 18년. 기침과 호흡곤란이 심해졌습니다.'],
  ['이하늘', '01045678901', '방직공', 'hl', '소음 작업장 22년 근무. 최근 청력 저하가 뚜렷합니다.'],
  ['정민서', '01056789012', '배달기사', 'acc', '배송 중 계단에서 낙상. 발목 골절로 입원했습니다.']
];

export async function seedDemoVault(page, log = (line) => console.log(`  ${line}`)) {
  const step = async (label, run) => {
    log(label);
    try { await run(); }
    catch (error) { throw new Error(`「${label}」에서 멈췄습니다 — ${String(error?.message ?? error).split('\n')[0]}`); }
  };

  await step('앱이 열리기를 기다림', () =>
    page.getByRole('heading', { name: '오늘 할 일', exact: true }).waitFor({ timeout: 60_000 }));

  for (const [name, phone, job, disease, note] of DEMO_INQUIRIES) {
    await step(`문의 접수 · ${name}`, async () => {
      await page.getByRole('button', { name: '새 문의 받기', exact: true }).click();
      await page.getByLabel('문의자 이름 *').fill(name);
      await page.getByLabel('연락처 *').fill(phone);
      await page.getByLabel('직종 힌트').fill(job);
      await page.getByLabel('문의 유형').selectOption(disease);
      await page.getByLabel('상담 개요').fill(note);
      await page.getByRole('button', { name: '문의·상담함에 저장', exact: true }).click();
      await page.getByRole('heading', { name: '문의·상담', exact: true }).waitFor({ timeout: 20_000 });
      await page.getByRole('row').filter({ hasText: name }).first().waitFor({ timeout: 20_000 });
    });
  }

  // 한 건은 사건까지 진행한다. 사건 화면이 비어 있으면 그 화면을 볼 수 없다.
  const lead = DEMO_INQUIRIES[0][0];
  await step(`상담 열기 · ${lead}`, () =>
    page.getByRole('row').filter({ hasText: lead }).first().getByRole('button', { name: /상담 열기/ }).click());
  // 상담 상태는 버튼 3개에서 선택 하나로 바뀌었다(2026-09-05). 죽은 버튼을 계속 누르면
  // 시연 자료가 만들어지지 않아 화면 촬영과 데모 앱이 통째로 멈춘다.
  await step('상담 상태를 완료로', async () => {
    const status = page.getByRole('combobox', { name: '상담 상태' });
    await status.waitFor({ timeout: 20_000 });
    await status.selectOption('consulted');
  });
  await step('착수 폼 열기', async () => {
    const button = page.getByRole('button', { name: '착수하고 고객·사건 만들기', exact: true });
    await button.waitFor({ timeout: 20_000 });
    await button.click();
    await page.getByRole('heading', { name: '착수 고객·사건 입력', exact: true }).waitFor({ timeout: 20_000 });
  });

  // 폼을 열기만 하면 사건은 만들어지지 않는다. 제출까지 해야 「사건 운영」 화면에 자료가 생긴다
  // (2026-09-03 — 여기서 멈춰 사건 0건이었다).
  await step('접수 완료·고객 사건 생성', async () => {
    await page.getByLabel('법적 이름 *').fill('김도현');
    await page.getByLabel('연락처 *').fill('01023456789');
    await page.getByLabel('연령대 *').selectOption({ index: 1 });
    await page.getByLabel('사건 이름 *').fill('용접 작업 양측 어깨 근골격계 요양급여');
    const submit = page.getByRole('button', { name: '접수 완료·고객 사건 생성', exact: true });
    await submit.waitFor({ timeout: 20_000 });
    await submit.click();
    await page.getByRole('heading', { name: '착수 사건·진행 현황', exact: true }).waitFor({ timeout: 30_000 });
  });

  // 사건을 만들기만 하면 상세 화면이 거의 비어 있다 — 진행 띠·약정·서식이 전부 빈칸으로
  // 뜨므로 그 화면을 찍어도 판단할 것이 없다. 실제 업무에서 채우는 만큼을 채워 둔다.
  await step('사건 상세 열기', async () => {
    await page.getByRole('button', { name: /상세 열기/ }).first().click();
    await page.getByRole('button', { name: '수정', exact: true }).waitFor({ timeout: 20_000 });
  });

  await step('사건 사실·약정 입력', async () => {
    await page.getByRole('button', { name: '수정', exact: true }).click();
    // 같은 이름의 칸이 화면 다른 곳에도 있다. 수정 폼 안으로 좁혀서 채운다.
    const editor = page.locator('form.case-record-editor');
    await editor.waitFor({ timeout: 20_000 });
    await editor.getByLabel('진행 단계 *').selectOption({ index: 1 });
    for (const [label, value] of [
      ['직종', '용접공'],
      ['사업장', '대한중공업 창원공장'],
      ['거주 지역', '경남 창원시'],
      ['다음 행동', '공단 제출용 직력자료 6종 발급 신청'],
      ['업무 기한', deadlineValue()],
      ['불편·재해 부위', '양측 어깨'],
      ['해당 업무 기간', '12년'],
      ['근로복지공단 관할', '창원지사'],
      ['공단 담당자', '김주무관 055-000-0000'],
      ['착수금', '1,000,000'],
      ['성공보수', '3,000,000'],
      ['약정 메모', '성공보수는 승인 보상금의 10% 범위에서 정산']
    ]) await editor.getByLabel(label, { exact: true }).fill(value);
    // 개요 칸만 이름으로 찾는다. textarea 는 값이 곧 요소의 글이라, 값이 차 있으면
    // 감싼 label 의 글에 그 값까지 붙어 이름이 정확히 일치하지 않는다(문의 개요가 미리 들어온다).
    await editor.locator('textarea[name="incidentOutline"]').fill('12년간 조선소 용접 작업. 머리 위 용접과 중량물 취급이 반복되었습니다.');
    await page.getByRole('button', { name: '수정 내용 저장', exact: true }).click();
    await page.getByRole('button', { name: '수정', exact: true }).waitFor({ timeout: 20_000 });
  });

  await step('보호정보 봉인 저장', async () => {
    const protectedPanel = page.locator('section.protected-customer');
    await protectedPanel.getByLabel('주민등록번호', { exact: true }).fill('7203151234567');
    await protectedPanel.getByLabel('상세 주소', { exact: true }).fill('경남 창원시 성산구 중앙대로 100, 101동 1001호');
    await page.getByRole('button', { name: '암호화 새 버전 저장', exact: true }).click();
  });

  await step('대리인 정보 봉인 저장', async () => {
    const documents = page.locator('section.case-documents');
    await documents.waitFor({ timeout: 20_000 });
    const openAgent = documents.getByRole('button', { name: '대리인 정보', exact: true });
    if (await openAgent.count()) await openAgent.click();
    for (const [label, value] of [
      ['공인노무사 성명', '노무사시연'],
      ['주민등록번호', '8001011234567'],
      ['휴대전화', '010-1111-2222'],
      ['사무소 주소', '서울 구로구 디지털로 300, 15층'],
      ['사무소명', '노동법률사무소 치유'],
      ['사무소 전화', '02-000-0000'],
      ['팩스', '0303-000-0000']
    ]) await documents.getByLabel(label, { exact: true }).fill(value);
    await page.getByRole('button', { name: '대리인 정보 저장', exact: true }).click();
  });

  return { inquiries: DEMO_INQUIRIES.length, engagementStarted: lead, casesCreated: 1, caseEnriched: true };
}

/** 업무 기한은 화면마다 「임박」 색이 달라진다. 촬영본이 매번 같도록 오늘 기준 6일 뒤로 고정한다. */
function deadlineValue() {
  const due = new Date();
  due.setDate(due.getDate() + 6);
  due.setHours(15, 0, 0, 0);
  const pad = (value) => String(value).padStart(2, '0');
  return `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T${pad(due.getHours())}:${pad(due.getMinutes())}`;
}
