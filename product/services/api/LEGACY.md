# 이 PostgreSQL API는 동결되었습니다 (2026-10-13)

사무소 서버의 **정본은 `product/office`(SQLite 사무소 서버, HTTPS 43120)** 입니다. 이 폴더의 Fastify + PostgreSQL API와
`product/db/`, `scripts/install-chiyu-server.ps1`·`run-chiyu-server.mjs` 는 새 기능을 받지 않고 보존만 합니다.

정본을 바꾼 이유
- 최신 업무 엔진(수납·반복일정·서식·마케팅 연결)이 `localVault.ts` 에 있고, 이 API에는 그 차이가 남아 있었다.
- 사무소 PC 한 대에서 DB 서버를 따로 설치·관리하지 않아도 된다(업무 DB는 서버 로컬 디스크의 SQLite 한 파일).
- 계정·기기·백업·복구, 새벽 수집·초안(마케팅 워커)이 이미 `product/office` 에 들어 있다.

이 API를 계속 돌리려면 `scripts/seed.mjs` 같은 데모 도구가 공개된 데모 토큰을 쓴다는 점(APP_ENV=demo|test 에서만 실행)과,
`reviewer` 역할이 아직 남아 있다는 점(사무소 서버는 운영자·직원 둘뿐)을 알고 쓰십시오.
