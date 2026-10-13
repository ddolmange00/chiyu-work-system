"""광고 키워드 등록 (#015 2단계) — **돈이 나가는 유일한 모듈이다.**

이 파일을 고칠 때는 아래를 먼저 읽는다.

    이 도구의 다른 모든 모듈은 틀려도 숫자가 이상해질 뿐이다.
    이 모듈만 **틀리면 돈이 나가고, 되돌릴 수 없다.**

그래서 기본값이 전부 '안 나가는 쪽'이다.
  · `plan()` 은 아무것도 등록하지 않는다. 계획만 돌려준다
  · `push()` 는 `confirm=True` 없이는 아무것도 하지 않는다
  · `confirm=True` 라도 **계정 진단을 통과하지 못하면 거부**한다 — `remove()` 도 같다
  · 등록되는 키워드는 전부 **일시중지(userLock=True)** 상태다
  · 일예산이 **꺼져 있거나 없으면** (네이버 API에서 무제한을 뜻함) 그 광고그룹은 거부한다
  · 금액 한도(`max_bid`·`max_month_cost`)는 호출자가 **완화할 수 없다** — `plan()` 은
    상한을 넘는 값을 모듈 상수로 되죄고, `push()` 는 `plan_result` 를 신뢰하지 않고
    모듈 상수로 다시 검사한다

🔴 이 키는 치유 계정이 아니다 (2026-08-21 실측)
    CUSTOMER_ID 2497549
      캠페인 : 보호 파워 PC/MO(WEB_SITE, PAUSED) · 보호 쇼핑 PC/MO(SHOPPING, ELIGIBLE)
      키워드 : 성형관리 · 성형준비물 · 안면가리개 · 안면보호구 (46개)
    **운영 등록은 사무소 계정 키로 바꾼 뒤에만 한다.** 금액 상한으로 해결되는
    문제가 아니다 — 랜딩 페이지가 아예 다른 사업이다.

    ℹ️ 사무소 명의 광고계정은 **이미 있다**(2026-08-21 확인). 개설이 아니라
       키 발급과 `.env` 교체만 남았다. 교체 후에는 `CHIYU_AD_CUSTOMER_ID` 를
       넣어 두면 명시 승인 없이 통과한다.

✅ 쓰기 경로는 실제 호출로 검증됐다 (2026-08-21, 위 계정에 명시 승인 테스트)
    등록 1건 → 상태 확인 → 삭제 → 계정 원상복구(46개)까지 왕복 확인했다.
      bidAmt 120 (최소노출입찰가) · useGroupBidAmt False
      userLock True · status PAUSED · statusReason KEYWORD_UNDER_REVIEW
    즉 **일시중지로 들어가는 것**과 **되돌릴 수 있다는 것**이 실측으로 확인됐다.

"""

from __future__ import annotations

import json
import os
import uuid
from datetime import datetime
from pathlib import Path

from .paths import output_dir

# ── 한도. 전부 '넘으면 중단'이지 '잘라서 진행'이 아니다 ────────────────────
MAX_KEYWORDS = 20          # 한 번에 등록할 키워드 수
# 입찰가 절대 상한(원). 최소노출입찰가를 쓰되 이보다 크면 제외한다.
#
# 🔴 처음에 500원으로 잡았다가 고쳤다 (2026-08-21). `actions.CHEAP_BID`(저가 묶음
#    렌즈의 기준)를 그대로 가져다 쓴 것이 실수였다. 그 값은 "싼 축인가"를 보는
#    기준이지 **등록 가능 여부의 기준이 아니다.** 실제로 사용자가 키워드를 골랐더니
#    "진입가 1,450원 > 상한 500원"으로 걸러져 **등록할 것이 없다**고 나왔다.
#
#    실측 (광고 후보 97개의 진입가 분포)
#      최소 70 / 25% 1,450 / 중앙 2,910 / 75% 4,860 / 90% 9,828 / 최대 17,220
#
#    | 상한 | 통과 | 상위 20개를 다 켰을 때 월최대비용 |
#    |---:|---:|---:|
#    | 500원 | 15개(15%) | 900원 |
#    | 3,000원 | 54개(56%) | 34,300원 |
#    | 5,000원 | 76개(78%) | 334,700원 ← MAX_MONTH_COST 초과 |
#
#    3,000원이면 **절반 이상이 통과하면서도** 상위 20개를 전부 켜도 월 상한 안에 든다.
#    돈을 실제로 막는 것은 MAX_MONTH_COST 이고, 이 값은 **오타 방어용 2차 잠금**이다.
# 🔴 이름에 DEFAULT_ 를 붙인 이유 (2026-08-23).
#
#    전에는 `MAX_BID` 였다. 이름이 "절대 상한"처럼 읽혀서, 코드 곳곳이
#    **`.env` 를 반영한 실제 상한 대신 이 상수를 그대로 갖다 썼다.**
#    같은 실수를 **네 번** 밟았다 — `plan()` 기본값, `/api/status`,
#    `serve.py` 호출부, 그리고 `push()` 의 2차 검사. 마지막 것은
#    사무소가 `.env` 로 10,000원까지 올려 놓고 등록을 눌렀는데
#    *"입찰가 상한 3,000원을 넘습니다"* 로 막히는 형태로 나타났다.
#
#    이름을 바꾸면 남은 사용처가 **전부 NameError 로 드러난다.**
#    실제 상한이 필요하면 `bid_ceiling()` 을 부를 것.
DEFAULT_MAX_BID = 3_000


_ENV_LOADED = False


def _ensure_env() -> None:
    """`.env` 를 한 번 읽어 둔다.

    🔴 왜 필요한가 (2026-08-23). `load_dotenv` 는 `Settings.load()` 안에서만
       불린다. 그런데 `bid_ceiling()` 은 `os.getenv` 를 직접 읽는다. 그래서
       `Settings.load()` 보다 먼저 불리면 **`.env` 값을 못 보고 기본값을 준다.**

       실제로 `serve.py` 의 `/api/status` 가 그 경로였다 — 화면에는 "최대
       3,000원"이라고 뜨는데 실제 `plan()` 은 10,000원으로 계산한다.
       방금 고친 "한 화면에서 두 숫자가 다른 말을 하는" 버그를 그대로 재현할
       뻔했다. 상한을 읽는 곳에서 직접 보장한다.

    `override=False` 라 이미 환경에 있는 값(테스트가 설정한 것 등)은 그대로 둔다.
    """
    global _ENV_LOADED
    if _ENV_LOADED:
        return
    _ENV_LOADED = True
    try:
        from dotenv import load_dotenv

        from .config import PROJECT_ROOT
        load_dotenv(dotenv_path=PROJECT_ROOT / ".env", override=False)
    except Exception:      # noqa: BLE001 — .env 가 없어도 기본값으로 돈다
        pass


def limits_confirmed() -> str | None:
    """사무소가 앱에서 광고 한도를 **직접 정해 저장한 시각**. 안 정했으면 None.

    🔴 왜 (2026-09-28, 대표님 지시 — "한도는 사용자가 앱에서 넣게").
       기본값(하루 1만·클릭 3천·월 40만)은 코드가 정한 숫자다. 사무소가 그 숫자를
       본 적도 없는데 그 한도로 돈이 나가면 안 된다. 앱의 「② 한도」에서 저장하면
       금고가 시각을 남기고, 엔진은 `CHIYU_AD_LIMITS_CONFIRMED` 로 받는다.
    """
    _ensure_env()
    return os.getenv("CHIYU_AD_LIMITS_CONFIRMED", "").strip() or None


def require_limits() -> None:
    """한도를 정하기 전에는 **등록·그룹 생성·예산 변경을 전부 막는다.** 모든 쓰기 경로가 부른다."""
    if not limits_confirmed():
        raise GuardFailed(
            "광고 한도를 아직 정하지 않았습니다. 「검색광고 → 새로 등록하기 → ② 한도」에서 "
            "하루 최대·클릭 한 번 최대·한 달 최대를 직접 넣고 저장해 주세요. "
            "한도를 정하기 전에는 아무것도 등록하거나 만들지 않습니다.")


def bid_ceiling() -> int:
    """입찰가 절대 상한. `.env` 의 `CHIYU_MAX_BID` 로 **올릴 수 있다.**

    🔴 CRIT-3 은 그대로다. 막은 것은 **요청 바디가 스스로 한도를 푸는 것**이었다
       (웹에서 온 값은 못 믿는다). `.env` 는 다르다 — 사무소가 파일을 열어
       직접 적은 값이고, `CHIYU_AD_CUSTOMER_ID` 와 같은 급이다.

    왜 필요해졌나 (2026-08-23). 화면의 '입찰가 상한'에 5,000원을 넣었는데
    `plan()` 이 조용히 3,000원으로 깎았다. 그래서 `폐암산재신청`(3,300원)이
    "상한 3,000원 초과"로 걸러지면서, 화면에는 "상한(5,000원)을 넘었습니다"
    라고 떴다. **한 화면에서 두 숫자가 서로 다른 말을 했다.**

    올리실 때 함께 보실 것 (광고 후보 97개 실측, 2026-08-21)
        3,000원  54개 통과 · 상위 20개 전부 켜면 월 34,300원
        5,000원  76개 통과 · 상위 20개 전부 켜면 월 334,700원
    5,000원으로 올리면 **월 상한(`MAX_MONTH_COST`)에 먼저 걸린다.** 그게 정상이다 —
    실제로 돈을 막는 것은 월 상한이고 이 값은 오타 방어용 2차 잠금이다.
    """
    _ensure_env()
    raw = os.getenv("CHIYU_MAX_BID", "").strip()
    if not raw:
        return DEFAULT_MAX_BID
    try:
        v = int(raw)
    except ValueError:
        return DEFAULT_MAX_BID
    # 음수·0 은 무시한다. "0 이면 무제한" 같은 해석은 두지 않는다.
    return v if v > 0 else DEFAULT_MAX_BID
# 옛 CLI(`wallet.py`)가 쓰는 기본값. 화면·일괄 등록의 실제 상한은 설정의 「하루 최대」
# (`adaccount.daily_ceiling()` — `CHIYU_MAX_DAILY_BUDGET`)이고 기본값이 이 값과 같다.
MAX_DAILY_BUDGET = 10_000
# 기본값이다. 실제 상한은 `month_ceiling()` 이 정한다 (위 주석 참조).
# 입찰 기준. 무엇을 입찰가로 걸 것인가 — 사무소가 화면에서 고른다.
#
# 🔴 왜 기본이 「막차가」인가 (2026-10-13, 사무소 요청: "상위 페이지 노출될 가격으로 등록").
#    「하루진입가」는 「노출이 시작되는」 값이라 1페이지 가격이 아니다. 그리고 네이버가 값을
#    모를 때 주는 70원(=모름)이 하루진입가에서 94%였다. 「막차가」는 모바일 5위·PC 10위 =
#    1페이지 마지막 자리라 사무소가 찾는 값과 같은 질문의 답이다. 막차가가 모르는 검색어는
#    그대로 「값 모름 · 최저가 시험」으로 남는다 — 70원을 가격처럼 걸지 않는다(#038).
#    「진입가」는 예전 기본값이고 한 달 기준이라 가장 비싸다(실측 40개 중앙값 모바일 1.41배 ·
#    PC 2.64배 — 하루 기준 대비).
BID_BASES = ("진입가", "하루진입가", "막차가")
DEFAULT_BID_BASIS = "막차가"


def bid_basis() -> str:
    """입찰가로 걸 값의 이름. `CHIYU_BID_BASIS` 로 바꾼다(화면 설정이 넣어 준다)."""
    _ensure_env()
    raw = os.getenv("CHIYU_BID_BASIS", "").strip()
    return raw if raw in BID_BASES else DEFAULT_BID_BASIS


def monthly_budget() -> int | None:
    """이 달에 쓰기로 한 돈. 없으면 None — 없는 값을 지어내지 않는다."""
    _ensure_env()
    raw = os.getenv("CHIYU_MONTHLY_BUDGET", "").strip()
    if not raw:
        return None
    try:
        value = int(raw)
    except ValueError:
        return None
    return value if value > 0 else None


# 조회 상한. 네이버 API 는 호출 수에 제한이 있고, 같은 검색어를 하루에 몇 번씩 다시
# 묻는 것은 시간도 호출 수도 버리는 일이다. 사무소가 화면에서 정한다(2026-09-12).
DEFAULT_KEYWORD_CACHE_HOURS = 24
# 🔴 2026-09-13 기본을 30 → 300 으로 올린다 (계약 §13.4).
#    30 은 「하루에 서른 개쯤 새로 보겠지」라는 짐작이었고, 실제로는 **팝업 상세를
#    여는 것마다 이 카운터를 태운다.** 대표님 화면에서 「폐암산재」 상세가
#    `found:false` 로 뜬 것이 그 결과다 — 수집 표에 없는 검색어를 실시간으로
#    받아야 하는데 상한이 먼저 닫혔다. 「검색하면 없으면 검색해서 불러와라」가
#    되려면 상한이 도구를 잠그는 자리에 있으면 안 된다.
#    이 값은 여전히 상한이고, 금고가 `CHIYU_KEYWORD_LOOKUPS_PER_DAY` 로 덮는다.
DEFAULT_KEYWORD_LOOKUPS_PER_DAY = 300


def _positive_env(name: str, default: int, ceiling: int) -> int:
    """`.env`·앱 설정에서 읽는 양수. 못 읽으면 기본값 — 지어내지 않는다."""
    _ensure_env()
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    if value <= 0:
        return default
    return min(value, ceiling)


def keyword_cache_hours() -> int:
    """실시간 조회 결과를 몇 시간 동안 다시 쓰나. `CHIYU_KEYWORD_CACHE_HOURS`."""
    return _positive_env("CHIYU_KEYWORD_CACHE_HOURS", DEFAULT_KEYWORD_CACHE_HOURS, 720)


def keyword_lookups_per_day() -> int:
    """하루에 새로 조회할 수 있는 검색어 수. `CHIYU_KEYWORD_LOOKUPS_PER_DAY`.

    🔴 이 상한은 **새 조회**만 센다. 보관해 둔 값을 다시 보는 것은 세지 않는다 —
       그러면 "오늘은 더 못 본다"가 되어 도구가 잠긴다.
    """
    return _positive_env("CHIYU_KEYWORD_LOOKUPS_PER_DAY", DEFAULT_KEYWORD_LOOKUPS_PER_DAY, 1000)


# 「답변 적은 글」의 기준. 몇 개 이하면 «내 답이 묻히지 않는다» 로 볼 것인가.
#
# 🔴 2026-09-12 기본을 2 → 5 로 올린다. 2 로 잡으면 후보가 거의 안 나온다 —
#    답변 수는 조회 창(50건) 안에서 센 **하한**이라 실제로는 더 많을 수 있는데,
#    그 하한이 2 이하인 글만 고르면 문이 지나치게 좁다. 5 면 「이미 여럿이 답해
#    묻히는 글」은 여전히 걸러지면서 답할 자리가 실제로 남는다.
#    코드에 박지 않고 사무소가 화면에서 고친다 — 표본이 쌓이면 바뀔 값이다.
DEFAULT_KIN_FEW_ANSWER_MAX = 5


def kin_few_answer_max() -> int:
    """「답변 적은 글」로 볼 답변 수 상한. `CHIYU_KIN_FEW_ANSWER_MAX`."""
    return _positive_env("CHIYU_KIN_FEW_ANSWER_MAX", DEFAULT_KIN_FEW_ANSWER_MAX, 50)


DEFAULT_MAX_MONTH_COST = 100_000


def month_ceiling() -> int:
    """예상 월 최대비용 상한. `.env` 의 `CHIYU_MAX_MONTH_COST` 로 올릴 수 있다.

    🔴 `bid_ceiling()` 과 짝이다. **입찰가 상한만 올리면 소용이 없다** —
       `push()` 가 이 값으로 다시 막기 때문이다. 실제로 그렇게 만들어 놓고
       "상한을 올렸는데 왜 안 되지"가 될 뻔했다 (2026-08-23).

    ⚠️ 이 숫자는 **실제 예상 지출이 아니라 이론상 최대치**다.
       "이 검색어를 검색한 사람이 **전부** 광고를 누른다면"을 가정한 값이라
       현실에서는 한참 아래로 나온다. 그래서 이 값을 실제 월 예산과 같게
       맞추면 지나치게 죈다. 실제 지출을 막는 것은 **광고관리자의 일예산**이고,
       이 값은 "말도 안 되는 조합을 통째로 거부"하는 자리다.
    """
    _ensure_env()
    raw = os.getenv("CHIYU_MAX_MONTH_COST", "").strip()
    if not raw:
        return DEFAULT_MAX_MONTH_COST
    try:
        v = int(raw)
    except ValueError:
        return DEFAULT_MAX_MONTH_COST
    return v if v > 0 else DEFAULT_MAX_MONTH_COST

# 🔴 **허용 목록**으로 간다 (2026-08-21 변경). 전에는 금지 목록이었다.
#
#    금지 목록의 문제 — 사용자가 파워컨텐츠 캠페인을 만들자 그것이 **금지 목록에 없어서
#    등록 대상이 될 수 있는 상태**가 됐다. 파워링크 기준으로 뽑은 입찰가를
#    파워컨텐츠 그룹에 넣으면 값의 의미가 다르다.
#    네이버가 새 캠페인 유형을 추가할 때마다 우리가 따라가야 하는 구조는 안전하지 않다.
#
#    이 도구가 다루는 것은 **파워링크(WEB_SITE) 하나뿐**이다. 나머지는 전부 거부한다.
#      SHOPPING       상품 피드 기반. 키워드 개념이 다르다
#      POWER_CONTENTS 콘텐츠(블로그) 노출. 입찰 체계가 별도다
#      BRAND_SEARCH   브랜드 검색. 정액제
#      PLACE          지역 노출. 이 사무소는 전국이 시장이라 애초에 안 맞는다
ALLOWED_CAMPAIGN_TP = ("WEB_SITE",)

# 계정이 '산재 사무소의 것'으로 보이는지 판단할 때 쓰는 말.
CHIYU_SIGNS = ("산재", "노무사", "근로복지", "휴업급여", "장해", "산업재해", "치유")

LOG = output_dir() / "광고등록_로그.jsonl"


class GuardFailed(RuntimeError):
    """계정·한도 검사에 걸렸다. 이 예외가 나면 아무것도 등록되지 않은 상태다."""


# ── 0) 최종 URL(랜딩) — 계약 §14.2 ──────────────────────────────────────
def normalize_links(raw: object) -> dict | None:
    """`{"pc": url, "mobile": url}` 를 네이버 `AdKeyword.links` 모양으로 바꾼다.

    apidoc 의 필드는 `links.pc.final` · `links.mobile.final` 이라 보내는 모양은
    `{"pc": {"final": url}, "mobile": {"final": url}}` 다.

    🔴 **UTM 조립과 `{keyword}` 치환은 앱(금고 `buildTrackedUrl`)이 한다.**
       엔진은 받은 문자열을 **그대로** 보낸다 — 여기서 한 번 더 만지면 같은
       키워드가 화면과 광고에서 다른 URL 을 갖는다(소스 이원화). 대신 스킴만
       본다: `http(s)://` 가 아니면 거절한다. 엉뚱한 스킴(`javascript:`·
       `file:`·오타 `htp://`)이 그대로 광고에 걸리면 클릭이 전부 죽는데,
       그 사실은 **돈이 나간 뒤에야** 드러난다.

    이미 `{"pc": {"final": url}}` 모양으로 정규화된 값도 그대로 받는다 —
    `plan()` 이 넣어 둔 값을 `push()` 가 **다시 검사**하기 때문이다(호출자가
    손으로 조립한 `plan_result` 를 믿지 않는 이 파일의 규칙과 같다).

    반환: 보낼 것이 없으면 `None`, 있으면 위 모양의 dict.
    예외: `ValueError` — 호출자(`serve.py`)가 400 으로 바꿔 돌려준다.
    """
    if raw is None or raw == "" or raw == {}:
        return None
    if not isinstance(raw, dict):
        raise ValueError(f"links 는 {{pc, mobile}} 객체여야 합니다: {raw!r}")
    unknown = [k for k in raw if k not in ("pc", "mobile")]
    if unknown:
        raise ValueError(f"links 에 모르는 칸이 있습니다: {', '.join(map(str, unknown))}")
    out: dict[str, dict[str, str]] = {}
    for key in ("pc", "mobile"):
        value = raw.get(key)
        if isinstance(value, dict):          # 이미 정규화된 모양
            value = value.get("final")
        if value is None:
            continue
        if not isinstance(value, str):
            raise ValueError(f"links.{key} 는 문자열이어야 합니다: {value!r}")
        url = value.strip()
        if not url:
            continue
        if not url.lower().startswith(("http://", "https://")):
            raise ValueError(
                f"links.{key} 는 http:// 또는 https:// 로 시작해야 합니다: {url!r}")
        out[key] = {"final": url}
    return out or None


def link_urls(links: dict | None) -> dict[str, str]:
    """`normalize_links` 결과에서 사람이 읽을 URL 만 뽑는다(로그·원장용)."""
    if not links:
        return {}
    return {key: value["final"] for key, value in links.items()
            if isinstance(value, dict) and value.get("final")}


# ── 1) 계정 진단 — 안전장치 7번 ──────────────────────────────────────────
# 기존 키워드 중 산재 관련이 이 비율 미만이면 **다른 업종 계정**으로 본다.
#
# 🔴 왜 `any()` 로는 안 되는가 (2026-08-23 실측).
#    .env 의 키가 가리키던 계정은 성형·보호구 쇼핑몰이었다 —
#    캠페인이 `보호 파워 PC`·`보호 쇼핑`, 키워드가 `성형관리`·`안면가리개`·
#    `코보호대` 였다. 그런데 그중 **`공상산재차이` 한 건**이 섞여 있었고,
#    `any(sign in blob)` 이 그 하나에 걸려 `산재계정처럼보임=True` 를 냈다.
#    그 결과 "다른 업종의 계정으로 보입니다" 경고 문장이 **통째로 꺼졌다.**
#    47개 중 1개(2%)를 근거로 남의 계정을 우리 계정처럼 표시한 셈이다.
#
#    이 값이 관문은 아니다(관문은 `CHIYU_AD_CUSTOMER_ID` 다). 하지만
#    **경고를 끄는 스위치**라서, 틀리면 사람이 확인할 마지막 신호가 사라진다.
MIN_CHIYU_RATIO = 0.20
MIN_CHIYU_HITS = 3


def _looks_chiyu(names: list[str], kws: list[str]) -> tuple[bool, int]:
    """산재 계정처럼 보이는가. **한 건으로는 인정하지 않는다.**

    Returns: (판정, 산재 관련 키워드 수)
    """
    hits = sum(1 for k in kws if any(s in k for s in CHIYU_SIGNS))
    # 캠페인 이름 자체가 산재를 말하면 그것만으로도 인정한다.
    if any(s in n for n in names for s in CHIYU_SIGNS):
        return True, hits
    if not kws:
        # 빈 계정은 "아니다"로 둔다. 판단할 근거가 없는 것을 통과로 읽으면 안 된다.
        return False, 0
    return (hits >= MIN_CHIYU_HITS and hits / len(kws) >= MIN_CHIYU_RATIO), hits


def diagnose(client, allow_account: str | None = None) -> dict:
    """이 키가 **누구의 계정**을 가리키는지 확인한다.

    판정 근거를 두 가지로 둔다.
      ① `.env` 의 `CHIYU_AD_CUSTOMER_ID` 와 일치하는가 — 가장 확실하다
      ② 기존 키워드에 산재 관련 말이 있는가 — ①이 없을 때의 차선

    ②만으로 통과시키지 않는다. **빈 계정도 ②를 통과**해 버리기 때문이다.
    """
    expected = os.getenv("CHIYU_AD_CUSTOMER_ID", "").strip()
    actual = str(getattr(client.settings, "customer_id", "") or "")

    campaigns = client.campaigns()
    names, kws, types = [], [], []
    for cp in campaigns:
        names.append(str(cp.get("name") or ""))
        types.append(str(cp.get("campaignTp") or ""))
    # 확인해 둔 번호와 같으면 판정은 번호로 끝난다 — «산재 계정처럼 보이나»(모든 검색어 읽기)는 번호가 없거나
    # 다를 때만 필요하다. 전에는 매번 전 계정 검색어를 0.6초 간격으로 읽어 첫 화면이 느렸다(2026-09-28).
    if not (expected and expected == actual and not allow_account):
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=6) as pool:
            ags = [ag for part in pool.map(lambda cp: client.adgroups(cp.get("nccCampaignId")) or [], campaigns)
                   for ag in part]
            for part in pool.map(lambda ag: client.adgroup_keywords(ag.get("nccAdgroupId")) or [], ags):
                kws.extend(str(k.get("keyword") or "") for k in part)

    looks_chiyu, 산재수 = _looks_chiyu(names, kws)

    # 🔴 명시적 승인. 관문을 '끄는' 옵션은 만들지 않았다 — 끄는 스위치는 언젠가
    #    켜진 채로 남는다. 대신 **실제 CUSTOMER_ID 를 손으로 적어야만** 통과한다.
    #    타이핑한 사람은 자기가 어느 계정에 쓰는지 반드시 알고 있다.
    if allow_account:
        ok = str(allow_account).strip() == actual
        why = (f"명시적 승인({actual}). ⚠️ 치유 계정 검증을 건너뛴 상태입니다."
               if ok else
               f"승인값 {allow_account} 이 실제 계정 {actual} 과 다릅니다.")
        return {
            "customer_id": actual, "expected": expected or None,
            "통과": ok, "사유": why, "명시승인": True,
            "캠페인수": len(campaigns), "캠페인": names, "유형": types,
            "기존키워드수": len(kws), "기존키워드샘플": kws[:8],
            "산재계정처럼보임": looks_chiyu,
        }

    if expected:
        ok = actual == expected
        why = ("사무소 광고계정으로 확인된 계정입니다." if ok else
               f"확인해 둔 사무소 계정은 {expected} 인데 지금 연결된 키는 {actual} 계정입니다. "
               "키를 잘못 넣었거나 다른 계정 키입니다 — 「API 설정」에서 키를 확인하세요.")
    else:
        ok = False
        # 🔴 문구는 **사무소가 누를 자리**를 말한다 (2026-09-28). 전에는 «.env 에 없습니다»
        #    였는데, 앱을 쓰는 사무소에는 .env 가 없다 — 대표님이 그 문장을 보고 막혔다.
        why = (f"사무소 광고계정 확인이 아직 안 됐습니다. 「검색광고」 탭의 「계정 확인」에서 "
               f"「이 계정이 사무소 계정이 맞습니다」를 누르거나, 「API 설정 → 집행 안전 확인 → "
               f"치유 광고계정 확인 ID」에 {actual or '연결된 계정 번호'} 를 넣어 주세요. "
               "확인 전에는 어느 계정에 돈이 나가는지 확정할 수 없어 등록을 막습니다."
               + ("" if looks_chiyu else
                  f" 게다가 기존 키워드 {len(kws)}개 중 산재 관련은 {산재수}개뿐입니다"
                  + (f"(캠페인: {', '.join(names[:3])}) " if names else " ")
                  + "— 다른 업종의 계정으로 보입니다."))

    return {
        "customer_id": actual,
        "expected": expected or None,
        "통과": ok,
        "사유": why,
        "캠페인수": len(campaigns),
        "캠페인": names,
        "유형": types,
        "기존키워드수": len(kws),
        "기존키워드샘플": kws[:8],
        "산재계정처럼보임": looks_chiyu,
    }


# ── 2) 대상 광고그룹 고르기 ──────────────────────────────────────────────
def pick_adgroup(client, adgroup_id: str | None = None) -> dict:
    """등록할 광고그룹. 지정이 없으면 조건에 맞는 것을 찾되, **만들지는 않는다.**

    광고그룹 생성까지 자동화하면 실수했을 때 되돌릴 것이 늘어난다.
    없으면 사무소가 광고관리자에서 직접 만들도록 안내한다.
    """
    from . import adaccount

    skipped_tp: list[str] = []
    쓸만: list[dict] = []
    for cp in client.campaigns():
        tp = str(cp.get("campaignTp") or "")
        if tp not in ALLOWED_CAMPAIGN_TP:
            skipped_tp.append(f"{cp.get('name')}({tp})")
            continue
        for ag in client.adgroups(cp.get("nccCampaignId")) or []:
            if adgroup_id and ag.get("nccAdgroupId") != adgroup_id:
                continue
            # 🔴 CRIT-4 (2026-08-22). 하루 예산이 없으면 네이버에서는 **무제한**이다.
            #    `int(... or 0)` 로 0 취급하면 가장 위험한(무제한) 그룹이 가장 깨끗하게
            #    통과한다 — **"모르면/없으면 거부"**.
            # 🔴 2026-09-28. 예산은 세 겹이다(그룹 · 공유 예산 · 캠페인). 그룹 칸만 보면
            #    캠페인에 예산을 걸어 둔 그룹도 «무제한»으로 막았다. `adaccount` 가 셋을
            #    다 보고 가장 작은 값을 쓴다. 상한도 상수(10,000원)가 아니라 설정의 「하루 최대」다.
            예산 = adaccount.effective_budget(cp, ag)
            막힘 = adaccount._blocked(cp, ag, 예산)
            if 막힘:
                raise GuardFailed(f"광고그룹 '{ag.get('name')}' — {막힘}")
            budget = int(예산["amount"])
            쓸만.append({"campaign": cp, "adgroup": ag,
                          "id": ag.get("nccAdgroupId"), "name": ag.get("name"),
                          "daily_budget": budget,
                          "pc_weight": ag.get("pcNetworkBidWeight"),
                          "mobile_weight": ag.get("mobileNetworkBidWeight")})

    if not 쓸만:
        msg = ("등록할 수 있는 광고그룹이 없습니다. 이 도구는 **파워링크(WEB_SITE)** 에만 "
               "등록합니다. 광고관리자에서 파워링크 캠페인과 광고그룹을 먼저 만들어 주세요.")
        if skipped_tp:
            msg += f" (건너뛴 캠페인: {', '.join(skipped_tp)})"
        raise GuardFailed(msg)

    # 🔴 **여럿이면 고르게 한다. 조용히 첫 번째를 쓰지 않는다** (2026-08-27).
    #    사무소가 광고그룹을 PC 용·모바일 용 둘로 나눠 운영하기로 했다. 그러면
    #    «첫 번째» 는 **PC 검색어를 모바일 그룹에 넣는 일**이 된다. 그것도
    #    성공 메시지와 함께. 예전에는 그룹이 하나뿐이라 안전했을 뿐이다.
    if len(쓸만) > 1 and not adgroup_id:
        이름 = " · ".join(f"{g['name']}({g['id']})" for g in 쓸만)
        raise GuardFailed(
            f"등록할 수 있는 광고그룹이 {len(쓸만)}개입니다 — 어디에 넣을지 "
            f"골라 주셔야 합니다. 아무거나 고르면 PC 검색어가 모바일 그룹에 "
            f"들어가도 성공으로 보입니다. 후보: {이름}")
    return 쓸만[0]


def list_adgroups(client) -> list[dict]:
    """등록 가능한 광고그룹 목록. 화면이 고르게 하려고 낸다.

    `pick_adgroup()` 과 **같은 관문**을 지난 것만 나온다 — 화면에는 보이는데
    누르면 거부당하는 일이 없어야 한다.
    """
    from . import adaccount

    out = []
    for cp in client.campaigns():
        if str(cp.get("campaignTp") or "") not in ALLOWED_CAMPAIGN_TP:
            continue
        for ag in client.adgroups(cp.get("nccCampaignId")) or []:
            예산 = adaccount.effective_budget(cp, ag)
            막힘 = adaccount._blocked(cp, ag, 예산)
            out.append({
                "id": ag.get("nccAdgroupId"), "name": ag.get("name"),
                "campaign": cp.get("name"), "daily_budget": 예산["amount"] or 0,
                "budget_text": 예산["text"],
                "status": ag.get("status"),
                "pc_weight": ag.get("pcNetworkBidWeight"),
                "mobile_weight": ag.get("mobileNetworkBidWeight"),
                "blocked": 막힘,
            })
    return out


# ── 3) 등록 계획 — 여기까지는 절대 돈이 안 나간다 ────────────────────────
def plan(adtbl, existing: list[str] | None = None,
         max_keywords: int = MAX_KEYWORDS, max_bid: int | None = None,
         max_month_cost: int | None = None, links: object = None) -> dict:
    """무엇을 얼마에 등록할지 계산한다. **미리보기 전용이다.**

    입찰가는 `최소노출입찰가`(진입가)를 쓴다. 예상CPC 는 1위 노출가라
    그걸로 등록하면 예산이 며칠 만에 마른다 (#017).

    🔴 CRIT-3 (2026-08-22). `max_bid`·`max_month_cost`·`max_keywords` 는
    CLI 플래그·API 요청 바디에서 그대로 넘어온다. 검증: `max_bid=999999,
    max_month_cost=10**9` 를 주면 17,220원짜리 입찰가도 `한도초과: False`로
    통과했다 — 호출자가 자기 판정을 스스로 매기는 셈이다. 그래서 여기서는
    파라미터가 **모듈 상한을 넘어서 완화할 수는 없고, 더 죄는 것만** 허용한다.
    실제 지출 상한은 `push()` 가 이 값과 무관하게 모듈 상수로 다시 검사한다
    (2차 방어, 아래 push() 참고).
    """
    # 🔴 기본값을 **상수가 아니라 함수**로 잡는다 (2026-08-23).
    #    전에는 `max_bid: int = MAX_BID` 였다. 그러면 호출자가 생략했을 때
    #    `.env` 로 올린 값이 무시되고 옛 상수가 쓰인다. 실제로 `serve.py` 가
    #    `or adpush.MAX_MONTH_COST` 로 넘겨서, `.env` 에 100만원을 넣었는데도
    #    "🔴 상한 100,000원 초과"가 떴다. **호출부가 실수할 수 없게** 만든다.
    요청상한 = int(max_bid) if max_bid is not None else bid_ceiling()
    max_bid = min(요청상한, bid_ceiling())
    요청월상한 = int(max_month_cost) if max_month_cost is not None else month_ceiling()
    max_month_cost = min(요청월상한, month_ceiling())
    max_keywords = min(int(max_keywords), MAX_KEYWORDS)
    if max_keywords < 1:
        max_keywords = 0
    # 계약 §14.2. 안 주면 예전 그대로(광고그룹의 URL 을 따른다).
    링크 = normalize_links(links)

    have = {str(x).replace(" ", "") for x in (existing or [])}
    rows, skipped = [], []

    for _, r in adtbl.iterrows():
        kw = str(r["키워드"])
        if len(rows) >= max_keywords:
            # LOW (2026-08-22). 이 검사를 append 뒤에 두면 `max_keywords=0`
            # 일 때도 append 가 먼저 일어나 for 문 종료 시점에 1개가 남아
            # 있었다. 등록 여부 판단 전에 먼저 막는다.
            break
        bid = int(r.get("진입가") or 0)
        if kw.replace(" ", "") in have:
            skipped.append({"키워드": kw, "사유": "이미 등록돼 있음"})
            continue
        if bid <= 0:
            skipped.append({"키워드": kw, "사유": "진입가 없음"})
            continue
        if bid > max_bid:
            skipped.append({"키워드": kw, "사유": f"진입가 {bid:,}원 > 상한 {max_bid:,}원"})
            continue
        # 🔴 HIGH (2026-08-22). `월최대비용` 이 없으면 `int(... or 0)` 이
        # 0으로 채워 `month_cost: 0, 한도초과: False` 를 항상 만들어냈다 —
        # 모르는 값을 "안전한 값"으로 취급한 것이다. 형제 검사인 `진입가`
        # (바로 위)는 없으면 거부(닫힘)로 이미 처리돼 있는데 이 열만 열려
        # 있었다. 모르면 건너뛴다 — "0원"과 "모름"을 구분한다.
        month_cost_raw = r.get("월최대비용")
        if month_cost_raw is None or (isinstance(month_cost_raw, float) and month_cost_raw != month_cost_raw):
            skipped.append({"키워드": kw, "사유": "월최대비용 없음"})
            continue
        month_cost_val = int(month_cost_raw)
        if month_cost_val <= 0:
            skipped.append({"키워드": kw, "사유": "월최대비용 없음"})
            continue
        row = {
            "키워드": kw,
            "입찰가": bid,
            "월검색": int(r.get("총검색량") or 0),
            "월최대비용": month_cost_val,
            "근거": f"월 {int(r.get('총검색량') or 0):,}회 검색 · 진입가 {bid:,}원",
        }
        if 링크:
            # 보낼 모양 그대로 싣는다. 화면(확인창)도 이 값을 보여 준다.
            row["links"] = 링크
            row["최종URL"] = link_urls(링크)
        rows.append(row)

    month_cost = sum(x["월최대비용"] for x in rows)
    over = month_cost > max_month_cost
    return {
        "rows": rows,
        "skipped": skipped,
        "n": len(rows),
        "month_cost": month_cost,
        "max_month_cost": max_month_cost,
        # 🔴 **실제로 쓴** 상한을 돌려준다. 호출자가 요청값으로 안내 문구를
        #    만들면 "상한(5,000원)을 넘었습니다" 옆에 "> 상한 3,000원"이
        #    나란히 뜬다 — 실제로 그렇게 나갔다 (2026-08-23).
        "max_bid": max_bid,
        # 계약 §14.2 — 확인창·원장이 최종 URL 을 바로 읽게 계획에도 같이 낸다.
        "links": 링크,
        "최종URL": link_urls(링크),
        "요청상한": 요청상한,
        "상한깎임": 요청상한 > max_bid,
        "한도초과": over,
        "요약": (f"{len(rows)}개 등록 예정 · 예상 월 최대 {month_cost:,}원"
                 + (f" — 🔴 상한 {max_month_cost:,}원 초과" if over else "")),
    }


def _append_log(record: dict) -> None:
    """로그 한 줄을 남긴다. push·remove 둘 다 쓴다 (중복 제거 목적일 뿐, 동작은 그대로다)."""
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")


# ── 4) 실제 등록 ────────────────────────────────────────────────────────
def push(client, adgroup_id: str, plan_result: dict, *,
         confirm: bool = False, diag: dict | None = None) -> dict:
    """계획을 실제로 등록한다. **일시중지 상태로 들어간다.**

    `confirm=True` 가 없으면 아무 요청도 보내지 않는다. 기본값이 '안 나감'인 이유는
    이 함수를 실수로 부르는 것이 이 프로젝트에서 유일하게 되돌릴 수 없는 사고이기 때문이다.
    """
    if not confirm:
        return {"실행": False, "사유": "confirm=True 가 아닙니다. 아무것도 등록하지 않았습니다."}
    if diag is None or not diag.get("통과"):
        raise GuardFailed(
            "계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    require_limits()

    rows = plan_result.get("rows") or []
    if not rows:
        return {"실행": False, "사유": "등록할 키워드가 없습니다."}

    # 🔴 CRIT-3(b) (2026-08-22). `plan_result` 는 호출자가 만든 dict 다 — API 를
    # 거치지 않고 손으로 조립해서 넘길 수도 있다. 검증: `plan(max_bid=999999,
    # max_month_cost=10**9)` 를 부르면 17,220원짜리 입찰가도 `한도초과: False`로
    # 통과했다. `plan()` 을 고쳐도(위) `push()` 가 `plan_result["한도초과"]`
    # (호출자 스스로의 판정)를 그대로 믿으면 방어선이 한 겹뿐이다. 그래서 여기서는
    # `plan_result` 가 무엇을 주장하든 상관없이 **모듈 상수로 다시** 검사한다.
    stated_cost = int(plan_result.get("month_cost") or 0)
    actual_cost = sum(int(x.get("월최대비용") or 0) for x in rows)
    월상한 = month_ceiling()
    if stated_cost > 월상한 or actual_cost > 월상한:
        raise GuardFailed(
            f"예상 월 비용이 상한 {월상한:,}원을 넘습니다 "
            f"(plan_result 보고값 {stated_cost:,}원 / 실계산 {actual_cost:,}원).")
    입찰상한 = bid_ceiling()
    bad_bids = [x for x in rows if not (0 < int(x.get("입찰가") or 0) <= 입찰상한)]
    if bad_bids:
        raise GuardFailed(
            f"입찰가 상한 {입찰상한:,}원을 넘거나 0 이하인 키워드가 있습니다: "
            + ", ".join(str(x.get("키워드")) for x in bad_bids[:5]))
    if len(rows) > MAX_KEYWORDS:
        raise GuardFailed(f"등록 개수 {len(rows)}개가 상한 {MAX_KEYWORDS}개를 넘습니다.")

    # 🔴 최종 URL 도 `plan_result` 를 믿지 않고 **여기서 다시 검사한다**
    #    (위 금액 검사와 같은 이유 — `plan_result` 는 호출자가 조립할 수 있다).
    #    계약 §14.2: 없으면 예전 그대로 광고그룹 URL 을 따른다.
    body, urls = [], []
    for x in rows:
        try:
            링크 = normalize_links(x.get("links"))
        except ValueError as exc:
            raise GuardFailed(
                f"최종 URL 이 올바르지 않습니다 — {x.get('키워드')}: {exc}") from exc
        item = {
            "nccAdgroupId": adgroup_id,
            "keyword": x["키워드"],
            "bidAmt": int(x["입찰가"]),
            "useGroupBidAmt": False,
            "userLock": True,      # ⭐ 안전장치 1 — 일시중지 상태로 등록
        }
        if 링크:
            item["links"] = 링크
        body.append(item)
        urls.append(link_urls(링크))

    # 🔴 HIGH (2026-08-22). API 호출과 로그 기록 사이에 예외가 나면(응답 JSON
    # 파싱 실패 등 — api.py 의 `response.json()` 은 무방비) 등록은 나갔는데
    # 로그는 한 줄도 안 남는다. 그래서 **보내기 전에 '의도'를, 받은 뒤에
    # '결과'를 따로** 남긴다. uuid 로 짝지어서 중간에 죽어도 무엇을
    # 시도했는지는 로그에 남는다.
    op_id = str(uuid.uuid4())
    _append_log({
        "시각": datetime.now().isoformat(timespec="seconds"),
        "종류": "의도", "op_id": op_id,
        "customer_id": diag.get("customer_id"),
        "명시승인": bool(diag.get("명시승인")),
        "adgroup": adgroup_id,
        "등록예정수": len(rows),
        "키워드": [x["키워드"] for x in rows],
        "월최대비용": actual_cost,
        # 계약 §14.2 — **어느 URL 로 걸었는지**를 남긴다. 이 값이 없으면
        # 나중에 유입이 안 잡힐 때 «UTM 을 안 붙였나, 붙였는데 틀렸나»를
        # 가릴 방법이 없다(원장은 이 로그로만 복원된다).
        "최종URL": {x["키워드"]: u for x, u in zip(rows, urls) if u},
    })

    created = client._request("POST", "/ncc/keywords",
                              params={"nccAdgroupId": adgroup_id}, json_body=body)
    created = created or []

    # 🔴 HIGH-8 (#020 재발, 2026-08-22). #020 의 규칙 "성공/실패는 응답 코드가
    # 아니라 조회로 확인한다"는 절반만 지켜져 있었다 — 응답을 세기만 하고
    # 실제로 그 키워드가 광고그룹에 존재하는지는 아무도 재조회하지 않았다.
    after = client.adgroup_keywords(adgroup_id) or []
    after_ids = {str(k.get("nccKeywordId")) for k in after}
    created_ids = [str(c.get("nccKeywordId")) for c in created if c.get("nccKeywordId")]
    confirmed_ids = [i for i in created_ids if i in after_ids]
    verified = bool(created_ids) and len(confirmed_ids) == len(rows) == len(created_ids)

    # 🔴 HIGH-10 (2026-08-22). 이름·개수만 남기면 `remove()` 로 되돌릴 방법이
    # 없다 — `remove()` 는 `nccKeywordId` 를 받는다. 응답의 ID·입찰가·잠금
    # 상태를 그대로 남긴다.
    kw_log = []
    for i, x in enumerate(rows):
        c = created[i] if i < len(created) else {}
        entry = {
            "키워드": x["키워드"],
            "nccKeywordId": c.get("nccKeywordId"),
            "bidAmt": c.get("bidAmt"),
            "userLock": c.get("userLock"),
        }
        # 보낸 값을 적되, 응답이 URL 을 돌려주면 **응답 쪽**을 믿는다.
        # 🔴 여기는 **등록이 이미 나간 뒤**다. 응답 모양이 예상과 달라도
        #    예외를 던지면 등록은 됐는데 로그가 안 남는다 — 보낸 값으로 적는다.
        보낸URL = urls[i] if i < len(urls) else {}
        try:
            받은URL = link_urls(normalize_links(c.get("links")))
        except (ValueError, TypeError, AttributeError):
            받은URL = {}
        if 받은URL or 보낸URL:
            entry["최종URL"] = 받은URL or 보낸URL
        kw_log.append(entry)

    record = {
        "시각": datetime.now().isoformat(timespec="seconds"),
        "종류": "결과", "op_id": op_id,
        "customer_id": diag.get("customer_id"),
        "명시승인": bool(diag.get("명시승인")),
        "adgroup": adgroup_id,
        "등록수": len(rows),
        "월최대비용": actual_cost,
        "키워드": kw_log,
        "응답건수": len(created),
        "요청": len(rows),
        "확인": len(confirmed_ids),
        "검증됨": verified,
    }
    _append_log(record)

    return {
        "실행": True,
        "등록수": len(created),
        "확인수": len(confirmed_ids),
        "검증됨": verified,
        "상태": "전부 일시중지 상태입니다. 광고관리자에서 확인 후 직접 켜세요.",
        "로그": str(LOG),
        "기록": record,
    }


# ── 4-2) 일괄 등록 — 개수 상한 없이, 하루 예산으로 돈을 막는다 ─────────────
# 네이버 `POST /ncc/keywords` 는 한 번에 100개까지 받는다(API 문서 «The maximum number
# of requests is 100»). 그보다 많으면 나눠 보낸다.
BULK_CHUNK = 100


def push_bulk(client, adgroup_id: str, items: list[dict], *, confirm: bool = False,
              diag: dict | None = None, start_now: bool = False) -> dict:
    """고른 검색어를 한 광고그룹에 한꺼번에 넣는다.

    ## 🔴 왜 개수 상한(`MAX_KEYWORDS` 20개)을 여기서는 안 쓰나 (2026-09-28, 대표님 지시)

    > "어차피 한도 정해두면 되니까 몇개를 등록해도 상관없지"

    맞다. 키워드는 **눌려야** 돈이 나가고, 네이버는 광고그룹 하루 예산에서 광고를 멈춘다.
    그래서 돈을 막는 자리는 «몇 개 넣나»가 아니라 **그 그룹의 하루 예산**이다. 대신
    그 자리를 이 함수가 **직접 다시** 확인한다 — 화면이 본 값을 믿지 않는다.

        ① 계정 진단 통과 · `confirm=True`
        ② 그룹을 지금 다시 읽는다 — 파워링크 · 하루 예산이 켜져 있고(세 겹 중 최소)
           설정의 「하루 최대」 이하 · 하루 예산 × 30.4 가 「한 달 최대」 이하
        ③ 입찰가마다 70원 ≤ 입찰가 ≤ min(「클릭 한 번 최대」, 그룹 하루 예산 ÷ 2)
        ④ 최종 URL 은 http(s) 이고 **그 그룹의 사이트와 같은 주소**여야 한다 — 다른
           사이트로 보내면 네이버 검수에서 반려되거나 엉뚱한 곳으로 클릭이 간다
        ⑤ 그룹에 이미 있는 검색어는 건너뛴다 · 그룹 키워드 수 상한(1,000)을 넘기지 않는다
        ⑥ 보내기 전에 «의도», 받은 뒤에 «결과»를 로그에 남기고, **다시 조회해서** 확인한다

    `start_now=False`(기본)면 전부 **꺼진 채(일시중지)** 로 들어간다. 켜기는 사람이 고른다.
    """
    from . import adaccount, adselect

    if not confirm:
        return {"실행": False, "사유": "confirm=True 가 아닙니다. 아무것도 등록하지 않았습니다."}
    if diag is None or not diag.get("통과"):
        raise GuardFailed("계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    require_limits()
    if not items:
        return {"실행": False, "사유": "등록할 검색어가 없습니다."}

    state = adaccount.group_state(client, adgroup_id)
    if state["blocked"]:
        raise GuardFailed(f"광고그룹 「{state['group'].get('name')}」 — {state['blocked']}")
    하루 = int(state["budget"]["amount"])
    기간 = adaccount.ad_period()
    if 기간["budget"] and 하루 * 기간["days"] > 기간["budget"]:
        raise GuardFailed(f"그룹 하루 예산 {하루:,}원을 {기간['days']}일 내내 쓰면 {하루 * 기간['days']:,}원으로 "
                          f"기간 총 한도 {기간['budget']:,}원을 넘습니다. 그룹 하루 예산을 낮추세요.")
    if 하루 * adaccount.MONTH_DAYS > month_ceiling():
        raise GuardFailed(f"그룹 하루 예산 {하루:,}원을 한 달 내내 쓰면 약 {int(하루 * adaccount.MONTH_DAYS):,}원으로 "
                          f"설정의 한 달 최대 {month_ceiling():,}원을 넘습니다.")
    입찰한도 = adselect.BidRule("모바일", "하루진입가", bid_ceiling(), 하루).cap
    사이트 = adaccount.host_of(state.get("site"))

    body, skipped = [], []
    seen: set[str] = set()
    existing = {str(k.get("keyword") or "").replace(" ", "")
                for k in client.adgroup_keywords(adgroup_id) or []}
    for x in items:
        kw = str(x.get("keyword") or "").strip()
        key = kw.replace(" ", "")
        if not kw or key in seen:
            continue
        seen.add(key)
        if key in existing:
            skipped.append({"keyword": kw, "why": "이 광고그룹에 이미 있습니다"})
            continue
        try:
            bid = int(x.get("bid"))
        except (TypeError, ValueError):
            raise GuardFailed(f"「{kw}」 입찰가가 숫자가 아닙니다: {x.get('bid')!r}") from None
        if not (70 <= bid <= 입찰한도) or bid % 10:
            raise GuardFailed(f"「{kw}」 입찰가 {bid:,}원이 허용 범위(70원~{입찰한도:,}원, 10원 단위)를 "
                              "벗어납니다. 아무것도 등록하지 않았습니다.")
        try:
            링크 = normalize_links(x.get("links"))
        except ValueError as exc:
            raise GuardFailed(f"「{kw}」 최종 URL 이 올바르지 않습니다: {exc}") from exc
        if 링크 and 사이트:
            다른 = [u for u in link_urls(링크).values() if adaccount.host_of(u) != 사이트]
            if 다른:
                raise GuardFailed(f"「{kw}」 최종 URL({다른[0]})이 광고그룹의 사이트({state.get('site')})와 "
                                  "다른 주소입니다. 네이버는 등록한 사이트 안의 주소만 받습니다 — "
                                  "「API 설정 → 랜딩 URL」을 그 사이트 주소로 맞춰 주세요.")
        item = {"nccAdgroupId": adgroup_id, "keyword": kw, "bidAmt": bid,
                "useGroupBidAmt": False, "userLock": not start_now}
        if 링크:
            item["links"] = 링크
        body.append(item)
    if not body:
        return {"실행": False, "사유": "새로 넣을 검색어가 없습니다.", "건너뜀": skipped}
    if len(existing) + len(body) > adaccount.GROUP_KEYWORD_LIMIT:
        raise GuardFailed(f"이 그룹에는 이미 {len(existing):,}개가 있어 {len(body):,}개를 더 넣으면 그룹 상한 "
                          f"{adaccount.GROUP_KEYWORD_LIMIT:,}개를 넘습니다. 새 광고그룹을 만들어 나눠 넣으세요.")

    op_id = str(uuid.uuid4())
    _append_log({
        "시각": datetime.now().isoformat(timespec="seconds"), "종류": "의도", "op_id": op_id,
        "customer_id": diag.get("customer_id"), "명시승인": bool(diag.get("명시승인")),
        "adgroup": adgroup_id, "등록예정수": len(body), "경로": "일괄",
        "하루예산": 하루, "입찰한도": 입찰한도, "바로켜기": bool(start_now),
        "키워드": [x["keyword"] for x in body],
        "최종URL": {x["keyword"]: link_urls(x.get("links")) for x in body if x.get("links")},
    })

    created: list[dict] = []
    failed: list[dict] = []
    for i in range(0, len(body), BULK_CHUNK):
        chunk = body[i:i + BULK_CHUNK]
        try:
            created.extend(client._request("POST", "/ncc/keywords",
                                           params={"nccAdgroupId": adgroup_id}, json_body=chunk) or [])
        except Exception as exc:                                 # noqa: BLE001 — 앞 묶음은 이미 들어갔다
            failed.append({"묶음": i // BULK_CHUNK + 1, "키워드": [x["keyword"] for x in chunk],
                           "사유": f"{type(exc).__name__}: {exc}"[:300]})

    # 응답이 아니라 **조회**로 확인한다 (#020).
    after = client.adgroup_keywords(adgroup_id) or []
    by_name = {str(k.get("keyword") or "").replace(" ", ""): k for k in after}
    kw_log, confirmed = [], 0
    for x in body:
        got = by_name.get(x["keyword"].replace(" ", ""))
        if got and str(got.get("keyword") or "").replace(" ", "") not in existing:
            confirmed += 1
        kw_log.append({
            "키워드": x["keyword"],
            "nccKeywordId": (got or {}).get("nccKeywordId"),
            "bidAmt": (got or {}).get("bidAmt", x["bidAmt"]),
            "userLock": (got or {}).get("userLock", x["userLock"]),
            **({"최종URL": link_urls(x.get("links"))} if x.get("links") else {}),
            **({} if got else {"확인": False}),
        })
    verified = confirmed == len(body) and not failed
    _append_log({
        "시각": datetime.now().isoformat(timespec="seconds"), "종류": "결과", "op_id": op_id,
        "customer_id": diag.get("customer_id"), "명시승인": bool(diag.get("명시승인")),
        "adgroup": adgroup_id, "경로": "일괄",
        "등록수": confirmed, "요청": len(body), "확인": confirmed, "응답건수": len(created),
        "검증됨": verified, "실패묶음": failed or None,
        # 원장(`console_data._ad_log_index`)은 확인된 줄만 싣는다 — 못 찾은 줄은 빼고 남긴다.
        "키워드": [k for k in kw_log if k.get("nccKeywordId")],
        "미확인": [k["키워드"] for k in kw_log if not k.get("nccKeywordId")] or None,
    })
    return {
        "실행": True, "요청": len(body), "확인수": confirmed, "검증됨": verified,
        "실패": failed, "건너뜀": skipped, "켜짐": bool(start_now),
        "그룹": state["group"].get("name"), "하루예산": 하루,
        "요약": (f"{confirmed:,}개를 「{state['group'].get('name')}」에 넣었습니다"
                 + (" · 바로 켰습니다" if start_now else " · 꺼진 채로 넣었습니다(아래 목록에서 켜세요)")
                 + (f" · {len(body) - confirmed:,}개는 다시 읽었을 때 보이지 않습니다" if confirmed < len(body) else "")
                 + (f" · 건너뜀 {len(skipped):,}개" if skipped else "")
                 + " — 네이버 검수가 끝나야 노출됩니다"),
        "로그": str(LOG),
    }


# ── 5) 되돌리기 ─────────────────────────────────────────────────────────
def remove(client, adgroup_id: str, keyword_ids: list[str], *,
          confirm: bool = False, diag: dict | None = None) -> dict:
    """등록한 키워드를 지운다.

    테스트로 넣은 것을 남겨 두면 나중에 누가 일괄로 켤 때 같이 켜진다.
    **넣는 기능을 만들면 빼는 기능도 같이 만든다.**

    🔴 CRIT-5 (2026-08-22). 이전에는 `confirm` 만 확인했다. `push_ads.py` 의
    `--remove` 가 계정 진단(1번 관문) **앞에서** 이 함수를 불렀기 때문에, 모듈
    헤더에 적힌 "이 키는 치유 계정이 아니다 — 남의 계정에 키워드 46개" 상황에서도
    삭제가 그대로 나갈 수 있었다. `push()` 는 이미 `diag` 를 요구한다 — 같은
    요구를 여기도 건다. **호출자가 실수해도 이 모듈 자체가 막는다.**
    `adgroup_id` 는 삭제 후 재조회로 확인하기 위해 필요하다(아래).
    """
    if not confirm:
        return {"실행": False, "사유": "confirm=True 가 아닙니다."}
    if diag is None or not diag.get("통과"):
        raise GuardFailed(
            "계정 진단을 통과하지 못했습니다. " + (diag or {}).get("사유", "진단 결과가 없습니다."))
    if not keyword_ids:
        return {"실행": False, "사유": "지울 키워드가 없습니다."}

    keyword_ids = [str(i) for i in keyword_ids]
    client._request("DELETE", "/ncc/keywords", params={"ids": ",".join(keyword_ids)})

    # 🔴 HIGH-8 (#020 재발, 2026-08-22). `{"삭제수": len(keyword_ids)}` 는
    # **요청한 개수**였다 — 실제로 지워졌는지 아무것도 확인하지 않았다.
    # 삭제 후 재조회해서 여전히 남아 있는지 diff 한다.
    after = client.adgroup_keywords(adgroup_id) or []
    after_ids = {str(k.get("nccKeywordId")) for k in after}
    remaining = [i for i in keyword_ids if i in after_ids]
    confirmed = len(keyword_ids) - len(remaining)
    verified = confirmed == len(keyword_ids)

    record = {
        "시각": datetime.now().isoformat(timespec="seconds"),
        "작업": "삭제",
        # 🔴 HIGH-10 (2026-08-22). 삭제 기록에 customer_id·adgroup 이 없어서
        # 로그만 보고는 "어느 계정 어느 그룹에서" 지운 것인지 알 수 없었다.
        "customer_id": diag.get("customer_id"),
        "adgroup": adgroup_id,
        "대상": keyword_ids,
        "요청": len(keyword_ids),
        "확인": confirmed,
        "검증됨": verified,
    }
    if remaining:
        record["미확인"] = remaining
    _append_log(record)

    return {
        "실행": True,
        "삭제수": confirmed,
        "요청수": len(keyword_ids),
        "검증됨": verified,
        "요약": f"요청 {len(keyword_ids)} / 확인 {confirmed}",
    }
