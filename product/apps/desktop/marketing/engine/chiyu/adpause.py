"""광고 내리기 · 다시 켜기 — **켜는 기능을 만들었으면 끄는 기능도 만든다.**

## 왜 이 파일이 생겼나 (2026-08-30, 사무소 지적)

> "성과에서의 검색어별 성과와 두면합계에서의 검색어별 체크 표시는 있는데
>  아무 기능도 없잖아? 광고 내리기라던가 그런 기능 추가해"

맞는 지적이었고, 사실은 그보다 나빴다. 성과 표의 체크칸은 **광고 «등록»용**
`adpick.Picker` 를 그대로 쓰고 있었다. 성과에 뜨는 검색어는 **이미 켜 놓은 것**
이므로, 체크해서 «등록» 목록에 담는 것은 뜻이 없다 — 시키는 시늉만 하고 있었다.

성과 화면에서 실제로 하고 싶은 일은 하나다. **«이건 돈만 먹네, 내리자.»**

## 🔴 무엇을 하고 무엇을 안 하나

    한다     일시중지 (`userLock=true`) — 노출이 멈추고 **지출도 멈춘다**
    한다     다시 켜기 (`userLock=false`) — 되돌릴 수 있어야 안심하고 내린다
    안 한다  **삭제** — 되돌릴 수 없다. `adpush.remove()` 가 있지만 화면에
             붙이지 않는다. 지우면 그 검색어의 성과 이력도 함께 사라진다
    안 한다  **자동 중단** — 설계 문서의 미채택 항목 그대로다. 규칙이 알아서
             끄면 전환이 희소한 구간에서 계정을 통째로 최소입찰가로 민다.
             여기는 **사람이 고른 것만** 끈다 (설계 원칙 1)

## 🔴 화면이 보낸 것을 믿지 않는다

화면은 **검색어 이름만** 보낸다. 키워드 ID 는 서버가 계정에서 **다시 조회해**
맞춘다. 대시보드는 며칠 전 것일 수 있고, 그 사이 키워드가 지워졌거나 다른
그룹으로 옮겨졌을 수 있다. 옛 ID 를 그대로 보내면 **엉뚱한 키워드를 내린다.**

관문은 `adpush` 와 같은 것을 쓴다.

    ① 계정 진단(`adpush.diagnose`)을 통과해야 한다 — 남의 계정을 못 건드린다
    ② `confirm=True` 가 없으면 아무것도 안 나간다
    ③ 이름이 계정에 없으면 **조용히 넘기지 않고** 사유와 함께 돌려준다
    ④ 실행 뒤 **재조회로 검증**한다 — 응답 코드가 아니라 조회가 근거다 (#020)
    ⑤ 로그는 등록과 **같은 파일**에 남는다 — 무엇을 켜고 껐는지 한 줄에서 본다
"""

from __future__ import annotations

from datetime import datetime

from . import adpush, performance


class GuardFailed(adpush.GuardFailed):
    """관문에 막혔다. `adpush` 와 같은 예외를 쓴다 — 부르는 쪽이 하나만 알면 된다."""


def resolve(client, keywords: list[str], entities=None) -> dict:
    """검색어 이름 → 계정의 실제 키워드. **찾은 것과 못 찾은 것을 둘 다 돌려준다.**

    못 찾은 것을 버리면 화면은 «3개 내렸습니다» 라고 하는데 실제로는 1개만
    내려간다. 버려진 것은 이유를 붙여 돌려준다(`adresolve` 와 같은 규칙).
    """
    원하는 = [str(k).strip() for k in (keywords or []) if str(k).strip()]
    if not 원하는:
        return {"찾음": [], "못찾음": [], "사유": "고른 검색어가 없습니다."}

    # 🔴 계정 전수 조회는 **7초**다. 부르는 쪽이 캐시한 목록을 주면 그것을 쓴다
    #    (`serve._structure_cached`). 안 주면 여기서 직접 부른다 — CLI 나
    #    테스트가 캐시 없이도 돌 수 있어야 한다.
    entities = performance.fetch_structure(client) if entities is None else entities
    맵: dict[str, list] = {}
    for e in entities:
        맵.setdefault(str(e.keyword).strip(), []).append(e)

    찾음, 못찾음 = [], []
    for k in 원하는:
        hits = 맵.get(k) or []
        if not hits:
            못찾음.append({"키워드": k,
                          "사유": "이 계정에 등록돼 있지 않습니다 — 이미 지웠거나 "
                                  "대시보드가 오래된 것일 수 있습니다."})
            continue
        for e in hits:                      # 같은 이름이 여러 그룹에 있을 수 있다
            찾음.append({"키워드": k, "id": e.keyword_id,
                        "광고그룹": e.adgroup_name, "adgroup_id": e.adgroup_id,
                        "입찰가": e.bid_amount})
    return {"찾음": 찾음, "못찾음": 못찾음}


def plan(client, keywords: list[str], *, 내린다: bool = True, entities=None) -> dict:
    """미리보기. **아무것도 바꾸지 않는다.**"""
    r = resolve(client, keywords, entities)
    r["작업"] = "내리기" if 내린다 else "다시 켜기"
    r["대상수"] = len(r["찾음"])
    return r


def apply(client, keywords: list[str], *, 내린다: bool = True,
          confirm: bool = False, diag: dict | None = None, entities=None) -> dict:
    """실제로 내리거나 켠다.

    🔴 `userLock` **하나만** 고친다(`fields=userLock`). 열을 넓게 주면 보내지
       않은 값까지 초기화될 수 있다 — 입찰가가 날아가면 조용히 최소가가 된다.
    """
    if not confirm:
        return {"실행": False, "사유": "confirm=True 가 아닙니다."}
    if diag is None or not diag.get("통과"):
        raise GuardFailed(
            "계정 진단을 통과하지 못했습니다. "
            + (diag or {}).get("사유", "진단 결과가 없습니다."))
    # 끄기는 돈을 **덜 쓰는** 쪽이라 언제나 된다. 켜기는 돈이 나가는 쪽이라 한도를 먼저 정해야 한다.
    if not 내린다:
        adpush.require_limits()

    r = resolve(client, keywords, entities)
    대상 = r["찾음"]
    if not 대상:
        return {"실행": False, "사유": "계정에서 찾은 검색어가 없습니다.", **r}

    client.update_keywords(
        [{"nccKeywordId": x["id"], "userLock": bool(내린다)} for x in 대상],
        fields="userLock")

    # 🔴 **응답이 아니라 조회로 확인한다** (#020 — 성공을 실패로, 실패를
    #    성공으로 보고한 적이 둘 다 있다). 그룹별로 한 번씩 다시 읽는다.
    상태: dict[str, bool] = {}
    for gid in {x["adgroup_id"] for x in 대상}:
        for kw in client.adgroup_keywords(gid) or []:
            상태[str(kw.get("nccKeywordId"))] = bool(kw.get("userLock"))

    확인 = [x for x in 대상 if 상태.get(str(x["id"])) is bool(내린다)]
    안됨 = [x for x in 대상 if x not in 확인]

    record = {
        "시각": datetime.now().isoformat(timespec="seconds"),
        "작업": "일시중지" if 내린다 else "재개",
        "customer_id": diag.get("customer_id"),
        "요청": len(대상),
        "확인": len(확인),
        "검증됨": len(확인) == len(대상),
        "키워드": [x["키워드"] for x in 대상],
    }
    if 안됨:
        record["안된것"] = [x["키워드"] for x in 안됨]
    adpush._append_log(record)

    return {"실행": True, "작업": record["작업"], "요청": len(대상),
            "확인": len(확인), "검증됨": record["검증됨"],
            "된것": [x["키워드"] for x in 확인],
            "안된것": [x["키워드"] for x in 안됨],
            "못찾음": r["못찾음"]}


def limits() -> list[str]:
    return [
        "<b>내리기는 «일시중지»입니다.</b> 광고가 안 나가고 <b>지출도 멈춥니다.</b> "
        "언제든 <b>다시 켜기</b>로 되돌릴 수 있습니다.",
        "<b>지우지는 않습니다.</b> 지우면 그 검색어의 성과 이력도 함께 사라져서, "
        "다음 달에 «이건 해 봤나»를 알 수 없게 됩니다.",
        "검색어 이름만 보내고 <b>실제 키워드는 서버가 계정에서 다시 찾습니다.</b> "
        "대시보드가 며칠 전 것이어도 엉뚱한 것을 내리지 않습니다.",
        "<b>도구가 알아서 끄지 않습니다.</b> 무엇을 내릴지는 노무사님이 고릅니다.",
    ]
