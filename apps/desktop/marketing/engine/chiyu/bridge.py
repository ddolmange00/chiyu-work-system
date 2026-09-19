"""생활어 브릿지 — 막힌 문 대신 열린 문으로 들어간다.

## 왜

실측(README·기능개발_기록):

    질병 롱테일   검색량 공개율  **9~13%**   (불승인 후보 133개 중 확인된 것 3개)
    증상 생활어   검색량 공개율  **95%**     (발바닥통증 월 49,100회 · 어깨통증 29,840회)

`data/symptoms.txt` 머리말이 이미 이유를 적어 뒀다.

    재해 근로자는 진단서를 받기 "전"에 검색합니다.
    50대 목수는 '회전근개파열'이라고 치지 않습니다.

**질병명으로 들어가는 문은 거의 막혀 있고, 생활어로 들어가는 문은 열려 있다.**
이 모듈은 그 두 문을 잇는다.

## 🔴 이 기능이 12개 중 가장 위험하다

생활어는 **의도가 희석돼 있다.** `발바닥통증` 을 검색하는 사람 대부분은 산재와
무관하다. 그리고 생활어는 CPC 가 수천 원이라 **손실 속도가 롱테일의 수십 배**다.
`hidden.py` 는 틀려도 월 몇천 원이지만, 여기서 틀리면 예산이 며칠에 마른다.

그래서 이 모듈은 **결합형을 먼저** 낸다.

    1순위  `발바닥통증 산재`      — 생활어 + 산재. 의도가 증명된 말
    2순위  `발바닥통증 산재 인정`  — 결합 + 절차어
    보류   `발바닥통증`           — 순수 생활어. `scout.py` 소액 정찰로만

순수 생활어를 바로 켜지 않는다. `scout()` 이 "상담으로 이어진다"를 확인한 뒤에만
후보에 넣는다. 확인 전에는 `순수생활어=True` 로 표시만 하고 광고 대상에서 뺀다.

## ⚠️ 한계

* **매핑의 정확성은 노무사만 판단할 수 있다.** "발바닥통증 = 족저근막염"이 맞는지는
  마케팅이 아니라 전문 지식이다. 그래서 매핑은 승인 카드로 올린다 (설계 원칙 1).
* `symptoms.txt` 에 **범주 오류가 섞여 있다.** 리뷰가 `사망 = 유족급여` 를 지적했다
  — 유족급여는 상병이 아니라 급여다. `SUSPECT_VALUES` 로 걸러 승인 카드에 띄운다.
* 생활어가 상병 페이지를 거쳐 상담까지 이어지는지는 **검증되지 않았다.**
"""

from __future__ import annotations

import pandas as pd

from .seeds import Vocabulary

# 결합에 쓰는 꼬리말. 앞쪽일수록 의도가 강하다.
COMBOS = ("산재", "산재 인정", "산재 신청", "산재 불승인")

# 상병명이 아닌데 상병명 자리에 들어간 값. 승인 카드에 띄워 노무사가 정한다.
#
# 리뷰가 잡은 `사망 = 유족급여` 가 대표 사례다. 유족급여는 **급여 이름**이라
# `matched_disease` 에 들어가면 `target_fit_weight` ×1.25 를 받고
# `[사례] "사망" 이면 산재? ○○ 근로자 유족급여 승인 사례` 같은 초안이 나온다.
SUSPECT_VALUES = ("급여", "보상", "연금", "위로금", "합의금")


def load_map(vocab: Vocabulary | None = None) -> dict[str, str]:
    """생활어 → 상병 매핑. `data/symptoms.txt` 를 그대로 쓴다."""
    v = vocab or Vocabulary.load()
    return dict(v.symptoms)


def suspect_entries(mapping: dict[str, str]) -> list[tuple[str, str, str]]:
    """상병명 자리에 상병이 아닌 것이 들어간 항목."""
    out = []
    for 생활어, 상병 in mapping.items():
        걸림 = [s for s in SUSPECT_VALUES if s in str(상병)]
        if 걸림:
            out.append((생활어, 상병, f"'{걸림[0]}' 은(는) 상병명이 아니라 급여·보상 이름입니다"))
    return out


def build_seeds(mapping: dict[str, str] | None = None,
                combos: tuple[str, ...] = COMBOS) -> pd.DataFrame:
    """생활어에서 결합형 시드를 만든다.

    Returns:
        생활어 · 상병 · 시드 · 결합 · 순수생활어 열을 가진 DataFrame.
        `순수생활어=True` 인 행은 **광고 대상이 아니다** — 정찰 전용.
    """
    m = mapping if mapping is not None else load_map()
    rows = []
    for 생활어, 상병 in m.items():
        생활어 = str(생활어).strip()
        if not 생활어:
            continue
        # 순수 생활어 — 표시만 하고 켜지 않는다
        rows.append({"생활어": 생활어, "상병": 상병, "시드": 생활어,
                     "결합": "", "순수생활어": True})
        for c in combos:
            rows.append({"생활어": 생활어, "상병": 상병,
                         "시드": f"{생활어} {c}", "결합": c, "순수생활어": False})
    if not rows:
        return pd.DataFrame(columns=["생활어", "상병", "시드", "결합", "순수생활어"])
    return pd.DataFrame(rows)


def ad_candidates(seeds: pd.DataFrame, *, allow_pure: bool = False) -> pd.DataFrame:
    """광고에 쓸 시드만. 기본적으로 **순수 생활어는 뺀다.**

    `allow_pure=True` 는 `scout.py` 정찰이 "이어진다"를 확인한 뒤에만 쓴다.
    """
    if seeds is None or seeds.empty:
        return seeds
    if allow_pure:
        return seeds.copy()
    return seeds[~seeds["순수생활어"]].copy()


def landing_map(seeds: pd.DataFrame) -> dict[str, str]:
    """시드 → 상병. 랜딩 라우팅용.

    생활어로 들어온 사람에게 **생활어로 시작해 상병으로 넘어가는** 페이지를
    보여주기 위한 대응표다. `발바닥통증 산재` → `족저근막염`.
    """
    if seeds is None or seeds.empty:
        return {}
    return dict(zip(seeds["시드"].astype(str), seeds["상병"].astype(str)))


def as_card(mapping: dict[str, str] | None = None) -> dict:
    """#15 결정 카드 — 매핑 승인.

    노무사가 답할 수 있는 형태로만 묻는다. "이 생활어가 이 상병이 맞습니까"는
    마케팅 지식이 아니라 전문 지식이라 즉답 가능하다 (설계 원칙 6).
    """
    m = mapping if mapping is not None else load_map()
    의심 = suspect_entries(m)
    if not m:
        return {"종류": "생활어매핑", "가능": False,
                "제목": "생활어 사전이 비어 있습니다",
                "사유": "data/symptoms.txt 를 확인해 주세요."}

    보기 = list(m.items())[:5]
    return {
        "종류": "생활어매핑",
        "가능": True,
        "제목": f"생활어 {len(m)}개가 상병과 이렇게 이어져 있습니다. 맞습니까?",
        "설명": " · ".join(f"{k} → {v}" for k, v in 보기)
                + (f" 외 {len(m) - len(보기)}개" if len(m) > len(보기) else ""),
        "의심": [{"생활어": a, "상병": b, "사유": c} for a, b, c in 의심],
        "옵션": [{"값": "맞다", "표시": "맞습니다"},
                 {"값": "수정", "표시": "고칠 것이 있습니다"},
                 {"값": "목록", "표시": "전체 보기"}],
        "한계": ("순수 생활어(예: '발바닥통증')는 산재와 무관한 검색이 대부분이라 "
                 "바로 켜지 않습니다. 소액 정찰로 확인한 뒤에 결정합니다."
                 + (f" 그리고 {len(의심)}개는 상병명이 아닌 것 같아 따로 표시했습니다."
                    if 의심 else "")),
    }
