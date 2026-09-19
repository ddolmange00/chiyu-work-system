"""결정 카드 — 노무사가 10초 안에 고를 수 있는 형태로만 묻는다.

## 왜 이것이 먼저인가

나머지 기능이 전부 이 위에 얹힌다. **이것이 없으면 자동화를 해도 노무사가 보지
않는다.** 마케팅 지식이 없는 사람에게 대시보드는 도움이 아니라 부담이다 —
볼 줄 모르는 화면에 로그인하라는 요구다.

## 규칙 (전부 강제한다)

1. **하루 최대 3장.** 넘치면 다음 날로 미룬다.
2. **차트 없음. 마케팅 용어 없음.** "CTR", "ROAS", "노출점유율" 금지.
3. **버튼 2~3개.** 자유 입력 없음.
4. **근거는 1~2줄.** 더 필요하면 [자세히]로 접는다.
5. **답할 수 없는 질문 금지.**
       ❌ "이 키워드를 끌까요?"        — 마케팅을 알아야 답한다
       ✅ "23개를 3,200원에 켤까요?"   — 숫자를 보고 고르면 된다
       ✅ "발바닥통증 = 족저근막염 맞나요?" — 전문 지식이라 즉답 가능

규칙 5가 이 프로젝트의 설계 원칙 6("답할 수 없는 질문은 하지 않는다")이고,
`lint()` 가 그것을 코드로 강제한다.

## 카드가 3장을 자주 넘으면 설계가 틀린 것이다

그것은 **자동화가 부족하다는 신호**로 읽어야 한다. 카드를 늘리는 것이 아니라
되돌릴 수 있는 조작을 자동 실행으로 옮겨야 한다.

미응답 카드는 자동으로 '안 함'으로 처리하고 다음 달에 다시 낸다.
방치된 카드가 시스템을 멈추게 두지 않는다.
"""

from __future__ import annotations

from dataclasses import dataclass, field

MAX_PER_DAY = 3

# 🔴 화면에 나오면 안 되는 말. 노무사가 모르는 말로 물으면 답할 수 없다.
BANNED_TERMS = (
    "CTR", "ROAS", "CPC", "CPA", "노출점유율", "임프레션", "컨버전",
    "옵티마이징", "리타게팅", "퍼널", "어트리뷰션", "입찰 전략", "품질지수",
)

# 카드 종류별 기본 우선순위. 작을수록 먼저 보여준다.
#
# 돈이 나가는 결정과 되돌리기 어려운 결정을 앞에 둔다. 뒤로 밀린 카드는
# 다음 날로 넘어가므로, 순서가 곧 "무엇을 먼저 묻느냐"다.
PRIORITY = {
    "예산사다리": 0,       # 돈의 규모가 바뀐다
    "cpc상한": 1,          # 지출 상한이 바뀐다
    "미공개롱테일": 2,      # 실제로 켠다
    "생활어정찰결과": 3,    # 다음 행동이 갈린다
    "생활어정찰": 4,
    "생활어매핑": 5,        # 전문 판단. 급하지 않다
}


@dataclass
class Deck:
    """오늘 보여줄 카드 묶음."""

    오늘: list[dict] = field(default_factory=list)
    미룸: list[dict] = field(default_factory=list)
    경고: list[str] = field(default_factory=list)

    @property
    def n(self) -> int:
        return len(self.오늘)


def lint(card: dict) -> list[str]:
    """카드가 규칙을 지키는지 검사한다. 위반 목록을 돌려준다.

    개발 중에 부르라고 만든 것이 아니라 **`build()` 가 매번 부른다.**
    규칙을 주석으로만 적어두면 지켜지지 않는다.
    """
    문제 = []
    글 = " ".join(str(card.get(k, "")) for k in ("제목", "설명", "사유", "한계", "다음"))
    for t in BANNED_TERMS:
        if t.lower() in 글.lower():
            문제.append(f"마케팅 용어 '{t}' 가 들어 있습니다")

    if card.get("가능"):
        옵션 = card.get("옵션") or []
        if not card.get("자동") and not 2 <= len(옵션) <= 3:
            문제.append(f"옵션이 {len(옵션)}개입니다 (2~3개여야 함)")
        if not card.get("제목"):
            문제.append("제목이 없습니다")
        if not card.get("자동") and not card.get("한계"):
            문제.append("한계 표기가 없습니다 (설계 원칙 2)")

    제목 = str(card.get("제목", ""))
    if "끌까요" in 제목 or "중단할까요" in 제목:
        문제.append("답할 수 없는 질문입니다 — 무엇을 끌지는 마케팅 판단입니다")
    return 문제


def build(cards: list[dict], limit: int = MAX_PER_DAY) -> Deck:
    """카드를 우선순위로 정렬해 오늘 보여줄 것만 고른다.

    `가능=False` 인 카드는 **묻지 않는다.** 그건 질문이 아니라 상태 보고라서,
    결정 카드가 아니라 현황 한 줄(`ladder.as_line`)로 가야 한다.
    """
    deck = Deck()
    쓸것 = []
    for c in cards or []:
        위반 = lint(c)
        if 위반:
            deck.경고.append(f"[{c.get('종류', '?')}] " + " · ".join(위반))
        if c.get("가능"):
            쓸것.append(c)

    쓸것.sort(key=lambda c: PRIORITY.get(str(c.get("종류")), 99))
    deck.오늘 = 쓸것[:limit]
    deck.미룸 = 쓸것[limit:]

    if len(쓸것) > limit:
        deck.경고.append(
            f"카드가 {len(쓸것)}장이라 {len(deck.미룸)}장을 미뤘습니다. "
            "자주 넘치면 자동화가 부족하다는 신호입니다 — 되돌릴 수 있는 조작은 "
            "묻지 말고 실행한 뒤 보고하는 편이 낫습니다.")
    return deck


def render(deck: Deck) -> str:
    """터미널·메일에 그대로 넣을 수 있는 텍스트. **차트 없음.**"""
    if not deck.오늘:
        return "오늘 결정하실 것은 없습니다."

    줄 = []
    for i, c in enumerate(deck.오늘, 1):
        줄.append(f"[결정 {i}/{deck.n}] {c['제목']}")
        if c.get("설명"):
            줄.append(f"  {c['설명']}")
        if c.get("예시"):
            줄.append(f"  예: {', '.join(map(str, c['예시'][:3]))}")
        for o in c.get("옵션") or []:
            줄.append(f"    [{o['표시']}]")
        if c.get("한계"):
            줄.append(f"  ※ {c['한계']}")
        줄.append("")
    if deck.미룸:
        줄.append(f"(그 밖에 {len(deck.미룸)}건은 다음에 여쭙겠습니다)")
    return "\n".join(줄).rstrip()


def unanswered(cards: list[dict], days: int) -> list[dict]:
    """오래 방치된 카드를 '안 함'으로 처리한다.

    방치된 카드가 시스템을 멈추게 두지 않는다. 다음 주기에 다시 낸다.
    """
    if days < 7:
        return []
    return [{**c, "처리": "무응답으로 '안 함' 처리", "재출제": True} for c in cards]
