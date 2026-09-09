"""스모크 테스트 — 인증과 API 응답이 정상인지 3단계로 확인한다.

    python smoke_test.py

  1) 서명 알고리즘 자체 검증 (네트워크 불필요)
  2) 키워드도구(RelKwdStat) 호출 — 시드 1개
  3) 입찰가 추정(Estimate) 호출 — 키워드 1개

키 발급 직후 이 스크립트를 먼저 돌려보고, 전부 OK 가 뜨면 run.py 를 실행하세요.
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from chiyu.auth import make_signature  # noqa: E402
from chiyu.config import ConfigError, Settings  # noqa: E402

TEST_KEYWORD = "회전근개파열 산재"


def say(message: str = "") -> None:
    print(message, flush=True)


def setup_console() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def check_signature() -> bool:
    """공식 규칙(timestamp.METHOD.path 를 HMAC-SHA256 후 base64)대로 나오는지 확인."""
    say("[1/3] 서명 알고리즘 검증")
    # 고정 입력에 대한 기대값 (openssl 로 교차 검증:
    #   printf '%s' "1546310000000.GET./keywordstool" \
    #     | openssl dgst -sha256 -hmac "secret" -binary | openssl base64 )
    expected = "8i/CdjtL+YjrSWqp4KkMFeSYRI6YcFYxUS5AHq0BWKA="
    actual = make_signature("1546310000000", "GET", "/keywordstool", "secret")
    ok = actual == expected
    say(f"      {'OK' if ok else '실패'} — 서명값 {actual}")
    if not ok:
        say(f"      기대값: {expected}")
    return ok


def check_related_keywords(client) -> bool:
    say(f"\n[2/3] 키워드도구 호출  (시드: '{TEST_KEYWORD}')")
    rows = client.related_keywords([TEST_KEYWORD])
    if not rows:
        say("      응답은 성공했지만 연관 키워드가 0건입니다. 시드를 바꿔 확인해보세요.")
        return False

    say(f"      OK — 연관 키워드 {len(rows):,}개 수신. 상위 5개:")
    header = f"      {'키워드':<22}{'PC':>8}{'모바일':>9}{'경쟁':>7}"
    say(header)
    for row in sorted(rows, key=lambda r: r["총검색량"], reverse=True)[:5]:
        say(
            f"      {row['키워드'][:20]:<22}{row['PC검색량']:>8,}"
            f"{row['모바일검색량']:>9,}{row['경쟁정도']:>7}"
        )
    return True


def check_estimate(client) -> bool:
    say(f"\n[3/3] 입찰가 추정 호출  (키워드: '{TEST_KEYWORD}')")
    keyword = "".join(TEST_KEYWORD.split())
    bids = client.average_position_bid([keyword], device="MOBILE", position=1)
    minimum = client.exposure_minimum_bid([keyword], device="MOBILE")

    if not bids and not minimum:
        say("      실패 — 입찰가 응답이 비어 있습니다.")
        say("      (검색광고 계정에 캠페인이 없거나 권한이 없을 수 있습니다.")
        say("       이 단계가 실패해도 CPC 없이 키워드 수집은 가능합니다: python run.py --cpc-top 0)")
        return False

    say(f"      OK — 평균1위 입찰가 {bids.get(keyword, '-')}원 / 최소노출 {minimum.get(keyword, '-')}원")
    return True


def main() -> int:
    setup_console()
    say("=" * 62)
    say("  네이버 검색광고 API 스모크 테스트")
    say("=" * 62)

    signature_ok = check_signature()

    try:
        settings = Settings.load()
        settings.require_credentials()
    except ConfigError as exc:
        say(f"\n[설정 오류]\n{exc}")
        return 2

    from chiyu.api import NaverAdsAPIError, NaverAdsClient

    client = NaverAdsClient(settings)
    say(f"\n대상 서버: {settings.base_url}  /  CUSTOMER_ID: {settings.customer_id}")

    try:
        keywords_ok = check_related_keywords(client)
    except NaverAdsAPIError as exc:
        say(f"      실패 — {exc}")
        if exc.status in (401, 403):
            say("      → 액세스라이선스/비밀키/CUSTOMER_ID 를 다시 확인하세요.")
            say("      → 서버 시간과 PC 시계가 5분 이상 차이나도 401 이 납니다.")
        return 1

    estimate_ok = check_estimate(client)

    say("\n" + "=" * 62)
    say(f"서명 {'OK' if signature_ok else 'FAIL'} / "
        f"키워드도구 {'OK' if keywords_ok else 'FAIL'} / "
        f"입찰가추정 {'OK' if estimate_ok else 'FAIL'}")
    if keywords_ok:
        say("\n키워드 수집 준비 완료입니다. 이제 'python run.py' 를 실행하세요.")
    return 0 if (signature_ok and keywords_ok) else 1


if __name__ == "__main__":
    raise SystemExit(main())
