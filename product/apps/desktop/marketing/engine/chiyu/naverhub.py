"""NAVER API HUB 클라이언트 — 검색(블로그·지식iN·카페·지역) + 데이터랩.

검색광고 API(chiyu/api.py)와는 완전히 별개 서비스다.
    검색광고 API : searchad.naver.com 에서 발급, HMAC 서명 방식
    API HUB      : 네이버 클라우드 콘솔에서 발급, 헤더에 키 2개

실측 확인 (2026-08-15)
    · 블로그 검색의 total 은 토큰 매칭 결과다. 공백 유무가 값에 영향을 주지 않고
      ("허리디스크산재불승인" == "허리디스크 산재 불승인"), 따옴표 완전일치도
      지원하지 않는다. 따라서 "이 키워드를 노린 글 수"가 아니며 절대값으로
      해석하면 안 된다. 백분위(상대 순위)로만 쓴다.
    · 변별력은 확인됐다. 227,170건 ~ 1건까지 다섯 자릿수 범위로 벌어진다.
"""

from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Sequence

import requests

log = logging.getLogger(__name__)

SEARCH_BASE = "https://naverapihub.apigw.ntruss.com"

# 데이터랩은 카테고리 접두어가 'datalab' 이 아니다. 검색어트렌드는 'search-trend',
# 쇼핑인사이트는 'shopping' 이다. (2026-08-15 실측으로 확인)
# 구 도메인 naveropenapi.apigw.ntruss.com 은 다른 제품군이라 API HUB 키가 거부된다.
TREND_URL = SEARCH_BASE + "/search-trend/v1/search"

SEARCH_PATHS = {
    "blog": "/search/v1/blog",
    "kin": "/search/v1/kin",
    "cafearticle": "/search/v1/cafearticle",
    "local": "/search/v1/local",
    "news": "/search/v1/news",
}

# 월 한도: 검색 775,000 / 데이터랩 각 50,000 (2026-08 기준, 한시 무료)
DEFAULT_DELAY = 0.20
MAX_RETRY = 3


class HubError(RuntimeError):
    def __init__(self, status: int, body: str):
        super().__init__(f"API HUB {status}: {body[:200]}")
        self.status = status
        self.body = body


@dataclass
class NaverHubClient:
    client_id: str
    client_secret: str
    delay: float = DEFAULT_DELAY
    session: requests.Session = field(default_factory=requests.Session)
    calls: int = 0
    _last: float = 0.0

    @classmethod
    def from_env(cls, env_path: Path | None = None, **kw) -> "NaverHubClient":
        path = env_path or Path(__file__).resolve().parent.parent / ".env"
        env: dict[str, str] = {
            "NCP_APIGW_API_KEY_ID": os.getenv("NCP_APIGW_API_KEY_ID", "").strip(),
            "NCP_APIGW_API_KEY": os.getenv("NCP_APIGW_API_KEY", "").strip(),
        }
        # Electron 설정은 자식 프로세스 환경으로 전달한다. 기존 CLI 사용자는
        # .env를 계속 쓸 수 있지만, 이미 전달된 환경값을 파일이 덮지 않는다.
        if not os.getenv("CHIYU_DESKTOP_SETTINGS") and path.is_file() and not all(env.values()):
            for line in path.read_text(encoding="utf-8").splitlines():
                if "=" in line and not line.strip().startswith("#"):
                    key, value = line.split("=", 1)
                    key = key.strip()
                    if key in env and not env[key]:
                        env[key] = value.strip()
        cid = env.get("NCP_APIGW_API_KEY_ID", "")
        sec = env.get("NCP_APIGW_API_KEY", "")
        if not cid or not sec:
            raise HubError(0, "NCP_APIGW_API_KEY_ID / NCP_APIGW_API_KEY 가 앱 설정 또는 환경에 없습니다")
        return cls(client_id=cid, client_secret=sec, **kw)

    @property
    def headers(self) -> dict[str, str]:
        return {
            "X-NCP-APIGW-API-KEY-ID": self.client_id,
            "X-NCP-APIGW-API-KEY": self.client_secret,
        }

    def _throttle(self) -> None:
        gap = time.monotonic() - self._last
        if gap < self.delay:
            time.sleep(self.delay - gap)
        self._last = time.monotonic()

    def _request(self, method: str, url: str, **kw) -> dict[str, Any]:
        for attempt in range(MAX_RETRY):
            self._throttle()
            try:
                r = self.session.request(method, url, headers={**self.headers, **kw.pop("headers", {})},
                                         timeout=15, **kw)
            except requests.RequestException as exc:
                log.warning("네트워크 오류(%s). 재시도 %d", exc, attempt + 1)
                time.sleep(1.0 * (attempt + 1))
                continue
            self.calls += 1
            if r.status_code == 200:
                return r.json()
            if r.status_code == 429:
                time.sleep(1.5 * (attempt + 1))
                continue
            raise HubError(r.status_code, r.text)
        raise HubError(0, "재시도 초과")

    # ------------------------------------------------------------------ 검색

    def search(self, kind: str, query: str, display: int = 1,
               start: int = 1, sort: str = "sim") -> dict[str, Any]:
        if kind not in SEARCH_PATHS:
            raise ValueError(f"지원하지 않는 검색 종류: {kind}")
        return self._request(
            "GET", SEARCH_BASE + SEARCH_PATHS[kind],
            params={"query": query, "display": display, "start": start, "sort": sort},
        )

    def doc_count(self, query: str, kind: str = "blog") -> int | None:
        """키워드의 문서수. 실패하면 None (측정 실패와 0건을 구분한다)."""
        try:
            return self.search(kind, query, display=1).get("total")
        except HubError as exc:
            log.warning("문서수 조회 실패 %s: %s", query, exc)
            return None

    def doc_counts(self, queries: Sequence[str], kind: str = "blog",
                   progress=None) -> dict[str, int | None]:
        out: dict[str, int | None] = {}
        for i, q in enumerate(queries, 1):
            out[q] = self.doc_count(q, kind=kind)
            if progress and i % 100 == 0:
                progress(f"  문서수 {i}/{len(queries)}")
        return out

    # --------------------------------------------------------------- 데이터랩

    def search_trend(self, keyword_groups: list[dict[str, Any]],
                     start_date: str, end_date: str, time_unit: str = "month",
                     device: str | None = None, gender: str | None = None,
                     ages: list[str] | None = None) -> dict[str, Any]:
        """검색어 트렌드.

        반환되는 ratio 는 절대 검색량이 아니라 조회 기간 내 최대값을 100 으로 둔
        상대 지수다. 검색광고 API 의 절대 검색량과 같은 표에 섞으면 안 된다.

        키워드그룹 최대 5개, 그룹당 키워드 최대 20개.
        """
        if len(keyword_groups) > 5:
            raise ValueError("키워드그룹은 최대 5개입니다")
        body: dict[str, Any] = {
            "startDate": start_date,
            "endDate": end_date,
            "timeUnit": time_unit,
            "keywordGroups": keyword_groups,
        }
        if device:
            body["device"] = device
        if gender:
            body["gender"] = gender
        if ages:
            body["ages"] = ages
        return self._request("POST", TREND_URL, json=body,
                             headers={"Content-Type": "application/json"})

    def seasonality(self, keywords: Sequence[str], start_date: str, end_date: str,
                    group_name: str = "계절") -> list[dict[str, Any]]:
        """여러 키워드를 한 그룹으로 묶어 월별 곡선을 얻는다 (계절 캘린더용)."""
        data = self.search_trend(
            [{"groupName": group_name, "keywords": list(keywords)[:20]}],
            start_date, end_date, time_unit="month",
        )
        results = data.get("results") or []
        return results[0].get("data", []) if results else []
