# 치유 업무 시스템 — 소스와 설치본 만들기

이 압축은 **설치 프로그램을 직접 다시 굽기 위한 소스 전부**입니다. 버전 0.7.9-local.

## 1. 준비물 (한 번만)

- Windows 10/11 64비트
- [Node.js](https://nodejs.org) 22 이상
- pnpm — 설치: `npm i -g pnpm`
- PowerShell (윈도우 기본)

파이썬은 따로 깔지 않습니다. 아래 `pnpm runtime:marketing` 이 python.org 의 독립 실행본(3.12.10)을
내려받아 `.runtime/marketing-embedded` 에 넣습니다. 설치본에는 그것이 통째로 들어가므로 사무소 PC 에
파이썬이 없어도 마케팅 엔진이 돕니다.

## 2. 처음 한 번

```
pnpm install
pnpm runtime:marketing
```

## 3. 판례·재결례 아카이브 — 이 압축에는 없습니다

앱의 「아카이브」 검색 화면은 `product/.runtime/local/public-archive.sqlite3` (약 4.5GB, 149,008건)을
읽습니다. 용량 때문에 이 압축에서는 뺐습니다. 둘 중 하나로 채우십시오.

- **받은 설치본에서 꺼내기(권장)** — 설치된 폴더의
  `resources\archive\public-archive.sqlite3` 를 `product\.runtime\local\` 로 복사합니다.
- **원본에서 다시 만들기** — 판례 원문 JSONL(`운영/data/precedents/`)이 있어야 합니다.
  `pnpm archive:local:build` 로 만들며 수 시간 걸립니다.

아카이브 없이도 앱은 켜지고 나머지 화면은 모두 돕니다. 설치본을 구울 때는 파일이 있어야 합니다.

## 4. 설치본 굽기

아카이브 파일을 이미 갖고 있을 때(권장):

```
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-windows.ps1 -ReuseVerifiedArchive
```

아카이브까지 원본에서 새로 만들려면:

```
pnpm package:windows
```

만드는 동안 앱 창이 수십 초 떴다 닫힙니다 — 시작 경로가 멀쩡한지 실제로 켜서 확인하는 단계입니다.

결과물: `apps\desktop\release\치유_업무시스템_설치_0.7.9-local.exe`

## 5. 자주 고치는 자리

| 고치고 싶은 것 | 파일 |
|---|---|
| 앱 이름·아이콘·설치 화면 | `apps/desktop/electron-builder.yml` · `apps/desktop/assets/` |
| 화면(React) | `apps/desktop/src/renderer/` |
| 앱 본체·저장·연결 | `apps/desktop/src/main/` |
| 마케팅 엔진(파이썬) | `apps/desktop/marketing/engine/` |
| AI 에게 주는 지침·양식·지식 | `apps/desktop/marketing/agent-kit/` |
| 설치본에 무엇을 넣나 | `scripts/package-windows.ps1` |

고친 뒤 확인:

```
pnpm --filter @chiyu/desktop run typecheck
npx vitest run apps/desktop/test
```

## 6. API 키와 로그인은 들어 있지 않습니다

OpenRouter·네이버·Exa 키와 Claude Code 로그인은 코드가 아니라 **쓰는 컴퓨터의 사용자 폴더**에
운영체제 암호화로 저장됩니다(`%APPDATA%\치유 업무 시스템`). 그래서 이 압축과 설치본 어디에도
키가 들어 있지 않습니다. 앱을 설치한 뒤 「설정 → API 설정」에서 각자 키를 넣으십시오.

지식iN 답변 초안은 「답변할 지식iN」 목록에서 「답변 초안」을 누르면 뜨는 팝업의 「모델」에서
키를 바로 넣을 수도 있고, 로그인한 Claude Code 로 쓰게 바꿀 수도 있습니다.

## 7. 이 압축에서 뺀 것

재생성되는 것과 용량이 큰 것만 뺐습니다.

- `node_modules/` — `pnpm install` 로 복구
- `dist/`·`dist-main/`·`dist-renderer/`·`release/` — 빌드 산출물
- `.runtime/` — 파이썬 런타임(`pnpm runtime:marketing`)·아카이브(3항)·로그·비밀값
- `backups/`·`outputs/`·`artifacts/` — 백업 덤프와 화면 캡처
