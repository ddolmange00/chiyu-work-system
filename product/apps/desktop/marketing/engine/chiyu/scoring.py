"""관련도 판정 · 스코어링 · 추천 등급.

전략 전제 (컨설팅 확정 사항)
  - 대표 키워드('산재 노무사')는 대형 법인 독점 -> 회피
  - '질병명 x 산재' 롱테일 30~50개 분산이 핵심
  - '산재 불승인 / 재심사' 계열이 최우선 공략 키워드군
따라서 점수는 "검색량은 있는데 경쟁이 약하고, 전환 의도가 강한" 키워드가
위로 올라오도록 설계한다.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .seeds import Vocabulary

# 이 토큰이 있으면 산재 영역으로 확정한다.
STRONG_CORE_TOKENS = (
    "산재",
    "산업재해",
    "업무상질병",
    "업무상재해",
    "업무상사고",
    "직업병",
    "근로복지공단",
    "휴업급여",
    "요양급여",
    "장해급여",
    "유족급여",
    "간병급여",
    "장해등급",
    "재해보상",
    "공상",
)

# 키워드도구는 공백을 지운 형태로 키워드를 주기 때문에, 낱말 이음매에서
# '산재'가 우연히 만들어진다. 마'산재'활병원 · 부'산재'활센터 처럼.
# 실측(2026-08-15) 추천 223개에 이 오탐이 섞여 있었고, 병원 광고가 붙어
# CPC가 높다 보니 상위로 올라와 리포트를 오염시켰다.
#
# 지명 목록으로 막으려 하면 역효과가 난다. '서울산재병원'에는 '울산'이,
# '손목터널증후군산재'에는 '군산'이 이음매로 들어 있어 멀쩡한 키워드가
# 탈락한다. 그래서 지명이 아니라 '산재 + 뒷말'이 확실히 다른 낱말인
# 경우만 좁게 막는다. ('산재판정'처럼 유효한 조합을 깨면 안 된다)
#   산재활   : 마'산재'활병원 · 부'산재'활센터
#   산재가○  : 군'산재'가노인복지센터 (군산 + 재가노인). 2026-08-16 발견
#
# '산재가' 만 막으면 '산재가족'·'산재가입' 같은 유효 조합까지 죽는다.
# 실제 낱말인 재가(在家)의 뒤 글자까지 붙여 좁게 막는다.
FALSE_CORE_SEAMS = ("산재활", "산재가노", "산재가복", "산재가요", "산재가방", "산재가장")

# 산재 밖에서도 흔히 쓰이는 토큰. 단독으로는 관련도를 인정하지 않는다.
#   '노무사'  -> 임금체불·부당해고, 그리고 노무사 자격시험 수험생 검색이 섞임
#   '공단'    -> 국민연금공단·건강보험공단
#   '재해'    -> 자연재해·중대재해(사업주 안전관리)
# 질병/직종/보상의도가 함께 있을 때만 우리 고객으로 본다.
WEAK_CORE_TOKENS = (
    "노무사",
    "공단",
    "재해",
    "업무상",
    "장해",
    "보상",
)

# 최우선 공략군: 불승인 · 재심사 계열 (이미 아픈데 거절당한 사람 = 즉시 상담 수요)
TIER1_TOKENS = (
    "불승인",
    "재심사",
    "심사청구",
    "이의신청",
    "재요양",
    "행정소송",
    "소송",
    "기각",
    "반려",
    "거부",
)

# 🔴 tier1 토큰도 이음매에서 가짜로 생긴다.
#
#   '산재요양신청서' -> 산[재요양]신청서 -> '재요양' 매칭 -> 1_최우선(불승인·재심사)
#
# 실제로는 **요양급여 신청 서식을 찾는 사람**이다. 아직 거절당하지도 않았다.
# 그런데 1단계 라벨이 붙으면 `channel.route` 와 `hidden.select_targets` 의
# **AD_NOISE 면제**(`근로복지공단 불승인` 같은 정상 조합을 살리려고 둔 것)를
# 타고 넘어가, '신청서'라는 서식 검색어가 광고 후보로 들어간다.
# 실데이터 2건 확인 (2026-08-23): 산재요양신청서 · 산재요양급여신청방법.
#
# `FALSE_CORE_SEAMS` 와 같은 방식으로 좁게 막는다. '산재재요양'(산재+재요양)은
# '산재요양'을 부분문자열로 갖지 않으므로 그대로 살아남는다.
#
# '산재심사청구'도 산[재심사]청구로 '재심사'가 걸리지만, '심사청구' 자체가
# tier1 토큰이라 결과가 같다. 판정이 바뀌지 않는 것은 막지 않는다.
TIER1_FALSE_SEAMS = ("산재요양",)

# 신청·보상 실행 의도
TIER2_TOKENS = (
    "인정",
    "신청",
    "보상",
    "승인",
    "기준",
    "등급",
    "급여",
    "상담",
    "절차",
    "서류",
    "합의금",
    "처리",
    "얼마",
    "비용",
    "지급",
    "청구",
    "판정",
    "노무사",
)

# 정보 탐색 단계 (전환은 약함)
TIER3_TOKENS = ("증상", "원인", "수술", "치료", "재활", "회복", "운동", "후기", "병원")

# 주의: 네이버의 compIdx 는 '검색광고 입찰 경쟁'이지 블로그 자연검색 경쟁이 아니다.
# 산재 키워드는 광고 단가가 비싸 대부분 '높음'으로 나온다. 우리 주력은 블로그
# 콘텐츠이므로 '높음'에 강한 페널티를 주면 정작 노려야 할 질병 롱테일이 전멸한다.
# 광고비가 몰린다 = 상업적 가치가 있다는 긍정 신호이기도 해서 감점을 완만하게 둔다.
COMPETITION_WEIGHT = {"낮음": 1.25, "중간": 1.00, "높음": 0.80}

GRADE_QUANTILES = (0.90, 0.70, 0.40)  # S / A / B 경계 (백분위)

# --- 검색량 스위트스팟 ---------------------------------------------------
# 신규 사무소가 실제로 이길 수 있는 구간. 이 위로 올라가면 대형 법인이
# 광고·콘텐츠로 선점한 영역이라 검색량이 커도 기회가 아니다.
# SWEET_LOW 가 낮은 이유: 실측 결과 질병 롱테일의 90%는 네이버가 검색량을 가린
# (월 10회 미만) 키워드이고, 값이 공개된 것들의 중앙값도 월 70회에 그친다.
# 하한을 높게 잡으면 정작 노려야 할 롱테일이 통째로 사라진다.
SWEET_LOW = 60  # 이 미만은 트래픽이 적어 완만히 감점
SWEET_HIGH = 3000  # 이 초과는 '대표 키워드' 영역이라 감점

# 검색량이 이만큼 크고 경쟁까지 '높음'이면 대형 법인 독점 키워드로 분류한다.
LARGE_HEAD_VOLUME = 5000

# 질병·직종 어휘를 부분 문자열로 찾을 때 요구하는 최소 글자수.
MIN_SHORT_TOKEN_LEN = 3
# 🔴 2글자지만 **뜻이 하나뿐인** 질병명 (2026-09-28). 짧은 토큰은 이음매 오탐 때문에
#    「산재」 같은 강한 신호가 있을 때만 보는데(`_match_vocab`), 그 규칙이 사무소 계정에서
#    실제로 클릭을 모으는 말을 빼고 있었다 — 「난청노무사」(90일 2클릭)·「난청보상」.
#    아래 다섯은 다른 낱말 안에 끼어 들어갈 일이 거의 없다(「화상」은 「전화상담」에
#    끼므로 넣지 않는다). 약한 정황(노무사·보상·장해·공단·재해·업무상)이 **함께 있을
#    때만** 질병으로 읽는다.
SAFE_SHORT_DISEASES = ("난청", "진폐", "요통", "폐암", "이명")


def squash(text: str) -> str:
    """공백 제거 + 대문자화. 네이버가 돌려주는 키워드 표기와 맞추기 위함."""
    return "".join(str(text).split()).upper()


@dataclass
class Classification:
    relevant: bool
    reason: str
    intent_tier: int  # 1(최우선) / 2(실행) / 3(정보) / 0(해당없음)
    matched_disease: str
    matched_job: str
    # 검색자가 실제로 쓴 생활어 ('어깨 힘줄'). 의학용어로 검색한 경우 빈 값.
    matched_symptom: str = ""


def _match_vocab(
    squashed: str,
    originals: list[str],
    tokens: list[str],
    allow_short: bool,
) -> str:
    """어휘 목록에서 키워드에 포함된 항목을 찾는다 (긴 항목 우선).

    2글자 토큰은 엉뚱한 합성어에 걸리기 쉽다.
    ('전화상담' 안의 '화상', '과로' 안의 '로' 등)
    그래서 산재 신호가 확실할 때만(allow_short) 짧은 토큰 매칭을 허용한다.
    """
    pairs = sorted(
        ((o, squash(t)) for o, t in zip(originals, tokens) if t),
        key=lambda pair: len(pair[1]),
        reverse=True,
    )
    for original, token in pairs:
        if len(token) < MIN_SHORT_TOKEN_LEN and not allow_short:
            continue
        if token in squashed:
            return original
    return ""


def _mask_false_seams(squashed: str) -> str:
    """낱말 이음매에서 우연히 생긴 '산재'를 무력화한 문자열.

    '마산재활병원' -> '마\\0\\0\\0병원' 이 되어 '산재'가 사라진다.
    '서울산재병원'·'손목터널증후군산재'는 그대로 남아 정상 판정된다.

    핵심 토큰 판정에만 쓰고, 질병·직종 매칭에는 원본을 쓴다.
    """
    out = squashed
    for seam in FALSE_CORE_SEAMS:
        out = out.replace(seam, "\x00" * len(seam))
    return out


def _mask_tier1_seams(squashed: str) -> str:
    """낱말 이음매에서 우연히 생긴 tier1 토큰을 무력화한 문자열.

    '산재요양신청서' -> '\0\0\0\0신청서' 가 되어 '재요양'이 사라진다.
    '산재재요양'은 '산재요양'을 부분문자열로 갖지 않아 그대로 남는다.

    의도 단계 판정에만 쓰고, 질병·직종 매칭에는 원본을 쓴다.
    """
    out = squashed
    for seam in TIER1_FALSE_SEAMS:
        out = out.replace(seam, "\x00" * len(seam))
    return out


def off_target(keyword: str, vocab: Vocabulary) -> str | None:
    """이 사무소가 맡지 않는 말이면 그 사유, 아니면 None.

    두 가지를 본다 —
      ① 제외어(`stopwords.txt`) — 들어 있으면 무조건 뺀다
      ② 산재 밖 노무 업무(`other_work.txt`) — **산재 말이 함께 없을 때만** 뺀다.
         「직장내괴롭힘산재」는 정신질환 산재라 남고 「직장내괴롭힘노무사」는 빠진다.

    `classify` 가 먼저 부르고, 관련성 판정을 건너뛰는 곳(필터 H — 「구로노무사」처럼
    산재 말이 없어도 받는 동네 말)도 이것만은 따로 부른다.
    """
    squashed = squash(keyword)
    for stop in vocab.stopword_tokens:
        if stop and squash(stop) in squashed:
            return f"제외어 '{stop}' 포함"
    core_text = _mask_false_seams(squashed)
    if not any(squash(t) in core_text for t in STRONG_CORE_TOKENS):
        for word in vocab.other_work:
            token = squash(word)
            if token and token in squashed:
                return f"산재 밖 노무 업무 '{word}'"
    return None


def classify(keyword: str, vocab: Vocabulary) -> Classification:
    """키워드가 우리 타겟에 맞는지 판정하고, 매칭된 질병/직종/의도 단계를 돌려준다."""
    squashed = squash(keyword)

    reason = off_target(keyword, vocab)
    if reason:
        return Classification(False, reason, 0, "", "")

    # 이음매에서 생긴 가짜 '산재' 를 제거한 뒤 핵심 토큰을 본다.
    core_text = _mask_false_seams(squashed)
    has_strong = any(squash(t) in core_text for t in STRONG_CORE_TOKENS)
    has_weak = any(squash(t) in core_text for t in WEAK_CORE_TOKENS)
    # 🔴 「노무사」만으로는 산재 정황이 아니다 (2026-09-21, 대표님 지시).
    #    위 `WEAK_CORE_TOKENS` 주석이 이미 「노무사 → 임금체불·부당해고가 섞인다」고
    #    적어 두었는데, 직종 경로는 그 「노무사」를 산재 정황으로 세고 있었다 —
    #    그래서 「간호사노무사」·「일용직노무사」가 직종+정황으로 통과했다.
    #    직종은 **노무사 말고 다른** 정황(공단·재해·업무상·장해·보상)이 있어야 한다.
    has_weak_case = any(squash(t) in core_text for t in WEAK_CORE_TOKENS if t != "노무사")

    matched_disease = _match_vocab(
        squashed, vocab.diseases, vocab.disease_tokens, allow_short=has_strong
    )
    matched_job = _match_vocab(
        squashed, vocab.jobs, vocab.job_tokens, allow_short=has_strong
    )

    # 의학용어로 안 잡히면 생활어 사전으로 한 번 더 본다.
    # ('어깨힘줄산재' -> 회전근개파열)
    matched_symptom = _match_vocab(
        squashed, vocab.symptom_phrases, vocab.symptom_tokens, allow_short=has_strong
    )
    if matched_symptom and not matched_disease:
        matched_disease = vocab.symptoms.get(matched_symptom, "")
    if not matched_disease and has_weak:
        matched_disease = next((d for d in SAFE_SHORT_DISEASES if d in core_text), "")

    # 이음매에서 생긴 가짜 tier1 을 제거한 뒤 본다 (예: 산[재요양]신청서).
    tier1_text = _mask_tier1_seams(squashed)
    tier1 = any(squash(t) in tier1_text for t in TIER1_TOKENS)
    tier2 = any(squash(t) in squashed for t in TIER2_TOKENS)
    tier3 = any(squash(t) in squashed for t in TIER3_TOKENS)

    if tier1 and has_strong:
        tier = 1
    elif tier2:
        tier = 2
    elif tier3:
        tier = 3
    else:
        tier = 0

    if has_strong:
        return Classification(True, "산재 관련 키워드", tier, matched_disease, matched_job, matched_symptom)
    if has_weak and (matched_disease or tier1 or (matched_job and has_weak_case)):
        return Classification(
            True,
            "산재 정황 + 질병/직종/재심사",
            tier,
            matched_disease,
            matched_job,
            matched_symptom,
        )
    # 질병명은 그 자체로 강한 신호라 보상 의도만 있으면 인정한다.
    if matched_disease and (tier1 or tier2):
        return Classification(True, "질병 + 보상의도", tier, matched_disease, matched_job, matched_symptom)
    # 반면 직종명은 약한 신호다. '요양보호사 급여', '일용직 급여계산기'처럼
    # 임금·자격 검색이 압도적이라 산재 정황(weak/tier1)이 함께 있어야 인정한다.
    if matched_job and (has_weak_case or tier1):
        return Classification(True, "직종 + 산재정황", tier, matched_disease, matched_job, matched_symptom)

    return Classification(False, "산재 연관성 낮음", tier, matched_disease, matched_job, matched_symptom)


def competition_weight(comp_idx: str) -> float:
    return COMPETITION_WEIGHT.get(str(comp_idx).strip(), 1.0)


def intent_weight(tier: int) -> float:
    """🔴 2026-08-21 중립화. 근거가 없어서 뺐다.

    원래 `{1: 1.40, 2: 1.15, 3: 0.85}` 였다. "불승인 계열은 전환이 높다"는
    **가설**을 점수에 그대로 넣은 것이었는데, 실측이 뒷받침하지 않았다.

      검색량 200회 이상(클릭률을 믿을 수 있는 구간)에서 등급별 실측 클릭률
        1_최우선(불승인)  0.38%   n=2
        2_실행           1.12%   n=27
        4_기타           0.84%   n=10

    1등급이 오히려 낮다. 다만 **표본이 2개라 반대 주장도 못 한다.**
    어느 방향으로도 말할 근거가 없으면 **중립이 맞다.**

    ⚠️ 불승인 계열의 진짜 이점은 **싸다는 것**이고, 그건 이미 `cpc_weight` 가
       반영한다. 여기서 또 가산하면 **이중 계산**이다.

    되살릴 조건: 상담기록(T-01)이 쌓여 '검색의도별 상담 전환율'이 나오면,
    그 수치로 다시 만든다. 클릭률이 아니라 **상담률**이 맞는 근거다.
    """
    return 1.0


def cpc_weight(cpc: int | None) -> float:
    """CPC 가 쌀수록 가산. 조회 실패(None)면 중립(1.0)."""
    if cpc is None:
        return 1.0
    return min(1.25, 16000 / (8000 + max(int(cpc), 0)))


def longtail_weight(keyword: str) -> float:
    """길수록(구체적일수록) 롱테일 전략에 부합 -> 소폭 가산."""
    length = len(squash(keyword))
    if length >= 12:
        return 1.15
    if length >= 8:
        return 1.05
    return 0.95


def ad_depth_weight(ad_depth: int) -> float:
    """🔴 2026-08-21 중립화. 전략과 어긋나 있었다.

    원래 광고가 많이 붙을수록 감점했다(8~11개 x0.85, 12개+ x0.70).
    "경쟁이 치열하니 피하라"는 논리였는데, 두 가지가 걸린다.

    **① 방향이 이미 뒤집혔다.** #017 이후 이 프로젝트의 결론은
       **"광고가 몰린다 = 수요가 증명됐다"** 이고, 전략은 *광고는 포기, 글로 공략*이다.
       기회점수는 **콘텐츠 우선순위**를 매기는 값인데, 수요가 큰 자리를 감점하면
       전략과 반대로 간다.

    **② 함정 지도에 이미 결론이 있었다** (#H05) —
       *"광고 신호의 방향이 모듈마다 반대다. 둘을 합치지 않고 **열을 분리해 병기**한다."*
       그런데 이 가중치는 점수 안에 섞여 있어서 그 결정과 어긋나 있었다.

    실측 (검색량이 실측된 136개, 광고수 구간별 중앙값)
        1~3개   검색량 70    CPC 2,410
        4~7개   검색량 50    CPC 4,690
        8~11개  검색량 645   CPC 9,020
    **광고가 많은 곳이 검색량도 CPC 도 크다** — 감점할 신호가 아니다.

    광고밀도는 `divergence.py` 의 **괴리도·사분면 열**로 따로 제시하고,
    선택은 노무사가 한다 (설계 원칙 1).
    """
    return 1.0


def volume_score(total_volume: int) -> float:
    """검색량 기여도. '클수록 좋다'가 아니라 '적정 구간이 좋다'.

    SWEET_LOW 미만은 트래픽 부족으로 감쇠하고,
    SWEET_HIGH 초과는 대형 법인이 선점한 영역이라 급격히 체감시킨다.
    """
    total = max(int(total_volume), 0)
    if total <= 0:
        return 0.0
    if total < SWEET_LOW:
        return math.sqrt(total) * math.sqrt(total / SWEET_LOW)
    if total <= SWEET_HIGH:
        return math.sqrt(total)
    return math.sqrt(SWEET_HIGH) * math.sqrt(SWEET_HIGH / total)


def target_fit_weight(matched_disease: str, matched_job: str) -> float:
    """'질병명 x 산재' 롱테일이 우리 핵심 전략이므로 명시적으로 가산한다."""
    if matched_disease and matched_job:
        return 1.40  # 예: 요양보호사 허리디스크 산재
    if matched_disease:
        return 1.25
    if matched_job:
        return 1.10
    return 1.0


def is_large_head(total_volume: int, comp_idx: str) -> bool:
    """대형 법인 독점으로 판단되는 대표 키워드인지.

    검색량이 아주 크면 경쟁정도와 무관하게 대형으로 본다.
    신규 사무소가 월 5,000회급 키워드에서 상위 노출을 잡기는 어렵기 때문.
    """
    if total_volume >= LARGE_HEAD_VOLUME:
        return True
    return total_volume >= SWEET_HIGH and str(comp_idx).strip() == "높음"


def compute_score(
    keyword: str,
    total_volume: int,
    comp_idx: str,
    intent_tier: int,
    cpc: int | None,
    ad_depth: int = 0,
    matched_disease: str = "",
    matched_job: str = "",
) -> float:
    """기회 점수.

    검색량(스위트스팟) x 경쟁 x 전환의도 x CPC x 롱테일 x 광고밀도 x 타겟적합도
    """
    score = (
        volume_score(total_volume)
        * competition_weight(comp_idx)
        * intent_weight(intent_tier)
        * cpc_weight(cpc)
        * longtail_weight(keyword)
        * ad_depth_weight(ad_depth)
        * target_fit_weight(matched_disease, matched_job)
    )
    return round(score, 1)


def assign_grades(scores: list[float]) -> list[str]:
    """점수 분포의 백분위로 S/A/B/C 등급을 매긴다."""
    if not scores:
        return []
    ordered = sorted(scores)
    n = len(ordered)

    def threshold(q: float) -> float:
        idx = min(int(q * n), n - 1)
        return ordered[idx]

    s_cut, a_cut, b_cut = (threshold(q) for q in GRADE_QUANTILES)
    grades = []
    for score in scores:
        if score >= s_cut:
            grades.append("S")
        elif score >= a_cut:
            grades.append("A")
        elif score >= b_cut:
            grades.append("B")
        else:
            grades.append("C")
    return grades


def content_suggestion(cls: Classification) -> str:
    """사례형 블로그 제목 공식 [나이+직종+질병+결과] 에 맞춘 초안 제안."""
    if not cls.matched_disease:
        return ""
    job = cls.matched_job or "○○ 근로자"
    if cls.matched_symptom:
        # 진단 전 단계의 검색자. 생활어를 제목에 그대로 써야 클릭된다.
        return (
            f"[사례] \"{cls.matched_symptom}\" 이면 산재? "
            f"{job} {cls.matched_disease} 승인 사례"
        )
    if cls.intent_tier == 1:
        return f"[사례] 50대 {job} {cls.matched_disease}, 불승인 뒤집고 재심사 승인까지"
    return f"[사례] 50대 {job} {cls.matched_disease} 산재 승인 — 준비서류와 쟁점"
