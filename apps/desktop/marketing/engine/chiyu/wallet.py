"""지갑 분리 — 롱테일과 생활어가 같은 예산을 두고 싸우지 않게 한다.

## 왜 나눠야 하나

두 전략은 경제학이 완전히 다르다.

    |          | 롱테일(미공개)   | 생활어           |
    |----------|----------------|-----------------|
    | 진입가    | 70~120원        | 수천 원          |
    | 경쟁      | 거의 없음        | 많음             |
    | 목표      | **전부 켜기**    | **선별 집중**     |
    | 소진 속도 | 매우 느림        | 매우 빠름         |

한 지갑에 섞으면 **생활어가 롱테일을 하루 만에 굶긴다.** 클릭 한 번에 5,000원짜리와
120원짜리가 같은 예산을 두고 경쟁하면 결과는 정해져 있다. 그리고 이 사무소의
유일한 구조적 우위는 롱테일 쪽에 있다 (`hidden.py` 참조).

## 네이버에는 '지갑' 개념이 없다

확인된 사실: 네이버 검색광고가 노출하는 예산 프리미티브는 **전부 하루 단위**다.
캠페인/광고그룹의 `dailyBudget`, 그리고 공유예산(최대 200개가 나눠 쓰는 **하루**
예산 풀). **월 예산 필드는 계정·캠페인 어디에도 없다.**

따라서 지갑은 **광고그룹 분리**로 구현한다. 광고그룹별 일예산이 곧 지갑이고,
그것이 플랫폼이 강제해 주는 유일한 상한이다.

## 🔴 이 모듈이 존재하는 진짜 이유 — 합계 검증

`adpush` 의 한도는 **한 번의 등록 작업**을 검사한다. 지갑이 하나일 때는 그것이
곧 전체였다. 지갑이 둘이 되는 순간 그 전제가 깨진다.

    지갑 A 를 상한 10만원으로 검사 → 통과
    지갑 B 를 상한 10만원으로 검사 → 통과
    실제 노출  =  20만원                    ← 상한의 2배

즉 **캠페인별 검사를 통과해도 합계는 초과할 수 있다.** 이 모듈은 등록 전에
**모든 지갑의 합**을 계산해 총예산과 대조한다. 지갑을 도입하면서 이 검증을
같이 넣지 않으면, 지갑 분리는 안전장치가 아니라 구멍이 된다.
"""

from __future__ import annotations

from dataclasses import dataclass

from . import adpush

# 지갑 이름을 광고그룹/캠페인 이름에서 알아보는 데 쓰는 말.
# 사무소가 광고관리자에서 만든 이름을 그대로 인식한다 — 우리가 만들지 않는다
# (`adpush.pick_adgroup` 주석: "광고그룹 생성까지 자동화하면 되돌릴 것이 늘어난다").
LONGTAIL_SIGNS = ("롱테일", "미공개", "longtail", "질병")
COMMON_SIGNS = ("생활어", "증상", "common", "일반")

# 총예산 기본값. `MAX_MONTH_COST` 와 같은 값이지만 의미가 다르다 —
# 저쪽은 '한 번의 등록', 이쪽은 '모든 지갑의 합'이다.
DEFAULT_TOTAL_BUDGET = adpush.month_ceiling()


class WalletError(RuntimeError):
    """지갑 구성이나 합계 검증에 실패했다."""


@dataclass
class Wallet:
    """하나의 지갑 = 하나의 광고그룹."""

    key: str                  # "longtail" | "common"
    name: str                 # 사람이 읽는 이름
    adgroup_id: str | None    # 실제 광고그룹 ID. None 이면 아직 못 찾음
    adgroup_name: str = ""
    budget: int = 0           # 이 지갑에 배정된 월 상한(원)
    daily_budget: int = 0     # 광고그룹에 실제로 걸린 일예산(원)

    @property
    def ready(self) -> bool:
        return bool(self.adgroup_id) and self.budget > 0


def split(total: int = DEFAULT_TOTAL_BUDGET,
          longtail_share: float = 0.9) -> dict[str, int]:
    """총예산을 지갑별로 나눈다.

    기본 9:1 인 이유 — 0단계(10만원)에서 롱테일은 실측상 3~4만원이면 전부 켜지고,
    생활어는 `scout.py` 소액 정찰만 한다. 즉 지금은 **롱테일이 먼저 배부르게 먹고
    남는 것을 생활어가 쓰는** 구조가 맞다.

    1단계(20만원) 이상으로 올라가면 이 비율을 다시 정한다 — `ladder.py` 참조.
    """
    if total <= 0:
        raise WalletError("총예산이 0 이하입니다.")
    if not 0.0 < longtail_share < 1.0:
        raise WalletError(f"롱테일 비율이 0~1 사이가 아닙니다: {longtail_share}")
    longtail = int(total * longtail_share)
    return {"longtail": longtail, "common": total - longtail}


def _match(text: str, signs: tuple[str, ...]) -> bool:
    low = text.lower()
    return any(s.lower() in low for s in signs)


def resolve(client, total: int = DEFAULT_TOTAL_BUDGET,
            longtail_share: float = 0.9) -> dict[str, Wallet]:
    """계정에서 지갑으로 쓸 광고그룹을 찾는다. **만들지는 않는다.**

    `adpush.pick_adgroup` 과 같은 원칙이다 — 광고그룹 생성을 자동화하면 실수했을 때
    되돌릴 것이 늘어난다. 없으면 사무소가 광고관리자에서 직접 만들도록 안내한다.

    이름에 표식이 없으면 **첫 번째 파워링크 그룹을 롱테일 지갑으로** 쓰고 생활어
    지갑은 비워 둔다. 지갑이 하나뿐이면 기존 동작과 같아지므로 안전하다.
    """
    budgets = split(total, longtail_share)
    found: dict[str, Wallet] = {
        "longtail": Wallet("longtail", "롱테일 지갑", None, budget=budgets["longtail"]),
        "common": Wallet("common", "생활어 지갑", None, budget=budgets["common"]),
    }
    untagged: list[tuple] = []

    for cp in client.campaigns():
        if str(cp.get("campaignTp") or "") not in adpush.ALLOWED_CAMPAIGN_TP:
            continue
        cp_name = str(cp.get("name") or "")
        for ag in client.adgroups(cp.get("nccCampaignId")) or []:
            ag_name = str(ag.get("name") or "")
            blob = f"{cp_name} {ag_name}"
            daily = int(ag.get("dailyBudget") or 0)

            # 🔴 **없는 상한은 통과가 아니라 거부다.**
            #
            #    `adpush.pick_adgroup` 은 `int(ag.get("dailyBudget") or 0) > 상한`
            #    으로만 본다. 그런데 네이버는 `useDailyBudget: false` 인 광고그룹의
            #    일예산을 **0 이거나 없음**으로 준다. 그 의미는 "0원"이 아니라
            #    **"무제한"** 이다. `0 > 10000` 은 False 이므로 **가장 위험한 광고그룹이
            #    가장 깨끗하게 통과한다.**
            #
            #    `ALLOWED_CAMPAIGN_TP` 를 허용목록으로 뒤집은 것과 같은 판단이다 —
            #    모르는 것은 막는다.
            무제한 = not bool(ag.get("useDailyBudget")) or daily <= 0
            if 무제한:
                raise WalletError(
                    f"광고그룹 '{ag_name}' 에 일예산이 설정돼 있지 않습니다. "
                    "네이버에서 일예산 미설정은 '0원'이 아니라 **무제한**입니다. "
                    "지갑은 일예산으로만 강제되므로, 광고관리자에서 일예산을 먼저 "
                    f"설정해 주세요(권장 {adpush.MAX_DAILY_BUDGET:,}원 이하).")
            if daily > adpush.MAX_DAILY_BUDGET:
                raise WalletError(
                    f"광고그룹 '{ag_name}' 의 일예산이 {daily:,}원으로 상한 "
                    f"{adpush.MAX_DAILY_BUDGET:,}원을 넘습니다. "
                    "남의 설정을 이 도구가 바꾸지 않습니다. "
                    "광고관리자에서 직접 낮춰 주세요.")

            matched = False
            for key, signs in (("longtail", LONGTAIL_SIGNS), ("common", COMMON_SIGNS)):
                if found[key].adgroup_id is None and _match(blob, signs):
                    found[key].adgroup_id = ag.get("nccAdgroupId")
                    found[key].adgroup_name = ag_name
                    found[key].daily_budget = daily
                    matched = True
                    break
            if not matched:
                untagged.append((ag.get("nccAdgroupId"), ag_name, daily))

    # 🔴 **모호하면 고르지 않는다.**
    #
    #    `adpush.pick_adgroup` 은 조건에 맞는 **첫 번째**를 돌려준다. 광고그룹이
    #    하나일 때는 그것이 곧 전부라 문제가 없었다. 지갑이 둘이 되면 "첫 번째"는
    #    **API 목록 순서**에 달린 값이 되고, 어느 지갑에 등록될지가 조용히 바뀐다.
    #    오류도 안 나고 로그도 안 남는다. 그래서 여기서는 추측 대신 거부한다.
    if found["longtail"].adgroup_id is None:
        if len(untagged) == 1:
            found["longtail"].adgroup_id, found["longtail"].adgroup_name, \
                found["longtail"].daily_budget = untagged[0]
        elif len(untagged) > 1:
            이름들 = ", ".join(f"'{n}'" for _, n, _ in untagged)
            raise WalletError(
                f"이름으로 지갑을 구분할 수 없는 광고그룹이 {len(untagged)}개 있습니다"
                f"({이름들}). 어디에 등록할지 추측하지 않습니다. "
                f"광고그룹 이름에 '롱테일' 또는 '생활어'를 넣어 주세요.")
        else:
            raise WalletError(
                "등록할 수 있는 파워링크 광고그룹이 없습니다. "
                "광고관리자에서 파워링크 캠페인과 광고그룹을 먼저 만들어 주세요.")

    # 🔴 일예산도 **합계**로 본다. 지갑마다 상한을 통과해도 합이 넘을 수 있다.
    일예산합 = sum(w.daily_budget for w in found.values() if w.adgroup_id)
    if 일예산합 > adpush.MAX_DAILY_BUDGET:
        내역 = " + ".join(f"{w.adgroup_name} {w.daily_budget:,}원"
                          for w in found.values() if w.adgroup_id)
        raise WalletError(
            f"지갑들의 일예산 합계가 {일예산합:,}원으로 상한 "
            f"{adpush.MAX_DAILY_BUDGET:,}원을 넘습니다 ({내역}). "
            "지갑별로는 통과해도 합계가 넘으면 등록하지 않습니다.")
    return found


def verify_total(plans: dict[str, dict],
                 total: int = DEFAULT_TOTAL_BUDGET) -> dict:
    """🔴 **모든 지갑의 합**이 총예산을 넘지 않는지 검사한다.

    이 함수를 부르지 않고 지갑별로 `adpush.push()` 를 부르면, 각 호출은
    자기 몫만 보고 통과시키므로 합계가 총예산의 N배가 될 수 있다.

    Args:
        plans: {지갑키: adpush.plan() 결과}
        total: 총예산

    Returns:
        {"통과": bool, "합계": int, "총예산": int, "지갑별": {...}, "사유": str}
    """
    per = {k: int((p or {}).get("month_cost") or 0) for k, p in plans.items()}
    합계 = sum(per.values())
    통과 = 합계 <= total
    내역 = " · ".join(f"{k} {v:,}원" for k, v in per.items())
    return {
        "통과": 통과,
        "합계": 합계,
        "총예산": total,
        "지갑별": per,
        "사유": (f"지갑 합계 {합계:,}원 ≤ 총예산 {total:,}원" if 통과 else
                 f"🔴 지갑 합계 {합계:,}원이 총예산 {total:,}원을 넘습니다 ({내역}). "
                 "지갑별 검사는 통과했더라도 합계가 초과하면 등록하지 않습니다."),
    }


def guard_total(plans: dict[str, dict], total: int = DEFAULT_TOTAL_BUDGET) -> dict:
    """`verify_total` 과 같되, 실패하면 예외를 던진다.

    등록 직전에 부르는 용도. `adpush.GuardFailed` 를 그대로 쓴다 — 호출자가
    이미 그 예외를 잡고 있으므로 새 예외 종류를 늘리지 않는다.
    """
    result = verify_total(plans, total)
    if not result["통과"]:
        raise adpush.GuardFailed(result["사유"])
    return result


def status(wallets: dict[str, Wallet]) -> list[dict]:
    """#52 현황 표시용."""
    out = []
    for w in wallets.values():
        out.append({
            "지갑": w.name,
            "광고그룹": w.adgroup_name or "—",
            "월상한": w.budget,
            "일예산": w.daily_budget,
            "준비됨": w.ready,
            "비고": "" if w.ready else "광고그룹을 찾지 못했습니다",
        })
    return out
