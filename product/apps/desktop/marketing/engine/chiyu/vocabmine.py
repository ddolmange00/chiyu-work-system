"""생활어 사전 후보 발굴 — 상상이 아니라 **실제 산재 승인 데이터**에서 뽑는다.

왜 필요한가
    `data/diseases.txt`(89개)와 `symptoms.txt`(74개)는 **사람이 상상해서 채운 사전**이다.
    실측해 보니 근로복지공단 요양종결자 245,097건 중 **56.5%만** 덮고 있었다.
    빠진 것이 작지도 않다 — 손가락 으깸손상 7,238건 · 감각신경성 청력소실 5,383건 ·
    회전근개증후군 4,691건. `COPD` 처럼 명백한 질병도 사전에 없어서 미분류됐다.

🔴 그런데 상병명을 그대로 넣으면 안 된다
    `기타 손가락의 으깸손상` 으로 검색하는 사람은 없다. 이건 **의사가 쓰는 말**이다.
    사전에 그대로 넣으면 커버율 숫자만 오르고 **시드로는 죽은 말**이 된다
    (설계 원칙 3 — 커버율을 목표로 삼지 않는다).

그래서 이 모듈이 하는 일은 두 단계다
    ① 승인 데이터에서 **어디를 어떻게 다치는지**(부위 x 상태)를 빈도로 뽑는다
    ② 그걸 **사람이 검색할 법한 말**로 조합해 후보를 만든다
    ③ **검색량 API 로 실제로 검색되는지 확인한다** ← 이게 진짜 검증이다
    자동으로 사전에 넣지 않는다. 사람이 보고 고른다.

⚠️ 부분 문자열 매칭 함정 (2026-08-22 실측)
    `폐` 로 찾으면 **`폐쇄성` 골절**이 전부 걸려 73,257건이 나온다.
    `마산재활병원` 의 가짜 '산재' 와 같은 종류다(#002).
    그래서 부위는 **단어 경계와 제외 문맥**을 함께 본다.
"""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

import pandas as pd

# 신체 부위. `제외` 는 그 부위로 오인되는 문맥이다.
PARTS: dict[str, tuple[str, ...]] = {
    "손가락": (), "엄지손가락": (), "손목": (),
    "손": ("손상", "손해", "손실", "파손", "손질"),
    "어깨": (), "팔꿈치": (), "팔": ("팔로", "판매"), "쇄골": (),
    "허리": (), "척추": (), "요추": (), "경추": (), "흉추": (),
    "무릎": (), "발목": (), "발가락": (),
    # 🔴 짧은 부위는 오탐이 많다. 실측으로 걸린 것들을 계속 채워 넣는다.
    #    `부산재개발변호사` 의 '발'(재개발) 같은 것 — #002 이음매 오탐과 같은 종류다.
    "발": ("발생", "재개발", "개발", "출발", "발급", "발행", "발표", "유발", "발병"),
    "목": ("목적", "종목", "항목", "품목", "목록", "주목", "과목"),
    "머리": (), "얼굴": (), "눈": ("눈치",), "귀": ("귀가", "귀책", "복귀"),
    "갈비": (), "골반": (), "고관절": (), "아킬레스": (),
    "폐": ("폐쇄", "폐색"),                      # 🔴 폐쇄성 골절 오탐 방지
    "심장": (), "뇌": ("뇌졸중",),
    "간": ("간격", "기간", "시간", "간호", "간병", "간단", "인간", "간이"),
    "신장": (),
    "피부": (), "인대": (), "힘줄": (), "연골": (), "반월상": (), "회전근개": (),
}

# 상태. 왼쪽이 상병명에 나오는 말, 오른쪽이 **사람이 검색할 때 쓰는 말**이다.
STATES: dict[str, tuple[str, ...]] = {
    "골절": ("골절", "부러짐"),
    "절단": ("절단", "잘림"),
    "으깸": ("끼임", "으깨짐"),
    "파열": ("파열", "끊어짐"),
    "열상": ("베임", "찢어짐"),
    "염좌": ("삐끗", "인대손상"),
    "탈구": ("탈구", "빠짐"),
    "화상": ("화상",),
    "청력소실": ("난청", "귀먹먹"),
    "추간판": ("디스크",),
    "출혈": ("출혈",),
    "괴사": ("괴사",),
    "증후군": ("증후군",),
    "손상": ("손상", "다침"),
}

# 이 말이 들어간 상병명은 후보에서 뺀다. 검색되는 말이 아니다.
DROP = ("상세불명", "기타", "달리 분류되지 않은", "부위의", "및 기타")


def load_approvals(gov_dir: Path) -> pd.Series:
    """요양종결자 CSV 를 전부 읽어 주상병명 빈도를 돌려준다."""
    frames = []
    for path in sorted(gov_dir.glob("근로복지공단_요양종결자*.csv")):
        for enc in ("utf-8-sig", "cp949"):
            try:
                frames.append(pd.read_csv(path, encoding=enc))
                break
            except (UnicodeDecodeError, ValueError):
                continue
    if not frames:
        return pd.Series(dtype=int)
    merged = pd.concat(frames, ignore_index=True)
    col = "주상병명"
    if col not in merged.columns:
        return pd.Series(dtype=int)
    return merged[col].dropna().astype(str).value_counts()


def _has_part(text: str, part: str) -> bool:
    """부위가 들어 있는가. **오인 문맥은 뺀 뒤** 본다."""
    cleaned = text
    for bad in PARTS.get(part, ()):
        cleaned = cleaned.replace(bad, "")
    return part in cleaned


def part_state_counts(approvals: pd.Series) -> Counter:
    """(부위, 상태) 별 승인 건수. **무엇을 어떻게 다치는지**의 실측이다."""
    combo: Counter = Counter()
    for name, count in approvals.items():
        parts = [p for p in PARTS if _has_part(name, p)]
        states = [s for s in STATES if s in name]
        if not parts or not states:
            continue
        # 가장 구체적인 부위 하나만 센다 ('손가락'이 있으면 '손'은 세지 않는다)
        part = max(parts, key=len)
        for state in states:
            combo[(part, state)] += int(count)
    return combo


def candidates(combo: Counter, known: set[str], top: int = 60) -> list[dict]:
    """검색어 후보를 만든다. **검증 전 목록**이며 자동 채택하지 않는다."""
    rows: list[dict] = []
    for (part, state), count in combo.most_common():
        for word in STATES[state]:
            phrase = f"{part}{word}"
            if phrase.replace(" ", "") in known:
                continue
            rows.append({
                "후보": phrase,
                "부위": part,
                "상태": state,
                "승인건수": count,
                "근거": f"{part}+{state} 상병 {count:,}건",
            })
            if len(rows) >= top:
                return rows
    return rows


def verify(client, rows: list[dict], say=print) -> list[dict]:
    """후보를 **검색량으로 검증**한다. 이게 이 모듈의 핵심이다.

    승인이 많다고 검색되는 말은 아니다. 반대로 검색되지 않는 말을 사전에 넣으면
    시드가 헛돈다. 그래서 **실제로 검색되는 것만** 채택 후보로 남긴다.
    """
    # ⚠️ `related_keywords()` 는 **이미 한글 열 이름으로 정규화**해서 돌려준다
    #    (`키워드`·`총검색량`·`검색량미상`). 원본 API 필드명(`relKeyword`,
    #    `monthlyPcQcCnt`)으로 찾으면 전부 못 찾아서 **"검색 안 됨" 40/40** 이 나온다.
    #    실제로 한 번 그렇게 냈다 (2026-08-22).
    words = [r["후보"] for r in rows]
    found: dict[str, dict] = {}
    for i in range(0, len(words), 5):
        batch = words[i : i + 5]
        try:
            for item in client.related_keywords(batch):
                kw = str(item.get("키워드") or "").replace(" ", "")
                if kw:
                    found.setdefault(kw, item)
        except Exception as exc:                        # noqa: BLE001
            say(f"  조회 실패 {batch}: {type(exc).__name__}")
        if say and (i // 5) % 4 == 0:
            say(f"  검증 {min(i + 5, len(words))}/{len(words)}")

    out = []
    for r in rows:
        item = found.get(r["후보"].replace(" ", ""))
        volume = int(item.get("총검색량") or 0) if item else 0
        masked = bool(item) and bool(item.get("검색량미상"))
        out.append({**r, "검색량": volume, "미공개": masked,
                    "검색됨": bool(item),
                    "판정": ("채택 후보" if volume >= 10 else
                             "검색량 미미" if item else "검색 안 됨")})
    out.sort(key=lambda x: (-x["검색량"], -x["승인건수"]))
    return out


# ------------------------------------------------------------ 부위별 글감

def body_part_gaps(combo: Counter, posts: list[dict], keywords: pd.DataFrame,
                   top: int = 12) -> list[dict]:
    """실제로 많이 다치는 부위인데 **글이 없는** 주제를 찾는다.

    왜 필요한가
        글감은 지금까지 **검색 데이터에서만** 나왔다(괴리도 상위). 그런데
        검색이 적어도 **실제로 많이 다치는 부위**가 있다 — `손가락 절단 18,015건` 은
        산재 2위인데 글감에도 사전에도 없었다.

        검색량은 "지금 찾는 사람 수"이고 승인건수는 "실제로 겪는 사람 수"다.
        둘이 다르면 **아직 검색으로 드러나지 않은 수요**일 수 있다.

    ⚠️ 그래서 이건 **검색 기반 글감을 대체하지 않는다.** 보완이다.
       검색량이 0에 가까우면 글을 써도 안 읽히므로 검색량을 함께 낸다.
    """
    written = " ".join(str(p.get("t") or "") for p in (posts or [])).replace(" ", "")
    # ⚠️ `손가락산재` 같은 정확한 조합은 대부분 존재하지 않는다. 그것만 찾으면
    #    검색량이 전부 0 으로 나와 "다치는 사람은 많은데 검색은 없다"는 잘못된
    #    결론이 된다. **부위명이 들어간 키워드를 모아 합산**한다.
    #    부위 오인 문맥(`발`↔`발생`)은 `_has_part` 로 함께 거른다.
    kw_rows: list[tuple[str, int]] = []
    if keywords is not None and not keywords.empty:
        for _, r in keywords.iterrows():
            excluded = str(r.get("제외사유") or "").strip()
            if excluded and excluded != "nan":
                continue
            kw_rows.append((str(r["키워드"]),
                            int(pd.to_numeric(r.get("총검색량"), errors="coerce") or 0)))

    def part_volume(part: str) -> tuple[int, int, str]:
        """그 부위가 들어간 산재 키워드의 검색량 합계·개수·대표어."""
        hits = [(k, v) for k, v in kw_rows if _has_part(k, part)]
        if not hits:
            return 0, 0, ""
        top_kw = max(hits, key=lambda x: x[1])
        return sum(v for _, v in hits), len(hits), top_kw[0]

    rows: list[dict] = []
    seen: set[str] = set()
    for (part, state), count in combo.most_common():
        if part in seen:
            continue
        seen.add(part)
        # 이 부위로 쓴 글이 있나 (제목에 부위명이 들어가는지로 본다)
        has_post = part in written
        search, n_kw, top_kw = part_volume(part)
        rows.append({
            "부위": part,
            "대표상태": state,
            "승인건수": count,
            "검색량": search,
            "키워드수": n_kw,
            "대표검색어": top_kw,
            "글있음": has_post,
            "제안": (f"'{part} {state}' 로 다치는 분이 {count:,}명입니다. "
                     + ("이미 쓰신 글이 있습니다." if has_post
                        else "아직 글이 없습니다.")
                     + (f" 관련 검색어 {n_kw}개 · 월 {search:,}회"
                        if n_kw else " ⚠️ 관련 검색어가 없어 글을 써도 안 읽힐 수 있습니다")),
        })
        if len(rows) >= top:
            break
    # 글이 없고 승인이 많은 것부터
    rows.sort(key=lambda x: (x["글있음"], -x["승인건수"]))
    return rows
