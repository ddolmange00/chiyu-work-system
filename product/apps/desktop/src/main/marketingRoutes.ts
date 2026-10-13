export const CONSOLE_READS = new Set(['today', 'summary', 'keywords', 'knowledge', 'knowledge-search', 'knowledge-bookmarklet', 'keyword-search', 'performance', 'operations', 'archive', 'algorithms', 'stats', 'keyword-report',
    // 2026-09-13 계약 §2.6 — 키워드 상세·지식iN 기회·경로·콘텐츠·광고 원장. 전부 읽기다.
    'keyword-detail', 'kin-opportunities', 'channel', 'content', 'ad-registry', 'ad-groups',
    // 2026-09-13 계약 §10.2 — 자료가 언제 것인지·지금 누가 수집 중인지. 읽기다.
    'freshness',
    // 2026-09-13 계약 §12.1 — 목적별 추천·알림·입찰 상한 실험. 계산만 하고 광고를 켜지 않는다.
    'recommendations', 'alerts', 'what-if', 'actions', 'estimate',
    // 2026-09-20 — 「하루 X 원이면 어느 검색어를 켜나」. 계산만 하고 등록하지 않는다.
    'budget-plan',
    // 2026-09-21 — 키워드 필터 A~H 와 점수. 창고·워크북만 읽는다(네이버를 부르지 않는다).
    'keyword-filters',
    // 2026-09-13 계약 §15.3·§15.5 — 오늘 답할 지식iN 질문과 새벽 자동수집 설정. 둘 다 읽기다.
    'kin-queue', 'schedule',
    // 2026-09-28 — 「검색광고」 탭: 계정 확인·그룹별 하루 예산(네이버 읽기)과 등록 후보(워크북만 읽음).
    'ad-account', 'ad-picks', 'ad-group-keywords', 'ad-group-ads', 'ad-dashboard']);
export const CONSOLE_WRITES: Record<string, { path: string; method: 'GET' | 'POST'; confirm?: boolean }> = {
    'ads/groups': { path: '/api/ads/groups', method: 'GET' },
    'ads/plan': { path: '/api/ads/plan', method: 'POST' },
    'ads/push': { path: '/api/ads/push', method: 'POST', confirm: true },
    'ads/pause/plan': { path: '/api/ads/pause/plan', method: 'POST' },
    'ads/pause': { path: '/api/ads/pause', method: 'POST', confirm: true },
    // 입찰가 조정 — 돈이 걸린 쓰기라 확인창 뒤에만(계약 §13.2). 엔진이 상한·미등록을 한 번 더 거른다.
    'ads/bid': { path: '/api/ads/bid', method: 'POST', confirm: true },
    // 2026-09-28 — 일괄 등록·광고그룹 만들기·하루 예산 켜기. 전부 돈이 걸린 쓰기라 확인창 뒤에만.
    // 미리보기(bulk/plan)는 아무것도 바꾸지 않는다. 금액 상한은 엔진이 설정값으로 다시 검사한다.
    'ads/bulk/plan': { path: '/api/ads/bulk/plan', method: 'POST' },
    'ads/bulk/push': { path: '/api/ads/bulk/push', method: 'POST', confirm: true },
    'ads/group/create': { path: '/api/ads/group/create', method: 'POST', confirm: true },
    'ads/group/budget': { path: '/api/ads/group/budget', method: 'POST', confirm: true },
    // 지우기 — 되돌릴 수 없다. 확인창 뒤에만(그룹은 이름을 다시 적어야 한다). 미리보기(remove/plan)는 아무것도 지우지 않는다.
    'ads/remove/plan': { path: '/api/ads/remove/plan', method: 'POST' },
    'ads/remove': { path: '/api/ads/remove', method: 'POST', confirm: true },
    'ads/group/delete': { path: '/api/ads/group/delete', method: 'POST', confirm: true },
    // 그룹 안 검색어 끄기·켜기·입찰가·지우기 — ID 로, 그 그룹 안에서만. 확인창 뒤에만.
    'ads/group/keywords': { path: '/api/ads/group/keywords', method: 'POST', confirm: true },
    // 우리 캠페인 만들기·하루 예산·지우기, 광고 문구 쓰기·켜기·끄기·지우기(2026-09-28). 전부 확인창 뒤에만.
    'ads/campaign/create': { path: '/api/ads/campaign/create', method: 'POST', confirm: true },
    'ads/campaign/budget': { path: '/api/ads/campaign/budget', method: 'POST', confirm: true },
    'ads/campaign/delete': { path: '/api/ads/campaign/delete', method: 'POST', confirm: true },
    // 사무소가 만든 캠페인·그룹도 켜기·끄기(2026-09-28 «대표가 해둔 거도 앱에서 관리»).
    'ads/campaign/toggle': { path: '/api/ads/campaign/toggle', method: 'POST', confirm: true },
    'ads/group/toggle': { path: '/api/ads/group/toggle', method: 'POST', confirm: true },
    // 홈페이지(웹사이트) 비즈채널 등록 — 블로그가 아니라 검색어별 주소(UTM)를 붙일 수 있는 홈페이지로 보내려고(2026-09-28).
    'ads/channel/create': { path: '/api/ads/channel/create', method: 'POST', confirm: true },
    'ads/group/ads': { path: '/api/ads/group/ads', method: 'POST', confirm: true },
    refresh: { path: '/api/refresh', method: 'POST' },
    // 자동 최신화. 돈이 나가지 않으므로 확인창을 요구하지 않는다(계약 §10.2).
    'auto-refresh': { path: '/api/console/auto-refresh', method: 'POST' },
    // 새벽 자동수집 설정과 지식iN 답변 대기열 표시(계약 §15.2·§15.3). 광고가 아니라 설정·기록이라
    // 돈이 나가지 않는다 — 확인창을 요구하지 않는다.
    schedule: { path: '/api/schedule', method: 'POST' },
    // 키워드 선별 기준(한도·기간·검색어당 최소 클릭·목표 손님 수·전환율). 아카이브의
    // 기준 파일 한 장을 고치는 쓰기라 돈이 나가지 않는다 — 확인창을 요구하지 않는다.
    criteria: { path: '/api/console/criteria', method: 'POST' },
    'kin-queue/done': { path: '/api/console/kin-queue/done', method: 'POST' },
    'kin-queue/draft': { path: '/api/console/kin-queue/draft', method: 'POST' }
  };
