"""저장된 API 자격증명을 읽기 전용 호출로 진단한다.

Electron main process가 키를 명령행이 아닌 자식 프로세스 환경으로 전달한다.
이 스크립트는 비밀값이나 네이버 응답 본문을 출력하지 않는다.
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import json
import os
import sys
from typing import Callable

import requests

from chiyu.api import NaverAdsAPIError, NaverAdsClient
from chiyu.config import Settings
from chiyu.naverhub import HubError, NaverHubClient


def _missing(*names: str) -> list[str]:
    return [name for name in names if not os.getenv(name, "").strip()]


def _ads_error(exc: Exception) -> str:
    if isinstance(exc, NaverAdsAPIError):
        if exc.status in (401, 403):
            return "인증값 또는 CUSTOMER ID가 올바르지 않습니다."
        if exc.status == 429:
            return "네이버 호출 한도에 도달했습니다. 잠시 후 다시 확인해 주세요."
        return f"네이버 검색광고 API가 오류 코드 {exc.status}를 반환했습니다."
    if isinstance(exc, requests.RequestException):
        return "네이버 검색광고 API에 연결하지 못했습니다. 네트워크를 확인해 주세요."
    return "검색광고 연결 확인 중 예상하지 못한 오류가 발생했습니다."


def _hub_error(exc: Exception) -> str:
    if isinstance(exc, HubError):
        if exc.status in (401, 403):
            return "API HUB Key ID 또는 Key가 올바르지 않습니다."
        if exc.status == 429:
            return "API HUB 호출 한도에 도달했습니다. 잠시 후 다시 확인해 주세요."
        return f"네이버 API HUB가 오류 코드 {exc.status}를 반환했습니다."
    if isinstance(exc, requests.RequestException):
        return "네이버 API HUB에 연결하지 못했습니다. 네트워크를 확인해 주세요."
    return "API HUB 연결 확인 중 예상하지 못한 오류가 발생했습니다."


def inspect_connections(
    ads_factory: Callable[[Settings], object] = NaverAdsClient,
    hub_factory: Callable[[], object] | None = None,
) -> dict:
    result: dict[str, dict] = {}

    missing_ads = _missing("NAVER_API_KEY", "NAVER_SECRET_KEY", "NAVER_CUSTOMER_ID")
    if missing_ads:
        result["searchAds"] = {
            "state": "missing",
            "message": "검색광고 인증값 3개를 모두 입력해 주세요.",
            "missing": missing_ads,
        }
    else:
        try:
            settings = Settings.load()
            settings.request_delay = 0
            campaigns = ads_factory(settings).campaigns()
            result["searchAds"] = {
                "state": "connected",
                "message": f"검색광고 계정 연결 완료 · 캠페인 {len(campaigns)}개 확인",
            }
        except Exception as exc:  # noqa: BLE001 - 오류 본문을 숨겨 변환한다.
            result["searchAds"] = {"state": "error", "message": _ads_error(exc)}

    missing_hub = _missing("NCP_APIGW_API_KEY_ID", "NCP_APIGW_API_KEY")
    if missing_hub:
        result["apiHub"] = {
            "state": "missing",
            "message": "API HUB 인증값 2개를 모두 입력해 주세요.",
            "missing": missing_hub,
        }
    else:
        try:
            hub = hub_factory() if hub_factory else NaverHubClient.from_env(delay=0)
            payload = hub.search("blog", "산재", display=1)
            total = payload.get("total") if isinstance(payload, dict) else None
            suffix = f" · 검색 결과 {total:,}건 응답" if isinstance(total, int) else ""
            result["apiHub"] = {
                "state": "connected",
                "message": f"API HUB 연결 완료{suffix}",
            }
        except Exception as exc:  # noqa: BLE001 - 오류 본문을 숨겨 변환한다.
            result["apiHub"] = {"state": "error", "message": _hub_error(exc)}

    # Exa — 지식iN 기회 수집. 키가 없어도 «미설정» 이지 오류가 아니다(3부류로 돈다).
    # 🔴 연결 확인도 **유료 호출**이라 검색어 하나로 끝낸다.
    from chiyu import kin_exa

    exa_mode = kin_exa.mode()
    if exa_mode == "off":
        result["exa"] = {
            "state": "missing",
            "message": "Exa 검색 API 키가 없고 공용 통로도 꺼져 있습니다"
                       "(CHIYU_EXA_HOSTED=0). 지식iN 기회는 저장된 3부류로만 채워집니다.",
            "missing": ["EXA_API_KEY"],
        }
    elif exa_mode == "hosted":
        # 🔴 키가 없다고 「3부류로만 돈다」고 말하지 않는다 — 공용 통로가 켜져 있으면
        #    키 없이도 실제로 모은다. 말과 동작이 어긋나면 사무소가 키를 사러 간다.
        try:
            rows = kin_exa.search("산재 불승인", num_results=1)
            result["exa"] = {
                "state": "connected",
                "message": f"Exa 공용 통로(키 없음) 연결 완료 · 지식iN 결과 {len(rows)}건 응답. "
                           "본문이 발췌뿐이라 답변 수·채택은 못 읽을 수 있습니다.",
            }
        except kin_exa.ExaError as exc:
            result["exa"] = {"state": "error", "message": f"Exa 공용 통로: {exc}"}
        except Exception:  # noqa: BLE001 - 오류 본문을 숨겨 변환한다.
            result["exa"] = {"state": "error",
                             "message": "Exa 공용 통로 확인 중 예상하지 못한 오류가 발생했습니다."}
    else:
        try:
            rows = kin_exa.search("산재 불승인", num_results=1)
            result["exa"] = {
                "state": "connected",
                "message": f"Exa 연결 완료 · 지식iN 결과 {len(rows)}건 응답",
            }
        except kin_exa.ExaError as exc:
            result["exa"] = {"state": "error", "message": str(exc)}
        except Exception:  # noqa: BLE001 - 오류 본문을 숨겨 변환한다.
            result["exa"] = {"state": "error", "message": "Exa 연결 확인 중 예상하지 못한 오류가 발생했습니다."}

    result["ok"] = all(item["state"] in {"connected", "missing"} for item in result.values())
    return result


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    print(json.dumps(inspect_connections(), ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
