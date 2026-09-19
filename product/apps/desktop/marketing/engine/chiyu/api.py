"""네이버 검색광고 API 클라이언트.

사용하는 엔드포인트
  [키워드 발굴 — 계정과 무관한 시장 데이터]
  1) GET  /keywordstool                            (연관키워드 + 월간 검색수/경쟁정도)
  2) POST /estimate/average-position-bid/keyword   (평균 노출순위별 입찰가 추정)
  3) POST /estimate/exposure-minimum-bid/keyword   (최소노출 입찰가)

  [광고 성과 회수 — 내 광고계정의 실제 집행 실적]
  4) GET  /ncc/campaigns                           (캠페인 목록)
  5) GET  /ncc/adgroups?nccCampaignId=             (광고그룹 목록)
  6) GET  /ncc/keywords?nccAdgroupId=              (등록 키워드 목록)
  7) GET  /stats                                   (노출/클릭/광고비 실적)

1~3 은 전국 검색 시장 데이터라 어떤 계정으로 호출해도 같은 값이 나온다.
4~7 은 X-Customer 로 지정한 **그 계정의** 데이터만 돌려준다. 즉 사무소의 실제
파워링크 성과를 받으려면 .env 의 인증정보가 사무소 광고계정이어야 한다.

공식 API 이므로 크롤링 차단(밴) 위험은 없고, 초당 요청수 제한(rate limit)만 존재한다.
=> 호출 사이에 delay 를 두고, 429/5xx 는 지수 백오프로 재시도한다.
"""

from __future__ import annotations

import json
import logging
import time
from typing import Any, Iterable, Sequence

import requests

from .auth import build_headers
from .config import Settings

log = logging.getLogger(__name__)

# 키워드도구는 한 번에 최대 5개의 시드(hintKeywords)를 받는다.
# 다만 응답 개수에 상한이 있어서, 5개를 묶어 보내면 상한을 시드끼리 나눠 갖는다.
# 실측(같은 시드 5개): 1개씩 5회 호출 = 2,447개 / 5개 묶음 1회 = 1,200개.
# 호출 수는 5배지만 수집량이 2배라, 기본값은 1개씩 보내는 쪽으로 둔다.
MAX_HINTS_PER_CALL = 5
# 입찰가 추정 1회 요청당 키워드 수 (공식 상한 명시 없음 — 안전하게 나눠 보낸다)
BID_BATCH_SIZE = 50
# /stats 는 ids 를 콤마로 이어 한 번에 여러 개를 조회할 수 있다.
STATS_BATCH_SIZE = 100
# /stats 로 받아오는 실적 필드
STATS_FIELDS = ["impCnt", "clkCnt", "salesAmt", "ctr", "cpc", "avgRnk"]


class NaverAdsAPIError(RuntimeError):
    """API 가 2xx 이외의 응답을 돌려줬을 때."""

    def __init__(self, status: int, body: str, transaction_id: str | None = None):
        self.status = status
        self.body = body
        self.transaction_id = transaction_id
        super().__init__(
            f"네이버 API 오류 {status}: {body}"
            + (f" (X-Transaction-ID: {transaction_id})" if transaction_id else "")
        )


def _volume_note(pc_masked: bool, mobile_masked: bool) -> str:
    """검색량이 가려진 정도를 사람이 읽을 수 있게 표시한다."""
    if pc_masked and mobile_masked:
        return "10회 미만(네이버 미공개)"
    if pc_masked:
        return "PC 검색량 미공개"
    if mobile_masked:
        return "모바일 검색량 미공개"
    return ""


def is_masked(value: Any) -> bool:
    """네이버가 '< 10' 으로 가려서 준 값인지.

    검색수가 10 미만이면 정수 대신 '< 10' 문자열이 온다. 이 값을 숫자로
    바꿔 쓰면 실측치처럼 보이므로, 가려진 값이라는 사실을 따로 표시해야 한다.
    """
    return isinstance(value, str) and value.strip().startswith("<")


def parse_count(value: Any) -> int:
    """월간 검색수 파싱.

    네이버는 검색수가 10 미만이면 정수 대신 '< 10' 문자열을 돌려준다.
    이 경우 9 로 취급한다(정확한 값은 공개되지 않음).
    """
    if value is None:
        return 0
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).strip().replace(",", "")
    if not text:
        return 0
    if text.startswith("<"):
        digits = "".join(ch for ch in text if ch.isdigit())
        return max(int(digits) - 1, 0) if digits else 0
    try:
        return int(float(text))
    except ValueError:
        return 0


def parse_float(value: Any) -> float:
    if value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace(",", "").replace("%", "")
    if not text or text.startswith("<"):
        return 0.0
    try:
        return float(text)
    except ValueError:
        return 0.0


def normalize_hint(keyword: str) -> str:
    """시드 키워드 정규화.

    네이버 키워드도구는 공백을 제거한 형태로 키워드를 관리한다.
    ('회전근개파열 산재' -> '회전근개파열산재')
    """
    return "".join(keyword.split()).upper()


class NaverAdsClient:
    """검색광고 API 호출 래퍼. 호출 횟수를 self.call_count 에 누적한다."""

    def __init__(self, settings: Settings, session: requests.Session | None = None):
        settings.require_credentials()
        self.settings = settings
        self.session = session or requests.Session()
        self.call_count = 0
        self._last_call_at = 0.0

    # ------------------------------------------------------------------ 내부

    def _throttle(self) -> None:
        elapsed = time.monotonic() - self._last_call_at
        wait = self.settings.request_delay - elapsed
        if wait > 0:
            time.sleep(wait)

    def _request(
        self,
        method: str,
        path: str,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> Any:
        url = self.settings.base_url.rstrip("/") + path
        last_error: Exception | None = None

        for attempt in range(self.settings.max_retries):
            self._throttle()
            headers = build_headers(
                method,
                path,
                self.settings.api_key,
                self.settings.secret_key,
                self.settings.customer_id,
            )
            try:
                response = self.session.request(
                    method,
                    url,
                    headers=headers,
                    params=params,
                    json=json_body,
                    timeout=30,
                )
            except requests.RequestException as exc:  # 네트워크 오류
                last_error = exc
                backoff = 2**attempt
                log.warning("네트워크 오류(%s). %d초 후 재시도합니다.", exc, backoff)
                time.sleep(backoff)
                continue
            finally:
                self._last_call_at = time.monotonic()

            self.call_count += 1

            # 200 조회 / 201 생성(POST /ncc/keywords) / 204 삭제(DELETE) 전부 성공이다.
            # 🔴 204 를 빼놓았다가 **삭제가 성공했는데 오류로 보고**됐다 (2026-08-21).
            #    성공을 실패로 알리면 사람이 재시도한다. 쓰기 경로에서는 그게 사고다.
            if response.status_code in (200, 201, 204):
                if not response.content:
                    return None
                return response.json()

            transaction_id = response.headers.get("X-Transaction-ID")

            # 429(요청 과다) / 5xx 는 재시도
            if response.status_code == 429 or response.status_code >= 500:
                backoff = 2**attempt
                log.warning(
                    "HTTP %s 응답. %d초 대기 후 재시도합니다. (%d/%d)",
                    response.status_code,
                    backoff,
                    attempt + 1,
                    self.settings.max_retries,
                )
                last_error = NaverAdsAPIError(
                    response.status_code, response.text[:500], transaction_id
                )
                time.sleep(backoff)
                continue

            raise NaverAdsAPIError(
                response.status_code, response.text[:500], transaction_id
            )

        raise last_error or NaverAdsAPIError(0, "재시도 횟수를 모두 소진했습니다.")

    # ------------------------------------------------------- 1) 연관 키워드

    def related_keywords(self, hint_keywords: Sequence[str]) -> list[dict[str, Any]]:
        """키워드도구(RelKwdStat) 호출. 시드 최대 5개 -> 연관 키워드 목록."""
        hints = [normalize_hint(k) for k in hint_keywords if k and k.strip()]
        if not hints:
            return []
        if len(hints) > MAX_HINTS_PER_CALL:
            raise ValueError(
                f"hintKeywords 는 최대 {MAX_HINTS_PER_CALL}개까지 가능합니다 ({len(hints)}개 전달됨)"
            )

        payload = self._request(
            "GET",
            "/keywordstool",
            params={"hintKeywords": ",".join(hints), "showDetail": "1"},
        )
        raw_list = (payload or {}).get("keywordList") or []

        rows: list[dict[str, Any]] = []
        for item in raw_list:
            keyword = (item.get("relKeyword") or "").strip()
            if not keyword:
                continue
            pc_raw = item.get("monthlyPcQcCnt")
            mobile_raw = item.get("monthlyMobileQcCnt")
            pc = parse_count(pc_raw)
            mobile = parse_count(mobile_raw)
            pc_masked = is_masked(pc_raw)
            mobile_masked = is_masked(mobile_raw)
            rows.append(
                {
                    "키워드": keyword,
                    "PC검색량": pc,
                    "모바일검색량": mobile,
                    "총검색량": pc + mobile,
                    "검색량비고": _volume_note(pc_masked, mobile_masked),
                    # 양쪽 다 가려진 경우만 '검색량을 모른다'고 본다.
                    # 한쪽만 가려졌으면 나머지 한쪽이 실측치라 근거로 쓸 수 있다.
                    "검색량미상": pc_masked and mobile_masked,
                    "경쟁정도": (item.get("compIdx") or "").strip() or "미제공",
                    "PC클릭수": parse_float(item.get("monthlyAvePcClkCnt")),
                    "모바일클릭수": parse_float(item.get("monthlyAveMobileClkCnt")),
                    "PC클릭률": parse_float(item.get("monthlyAvePcCtr")),
                    "모바일클릭률": parse_float(item.get("monthlyAveMobileCtr")),
                    "노출광고수": parse_count(item.get("plAvgDepth")),
                }
            )
        return rows

    # ------------------------------------------------------- 2) 입찰가 추정

    def average_position_bid(
        self,
        keywords: Sequence[str],
        device: str = "MOBILE",
        position: int = 1,
    ) -> dict[str, int]:
        """평균 노출순위별 입찰가 추정 -> {키워드: 입찰가(원)}."""
        result: dict[str, int] = {}
        for batch in _chunks(list(keywords), BID_BATCH_SIZE):
            body = {
                "device": device,
                "items": [{"key": kw, "position": position} for kw in batch],
            }
            try:
                payload = self._request(
                    "POST", "/estimate/average-position-bid/keyword", json_body=body
                )
            except NaverAdsAPIError as exc:
                log.warning(
                    "입찰가 추정 실패(계속 진행): %s개 키워드 / %s", len(batch), exc
                )
                continue
            for item in (payload or {}).get("estimate") or []:
                keyword = (item.get("keyword") or "").strip()
                bid = item.get("bid")
                if keyword and isinstance(bid, (int, float)):
                    result[keyword] = int(bid)
        return result

    def exposure_minimum_bid(
        self,
        keywords: Sequence[str],
        device: str = "MOBILE",
        period: str = "MONTH",
    ) -> dict[str, int]:
        """최소노출 입찰가 -> {키워드: 입찰가(원)}."""
        result: dict[str, int] = {}
        for batch in _chunks(list(keywords), BID_BATCH_SIZE):
            body = {"device": device, "period": period, "items": list(batch)}
            try:
                payload = self._request(
                    "POST", "/estimate/exposure-minimum-bid/keyword", json_body=body
                )
            except NaverAdsAPIError as exc:
                log.warning("최소노출 입찰가 조회 실패(계속 진행): %s", exc)
                continue
            for item in (payload or {}).get("estimate") or []:
                keyword = (item.get("keyword") or "").strip()
                bid = item.get("bid")
                if keyword and isinstance(bid, (int, float)):
                    result[keyword] = int(bid)
        return result

    def estimate_performance(
        self,
        keyword: str,
        device: str = "MOBILE",
        bids: Sequence[int] = (),
    ) -> list[dict[str, Any]]:
        """입찰가별 성과 추정 -> [{bid, clicks, impressions, cost}].

        `POST /estimate/performance/keyword` 는 **검색어 하나**에 입찰가 여러 개를
        한 번에 물을 수 있다. 그래서 위 두 추정 메서드(`average_position_bid` ·
        `exposure_minimum_bid`)와 달리 키워드를 묶지 않고 **입찰가**를 묶는다.
        서명·throttle·재시도는 `_request` 가 같은 규칙으로 처리한다.

        🔴 **실패를 삼키지 않는다.** 위 두 메서드는 대량 수집 중에 한 묶음이
           깨져도 나머지를 살리려고 `NaverAdsAPIError` 를 로그로 내리고 계속
           간다. 이 메서드는 화면이 검색어 **하나**를 물은 것이라, 실패하면
           보여 줄 것이 없다 — 예외를 그대로 올려 부르는 쪽이 사유를 화면에
           적게 한다(계약 §13.3 «인증값 없으면 available:false + 사유»).

        ⚠️ 응답 필드 이름은 실호출로 검증하지 않았다(이 개발 환경에 사무소
           인증값이 없다). 네이버가 `clickCnt`·`impCnt` 로 줄 수도 있어 아래
           `_pick` 이 몇 가지 철자를 함께 본다. **없는 값은 0 이 아니라 None**
           으로 둔다 — 0 으로 채우면 화면이 «클릭이 안 나온다» 로 읽는다.
        """
        wanted = [int(b) for b in bids if int(b) > 0]
        if not str(keyword).strip() or not wanted:
            return []
        payload = self._request(
            "POST",
            "/estimate/performance/keyword",
            json_body={
                "device": device,
                "keywordplus": False,
                "key": str(keyword).strip(),
                "bids": wanted,
            },
        )

        def _pick(item: dict[str, Any], *names: str) -> float | None:
            for name in names:
                value = item.get(name)
                if isinstance(value, (int, float)):
                    return float(value)
            return None

        rows: list[dict[str, Any]] = []
        for item in (payload or {}).get("estimate") or []:
            if not isinstance(item, dict):
                continue
            bid = _pick(item, "bid", "bidAmt")
            rows.append({
                "bid": int(bid) if bid is not None else None,
                "clicks": _pick(item, "clicks", "clickCnt", "clkCnt"),
                "impressions": _pick(item, "impressions", "impCnt"),
                "cost": _pick(item, "cost", "salesAmt"),
            })
        rows.sort(key=lambda r: (r["bid"] is None, r["bid"] or 0))
        return rows

    # --------------------------------------------- 3) 광고계정 구조 (내 계정)

    def campaigns(self) -> list[dict[str, Any]]:
        """내 광고계정의 캠페인 목록."""
        return self._request("GET", "/ncc/campaigns") or []

    def adgroups(self, campaign_id: str) -> list[dict[str, Any]]:
        """캠페인 하위 광고그룹 목록."""
        return (
            self._request("GET", "/ncc/adgroups", params={"nccCampaignId": campaign_id})
            or []
        )

    def adgroup_ads(self, adgroup_id: str) -> list[dict[str, Any]]:
        """광고그룹의 **소재** 목록. 검수 상태(`inspectStatus`)가 여기 있다.

        🔴 왜 필요한가. 네이버가 문구를 **반려**하면 그 광고는 안 나간다.
           그룹에 통과한 소재가 하나도 없으면 **그 그룹이 통째로 멈춘다** —
           검색어를 아무리 잘 골라도 소용이 없다. 그런데 반려돼도 알 길이 없다.
           (2026-08-31 실계정 확인: 그룹당 소재 1개씩, 둘 다 `APPROVED`.)
        """
        return list(
            self._request("GET", "/ncc/ads", params={"nccAdgroupId": adgroup_id}) or [])

    def update_keywords(self, items: list[dict[str, Any]], fields: str) -> Any:
        """등록된 키워드를 고친다. `fields` 로 **무엇을 고칠지 좁힌다.**

        네이버는 `PUT /ncc/keywords?fields=userLock` 처럼 고칠 열을 명시하게 한다.
        🔴 이 인자를 넓게 주면 **보내지 않은 열까지 초기화될 수 있다.**
           그래서 호출부가 항상 좁게 준다 — 지금 쓰는 것은 `userLock` 하나다.

        ⚠️ 이 메서드는 **계정을 실제로 바꾼다.** 관문은 여기가 아니라
           `chiyu/adpause.py` 에 있다 — 계정 진단·명시 승인·재조회 검증.
           이 클라이언트는 «부탁받은 것을 보내는» 일만 한다.
        """
        if not items:
            return None
        return self._request("PUT", "/ncc/keywords",
                             params={"fields": fields}, json_body=items)

    def adgroup_keywords(self, adgroup_id: str) -> list[dict[str, Any]]:
        """광고그룹에 등록된 키워드 목록 (입찰가 포함)."""
        return (
            self._request("GET", "/ncc/keywords", params={"nccAdgroupId": adgroup_id})
            or []
        )

    # ------------------------------------------------------- 4) 광고 실적

    def stats(
        self,
        ids: Sequence[str],
        since: str,
        until: str,
    ) -> dict[str, dict[str, float]]:
        """기간 합계 실적 -> {id: {impCnt, clkCnt, salesAmt, ...}}.

        ids 는 캠페인/광고그룹/키워드 ID 를 섞어 넣어도 된다.
        기간에 실적이 전혀 없는 ID 는 응답에서 빠지므로 결과에도 없다.
        """
        time_range = json.dumps({"since": since, "until": until})
        fields = json.dumps(STATS_FIELDS)
        result: dict[str, dict[str, float]] = {}

        for batch in _chunks([i for i in ids if i], STATS_BATCH_SIZE):
            try:
                payload = self._request(
                    "GET",
                    "/stats",
                    params={
                        "ids": ",".join(batch),
                        "fields": fields,
                        "timeRange": time_range,
                    },
                )
            except NaverAdsAPIError as exc:
                log.warning("실적 조회 실패(계속 진행): %s개 / %s", len(batch), exc)
                continue
            for row in (payload or {}).get("data") or []:
                entity_id = row.get("id")
                if entity_id:
                    result[entity_id] = {f: row.get(f, 0) or 0 for f in STATS_FIELDS}
        return result

    def stats_daily(self, entity_id: str, since: str, until: str) -> list[dict[str, Any]]:
        """단일 ID 의 일별 실적. 실적이 0 인 날도 행으로 돌려준다.

        ids= 방식은 실적 없는 ID 를 아예 빼버려서 '조회했지만 0' 과
        '조회 실패' 를 구분할 수 없다. 이 메서드는 그 확인용이다.
        """
        return self.stats_breakdown(entity_id, since, until, "day")

    def stats_breakdown(self, entity_id: str, since: str, until: str,
                        breakdown: str = "day") -> list[dict[str, Any]]:
        """단일 ID 의 축별 실적.

        `breakdown` 으로 쪼갤 축을 고른다.
          day   일별 (기본)
          hh24  시간대별 · dayw 요일별 · pcMobile 기기별 · region 지역별

        🔴 **이 API 는 모르는 `breakdown` 값을 조용히 무시한다** (2026-08-26 실측).
           `breakdown=엉터리값` 을 보내도 **200 에 일별 7행**이 그대로 돌아왔다.
           즉 이 파라미터만 붙여서는 축이 갈리지 않는다 — 그전 코드가 그랬고,
           "축별 조회가 된다"고 믿고 기능을 기획할 뻔했다.

           네이버는 `timeIncrement=allDays`(기간을 하루씩 쪼개지 말고 합산)와
           함께 줘야 축으로 나눈다. 그래서 `day` 가 아니면 그것을 함께 보낸다.

        🔴 **실트래픽으로 재봤고, `day` 말고는 안 된다 (2026-08-31).**
           사무소 계정을 붙이고 광고가 실제로 도는 상태에서 확인했다.

               day        30행  (정상)
               pcMobile    1행  ← 기기 차원이 **응답에 아예 없다**
               region      1행  ← 마찬가지
               hh24·dayw   0행

           노출 66,409건이 있는데도 그렇다. 캠페인·광고그룹 단위 둘 다 같았다.
           **남은 길은 별도의 리포트 API(`/stat-reports`) 뿐인데 아직 안 봤다.**
           그때까지 기기별 성과는 «광고그룹 귀속» 으로 우회한다 (`devsplit.by_group`).

        실패하면 예외 대신 빈 목록을 돌려준다. 관측 실패가 파이프라인을 세우면 안 된다.
        """
        params = {
            "id": entity_id,
            "fields": json.dumps(STATS_FIELDS),
            "timeRange": json.dumps({"since": since, "until": until}),
        }
        if breakdown and breakdown != "day":
            params["breakdown"] = breakdown
            params["timeIncrement"] = "allDays"
        try:
            payload = self._request("GET", "/stats", params=params)
        except NaverAdsAPIError as exc:
            log.warning("축별 실적 조회 실패(breakdown=%s): %s", breakdown, exc)
            return []
        return (payload or {}).get("data") or []


def _chunks(items: list[Any], size: int) -> Iterable[list[Any]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]
