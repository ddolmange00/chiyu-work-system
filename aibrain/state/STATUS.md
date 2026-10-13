# STATUS — sosanggongin 커서

> 한 화면. 지금·다음만. 열린 작업 = [PLAN.md](../../PLAN.md) · 완료 = [CHANGELOG.md](../../CHANGELOG.md) · 화면 = [docs/sosanggonginplan.html](../../docs/sosanggonginplan.html).
> 갱신 2026-10-13 (브랜치 `claude/blissful-curie-7fgum0`).

- **현재**: 로컬 설치본 `0.7.10-local`(main 태그 `v0.7.10-local`)과, 병합한 사무소 서버·클라이언트 `0.8.0-office-preview.2`. 서버 정본은 **SQLite 사무소 서버**(`product/office`), PostgreSQL API는 동결. 역할은 운영자·직원 둘.
- **이번에 바뀐 것**: 당근·밴드·GA4 제거(마이그레이션 12 — 옛 집행 결과는 「기타」 탭), 지하철·홍보는 문의 유입 경로로만, 광고 기본 입찰 막차가, 값 모르는 말(70원) 후보 제외, 접속 대역은 방화벽만, 새벽 수집·초안은 서버, 지식iN 통합검색 첫 페이지 수집, 링크로 설치(직원 초대 링크·서버 설치 링크 `publish-web.cjs`).
- **미검증**: 사무소 서버의 실제 두 PC LAN·무로그인 재부팅·정전, 실계정 광고 조회·AI 호출(`product/office/README.md` §6·§8). 이 샌드박스에서는 office 통합·데스크톱 시험(공공 아카이브 필요)과 Playwright 검증 스크립트를 돌리지 못했다.
- **다음**: ⓪ `publish-web.cjs`로 설치 링크를 만들어 올릴 곳(NAS·웹호스팅·공개 저장소) 정하기 ① 서버 PC 실설치와 업무 이관(OWN-1 7건 중 VPN·역할은 확정) ② 지식iN 초안 로그인 상태 실호출 1건 검증(MKT-10) ③ 전화번호·주민번호 등 보호정보를 직원이 열람하게 된 점에 맞춘 사무소 내부 규정.
- **결정 대기**: `PLAN.md` §10 의 OWN-1(디스크·LLM 위치·열쇠 보관·이관 범위·전환일)·OWN-3(835MB 설치본 분리)·OWN-4(트랙 우선순위). 문서(PLAN·docs)는 09-15 기준이라 위 변경을 아직 반영하지 않았다.
