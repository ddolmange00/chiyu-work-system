import { expect, test } from '@playwright/test';
import pg from 'pg';

test('운영자는 업무와 운영자 전용 메뉴를 함께 본다', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '오늘 업무' })).toBeVisible();
  await expect(page.getByRole('button', { name: '자료 가져오기·내보내기' })).toBeVisible();
  await page.getByRole('button', { name: '계정·기기 관리' }).click();
  await expect(page.getByRole('heading', { name: '계정·기기 안전센터' })).toBeVisible();
  await expect(page.getByText('GPS 수집')).toBeVisible();
});

test('오늘 업무에서 암호화 일정 메모와 D-Day 달력을 사용한다',async({page})=>{
  const client=new pg.Client({connectionString:'postgres://chiyu_owner:demo-owner-password@127.0.0.1:55432/chiyu_demo'});let eventId='';const title=`달력검증 ${String(Date.now()).slice(-6)}`;const target=new Date(Date.now()+2*86400000);const local=`${target.getFullYear()}-${String(target.getMonth()+1).padStart(2,'0')}-${String(target.getDate()).padStart(2,'0')}T10:30`;
  await client.connect();try{await page.goto('/');await expect(page.getByText(/3일 안에 \d+개 일정이 있습니다.|3일 안에 임박한 일정이 없습니다./)).toBeVisible();await page.getByRole('button',{name:'일정 메모 추가'}).click();await page.getByLabel('일정 이름 *').fill(title);await page.getByLabel('날짜·시간 *').fill(local);await page.getByLabel('중요도').selectOption('critical');await page.getByLabel('일정 메모').fill('준비자료와 연락할 곳을 확인');const response=page.waitForResponse(value=>value.request().method()==='POST'&&new URL(value.url()).pathname==='/v1/calendar/events');await page.getByRole('button',{name:'일정 저장'}).click();eventId=(await(await response).json()).event_id;await expect(page.getByText(title).first()).toBeVisible();await expect(page.getByText(/D-2|D-1|D-DAY/).first()).toBeVisible();}finally{if(eventId)await client.query('delete from calendar_event where event_id=$1',[eventId]);await client.end();}
});

test('사건 화면은 절차 단계를 섞지 않은 결과 범위와 근거를 표시한다',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'사건 운영'}).click();const row=page.getByRole('row').filter({hasText:'회전근개 파열 업무상 질병'});await row.getByRole('cell').first().click();const summary=page.locator('.outcome-assessment');await expect(summary.getByRole('heading',{name:'결과 가능성 검토'})).toBeVisible();await expect(summary.getByText('7%–31%')).toBeVisible();await expect(summary.getByText('25건 중 유리 결과 1건')).toBeVisible();await expect(summary.getByText(/심사·재심사 · msk · 어깨 검수 사례/)).toBeVisible();await expect(summary.getByText('미보정·검토용')).toBeVisible();const detailButton=summary.getByRole('button',{name:/개 판단 근거 보기/});await detailButton.click();const dialog=page.getByRole('dialog',{name:'결과 가능성 상세 검토'});await expect(dialog).toBeVisible();await expect(dialog.getByText('발병·악화의 시간적 연결')).toBeVisible();await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();await expect(detailButton).toBeFocused();
});

test('결과 상세 검토는 320px 화면에서도 가로로 잘리지 않는다',async({page})=>{
  await page.setViewportSize({width:320,height:700});await page.goto('/');await page.getByRole('button',{name:'메뉴 열기'}).click();await page.getByRole('button',{name:'사건 운영'}).click();const row=page.getByRole('row').filter({hasText:'회전근개 파열 업무상 질병'});await row.getByRole('cell').first().click();await page.getByRole('button',{name:/개 판단 근거 보기/}).click();const dialog=page.getByRole('dialog',{name:'결과 가능성 상세 검토'});await expect(dialog).toBeVisible();const overflow=await dialog.evaluate(element=>({client:element.clientWidth,scroll:element.scrollWidth,page:document.documentElement.scrollWidth,viewport:window.innerWidth}));expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);expect(overflow.page).toBeLessThanOrEqual(overflow.viewport);
});

test('일반 사용자는 담당 사건만 보고 운영자 메뉴를 보지 못한다', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('chiyu.demo.role', 'staff'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '오늘 업무' })).toBeVisible();
  await expect(page.getByRole('button', { name: '자료 가져오기·내보내기' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '매출·수납' })).toHaveCount(0);
  await page.getByRole('button', { name: '사건 운영' }).click();
  await expect(page.getByRole('heading', { name: '착수 사건·진행 현황' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '최하늘 실무자' })).toBeVisible();
  await expect(page.getByText('김치유 대표')).toHaveCount(0);
  await page.locator('tbody .case-data-row').first().click();
  await expect(page.getByText('일반 사용자 계정에서는 잠겨 있습니다.',{exact:false})).toBeVisible();
  await expect(page.getByText('운영자 자동 열림')).toHaveCount(0);
});

test('승인 전 기기는 업무 데이터 대신 연결 게이트를 본다', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('chiyu.demo.role', 'pending'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '기기 승인 대기 중' })).toBeVisible();
  await expect(page.getByText('승인 전에는 고객·사건·아카이브를 불러오지 않습니다')).toBeVisible();
  await expect(page.getByRole('button', { name: '운영자 기기로 전환' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '오늘 업무' })).toHaveCount(0);
});

test('모바일 폭에서는 메뉴를 열어 같은 정보구조를 탐색한다', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '오늘 업무' })).toBeVisible();
  await page.getByRole('button', { name: '메뉴 열기' }).click();
  await expect(page.getByRole('button', { name: '판례·판정 아카이브' })).toBeVisible();
  await page.getByRole('button', { name: '판례·판정 아카이브' }).click();
  await expect(page.getByRole('heading', { name: '산재 판단자료 아카이브' })).toBeVisible();
});

test('판례와 자체 사례를 노무 검토 기준으로 분류하고 판단 상세를 확인한다',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'판례·판정 아카이브'}).click();
  await page.getByRole('button',{name:/공공데이터/}).click();
  await expect(page.getByRole('heading',{name:'산재 판단자료 아카이브'})).toBeVisible();
  const searchBox=await page.getByRole('search').boundingBox();const searchButton=await page.getByRole('search').getByRole('button',{name:'검색',exact:true}).boundingBox();
  expect(searchBox&&searchButton&&searchButton.x+searchButton.width<=searchBox.x+searchBox.width).toBe(true);
  await page.getByLabel('판단자료 통합검색').fill('2024두53307');
  const searched=page.waitForResponse(response=>new URL(response.url()).pathname==='/v1/archive'&&new URL(response.url()).searchParams.get('q')==='2024두53307');
  await page.getByRole('button',{name:'검색',exact:true}).click();await searched;
  await expect(page.getByText('상고를 기각한다.',{exact:false}).first()).toBeVisible();
  await page.getByText('법률·판단 코드·추가 정보',{exact:true}).click();
  await expect(page.getByLabel('선택한 판단 자료 상세').getByText('상고심절차에 관한 특례법 제4조 제1항',{exact:true})).toBeVisible();
  const filtered=page.waitForResponse(response=>new URL(response.url()).pathname==='/v1/archive'&&new URL(response.url()).searchParams.get('dataset')==='office');
  await page.getByRole('button',{name:/자체 데이터 아카이브/}).click();await filtered;
  await expect(page.getByText('특진 전 확인해야 할 자료',{exact:true}).first()).toBeVisible();
  await expect(page.getByText('다음 사건에서 확인할 점')).toBeVisible();
  const essentialFacts=page.getByLabel('핵심 확인');
  await expect(essentialFacts.getByText('근무기간',{exact:true})).toBeVisible();
  await expect(essentialFacts.locator('dd').filter({hasText:'미기록'}).first()).toBeVisible();
  await expect(page.getByText('C층 비식별 사무소 지식')).toBeVisible();
});

test('마케팅 화면은 현황·키워드·현수막·뉴스를 목적별로 구분한다', async ({ page }) => {
  await page.goto('/');
  const navigation=page.getByRole('navigation');
  await navigation.getByRole('button', { name: '마케팅 작업실' }).click();
  await expect(page.getByRole('heading', { name: '마케팅 작업실' })).toBeVisible();
  await page.getByRole('button',{name:'현수막 지도'}).click();
  await expect(page.getByRole('heading', { name: '현수막 위치 찾기' })).toBeVisible();
  await expect(page.locator('.vworld-map')).toBeVisible();
  await page.getByRole('button',{name:'뉴스·오늘 글감'}).click();
  await expect(page.getByRole('heading', { name: '산재 뉴스·글감' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '뉴스사·기관과 키워드 검색' })).toBeVisible();
  await expect(page.getByRole('button', { name: '등록 조건으로 최신 수집' })).toBeVisible();
});

test('통합된 업무·아카이브·운영 화면을 목적 이름으로 탐색한다', async ({ page }) => {
  await page.goto('/');
  const screens = [
    ['기한·일정','기한·일정'],
    ['판례·판정 아카이브','산재 판단자료 아카이브'],
    ['매출·수납','매출·수납'],
    ['사건 운영','착수 사건·진행 현황'],
    ['사건 관리 양식','사건 관리 양식'],
    ['서버·Vault 연결','서버·Vault 연결 설정']
  ];
  for (const [button,heading] of screens) {
    await page.getByRole('button', { name: button, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
});

test('사건 운영은 단계 현황과 실제 사건 목록을 한 흐름으로 연결한다', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '사건 운영', exact: true }).click();
  const stagePanel=page.locator('.case-flow-overview');
  for(const label of ['접수·검토','조사·심의','처분','불복·후속'])await expect(stagePanel.getByRole('button',{name:new RegExp(label)})).toBeVisible();
  await stagePanel.getByRole('button',{name:/조사·심의/}).click();
  await expect(stagePanel.getByRole('button',{name:/조사·심의/})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('option',{name:'특진 예정'})).toHaveCount(1);
  await expect(page.locator('.case-table-group').filter({hasText:'조사·심의'})).toBeVisible();
});

test('문의 접수부터 즉시 착수 폼과 고객 사건 이동까지 한 흐름으로 이어진다', async ({ page }) => {
  const suffix=String(Date.now()).slice(-8);const name=`착수검증${suffix.slice(-4)}`;const rawPhone=`010${suffix}`;const formattedPhone=`010-${suffix.slice(0,4)}-${suffix.slice(4)}`;
  const client=new pg.Client({connectionString:'postgres://chiyu_owner:demo-owner-password@127.0.0.1:55432/chiyu_demo'});let inquiryId='';let caseId='';
  await client.connect();
  try {
    await page.goto('/');
    await page.getByRole('button',{name:'새 문의 받기'}).click();
    await page.getByLabel('문의자 이름 *').fill(name);
    await page.getByLabel('연락처 *').fill(rawPhone);
    await expect(page.getByLabel('연락처 *')).toHaveValue(formattedPhone);
    await page.getByLabel('상담 개요').fill('용접공으로 12년 근무하며 양측 어깨 반복 작업 통증');
    const createResponse=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname==='/v1/inquiries');
    await page.getByRole('button',{name:'문의·상담함에 저장'}).click();
    inquiryId=(await (await createResponse).json()).inquiryId;
    await expect(page.getByRole('heading',{name:'문의·상담'})).toBeVisible();
    const inquiryRow=page.getByRole('row').filter({hasText:name});
    await expect(inquiryRow).toContainText(formattedPhone);
    await inquiryRow.getByRole('button',{name:'상담 열기'}).click();
    await expect(page.getByRole('heading',{name:`${name} 상담`})).toBeVisible();
    await expect(page.getByText('용접공으로 12년 근무하며 양측 어깨 반복 작업 통증')).toBeVisible();
    await page.getByRole('button',{name:'착수하고 고객·사건 만들기'}).click();
    await expect(page.getByRole('heading',{name:'착수 고객·사건 입력'})).toBeVisible();
    await expect(page.getByLabel('법적 이름 *')).toHaveValue(name);
    await expect(page.getByLabel('연락처 *')).toHaveValue(formattedPhone);
    await expect(page.getByLabel('불편·재해 부위')).toHaveValue('양측 어깨');
    await expect(page.getByLabel('해당 업무 기간')).toHaveValue('12년');
    await expect(page.getByLabel('초기 사고·노출 개요')).toHaveValue('용접공으로 12년 근무하며 양측 어깨 반복 작업 통증');
    await expect(page.getByText('약정일자')).toBeVisible();
    await expect(page.getByText('접수일자')).toBeVisible();
    await page.getByLabel('연령대 *').selectOption({label:'40대'});
    await page.getByText('고객 추가정보').click();
    await page.getByLabel('거주 지역(시·군·구)').fill('부산진구');
    await page.getByLabel('현재 직종').fill('용접공');
    await page.getByLabel('사업장명').fill('검증산업');
    const convertResponse=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname.endsWith('/convert'));
    await page.getByRole('button',{name:'접수 완료·고객 사건 생성'}).click();
    caseId=(await (await convertResponse).json()).caseId;
    await expect(page.getByRole('heading',{name:'착수 사건·진행 현황'})).toBeVisible();
    await page.getByRole('button',{name:'문의·상담',exact:true}).click();
    await expect(page.getByRole('row').filter({hasText:name})).toHaveCount(0);
    await page.getByRole('button',{name:'사건 운영',exact:true}).click();
    await page.getByLabel('착수 사건 검색').fill(name);
    const caseRow=page.getByRole('row').filter({hasText:name});
    await expect(caseRow).toContainText(formattedPhone);
    await expect(caseRow).toContainText('정식 착수');
    const automaticAnalysis=page.waitForRequest(request=>request.method()==='POST'&&new URL(request.url()).pathname===`/v1/ai/cases/${caseId}`);
    await caseRow.getByRole('cell').first().click();
    await automaticAnalysis;
    await expect(page.getByText('부산진구')).toBeVisible();
    await expect(page.getByText('검증산업')).toBeVisible();
    await expect(page.getByText('양측 어깨',{exact:true})).toBeVisible();
    await expect(page.getByText('운영자 자동 열림')).toBeVisible();
    await expect(page.getByRole('button',{name:'운영자 키로 열기'})).toHaveCount(0);
  } finally {
    if(inquiryId)await client.query("update inquiry set status='closed' where inquiry_id=$1",[inquiryId]);
    if(caseId)await client.query("update case_record set stage='테스트 종료',closed_at=now() where case_id=$1",[caseId]);
    await client.end();
  }
});
