const cases = [
  { id: 'CY-260814', name: '박○현', type: '어깨 근골격계', stage: '불복 준비', owner: '김치유', next: '불복서류 확인', due: '오늘 17:00', progress: 78 },
  { id: 'CY-260817', name: '서○연', type: '업무상 사고', stage: '서류 수집', owner: '최하늘', next: '병원 회신 확인', due: '오늘 14:00', progress: 34 },
  { id: 'CY-260803', name: '장○우', type: '허리 근골격계', stage: '특진 예정', owner: '김치유', next: '특진 일정 안내', due: '8월 22일', progress: 58 },
  { id: 'CY-260819', name: '한○민', type: '출퇴근 재해', stage: '초기 검토', owner: '최하늘', next: '사고경로 확인', due: '8월 23일', progress: 18 },
  { id: 'CY-260728', name: '이○석', type: '손목 근골격계', stage: '공단 조사', owner: '박서준', next: '근무표 재요청', due: '오늘 16:00', progress: 46 },
  { id: 'CY-260711', name: '정○희', type: '직업성 질병', stage: '질판위', owner: '김치유', next: '추가 소견 정리', due: '8월 25일', progress: 69 }
];

const consultations = [
  { id: 'I-260820-07', name: '이○○', phone: '7314', type: '어깨 근골격계', source: '네이버 검색', stage: '착수 검토', next: '계약·처리 안내', due: '오늘 16:30', owner: '김치유', canStart: true },
  { id: 'I-260820-06', name: '강○○', phone: '1182', type: '출퇴근 재해', source: '지인 소개', stage: '상담 예정', next: '전화 상담', due: '오늘 17:00', owner: '최하늘' },
  { id: 'I-260820-05', name: '문○○', phone: '4097', type: '직업성 질병', source: '현수막', stage: '새 문의', next: '담당 배정', due: '오늘', owner: '미배정' },
  { id: 'I-260819-12', name: '조○○', phone: '8820', type: '업무상 사고', source: '블로그', stage: '상담 완료', next: '추가 의사 확인', due: '내일 11:00', owner: '박서준' },
  { id: 'I-260819-09', name: '배○○', phone: '2051', type: '허리 근골격계', source: '네이버 검색', stage: '미착수', next: '종료 사유 기록됨', due: '완료', owner: '김치유' }
];

const archives = [
  { type: '자체 lesson', title: '반복적인 상지 작업과 회전근개 손상 판단 요점', body: '작업 영상과 공정별 노출시간이 구체적으로 연결된 경우 업무 부담 입증에 도움이 되었습니다.', tags: ['어깨', '반복작업', '검수완료'] },
  { type: '공개 판례', title: '우측 회전근개 파열 업무상 재해 인정 사례', body: '작업 자세, 중량물 취급 빈도, 기존 질환과 업무 기여도의 판단 요소를 구분해서 살펴본 사례입니다.', tags: ['2023구단65115', '인정', '출처 연결'] },
  { type: '판정례', title: '요추 질환에서 신체부담 부족으로 불인정된 사례', body: '근무기간만으로 판단하지 않고 실제 공정, 자세, 노출 강도 자료가 부족했던 점이 주요 이유였습니다.', tags: ['허리', '신체부담', '불인정'] },
  { type: '자체 lesson', title: '특진 전 확인해야 할 자료 체크리스트', body: '기존 영상, 최근 진료기록, 작업 내용 변화, 진찰요구서 회신 상태를 먼저 확인합니다.', tags: ['특진', '체크리스트', '검수완료'] }
];

const accounts = [
  { name: '김치유', avatar: '김', role: '사무소 소유자', device: '2대', last: '현재 접속', zone: '승인 VPN', state: '정상' },
  { name: '최하늘', avatar: '최', role: '사무소 관리자', device: '2대', last: '14분 전', zone: '외부망', state: '확인 필요' },
  { name: '박서준', avatar: '박', role: '직원', device: '1대', last: '1시간 전', zone: '사무실', state: '업데이트 필요' },
  { name: '윤가람', avatar: '윤', role: '검수자', device: '1대', last: '어제 18:20', zone: '사무실', state: '정상' }
];

const adKeywords = [
  { keyword: '산재 노무사', group: '핵심', impressions: '4,820', clicks: 164, cost: '42만원', inquiries: 7, status: '유지' },
  { keyword: '산재 상담', group: '핵심', impressions: '3,910', clicks: 121, cost: '38만원', inquiries: 5, status: '비용 확인' },
  { keyword: '출퇴근 산재', group: '재해유형', impressions: '1,720', clicks: 68, cost: '16만원', inquiries: 3, status: '유지' },
  { keyword: '어깨 산재', group: '상병·부위', impressions: '980', clicks: 37, cost: '11만원', inquiries: 2, status: '관찰' },
  { keyword: '업무상 질병 신청', group: '절차', impressions: '610', clicks: 19, cost: '9만원', inquiries: 1, status: '문구 개선' },
  { keyword: '중대재해 보상', group: '후보', impressions: '–', clicks: '–', cost: '–', inquiries: '–', status: '뉴스 후보' }
];

const newsItems = [
  { source: '고용노동부', time: '오늘 09:20', title: '산재보험 적용 대상 확대 관련 개정안 안내', summary: '공식 발표에서 적용 대상과 시행 시점을 확인할 수 있는 자료입니다.', tags: ['산재보험', '제도변경'] },
  { source: '근로복지공단', time: '오늘 08:40', title: '출퇴근 재해 인정 기준 주요 사례 안내', summary: '통상 경로와 일탈·중단 판단을 설명하는 새 안내 자료가 등록되었습니다.', tags: ['출퇴근재해', '인정기준'] },
  { source: '연합뉴스', time: '어제 18:10', title: '폭염 속 업무상 질병 신청 증가…예방조치 강조', summary: '계절성 업무상 질병과 사업장 예방조치를 함께 다룬 기사입니다.', tags: ['업무상질병', '폭염'] },
  { source: '매일노동뉴스', time: '어제 15:30', title: '반복 작업 근골격계 질환 입증자료 무엇이 필요한가', summary: '현장 작업자료와 의학적 소견의 연결 문제를 다룬 기사입니다.', tags: ['근골격계', '입증자료'] },
  { source: '근로복지공단', time: '8월 19일', title: '산재 신청 전자서류 제출 절차 개선', summary: '서류 제출 과정의 변경사항과 이용 시 주의점을 정리한 공지입니다.', tags: ['산재신청', '절차'] },
  { source: '고용노동부', time: '8월 18일', title: '중대재해 예방을 위한 현장 점검 결과 발표', summary: '업종별 주요 위험요인과 예방 점검 내용을 확인할 수 있습니다.', tags: ['중대재해', '예방'] }
];

function renderUrgent() {
  const list = document.querySelector('#urgentList');
  list.innerHTML = cases.slice(0, 4).map((item, index) => `
    <div class="action-row">
      <span class="due-badge ${index > 1 ? 'normal' : ''}">${item.due.replace('오늘 ', '')}</span>
      <div><b>${item.next}</b><small>${item.name} · ${item.type} · ${item.owner}</small></div>
      <button class="open-detail" data-case="${item.id}" aria-label="상세 보기">›</button>
    </div>`).join('');
}

function renderCases() {
  document.querySelector('#recentCases').innerHTML = cases.slice(0, 5).map((item, index) => `
    <tr><td class="person-cell"><b>${item.name}</b><small>${item.id}</small></td><td>${item.type}</td>
    <td><span class="stage ${index === 0 ? 'coral' : ''}">${item.stage}</span></td><td>${item.owner}</td>
    <td>${item.next}<br><small>${item.due}</small></td><td><button class="open-detail" data-case="${item.id}">›</button></td></tr>`).join('');

  document.querySelector('#caseBoard').innerHTML = cases.map((item) => `
    <article class="case-card" data-case="${item.id}"><header><h3>${item.name}</h3><span class="stage">${item.stage}</span></header>
      <p>${item.id} · ${item.type}</p><div class="progress"><i style="width:${item.progress}%"></i></div>
      <div class="case-meta"><span>다음 <b>${item.next}</b></span><span>${item.due}</span></div></article>`).join('');

  document.querySelector('#todayTasks').innerHTML = cases.slice(0, 3).map((item) => `
    <div class="task-card" data-case="${item.id}"><b>${item.next}</b><p>${item.name} · ${item.type}</p><small>${item.due}</small></div>`).join('');
}

function renderConsultations() {
  document.querySelector('#consultationRows').innerHTML = consultations.map((item) => `
    <tr><td class="person-cell"><b>${item.name}</b><small>${item.id} · 010-****-${item.phone}</small></td>
    <td>${item.type}</td><td>${item.source}</td><td><span class="stage ${item.canStart ? 'coral' : ''}">${item.stage}</span></td>
    <td>${item.next}<br><small>${item.due}</small></td><td>${item.owner}</td><td>${item.canStart
      ? `<button class="text-button start-engagement" data-inquiry="${item.id}">착수 전환</button>`
      : `<button class="text-button consultation-detail" data-inquiry="${item.id}">상담 기록</button>`}</td></tr>`).join('');
}

function renderArchives(filter = '') {
  const text = filter.trim().toLowerCase();
  const rows = archives.filter((item) => `${item.title} ${item.body} ${item.tags.join(' ')}`.toLowerCase().includes(text));
  document.querySelector('#archiveResults').innerHTML = rows.length ? rows.map((item) => `
    <article class="archive-result"><header><h3>${item.title}</h3><span class="source-type">${item.type}</span></header>
    <p>${item.body}</p><footer>${item.tags.map((tag) => `<span>${tag}</span>`).join('')}</footer></article>`).join('') :
    '<article class="panel empty-state"><span>⌕</span><p>해당 조건의 검수 자료가 없습니다.</p></article>';
}

function renderAccounts() {
  document.querySelector('#accountRows').innerHTML = accounts.map((item) => `
    <tr><td class="person-cell"><b>${item.avatar} · ${item.name}</b><small>가명 시안 계정</small></td><td>${item.role}</td>
    <td>${item.device}</td><td>${item.last}</td><td><span class="stage">${item.zone}</span></td><td>${item.state}</td>
    <td><button class="text-button account-detail" data-name="${item.name}">관리</button></td></tr>`).join('');
}

function renderChart() {
  const values = [[53,20],[61,24],[47,18],[72,31],[84,28],[92,34]];
  const months = ['3월','4월','5월','6월','7월','8월'];
  document.querySelector('#barChart').innerHTML = values.map((v, i) => `
    <div class="bar-group"><i class="bar" style="height:${v[0] * 2}px" title="문의 ${v[0]}"></i>
    <i class="bar secondary" style="height:${v[1] * 2}px" title="착수 ${v[1]}"></i><label>${months[i]}</label></div>`).join('');
}

function renderAdKeywords() {
  document.querySelector('#adKeywordRows').innerHTML = adKeywords.map((item) => `
    <tr><td class="person-cell"><b>${item.keyword}</b><small>가명 예시 키워드</small></td><td>${item.group}</td>
    <td>${item.impressions}</td><td>${item.clicks}</td><td>${item.cost}</td><td>${item.inquiries}</td>
    <td><span class="stage ${item.status.includes('확인') ? 'coral' : ''}">${item.status}</span></td>
    <td><button class="text-button keyword-detail" data-keyword="${item.keyword}">상세</button></td></tr>`).join('');
}

function renderNews(filter = '') {
  const text = filter.trim().toLowerCase();
  const items = newsItems.filter((item) => `${item.source} ${item.title} ${item.summary} ${item.tags.join(' ')}`.toLowerCase().includes(text));
  document.querySelector('#newsResults').innerHTML = items.length ? items.map((item, index) => `
    <article class="news-card"><header><span class="news-source">${item.source}</span><span class="news-time">${item.time}</span></header>
      <h3>${item.title}</h3><p>${item.summary}</p><footer><div class="match-tags">${item.tags.map((tag) => `<span>${tag}</span>`).join('')}</div>
      <div class="news-actions"><button class="save-idea" data-news="${index}">글감 저장</button><button class="send-keyword" data-news="${index}">광고 키워드 후보</button><button class="demo-action">기사 보기</button></div></footer></article>`).join('') :
    '<article class="panel empty-state"><span>⌕</span><p>등록 뉴스사와 키워드에서 일치하는 뉴스가 없습니다.</p></article>';
}

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), 2300);
}

function goTo(viewName) {
  const target = document.querySelector(`#view-${viewName}`);
  if (!target) return;
  if (document.body.classList.contains('staff-mode') && target.classList.contains('operator-view')) {
    showToast('일반 사용자에게는 운영자 화면이 표시되지 않습니다.');
    return;
  }
  document.querySelectorAll('.view').forEach((view) => view.classList.remove('active'));
  target.classList.add('active');
  document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === viewName));
  document.querySelector('#sidebar').classList.remove('open');
  window.scrollTo({top: 0, behavior: 'smooth'});
}

function openCase(caseId) {
  const item = cases.find((entry) => entry.id === caseId);
  if (!item) return;
  document.querySelector('#relatedCases').innerHTML = [
    {source:'자체', title:'조립공정 어깨 반복작업', result:'인정', match:'4/5'},
    {source:'공공', title:'회전근개 파열 업무관련성', result:'인정', match:'4/5'},
    {source:'공공', title:'노출시간 부족 판단 사례', result:'불인정', match:'3/5'}
  ].map((row) => `<button class="related-case demo-action"><span>${row.source}</span><div><b>${row.title}</b><small>${row.result} · 조건 일치 ${row.match}</small></div><i>›</i></button>`).join('');
  goTo('customer-detail');
}

function openAccount(name) {
  const item = accounts.find((entry) => entry.name === name);
  if (!item) return;
  document.querySelector('#drawerContent').innerHTML = `
    <div class="detail-head"><span class="stage">${item.state}</span><h2>${item.name}</h2><p>${item.role} · 자기 사무소 범위</p></div>
    <div class="drawer-section"><h3>접속 상태</h3><div class="fact-grid"><div><span>등록 기기</span><b>${item.device}</b></div><div><span>마지막 접속</span><b>${item.last}</b></div><div><span>접속 구역</span><b>${item.zone}</b></div><div><span>정밀 위치</span><b>수집 안 함</b></div></div></div>
    <div class="drawer-section"><h3>관리 조치</h3><button class="outline full demo-action">모든 세션 폐기</button><button class="outline full demo-action" style="margin-top:8px">기기 승인·폐기</button><button class="outline full demo-action" style="margin-top:8px">계정 일시 정지</button></div>
    <p class="privacy-note">모든 운영자 조치는 사유와 함께 감사 로그에 남는 구조입니다.</p>`;
  document.querySelector('#detailDrawer').classList.add('open');
}

document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => goTo(button.dataset.view)));
document.querySelectorAll('[data-go]').forEach((button) => button.addEventListener('click', () => goTo(button.dataset.go)));
document.addEventListener('click', (event) => {
  const caseTarget = event.target.closest('[data-case]');
  if (caseTarget) openCase(caseTarget.dataset.case);
  const accountTarget = event.target.closest('.account-detail');
  if (accountTarget) openAccount(accountTarget.dataset.name);
  const engagementTarget = event.target.closest('.start-engagement');
  if (engagementTarget) goTo('engagement-onboarding');
  const consultationTarget = event.target.closest('.consultation-detail');
  if (consultationTarget) showToast(`${consultationTarget.dataset.inquiry}의 상담 이력 화면이 열릴 자리입니다.`);
  const keywordTarget = event.target.closest('.keyword-detail');
  if (keywordTarget) showToast(`${keywordTarget.dataset.keyword}의 비용·문의 연결 상세가 열릴 자리입니다.`);
  if (event.target.closest('.save-idea')) showToast('뉴스를 콘텐츠 글감 검토함에 저장했습니다.');
  if (event.target.closest('.send-keyword')) showToast('기사의 후보 단어를 검색광고 키워드 검토함으로 보냈습니다.');
  if (event.target.closest('[data-close-drawer]')) {
    document.querySelector('#detailDrawer').classList.remove('open');
    document.querySelector('#detailDrawer').setAttribute('aria-hidden', 'true');
  }
  if (event.target.closest('.demo-action')) showToast('화면 시안입니다. 실제 계정에는 반영되지 않습니다.');
});

document.querySelectorAll('.choice-row').forEach((row) => row.addEventListener('click', (event) => {
  const button = event.target.closest('.choice');
  if (!button) return;
  row.querySelectorAll('.choice').forEach((item) => item.classList.remove('active'));
  button.classList.add('active');
  if (row.classList.contains('accident-choices')) showToast(`${button.textContent}용 사실 질문 예시를 불러왔습니다.`);
}));

document.querySelector('#roleSelect').addEventListener('change', (event) => {
  const staff = event.target.value === 'staff';
  document.body.classList.toggle('staff-mode', staff);
  document.querySelector('#profileName').textContent = staff ? '박서준 직원' : '김치유 대표';
  document.querySelector('#avatar').textContent = staff ? '박' : '김';
  if (staff && document.querySelector('.operator-view.active')) goTo('home');
  showToast(staff ? '일반 사용자 화면으로 전환했습니다.' : '사무소 운영자 화면으로 전환했습니다.');
});

document.querySelector('#intakeForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = new FormData(event.currentTarget).get('name');
  showToast(`${name || '가명 문의자'} 문의를 상담함에 저장하는 예시입니다. 고객·사건은 아직 만들지 않습니다.`);
});
document.querySelector('#engagementConfirm').addEventListener('click', () => {
  const requiredChecks = [...document.querySelectorAll('#view-engagement-onboarding .agreement-list input')];
  if (requiredChecks.some((input) => !input.checked)) {
    showToast('계약·개인정보 처리 확인을 모두 마쳐야 고객 입력 탭이 열립니다.');
    return;
  }
  showToast('상세 고객정보 입력 단계가 열리는 화면 예시입니다. 실제 데이터는 생성하지 않았습니다.');
});
document.querySelector('#saveDraft').addEventListener('click', () => showToast('초안 저장 상태를 표시했습니다. 서버에는 저장하지 않았습니다.'));
document.querySelector('#publishForm').addEventListener('click', () => showToast('정책 검사 통과 후 v2를 발행하는 확인창이 열릴 자리입니다.'));
document.querySelector('#recoveryTest').addEventListener('click', () => showToast('격리 복구 리허설 실행·결과 화면이 열릴 자리입니다.'));
document.querySelector('#archiveSearch').addEventListener('input', (event) => renderArchives(event.target.value));
document.querySelector('#newsSearch').addEventListener('input', (event) => renderNews(event.target.value));
document.querySelector('#openNewsSettings').addEventListener('click', () => {
  document.querySelector('#drawerContent').innerHTML = `
    <div class="detail-head"><span class="stage">뉴스 모니터</span><h2>뉴스사·키워드 설정</h2><p>원하는 출처와 검색어 조합만 수집합니다.</p></div>
    <div class="drawer-section"><h3>뉴스사 등록</h3><label><span>뉴스사 또는 공식기관 이름</span><input value="고용노동부"></label><label><span>수집 주소</span><input value="공식 RSS 또는 검색 주소" disabled></label><button class="outline full demo-action">+ 뉴스사 추가</button></div>
    <div class="drawer-section"><h3>검색 키워드</h3><div class="tag-cloud keywords"><button>산재보험 ×</button><button>출퇴근재해 ×</button><button>근골격계 ×</button><button>중대재해 ×</button></div><label style="margin-top:12px"><span>새 키워드</span><input placeholder="예: 업무상질병"></label><button class="primary full demo-action">설정 저장</button></div>
    <p class="privacy-note">실제 구현에서는 뉴스사별 이용조건과 robots·RSS·API 제공 범위를 확인한 출처만 등록합니다.</p>`;
  document.querySelector('#detailDrawer').classList.add('open');
});
document.querySelector('#notifications').addEventListener('click', () => showToast('기한 1건, 보안 2건의 알림이 있습니다.'));
document.querySelector('#menuButton').addEventListener('click', () => document.querySelector('#sidebar').classList.add('open'));
document.querySelector('#mobileClose').addEventListener('click', () => document.querySelector('#sidebar').classList.remove('open'));

renderUrgent();
renderCases();
renderConsultations();
renderArchives();
renderAccounts();
renderChart();
renderAdKeywords();
renderNews();

const initialView = new URLSearchParams(window.location.search).get('view');
if (initialView === 'customer-detail') openCase(cases[0].id);
else if (initialView) goTo(initialView);
