"""시드 키워드 생성 + 어휘 사전 로딩.

data/ 폴더의 텍스트 파일을 읽어
  (질병 + 직종) x 패턴  +  단독 기본 키워드
조합으로 시드 목록을 만든다.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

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


def generate_seeds(
    vocab: Vocabulary,
    include_cross: bool = False,
    cross_limit: int = 120,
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

    # ── 1) 단독 시드 — 수확이 압도적으로 크다 ────────────────────────────
    # 실측: 시드 1개당 연관 키워드 240개 반환 (상한에 걸릴 정도).
    # 반환된 것의 98.7%가 실측 검색량을 가진다.
    for disease in vocab.diseases:
        add(disease)
    for job in vocab.jobs:
        add(job)
    for phrase in vocab.symptom_phrases:
        add(phrase)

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
        # '요양보호사 허리디스크 산재' 류. 조합 수가 많아(직종 x 질병) 기본은 꺼둔다.
        added = 0
        for job in vocab.jobs:
            for disease in vocab.diseases:
                if added >= cross_limit:
                    break
                before = len(plan.exact)
                add_exact(f"{job} {disease} 산재")
                added += len(plan.exact) - before
            if added >= cross_limit:
                break

    return plan
