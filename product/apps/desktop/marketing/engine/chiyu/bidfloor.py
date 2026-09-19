"""1위를 사지 않는다 — 진입가만 상시 유지한다.

## 원칙

실측(2026-08-21, `adscore.py` 주석):

    우울증산재불승인 : 최소 70원 / 1위 5,900원   (84배)
    뇌졸중산재       : 최소 70원 / 1위 9,340원   (133배)
    전주산재         : 최소 70원 / 1위 12,380원  (177배)

1위 하나 살 돈으로 **84~177개를 켤 수 있다.** 롱테일 검색은 결과 수가 적어
검색자가 아래까지 읽으므로, 1위를 사는 것은 이 예산에서 가장 비효율적인 선택이다.

`adpush.plan()` 은 이미 등록 시점에 진입가를 쓴다(#017에서 예상CPC 를 버렸다).
이 모듈은 그것을 **켜 둔 뒤에도 유지**하는 부분이다. 진입가는 경쟁 상황에 따라
움직이므로, 한 번 맞춰 놓고 두면 며칠 뒤에는 틀린 값이 된다.

## 무엇을 하나

    현재 입찰가 > 진입가        → 낮춘다   (돈이 덜 나간다. 항상 안전)
    현재 입찰가 < 진입가 ≤ 상한 → 올린다   (노출이 안 되고 있었다)
    진입가 > 상한              → 뺀다     (경쟁이 들어왔다. 비켜선다)

## 🔴 예상CPC 는 계산도 표시도 하지 않는다

보이면 사고 싶어지고, 사면 84배가 나간다. `audit()` 결과에는 1위 노출가가
들어가지 않는다. 필요하면 `adscore.진입갭` 을 보면 된다 — 거기서는 "얼마나 싸게
들어갈 수 있는가"라는 **반대 방향**의 의미로 쓰인다.

## ⚠️ 쓰기 경로는 아직 실호출 검증이 안 됐다

`adpush` 의 등록·삭제는 2026-08-21 에 실계정 왕복 테스트를 거쳤다(#020).
**입찰가 변경은 그 검증을 거치지 않았다.** 그래서 이 모듈의 기본값도 '안 나감'이고,
`apply()` 는 `confirm=True` 없이는 아무 요청도 보내지 않는다.

    운영 적용 전에 #020 과 같은 왕복 확인을 해야 한다:
      키워드 1건 입찰가 변경 → 조회로 반영 확인 → 원값 복구 → 재확인

    특히 확인할 것: PUT 응답의 성공 상태코드. #020 에서 DELETE 의 204 를
    실패로 처리하던 버그가 있었다. 같은 부류의 사고가 재발하기 쉬운 자리다.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

from . import adpush
from .adscore import MIN_BID_FLOOR
from .paths import output_dir

LOG = output_dir() / "입찰가조정_로그.jsonl"

# 한 번에 조정할 최대 키워드 수. 무제한으로 두지 않는 이유는 `adpush.MAX_KEYWORDS`
# 와 같다 — 사고가 나도 범위가 한정되게 한다. 롱테일은 개수가 많으므로 등록
# 상한(20)보다는 크게 잡되, 계정 전체를 한 번에 흔들지는 못하게 한다.
MAX_ADJUST = 200

# 이 폭 미만의 변화는 건드리지 않는다. 진입가는 잘게 흔들리는데 매주 전부
# 다시 쓰면 API 호출만 늘고 얻는 것이 없다.
MIN_DELTA = 10

# 🔴 **한 번의 실행으로 올릴 수 있는 입찰가 총합의 상한 비율.**
#
#    이것이 이 모듈에서 가장 중요한 안전장치다. 이유:
#
#    "진입가를 조회해서 상한 이하면 올린다"는 규칙은 **키워드마다는 전부 정당하다.**
#    3,000원 상한을 넘는 것이 하나도 없어도, 20개를 각각 2,900원으로 올리면
#    계정 전체 노출액은 얼마든지 커진다. 개별 검사를 통과하면서 합계가 무너지는
#    구조이고, 개발기록이 금지한 "잘라서 진행"이 **한 키워드씩** 일어나는 형태다.
#
#    자동 실행 작업에는 미리보기를 읽는 사람이 없다. `confirm=True` 는 고무도장이
#    되므로, 사람 대신 **비율 제동**을 건다.
MAX_RAISE_RATIO = 0.20   # 현재 입찰가 총합의 20% 넘게는 한 번에 못 올린다


def record(기록: dict) -> dict:
    """입찰가 변경 한 건을 `입찰가조정_로그.jsonl` 에 남긴다.

    🔴 **쓰는 쪽이 둘이라 여기 하나로 모은다.** 자동 유지(`apply`)와 화면의
       「입찰가 조정」(`serve.py` 의 `/api/ads/bid`)이 같은 파일에 쓴다. 각자
       자기 모양으로 쓰면 원장을 읽을 때 두 벌을 따로 해석해야 한다.
       `시각` 은 여기서 붙인다 — 부르는 쪽이 빠뜨릴 수 있는 칸이다.
    """
    기록 = {"시각": datetime.now().isoformat(timespec="seconds"), **기록}
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(기록, ensure_ascii=False) + "\n")
    return 기록


def audit(client, adgroup_id: str, cap: int | None = None,
          limit: int = MAX_ADJUST) -> dict:
    """현재 입찰가와 진입가를 대조한다. **아무것도 바꾸지 않는다.**

    Returns:
        {"낮춤": [...], "올림": [...], "제외": [...], "유지": int, "요약": str}
        각 항목: {"id", "키워드", "현재", "목표", "차이"}
    """
    # 🔴 기본값을 함수 안에서 푼다 (2026-08-23). 인자 자리에 `adpush.bid_ceiling()`
    #    을 쓰면 **import 시점의 값이 굳어서** `.env` 변경이 반영되지 않는다.
    if cap is None:
        cap = adpush.bid_ceiling()

    keywords = client.adgroup_keywords(adgroup_id) or []
    if not keywords:
        return {"낮춤": [], "올림": [], "제외": [], "유지": 0,
                "요약": "이 광고그룹에 키워드가 없습니다."}

    이름 = {}
    for k in keywords:
        kw = str(k.get("keyword") or "").strip()
        if kw:
            이름[kw] = k
    진입가 = client.exposure_minimum_bid(list(이름.keys())[:limit], device="MOBILE")

    낮춤, 올림, 제외, 유지 = [], [], [], 0
    for kw, k in 이름.items():
        목표 = 진입가.get(kw)
        if 목표 is None:
            continue  # 조회 실패. 건드리지 않는다 — 모르면 그대로 둔다
        목표 = max(int(목표), MIN_BID_FLOOR)
        현재 = int(k.get("bidAmt") or 0)
        항목 = {"id": k.get("nccKeywordId"), "키워드": kw,
                "현재": 현재, "목표": 목표, "차이": 목표 - 현재}

        if 목표 > cap:
            제외.append({**항목, "사유": f"진입가 {목표:,}원 > 상한 {cap:,}원"})
        elif 현재 - 목표 >= MIN_DELTA:
            낮춤.append(항목)
        elif 목표 - 현재 >= MIN_DELTA:
            올림.append(항목)
        else:
            유지 += 1

    절감 = sum(x["현재"] - x["목표"] for x in 낮춤)
    증가 = sum(x["목표"] - x["현재"] for x in 올림)

    # 🔴 합계 제동. 개별 키워드가 전부 상한 이하여도 총합이 튀면 자른다.
    현재총합 = sum(int(k.get("bidAmt") or 0) for k in 이름.values())
    허용증가 = int(현재총합 * MAX_RAISE_RATIO)
    제동 = 증가 > 허용증가
    if 제동:
        # 올림을 **증가폭이 작은 것부터** 담아 허용치 안에서 최대한 채운다.
        # 큰 것부터 자르면 "노출이 전혀 안 되던 키워드"가 계속 방치된다.
        올림 = sorted(올림, key=lambda x: x["차이"])
        누적, 채택 = 0, []
        for x in 올림:
            if 누적 + x["차이"] > 허용증가:
                break
            채택.append(x)
            누적 += x["차이"]
        보류 = len(올림) - len(채택)
        올림, 증가 = 채택, 누적
    else:
        보류 = 0

    return {
        "낮춤": 낮춤, "올림": 올림, "제외": 제외, "유지": 유지,
        "절감합": 절감, "증가합": 증가,
        "현재총합": 현재총합, "허용증가": 허용증가,
        "제동": 제동, "보류": 보류,
        "요약": (f"낮춤 {len(낮춤)}개(-{절감:,}원) · 올림 {len(올림)}개(+{증가:,}원) · "
                 f"상한초과 {len(제외)}개 · 유지 {유지}개"
                 + (f" · 🔴 합계 제동으로 {보류}개 보류" if 제동 else "")),
    }


def apply(client, result: dict, *, confirm: bool = False,
          raise_bids: bool = True) -> dict:
    """대조 결과를 실제로 반영한다.

    Args:
        raise_bids: False 면 **낮추기만** 한다. 진입가 조회가 이상하거나 예산이
            빠듯할 때 쓴다. 낮추는 것은 언제나 안전하지만 올리는 것은 아니다.

    ⚠️ 위 모듈 주석대로 쓰기 경로는 실호출 검증 전이다.
    """
    if not confirm:
        return {"실행": False,
                "사유": "confirm=True 가 아닙니다. 아무것도 바꾸지 않았습니다."}

    변경 = list(result.get("낮춤") or [])
    if raise_bids:
        변경 += list(result.get("올림") or [])
    변경 = [x for x in 변경 if x.get("id")][:MAX_ADJUST]
    if not 변경:
        return {"실행": False, "사유": "조정할 키워드가 없습니다."}

    # 🔴 상한 재확인 — 호출자가 준 `목표` 를 그대로 믿지 않는다.
    #    `audit()` 이 상한을 봤더라도, 그 결과 dict 는 호출자가 손댈 수 있다.
    #    돈이 나가는 자리에서는 **모듈 상수로 다시 검사한다.**
    상한 = adpush.bid_ceiling()
    넘음 = [x for x in 변경 if int(x["목표"]) > 상한]
    if 넘음:
        raise adpush.GuardFailed(
            f"목표 입찰가가 상한 {상한:,}원을 넘는 항목이 "
            f"{len(넘음)}개 있습니다(예: {넘음[0]['키워드']} {넘음[0]['목표']:,}원). "
            "아무것도 바꾸지 않았습니다.")

    # 🔴 `userLock` 을 보내지 않는다.
    #    등록 시 `userLock=True`(일시중지)는 이 프로젝트에서 가장 강한 통제다
    #    (`adpush.push` 안전장치 1). 갱신 작업은 그 불변식을 깨뜨리기 가장 쉬운
    #    자리이므로, 본문에 아예 넣지 않아 실수로 False 가 실릴 여지를 없앤다.
    #    `fields=bidAmt` 로 갱신 범위도 입찰가로 못 박는다.
    body = [{"nccKeywordId": x["id"], "bidAmt": int(x["목표"]),
             "useGroupBidAmt": False} for x in 변경]
    assert all("userLock" not in b for b in body), "userLock 이 본문에 섞였다"

    응답 = client._request("PUT", "/ncc/keywords",
                          params={"fields": "bidAmt"}, json_body=body)

    기록 = record({
        "작업": "입찰가조정",
        "경로": "자동유지",
        "낮춤": len(result.get("낮춤") or []),
        "올림": len(result.get("올림") or []) if raise_bids else 0,
        "요청건수": len(body),
        "응답건수": len(응답 or []),
        "절감합": result.get("절감합", 0),
        "증가합": result.get("증가합", 0) if raise_bids else 0,
    })

    # 응답 건수가 요청과 다르면 **부분 실패**다. 성공으로 보고하지 않는다.
    부분실패 = len(응답 or []) != len(body)
    return {
        "실행": True,
        "조정수": len(응답 or []),
        "부분실패": 부분실패,
        "상태": ("일부만 반영됐습니다. 광고관리자에서 확인하세요."
                 if 부분실패 else "반영됐습니다."),
        "로그": str(LOG),
        "기록": 기록,
    }


def as_line(result: dict) -> str:
    """#52 월간 보고 한 줄용."""
    낮춤, 올림, 제외 = (len(result.get(k) or []) for k in ("낮춤", "올림", "제외"))
    if not (낮춤 or 올림 or 제외):
        return "입찰가는 전부 진입가에 맞춰져 있습니다."
    조각 = []
    if 낮춤:
        조각.append(f"{낮춤}개를 낮춰 월 {result.get('절감합', 0):,}원을 아꼈습니다")
    if 올림:
        조각.append(f"{올림}개는 노출이 안 되고 있어 올렸습니다")
    if 제외:
        조각.append(f"{제외}개는 경쟁이 들어와 상한을 넘어 뺐습니다")
    return " · ".join(조각) + "."
