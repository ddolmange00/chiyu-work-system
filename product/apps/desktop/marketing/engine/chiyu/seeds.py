"""시드 키워드 생성 + 어휘 사전 로딩.

data/ 폴더의 텍스트 파일을 읽어
  (질병 + 직종) x 패턴  +  단독 기본 키워드
조합으로 시드 목록을 만든다.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Sequence

from .config import DATA_DIR


def read_mapping(path: Path) -> dict[str, str]:
    """'생활어 = 정식 상병명' 형식의 사전 파일을 읽는다.

    재해 근로자는 진단서를 받기 전에 검색하므로 의학용어를 쓰지 않는다.
    ('회전근개파열'이 아니라 '어깨 힘줄 끊어짐')
    """
    if not path.exists():
        return {}
    mapping: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or "=" not in line:
            continue
        colloquial, _, formal = line.partition("=")
        colloquial, formal = colloquial.strip(), formal.strip()
        if colloquial and formal:
            mapping[colloquial] = formal
    return mapping


def read_list(path: Path) -> list[str]:
    """한 줄에 하나씩 적힌 목록 파일을 읽는다. '#' 주석과 빈 줄은 무시."""
    if not path.exists():
        return []
    items: list[str] = []
    seen: set[str] = set()
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or line in seen:
            continue
        seen.add(line)
        items.append(line)
    return items


@dataclass
class Vocabulary:
    """시드 생성과 관련도 판정에 쓰이는 어휘 사전."""

    diseases: list[str] = field(default_factory=list)
    jobs: list[str] = field(default_factory=list)
    patterns: list[str] = field(default_factory=list)
    base: list[str] = field(default_factory=list)
    stopwords: list[str] = field(default_factory=list)
    # 산재 밖 노무 업무(괴롭힘·임금체불·해고…). 산재 말이 함께 있을 때만 남긴다.
    other_work: list[str] = field(default_factory=list)
    # 생활어 -> 정식 상병명 ("어깨 힘줄" -> "회전근개파열")
    symptoms: dict[str, str] = field(default_factory=dict)

    @classmethod
    def load(cls, data_dir: Path | None = None) -> "Vocabulary":
        d = data_dir or DATA_DIR
        vocab = cls(
            diseases=read_list(d / "diseases.txt"),
            jobs=read_list(d / "jobs.txt"),
            patterns=read_list(d / "patterns.txt"),
            base=read_list(d / "base.txt"),
            stopwords=read_list(d / "stopwords.txt"),
            other_work=read_list(d / "other_work.txt"),
            symptoms=read_mapping(d / "symptoms.txt"),
        )
        if not (vocab.diseases or vocab.jobs or vocab.base):
            raise FileNotFoundError(
                f"시드 데이터 파일을 찾을 수 없습니다: {d}\n"
                "data/diseases.txt, jobs.txt, patterns.txt, base.txt 를 확인하세요."
            )
        return vocab

    # 공백을 제거한 형태로도 매칭해야 한다(네이버는 공백 없는 키워드를 돌려줌).
    def _squashed(self, words: list[str]) -> list[str]:
        return ["".join(w.split()) for w in words]

    @property
    def disease_tokens(self) -> list[str]:
        return self._squashed(self.diseases)

    @property
    def job_tokens(self) -> list[str]:
        return self._squashed(self.jobs)

    @property
    def stopword_tokens(self) -> list[str]:
        return self._squashed(self.stopwords)

    @property
    def symptom_phrases(self) -> list[str]:
        return list(self.symptoms.keys())

    @property
    def symptom_tokens(self) -> list[str]:
        return self._squashed(self.symptom_phrases)


@dataclass
class SeedPlan:
    """시드를 목적에 따라 두 갈래로 나눈다.

    두 갈래는 하는 일이 다르고, 둘 다 필요하다.

    broad — '회전근개파열', '회전근개파열 산재' 같은 짧은 시드.
            네이버가 연관 키워드를 240개씩 돌려준다. **새 키워드를 발굴**한다.
            응답 상한을 시드끼리 나눠 갖기 때문에 1개씩 나눠 보내야 이득이다.

    exact — '회전근개파열 산재 불승인' 같은 조합. 반환은 자기 자신 1개뿐이라
            발굴에는 쓸모없다. 하지만 이런 키워드는 연관어로 절대 나오지 않으므로
            (아무도 이걸 광고로 사지 않는다) **직접 물어보는 것이 유일한 확인 방법**이다.
            어차피 1개씩만 오니 5개를 묶어 보내도 손실이 없다 = 호출을 1/5로 줄인다.

    실측: exact 시드를 빼면 '불승인·재심사' 계열 키워드가 138개 -> 3개로 사라진다.
    """

    broad: list[str] = field(default_factory=list)
    exact: list[str] = field(default_factory=list)

    @property
    def total(self) -> int:
        return len(self.broad) + len(self.exact)


# 교차 조합에서 쓸 사전 앞쪽 개수. 사전이 발생 빈도순이라 앞이 곧 큰 갈래다.
CROSS_JOBS = 18
CROSS_DISEASES = 28


ACCOUNT_FILE = "성과_추세.json"


def account_keywords(out_dir: Path) -> list[str]:
    """광고 계정에 실제로 걸려 있는 검색어(성과 수집 파일). 없거나 데모면 빈 목록.

    🔴 왜 (2026-09-28). 계정에서 클릭을 모으는 말 가운데 수집 표에 **아예 없는** 것이
       있었다 — 「인공관절산재」(90일 34클릭)·「난청보상」·「산재장해급여」. 씨앗이 거기까지
       뻗지 못했기 때문이다. 그러면 등록 화면은 그 말을 「기준 밖(수집 표에 없음)」으로만
       말할 수 있다. 사무소가 이미 돈을 걸고 있는 말은 **직접 물어서** 표에 넣는다.
       클릭이 난 말은 연관어 발굴(broad)까지 한다 — 그 주변에 비슷한 말이 있다.
    """
    import json

    try:
        data = json.loads((Path(out_dir) / ACCOUNT_FILE).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 — 성과를 아직 안 받았으면 씨앗을 더하지 않는다
        return []
    if data.get("데모"):
        return []
    rows = data.get("검색어") or []
    clicked = [str(r.get("키워드") or "").strip() for r in rows if int(r.get("클릭수") or 0) > 0]
    rest = [str(r.get("키워드") or "").strip() for r in rows if int(r.get("클릭수") or 0) <= 0]
    return [k for k in dict.fromkeys(clicked + rest) if k]


def generate_seeds(
    vocab: Vocabulary,
    # 🔴 기본을 켠다(2026-09-20). 「직종 × 질병」이 이 사무소의 전략인데 꺼져
    #    있어 한 번도 돌지 않았다. 상한은 아래 CROSS_* 로 좁힌다.
    include_cross: bool = True,
    cross_limit: int = 400,
    account: Sequence[tuple[str, bool]] | None = None,
) -> SeedPlan:
    """시드 키워드 목록 생성 (broad / exact 두 갈래)."""
    plan = SeedPlan()
    seen: set[str] = set()

    def _add(bucket: list[str], keyword: str) -> None:
        norm = " ".join(keyword.split())
        key = "".join(norm.split())
        if norm and key not in seen:
            seen.add(key)
            bucket.append(norm)

    def add(keyword: str) -> None:
        _add(plan.broad, keyword)

    def add_exact(keyword: str) -> None:
        _add(plan.exact, keyword)

    seeds = plan.broad  # include_cross 블록 호환용

    # ── 1) 질병·직종 시드 — **산재 맥락과 함께만 던진다** ────────────────
    #
    # 🔴 2026-09-20 정정. 전에는 낱말을 **단독으로** 던졌다("테니스엘보", "조리사").
    #    주석은 "시드 1개당 240개"라며 수확을 자랑했는데, 그 240개가 무엇이었는지
    #    실측으로 확인하니 대부분 산재와 무관했다.
    #
    #        테니스엘보 → 테니스엘보보호대 · 테니스엘보밴드 · 테니스엘보병원
    #        조리사     → CHEF · COOK · 조리사자격증
    #        택배기사   → 택배기사소통카페
    #        (그 밖에 춘천건강관리협회 · 수면음악 · 비즈마켓 · 장스소아과…)
    #
    #    실측 26,093행 중 **24,277행(93%)**이 「산재 연관성 낮음」이었고, 점수는
    #    관련성과 무관하게 매겨져 「곽생로산후조리원 62.5점」이 목록 상위를 먹었다.
    #    수확이 큰 것과 쓸 것이 나오는 것은 다르다 — 맥락을 붙여 좁힌다.
    for disease in vocab.diseases:
        add(f"{disease} 산재")
    for job in vocab.jobs:
        add(f"{job} 산재")
    # 🔴 생활어만은 **단독으로도** 던진다(2026-09-20, 위 변경의 회귀를 고친 것).
    #    맥락을 붙였더니 「증상 유입」 채널이 84개 → 0개가 되어 대시보드가 죽었다.
    #    그 표는 «진단서를 받기 전에 검색하는 사람»을 상단 깔때기에서 잡는 자리라
    #    (`analyze.symptom_table`), 산재 낱말이 붙은 말로는 채울 수 없다 — 그 사람은
    #    아직 «산재»라는 말을 쓰지 않는다. 생활어는 74개뿐이라 단독으로 던져도
    #    질병·직종을 단독으로 던지던 때만큼 번지지 않는다.
    for phrase in vocab.symptom_phrases:
        add(phrase)
        add(f"{phrase} 산재")

    # ── 2) 두 단어 시드 — 산재 맥락으로 좁힌다 (시드당 60개) ─────────────
    # 한 단어 패턴만 붙인다. 세 단어가 되는 순간 수확이 0이 된다(아래 참고).
    short_patterns = [p for p in vocab.patterns if len(p.split()) == 1] or ["산재"]
    for pattern in short_patterns:
        for disease in vocab.diseases:
            add(f"{disease} {pattern}")
        for job in vocab.jobs:
            add(f"{job} {pattern}")

    # ── 3) 제도·절차·지역 키워드 ─────────────────────────────────────────
    for keyword in vocab.base:
        add(keyword)

    # ── 3-1) 광고 계정의 검색어 (2026-09-28) ─────────────────────────────
    # (검색어, 클릭이 났나). 클릭이 난 말은 연관어 발굴(broad) — 응답에 자기 자신도 온다.
    # 나머지는 직접 조회(exact). ⚠️ 두 갈래가 중복 제거 목록(`seen`)을 함께 쓰므로 한 말은
    # 한 갈래에만 들어간다 — exact 를 먼저 넣으면 broad 가 조용히 빠진다.
    for keyword, clicked in account or []:
        if clicked:
            add(keyword)
        else:
            add_exact(keyword)

    # ── 4) exact 시드 — 롱테일 조합의 검색량 확인 ────────────────────────
    # 실측 반환량(시드 5개 기준):
    #   회전근개파열              1,200개  ← 단독. 발굴용
    #   회전근개파열 산재            301개  ← 발굴용
    #   회전근개파열 산재 인정          5개  ← 자기 자신뿐. 하지만 이게 목표물이다
    #
    # 반환이 자기 자신뿐이라고 버리면 안 된다. '허리디스크 산재 불승인' 같은
    # 최우선 공략 키워드는 연관어로 절대 나오지 않아서, 직접 물어보지 않으면
    # 존재 자체를 알 수 없다.
    long_patterns = [p for p in vocab.patterns if len(p.split()) > 1]
    for pattern in long_patterns:
        for disease in vocab.diseases:
            add_exact(f"{disease} {pattern}")
        for job in vocab.jobs:
            add_exact(f"{job} {pattern}")

    if include_cross:
        # 🔴 「직종 × 질병」은 이 사무소 전략 그 자체다 — 「요양보호사 허리디스크 산재」.
        #    그런데 기본이 꺼져 있어 한 번도 돌지 않았다(2026-09-20 발견).
        #
        #    전부 걸면 62 × 89 = 5,518 조합이라 호출이 감당이 안 된다. 그래서
        #    **사전 앞쪽부터** 쓴다 — `jobs.txt`·`diseases.txt` 는 실제 발생
        #    빈도순으로 적혀 있다(노동부 2024 질병종류별 · 공단 최초요양 승인
        #    151,753건). 앞쪽이 곧 고객이 많은 갈래이고, 이것이 「상위 분류에서
        #    하위로 내려가며 조합한다」는 뜻이다.
        added = 0
        for job in vocab.jobs[:CROSS_JOBS]:
            for disease in vocab.diseases[:CROSS_DISEASES]:
                if added >= cross_limit:
                    break
                before = len(plan.exact)
                add_exact(f"{job} {disease} 산재")
                added += len(plan.exact) - before
            if added >= cross_limit:
                break

    return plan
