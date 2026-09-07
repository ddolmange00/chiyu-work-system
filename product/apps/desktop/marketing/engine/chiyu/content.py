"""콘텐츠 축 — 글과 지식iN 으로 '공짜 상단'을 만드는 목록.

광고(`actions.py`)와 나누는 기준은 **돈이 드느냐**다. 여기 있는 것은 전부
비용 0원이고, 드는 것은 노무사의 시간뿐이다. 그래서 우선순위 기준도 다르다 —
`actions` 는 클릭당 단가, 여기는 **들인 시간 대비 순위 상승**이다.

⚠️ 이 모듈이 지켜야 하는 실측 사실
    ① 사무소 글 19건 중 10위 이내 7건 / 100위 밖 10건 (#016 B-6).
       **문제는 안 쓰는 게 아니라 묻히는 것**이다. 새 글보다 기존 글 보강이 빠르다.
    ② 잘 되는 글은 전부 **질문형 제목**이다 — 2·3·5위가 모두 "~할까요?" 형태.
    ③ 지식iN 은 정확도순(`sim`)으로 뽑아야 한다. 최신순은 전략과 무관하다 (#017).
    🔴 네이버는 통합검색 API 를 주지 않는다. "검색 화면의 지식iN 칸에 실제로
       뜨는가"는 **확정할 수 없다.** 지식iN 내부 순위까지만 말한다.
"""

from __future__ import annotations

# 순위 구간의 **단 하나의 출처**.
#
# 🔴 전에는 `collect_support.py`(수집 요약)와 `build_html.py`(화면)가 «10위 이내 /
#    100위 밖» 을 **각자 적어** 두고 있었다. 지금은 값이 같지만, 한쪽만 고치면
#    터미널과 화면이 서로 다른 건수를 말하게 된다 — 그리고 그때는
#    **어느 쪽이 맞는지 알 방법이 없다.**
#
#    실제로 그 병으로 데였다(2026-08-27). `collect_device.py` 가 화면과 다른
#    셈법으로 «30% 이상 갈리는 검색어 63개» 를 찍었고, 그걸 그대로 보고했는데
#    화면 기준으로는 손댈 것이 **9개**였다. 세는 규칙은 한 곳에만 둔다.
TOP = 10             # 여기 안이면 1페이지 — 이미 이긴 자리
LOST = 100           # 여기 밖이면 사실상 안 보인다


def rank_bucket(rank) -> str:
    """순위 하나 → `"top"` · `"mid"` · `"lost"`. **모든 화면·요약이 이걸 쓴다.**

    `rank` 가 없으면(`None`·0) `"lost"` 다 — «못 찾았다» 는 «없다» 에 가깝다.
    """
    try:
        n = int(rank)
    except (TypeError, ValueError):
        return "lost"
    if n <= 0:
        return "lost"
    if n <= TOP:
        return "top"
    return "mid" if n <= LOST else "lost"


def rank_counts(ranks: list[dict], key: str = "rank") -> dict:
    """순위 목록 → 구간별 건수. 터미널 요약과 화면이 **같은 함수**를 부른다."""
    out = {"top": 0, "mid": 0, "lost": 0}
    for r in ranks or []:
        out[rank_bucket((r or {}).get(key))] += 1
    out["n"] = len(ranks or [])
    return out


# 1페이지(10위) 진입이 현실적인 구간. 이 안이면 새 글보다 보강이 빠르다.
REACHABLE = (11, 30)
# 여기까지는 보강으로 승산이 있다. 그 밖은 새로 쓰는 편이 낫다.
SALVAGE = (31, 100)


def rank_boost(ranks: list[dict]) -> dict:
    """순위 보강 목록 — 어디를 먼저 손볼 것인가.

    조회수가 아니라 **순위**로 재는 이유는 조회수 API 가 없기 때문이다(#016).
    순위는 오히려 행동에 가깝다 — 안 보이면 그 글을 고치면 된다.
    """
    near, salvage, buried, top = [], [], [], []
    for r in ranks or []:
        rk = r.get("rank")
        if not rk:
            continue
        title, q = r.get("t", ""), r.get("q", "")
        # 🔴 `q` 가 항상 사람이 치는 검색어인 것은 아니다. 순위 추적은 제목 앞부분을
        #    잘라 검색하는 방식이라(#016 collect_support.search_phrase), 그 경우
        #    "'폭염 속 열사병·열탈진, 산재로 인정될' 검색에서 19위" 같은 말이 된다.
        #    노무사가 오해하지 않도록 **어떤 말로 잰 순위인지**를 구분해 표시한다.
        from_title = bool(q) and title.replace(" ", "").startswith(q.replace(" ", "")[:12])
        row = {
            "제목": title, "순위": int(rk), "검색어": q,
            "검색어출처": "제목" if from_title else "키워드",
            "기준": (f"이 글 제목으로 검색했을 때" if from_title
                     else f"'{q}' 검색에서"),
            "경쟁글": r.get("total"), "링크": r.get("link", ""),
        }
        if rk <= 10:
            top.append(row)
        elif REACHABLE[0] <= rk <= REACHABLE[1]:
            row["할일"] = "제목에 검색어를 앞으로 · 첫 문단에 결론 · 소제목 3개 추가"
            near.append(row)
        elif SALVAGE[0] <= rk <= SALVAGE[1]:
            row["할일"] = "본문 보강(1,500자 이상) · 관련 글 내부링크 2개"
            salvage.append(row)
        else:
            row["할일"] = "제목부터 다시 — 질문형으로 바꾸고 검색어를 앞에"
            buried.append(row)

    near.sort(key=lambda x: x["순위"])
    salvage.sort(key=lambda x: x["순위"])
    buried.sort(key=lambda x: -(x["경쟁글"] or 0))
    return {
        "near": near, "salvage": salvage, "buried": buried, "top": top,
        "n": len(ranks or []),
        "headline": (f"{len(near)}건이 1페이지 코앞입니다"
                     if near else f"{len(salvage)}건이 보강 사정권입니다"),
    }


def kin_priority(kin: list[dict], ad_rows, per_topic: int = 2) -> list[dict]:
    """광고비가 비싼 검색어에 올라온 지식iN 질문 중 **답변이 적은 것**.

    🔴 이것은 **순위표가 아니다** (2026-08-21, 사용자가 두 번 지적해 확정).
        검색 API 의 `sort=sim` 은 관련성 필터로는 쓸 만하지만
        **그 순서가 지식iN 화면의 순서와 다르다.** 그래서 "상위 노출되는 질문"이라고
        말할 수 없다. 이 함수가 주는 것은 **후보 목록**이다.

        (`sort=date` 로 바꿔 봤지만 더 나빴다 — 관련 없는 질문이 올라온다.
         `실업급여 전치13주` · `교통사고 디스크` 등. 날짜 필드도 비어서 온다.)

    그래서 무엇으로 줄 세우나
        **답변 수가 적은 순.** 답이 이미 여럿 달린 질문에 하나 더 붙여야 묻힌다.
        광고단가는 "이 검색어에 수요가 있다"는 **보조 신호**로만 쓴다.

    ⚠️ 답변 수는 **하한**이다. 조회한 30건 안에서 같은 docId 가 몇 번 나왔는지
    센 값이라 실제 답변은 더 많을 수 있다.
    """
    if ad_rows is None or len(ad_rows) == 0:
        return []
    price = {}
    for _, r in ad_rows.iterrows():
        price[str(r["키워드"])] = {
            "cpc": int(r.get("예상CPC") or 0),
            "vol": int(r.get("총검색량") or 0),
        }

    out = []
    for q in kin or []:
        topic = str(q.get("topic", ""))
        hit = price.get(topic)
        if not hit:                      # 부분일치도 본다 (키워드 표기 차이)
            for k, v in price.items():
                if k and (k in topic or topic in k):
                    hit = v
                    break
        if not hit or hit["cpc"] <= 0:
            continue
        out.append({
            "질문": q.get("q", ""), "링크": q.get("link", ""),
            "내용": q.get("desc", ""),
            "검색어": topic,
            # 🔴 "순위"라고 부르지 않는다. 검색 API 결과 안에서의 위치일 뿐이고
            #    지식iN 웹 화면 순서와 다르다 (2026-08-21 실측 확인).
            "API위치": q.get("api_pos") or q.get("pos"),
            "답변수": q.get("answers", 0),
            "광고단가": hit["cpc"], "월검색": hit["vol"],
            "한줄": f"이 자리는 광고로 사면 클릭당 {hit['cpc']:,}원입니다. 답변은 공짜입니다.",
            "확인필요": True,
        })
    # 🔴 정렬 기준을 바꿨다 (2026-08-21). 전에는 **광고단가 우선**이라 비싼 검색어의
    #    질문이 답변 10개짜리라도 맨 위에 왔다. 그런데 노무사에게 실제로 유효한 것은
    #    **답변이 적은 질문**이다 — 답이 이미 여럿이면 하나 더 달아도 묻힌다.
    #    광고단가는 "이 검색어에 수요가 있다"는 보조 신호로만 쓴다.
    out.sort(key=lambda x: (x["답변수"], -x["광고단가"]))

    # ⚠️ 그냥 정렬하면 **가장 비싼 검색어 하나가 목록을 다 차지한다.**
    #    실측: 48건 중 상위 6건이 전부 '회전근개파열산재'였다. 단가는 검색어 단위
    #    값이라 같은 검색어 안에서는 변별이 안 된다. 검색어당 상한을 둔다.
    seen, spread, rest = {}, [], []
    for q in out:
        k = q["검색어"]
        seen[k] = seen.get(k, 0) + 1
        (spread if seen[k] <= per_topic else rest).append(q)
    return spread + rest


def today_one_thing(kin_rank: list[dict], boost: dict, day_index: int = 0) -> dict:
    """대시보드 맨 위 한 문장 — 오늘은 이것만.

    왜 하나인가. 할 일을 20개 주면 0개를 한다. 노무사의 하루에서 마케팅에
    쓸 수 있는 시간은 10분 남짓이라고 보고 설계했다.

    `day_index` 로 매일 바뀐다. 난수를 쓰지 않는 이유는 **같은 날 다시 열면
    같은 것이 나와야** 하기 때문이다.
    """
    near = (boost or {}).get("near") or []
    pool = []

    # 1순위: 1페이지 코앞인 글 (10분이면 고친다)
    for r in near[:5]:
        pool.append({
            "무엇": f"블로그 글 순위 올리기 — {r['순위']}위",
            "대상": r["제목"], "링크": r.get("링크", ""),
            "왜": f"{r.get('기준', '')} {r['순위']}위입니다. "
                  f"10위 안에 들면 노출이 크게 늘어납니다.",
            "할일": r.get("할일", ""), "분": 10,
        })
    # 2순위: 비싼 자리의 지식iN 질문
    for q in (kin_rank or [])[:8]:
        pool.append({
            "무엇": "지식iN 답변 달기",
            "대상": q["질문"], "링크": q.get("링크", ""),
            "왜": q["한줄"] + f" 현재 답변 {q['답변수']}개입니다.",
            "할일": "질문에 직접 답하고 마지막 한 줄에만 사무소를 밝히세요.",
            "분": 10,
        })
    if not pool:
        return {}
    return pool[day_index % len(pool)] | {"총후보": len(pool)}
