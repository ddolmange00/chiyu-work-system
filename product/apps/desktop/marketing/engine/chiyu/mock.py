"""오프라인 데모용 가짜 클라이언트.

API 키 발급 전에도 전체 파이프라인(수집 -> 스코어링 -> 엑셀)이
어떻게 도는지, 결과물이 어떤 모양인지 확인할 수 있게 한다.
숫자는 해시 기반이라 실행할 때마다 동일하다. 실제 검색량이 아니다.
"""

from __future__ import annotations

import hashlib
from typing import Sequence

from .api import normalize_hint

SUFFIXES = [
    "",
    " 인정",
    " 신청",
    " 기준",
    " 보상금",
    " 불승인",
    " 재심사",
    " 심사청구",
    " 노무사",
    " 장해등급",
    " 후기",
    " 증상",
    " 비용",
    " 서류",
    " 얼마",
    " 승인사례",
]
PREFIXES = ["", "건설현장 ", "요양보호사 ", "용접공 ", "50대 ", "배달기사 "]
COMPETITION = ["낮음", "중간", "높음"]


def _hash_int(text: str, salt: str, modulo: int) -> int:
    digest = hashlib.md5(f"{salt}|{text}".encode("utf-8")).hexdigest()
    return int(digest[:8], 16) % modulo


class MockNaverAdsClient:
    """NaverAdsClient 와 동일한 인터페이스를 흉내내는 데모 클라이언트."""

    def __init__(self, settings=None):
        self.settings = settings
        self.call_count = 0

    def related_keywords(self, hint_keywords: Sequence[str]) -> list[dict]:
        self.call_count += 1
        rows: dict[str, dict] = {}

        for hint in hint_keywords:
            base = normalize_hint(hint)
            variants = {base}
            for suffix in SUFFIXES[: 6 + _hash_int(base, "n", 8)]:
                variants.add(normalize_hint(base + suffix))
            for prefix in PREFIXES[: 1 + _hash_int(base, "p", 4)]:
                variants.add(normalize_hint(prefix + base))

            for keyword in variants:
                if keyword in rows:
                    continue
                # 키워드가 길수록 검색량이 낮은 롱테일 분포를 흉내낸다
                magnitude = max(1, 2400 - len(keyword) * 90)
                total = _hash_int(keyword, "v", magnitude) + 5
                mobile_share = 0.55 + _hash_int(keyword, "m", 35) / 100
                mobile = int(total * mobile_share)

                # 🔴 검색량 미공개 구간을 만든다 (2026-08-22 추가).
                #
                #    전에는 `검색량미상: False` 를 하드코딩해서 **데모로는 이 구간을
                #    아예 볼 수 없었다.** 그런데 실측상 질병 롱테일의 87~90%가
                #    이 구간이고, `hidden.py` 가 노리는 것이 바로 거기다.
                #    데모가 대상 구간을 못 보여주면 데모가 아니다.
                #
                #    실제 API 는 검색수가 10 미만이면 정수 대신 '< 10' 을 준다.
                #    여기서는 그 결과인 `parse_count("< 10") == 9` 를 그대로 흉내낸다.
                #    긴 키워드일수록 미공개가 되도록 해 실제 분포에 가깝게 둔다.
                #    길이 10자는 `회전근개파열산재인정`(10자) 같은 질병 롱테일이
                #    걸리는 선이다. 12자로 두면 대부분이 공개로 남아 데모에서
                #    미공개 구간이 7%밖에 안 나왔다(실측은 87~90%).
                masked = len(keyword) >= 10 and _hash_int(keyword, "mask", 100) < 87
                if masked:
                    total, mobile = 18, 9

                rows[keyword] = {
                    "키워드": keyword,
                    "PC검색량": total - mobile,
                    "모바일검색량": mobile,
                    "총검색량": total,
                    "검색량비고": "10회 미만(네이버 미공개)" if masked else "",
                    "검색량미상": masked,
                    "경쟁정도": COMPETITION[_hash_int(keyword, "c", 3)],
                    "PC클릭수": round(_hash_int(keyword, "pk", 300) / 10, 1),
                    "모바일클릭수": round(_hash_int(keyword, "mk", 900) / 10, 1),
                    "PC클릭률": round(_hash_int(keyword, "pr", 400) / 100, 2),
                    "모바일클릭률": round(_hash_int(keyword, "mr", 600) / 100, 2),
                    "노출광고수": _hash_int(keyword, "d", 16),
                }
        return list(rows.values())

    def average_position_bid(
        self, keywords: Sequence[str], device: str = "MOBILE", position: int = 1
    ) -> dict[str, int]:
        self.call_count += 1
        return {kw: 300 + _hash_int(kw, f"bid{device}{position}", 18000) for kw in keywords}

    def exposure_minimum_bid(
        self, keywords: Sequence[str], device: str = "MOBILE", period: str = "MONTH"
    ) -> dict[str, int]:
        self.call_count += 1
        return {kw: 70 + _hash_int(kw, f"min{device}", 2500) for kw in keywords}
