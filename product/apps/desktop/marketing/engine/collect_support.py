"""콘텐츠 작성 지원용 데이터 수집.

두 가지를 모은다.
  ① 지식iN 답변 대상   — 재해근로자가 실제로 올린 질문. 하루 10분으로 신뢰가 쌓인다.
  ② 사무소 블로그 현황 — 이미 쓴 주제를 또 쓰지 않게. 그리고 우리 글이 검색에
                        노출되는지 확인한다(네이버는 블로그 통계 API 를 제공하지 않아
                        조회수는 못 보지만, '검색에 잡히는가'는 검색 API 로 알 수 있다).

결과는 output/작성지원.json 에 저장하고 대시보드가 읽어 쓴다.
"""

from __future__ import annotations

import json
import re
import sys
from datetime import date
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import content, kin3  # noqa: E402
from chiyu.config import latest_workbook  # noqa: E402
from chiyu.naverhub import HubError, NaverHubClient  # noqa: E402
from chiyu.paths import output_dir  # noqa: E402

ROOT = Path(__file__).resolve().parent
# 🔴 파일명을 박아 두면 안 된다 (#021). 이 줄이 그대로 남아 있어서
#    2026-08-15 파일이 사라진 뒤 이 스크립트가 죽었고,
#    `작성지원.json` 이 만들어진 적이 없어 글쓰기 탭이 비어 있었다.
KW = latest_workbook()
OUT = output_dir() / "작성지원.json"

BLOG_ID = "chiyu82"          # 사무소 블로그
KIN_QUERIES = [
    "산재 불승인", "산재 재심사청구", "산재 신청 방법", "회전근개파열 산재",
    "허리디스크 산재", "소음성 난청 산재", "뇌경색 산재", "산재 장해등급",
    "요양보호사 산재", "산재 유족급여",
]
TAG = re.compile(r"<[^>]+>")


def clean(s: str) -> str:
    return TAG.sub("", s or "").replace("&quot;", '"').replace("&amp;", "&").strip()


DOC_ID = re.compile(r"docId=(\d+)")

# 지식iN 카테고리(dirId). 산재 질문이 실제로 어디에 올라오는지 실측했다 (2026-08-21).
#   검색어 10개 · 결과 200건 기준
#     6100403  74건  근로기준·산재 (가장 많다)
#     60803    71건  보험 — 산재보험
#     60225    12건  법률 — 노동
#     60802    11건  보험 — 4대보험
#   이 4개가 84% 를 덮는다. 나머지는 '우울증산재불승인' 처럼 **검색어와 무관한 질문**이
#   섞여 들어온 것이다(15개 카테고리로 흩어졌다).
#
# ⚠️ API 가 순위를 주지 않으므로 **관련성이라도 좁히는 것**이 최선이다.
#    dirId 는 링크에 들어 있어 추가 호출 없이 얻을 수 있다.
KIN_DIRS = ("6100403", "60803", "60225", "60802", "60105", "70116")
DIR_ID = re.compile(r"dirId=(\d+)")


def collect_kin(hub: NaverHubClient, queries: list[str], say) -> list[dict]:
    """검색했을 때 **위에 뜨는** 질문을 고른다.

    ⚠️ 처음에는 `sort="date"`(최신순)로 뽑았다. 전략과 정반대였다.
    노리는 것은 "방금 올라온 질문"이 아니라 **"그 키워드로 검색하면 상단에 보이는
    질문"**이다. 거기에 답변을 달면 검색 결과 상단에 우리 답변이 공짜로 노출된다.
    그래서 `sort="sim"`(정확도순)을 쓴다.

    🔴 순위를 주장하지 말 것 (2026-08-21 정정)
        통합검색 API 가 없을 뿐 아니라, **검색 API 의 `sort=sim` 순서는 지식iN
        웹 화면의 순서와도 다르다.** 사용자가 직접 대조해 "하나도 안 맞는다"고
        확인했다. 따라서 이 함수가 주는 것은 **순위표가 아니라 후보 목록**이다.
        화면에는 "이 검색어에 이런 질문들이 올라와 있다"까지만 말한다.

    답변 수 추정
        API 는 답변 개수를 주지 않는다. 그런데 같은 질문이 `answerNo=1,3,4,5`
        처럼 **답변마다 따로** 결과에 나온다. 같은 docId 가 몇 번 나오는지 세면
        답변 수를 가늠할 수 있다.
    """
    out: list[dict] = []
    for q in queries:
        try:
            data = hub.search("kin", q, display=30, sort="sim")
        except HubError as exc:
            say(f"  ! 지식iN 조회 실패 ({q}): {exc}")
            continue

        items = data.get("items", [])
        # docId 별로 묶어 답변 수를 세고, 가장 먼저 나온 것을 대표로 삼는다.
        docs: dict[str, dict] = {}
        for pos, it in enumerate(items, 1):
            link = it.get("link", "")
            m = DOC_ID.search(link)
            if not m:
                continue
            did = m.group(1)
            # 카테고리가 산재와 무관하면 버린다. 관련성 필터로만 쓰고
            # 순위는 여전히 주장하지 않는다.
            dm = DIR_ID.search(link)
            if dm and dm.group(1) not in KIN_DIRS:
                continue
            if did not in docs:
                docs[did] = {
                    "q": clean(it.get("title", "")),
                    "desc": clean(it.get("description", ""))[:150],
                    "link": link.split("&answerNo")[0],
                    "topic": q,
                    "dir": dm.group(1) if dm else "",
                    "pos": pos,          # 검색 API 결과 내 위치 (화면 순위가 아니다)
                    # ⚠️ 절대 답변 수가 아니다. **조회한 30건 안에서 몇 번 나왔나**이므로
                    #    실제 답변 수의 하한이다. 답변이 40개인 질문도 최대 30 으로 잘린다.
                    "answers": 0,
                }
            docs[did]["answers"] += 1

        ranked = sorted(docs.values(), key=lambda x: x["pos"])
        for i, d in enumerate(ranked[:6], 1):
            # 🔴 여기서 1..6 으로 **다시 번호를 매기고 있었다** (2026-08-21 발견).
            #    같은 질문이 답변마다 반복돼 나오므로 30건 중 고유 질문은 10개뿐이고,
            #    재번호를 매기면 **API 25위가 8위로 보인다** — 최대 17칸 어긋났다.
            #    화면에 "몇 위"라고 내보내던 값이 이것이었다.
            d["api_pos"] = d["pos"]   # 검색 API 결과에서의 실제 위치
            d["among"] = i            # 고유 질문만 놓고 봤을 때 몇 번째 (참고용)
            d["rank"] = i             # 하위호환. 새 코드는 쓰지 말 것
            out.append(d)
        top = ranked[0] if ranked else None
        say(f"  '{q}' — 상위 {min(len(ranked),6)}건 · 1위 답변 {top['answers'] if top else 0}개")
    return out


def collect_blog(hub: NaverHubClient, keywords: list[str], say) -> dict:
    """사무소 블로그가 이미 다룬 주제.

    ⚠️ 네이버 검색 API 는 '특정 블로그만' 조회하는 기능이 없다. 키워드로 검색한 뒤
    링크에 블로그 아이디가 들어간 것만 걸러야 한다. 실측 결과 블로그 아이디
    자체('chiyu82')로 검색할 때 가장 많이 잡혔다(13건). 사무소명으로는 3건뿐이다.
    """
    posts, seen, covered = [], set(), {}
    probes = [BLOG_ID, "노동법률사무소 치유", "치유 산재 노무사"]
    for q in probes:
        try:
            data = hub.search("blog", q, display=100)
        except HubError as exc:
            say(f"  ! 블로그 조회 실패 ({q}): {exc}")
            continue
        for it in data.get("items", []):
            link = it.get("link", "")
            if BLOG_ID not in (link + it.get("bloggerlink", "")) or link in seen:
                continue
            seen.add(link)
            posts.append({"t": clean(it.get("title", "")),
                          "d": it.get("postdate", ""), "link": link})

    posts.sort(key=lambda p: p["d"], reverse=True)
    say(f"  사무소 블로그 글 {len(posts)}건 확인")

    # 추천 키워드별로 '우리 글이 이미 있는가'를 본다.
    for kw in keywords:
        hit = any(all(t in p["t"] for t in _tokens(kw)) for p in posts)
        covered[kw] = hit
    return {"posts": posts, "covered": covered}


STOP_TITLE = re.compile(r"[?!|｜].*$|\s*[-–—]\s*노동법률사무소.*$")


def search_phrase(title: str) -> str:
    """글 제목에서 검색어를 뽑는다.

    사무소 제목이 대부분 '핵심어 + 물음표 + 부연 + | 사무소명' 구조라,
    첫 구두점 앞까지 자르면 사람들이 실제로 검색할 말이 남는다.
      '형틀목수 회전근개파열 산재 인정될까요? 어깨 통증...' -> '형틀목수 회전근개파열 산재'
    """
    s = STOP_TITLE.sub("", title).strip()
    s = re.sub(r"^\[[^\]]*\]\s*", "", s)          # [산재승인 성공사례] 접두 제거
    words = s.split()
    for cut in ("인정될까요", "될까요", "가능할까요", "얼마나", "어떡하죠", "총정리"):
        if cut in words:
            words = words[: words.index(cut)]
            break
    return " ".join(words[:5])


def track_ranks(hub: NaverHubClient, posts: list[dict], say, limit: int = 20,
                pages: int = 5, sort: str = "sim") -> list[dict]:
    """사무소 글이 검색 결과 몇 위인지 확인한다.

    ⚠️ 네이버는 **블로그 통계 API를 제공하지 않는다.** 조회수·유입검색어는
    관리자 화면에서만 볼 수 있어 자동 수집이 불가능하다.
    대신 '검색 결과에서 몇 위인가'는 검색 API 로 알 수 있고,
    조회수보다 오히려 행동에 가깝다 — 안 보이면 보강하면 되기 때문이다.

    🔴 **정렬을 반드시 명시한다** (2026-08-21). 기본값에 맡겼다가 사고가 났다.
    최신순(`date`)으로 재면 방금 쓴 글이 1위로 나온다 — 실측:

        회사가 산재보험 미가입 : 정확도순 451위 / 최신순 1위
        퇴사 후 산재 신청      : 정확도순 457위 / 최신순 1위

    이 값으로 "19건 중 7건이 10위 이내"라는 보고서 문장이 나갈 뻔했다.
    사람이 보는 화면은 **정확도순**이다. 결과에 `sort` 를 함께 남겨서
    나중에 어떤 기준으로 잰 값인지 확인할 수 있게 한다.

    호출량: 글 1건당 최대 pages 회. 기본 20건 x 5 = 100회.
    """
    out = []
    for i, p in enumerate(posts[:limit], 1):
        q = search_phrase(p["t"])
        if len(q) < 4:
            continue
        rank, total = None, 0
        for pg in range(pages):
            try:
                d = hub.search("blog", q, display=100, start=pg * 100 + 1,
                               sort=sort)
            except HubError:
                break
            total = d.get("total", 0)
            for k, it in enumerate(d.get("items", []), pg * 100 + 1):
                if BLOG_ID in (it.get("link", "") + it.get("bloggerlink", "")):
                    rank = k
                    break
            if rank:
                break
        out.append({"q": q, "t": p["t"][:52], "d": p["d"],
                    "rank": rank, "total": total, "link": p["link"],
                    "sort": sort})
        if i % 5 == 0:
            say(f"  순위 확인 {i}/{min(limit,len(posts))}")
    return out


def _tokens(kw: str) -> list[str]:
    """키워드에서 핵심 조각만. 완전일치는 불가능하므로 느슨하게 본다."""
    s = str(kw)
    for w in ("산재", "신청", "불승인", "재심사", "보상금", "휴업급여", "장해등급"):
        s = s.replace(w, " ")
    return [t for t in s.split() if len(t) >= 2] or [str(kw)[:4]]


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    say = lambda m: print(m, flush=True)

    rec = pd.read_excel(KW, sheet_name="추천키워드")
    # 🔴 「사분면」·「괴리도」는 발굴 때 블로그 문서 수(API HUB)를 받았을 때만 생기는 열이다.
    #    동봉 데이터셋(2026-09-01)과 API HUB 없이 만든 표에는 없어서 여기서 KeyError 로 죽었다
    #    (2026-09-13 실사고, 시연 금고 23:18 「블로그 순위·지식iN 종료코드 1」). 없으면
    #    기회점수 상위로 대신 고르고 **그렇게 골랐다고 말한다.**
    if "사분면" in rec.columns and "괴리도" in rec.columns:
        gold = rec[rec["사분면"].astype(str).str.startswith("1_")].nlargest(12, "괴리도")
    else:
        say("[안내] 이 발굴표에는 사분면·괴리도 열이 없습니다(블로그 문서 수 없이 만든 표). "
            "블로그 중복 확인 대상은 기회점수 상위 12개로 고릅니다.")
        gold = rec.nlargest(12, "기회점수")

    try:
        hub = NaverHubClient.from_env()
    except HubError as exc:
        say(f"[중단] {exc}")
        return 2

    # 지식iN 조회 대상은 **돈이 되는 곳**에서 고른다.
    #   ① 대표(대형) 키워드 — 광고로는 못 이기지만 지식iN 답변은 공짜다
    #   ② 입찰가 높은 키워드 — 광고비가 비싸다 = 그만큼 가치가 있다
    big = list(rec[rec["추천등급"] == "대형"]["키워드"].astype(str))
    pricey = list(rec.dropna(subset=["예상CPC"]).nlargest(8, "예상CPC")["키워드"].astype(str))
    seed_q = []
    for k in big + pricey + KIN_QUERIES:
        s = str(k)
        if s not in seed_q:
            seed_q.append(s)
    seed_q = seed_q[:16]

    say(f"[지식iN] 상단 노출 질문 수집 — 대표·고입찰가 키워드 {len(seed_q)}개")
    kin = collect_kin(hub, seed_q, say)

    say("\n[블로그] 사무소 글 현황 + 중복 확인")
    blog = collect_blog(hub, list(gold["키워드"]), say)

    say("\n[순위] 사무소 글이 검색 결과에서 몇 위인지 확인")
    ranks = track_ranks(hub, blog["posts"], say)

    # 대형(대표) 키워드의 블로그 발행량. 광고로는 못 이겨도 글은 들어갈 자리가 있다.
    say("\n[대형] 대표 키워드의 블로그 발행량 측정")
    big_docs: dict[str, int | None] = {}
    for k in rec[rec["추천등급"] == "대형"]["키워드"].astype(str):
        big_docs[k] = hub.doc_count(k)
        say(f"  {k} — 블로그 {big_docs[k]:,}건" if big_docs[k] else f"  {k} — 측정 실패")

    OUT.write_text(json.dumps({
        "generated": date.today().isoformat(),
        "kin": kin[:60],
        "blog_posts": blog["posts"],
        "covered": blog["covered"],
        "ranks": ranks,
        "big_docs": big_docs,
    }, ensure_ascii=False, indent=1), encoding="utf-8")

    say(f"\n저장: {OUT}")
    say(f"  지식iN 질문 {len(kin)}건 · 블로그 글 {len(blog['posts'])}건")
    say(f"  이미 쓴 주제 {sum(blog['covered'].values())}/{len(blog['covered'])}")
    # 🔴 구간 기준은 `content` 한 곳에서만 온다 — 화면과 여기가 각자 적으면
    #    터미널과 화면이 다른 건수를 말하고, 어느 쪽이 맞는지 알 수 없다.
    c = content.rank_counts(ranks)
    say(f"  순위 확인 {c['n']}건 — {content.TOP}위 이내 {c['top']}건 / "
        f"{content.LOST}위 밖 {c['lost']}건")
    kin_top = [k for k in kin if k["rank"] == 1]
    say(f"  지식iN 1위 질문 {len(kin_top)}건 — 평균 답변 "
        f"{sum(k['answers'] for k in kin_top)/max(len(kin_top),1):.1f}개")
    # 🔴 그 「1위」는 **PC 화면 기준**이다 (2026-08-27 확인). 모바일 지식iN 은
    #    결과를 자바스크립트로 채워서 브라우저 없이는 읽을 수 없다.
    say(f"    ↳ {kin3.DEVICE_NOTE}")
    say(f"  대형 키워드 블로그 측정 {len(big_docs)}건")
    say(f"  API 호출 {hub.calls}회")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
