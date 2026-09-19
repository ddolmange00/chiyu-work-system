"""지식iN 답변 대기열 수집 — 오늘 답할 질문 30개를 세운다 (계약 §15.3).

## 무엇이 다른가 (`collect_kin3.py` 와)

`collect_kin3.py` 는 **부류별로 무엇이 있나**를 모은다(통합검색 1위·지식iN 1위·
답변 적은 글). 이쪽은 그 위에서 한 걸음 더 간다 — 후보를 300개 검색어로 넓히고,
질문 **본문**을 읽어, 노무사가 **오늘 답할 순서**로 줄을 세운다.

    후보 검색어   `collect_kin3.pick` 그대로(기회점수 상위 + 최우선 1단계), 수만 300 으로
    질문 모으기   ① API HUB 검색(`kin3.kin_hits`) ② Exa 보관물 ③ 지식iN_3부류.json
    본문 읽기     kin.naver.com 질문 페이지를 1.2초 간격으로 (한 번 읽은 글은 기억)
    줄 세우기     `kin_exa.score` + 검색어 기회점수 가중(`WEIGHTS["keyword"]`)

## 왜 새 판정을 만들지 않았나

후보를 고르는 규칙도, 글에 점수를 매기는 규칙도 **이미 있는 것을 부른다.**
여기서 다시 만들면 「지식iN 기회」 화면과 「답변 대기열」 화면이 같은 글에 다른
순위를 말하게 된다 — 그때 사무소는 어느 쪽을 믿어야 하는지 알 수 없다.

## 인증값

API HUB 키는 **있으면 쓰고 없으면 건너뛴다**(그만큼 질문이 덜 모인다 — 그 사실은
파일의 `warning` 에 적는다). Exa 공용 통로와 kin.naver.com 은 키가 필요 없다.

    python collect_kin_queue.py                  # 계약값(후보 300 · 본문 200 · 대기열 30)
    python collect_kin_queue.py --candidates 30  # 검증용으로 후보를 줄인다
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)

import argparse
import json
import sys
import urllib.error
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

import collect_kin3
from chiyu import adpush, kin3, kin_exa, kin_queue
from chiyu.naverhub import HubError, NaverHubClient
from chiyu.paths import output_dir

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()

# 계약 §15.3 의 세 숫자. 검증 때만 `--candidates` 등으로 줄인다(기본값은 계약값).
N_CANDIDATES = 300
N_FETCH = 200
N_QUEUE = 30

# 후보 300개를 두 갈래에 나누는 비율. `collect_kin3` 의 30:20 을 그대로 늘린 것이다
# (기회점수 상위 6 : 최우선 4) — 비율까지 새로 정하면 두 수집기가 다른 곳을 본다.
SCALE_SHARE = 0.6

# 🔴 본문을 못 읽는 일이 이만큼 이어지면 그 자리서 멈춘다.
#    한두 건은 그 글이 지워졌거나 로그인 페이지로 넘어간 것일 수 있다. 그러나
#    연달아 실패하면 **네이버가 구조를 바꾼 것**이고(2026-08-26 에 `kin_top` 이
#    겪은 일), 그때 계속 돌면 「오늘 답할 질문 없음」이 조용히 만들어진다.
PARSE_FAIL_LIMIT = 3

# 검색 API 한 검색어당 받아 볼 글 수(답변 단위 결과라 접으면 글은 이보다 적다).
HUB_DISPLAY = 50

# 답하지도, 초안을 만들지도 않은 글의 본문을 기억해 두는 기간(일). `_keep_history` 참고.
HISTORY_KEEP_DAYS = 90


def say(message: str = "") -> None:
    print(message, flush=True)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="지식iN 답변 대기열을 만든다(후보 검색어 → 질문 → 본문 → 순위).")
    parser.add_argument("--candidates", type=int, default=0,
                        help=f"후보 검색어 수 (기본 {N_CANDIDATES}). 검증용으로 줄일 때 쓴다")
    parser.add_argument("--fetch", type=int, default=0,
                        help=f"새로 읽을 질문 본문 수 상한 (기본 {N_FETCH})")
    parser.add_argument("--queue", type=int, default=0,
                        help=f"대기열에 남길 질문 수 (기본 {N_QUEUE})")
    return parser.parse_args(argv)


def _limit(name: str, given: int, default: int, ceiling: int) -> int:
    """인자 > 환경값 > 기본값. 앱은 환경으로, 사람은 인자로 준다."""
    if given and given > 0:
        return min(given, ceiling)
    return adpush._positive_env(name, default, ceiling)


# ── 후보 검색어 ─────────────────────────────────────────────────────────

def candidates(rec: pd.DataFrame, limit: int) -> list[dict]:
    """후보 검색어. `collect_kin3.pick` 을 그대로 쓰고 **수만 늘린다**(계약 §15.3)."""
    scale = max(1, round(limit * SCALE_SHARE))
    tier1 = max(1, limit - scale)
    picked = collect_kin3.pick(rec, n_scale=scale, n_tier1=tier1)[:limit]
    top = max([float(row.get("기회점수") or 0) for row in picked] or [0.0])
    for row in picked:
        # 기회점수는 곱셈으로 만든 값이라 위아래 끝이 정해져 있지 않다. 후보 안에서
        # **가장 높은 것을 1 로** 두고 0~1 로 편다 — 점수끼리 견주는 데만 쓴다.
        row["기회점수정규화"] = round(float(row.get("기회점수") or 0) / top, 4) if top else 0.0
    return picked


# ── 질문 모으기 ─────────────────────────────────────────────────────────

def _read_json(path: Path) -> dict | None:
    """산출물 하나를 읽는다. 없거나 깨졌으면 None — 빈 dict 로 둔갑시키지 않는다."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    return data if isinstance(data, dict) else None


def _empty_row(doc_id: str, url: str, title: str, keyword: str) -> dict:
    return {"docId": doc_id, "url": url, "title": title or "(제목 없음)",
            "keyword": keyword, "answers": None, "adopted": None,
            "age_hours": None, "written_at": None, "body": "", "length": None,
            "terms": [], "sources": []}


def _put(rows: dict[str, dict], url: str, title: str, keyword: str,
         source: str, answers: int | None = None, **extra) -> None:
    """같은 글이면 한 줄에 모은다. 열쇠는 URL 이 아니라 **글 번호**다."""
    if not kin_exa.is_kin_document(url):
        return
    key = kin_exa.doc_key(url)
    if not key:
        return
    doc_id = key.split(":", 1)[1] if key.startswith("kin:") else key
    row = rows.get(key)
    if row is None:
        row = _empty_row(doc_id, url, title, keyword)
        rows[key] = row
    if title and row["title"] == "(제목 없음)":
        row["title"] = title
    if not row["keyword"] and keyword:
        row["keyword"] = keyword
    if answers is not None and row["answers"] is None:
        row["answers"] = int(answers)
    for name, value in extra.items():
        if value not in (None, "", []) and not row.get(name):
            row[name] = value
    if source not in row["sources"]:
        row["sources"].append(source)


def gather(keywords: list[str], hub, notes: list[str]) -> dict[str, dict]:
    """세 갈래에서 질문을 모아 `docId` 로 합친다(계약 §15.3)."""
    rows: dict[str, dict] = {}

    # ① API HUB 지식iN 검색 — 답변 수와 **무관하게** 상위 글 전부.
    if hub is not None:
        실패 = 0
        for i, keyword in enumerate(keywords, 1):
            try:
                hits = kin3.kin_hits(hub, keyword, display=HUB_DISPLAY)
            except Exception as exc:                      # noqa: BLE001
                실패 += 1
                say(f"  [{i}/{len(keywords)}] {keyword} — 실패: {type(exc).__name__}")
                continue
            for hit in hits:
                _put(rows, hit["링크"], hit["제목"], keyword, "hub",
                     answers=hit["답변수"])
            if i % 20 == 0 or i == len(keywords):
                say(f"  [{i}/{len(keywords)}] 검색 API — 모은 글 {len(rows):,}개")
        if 실패:
            notes.append(f"검색 API 로 {실패:,}개 검색어를 묻지 못했습니다.")

    # ② Exa 보관물 — 이미 받아 둔 것을 그대로 쓴다(여기서 새로 사지 않는다).
    stored = kin_exa.load_store()
    exa_rows = [row for row in ((stored or {}).get("rows") or []) if isinstance(row, dict)]
    for row in exa_rows:
        _put(rows, str(row.get("url") or ""), str(row.get("title") or ""),
             str(row.get("keyword") or ""), "exa",
             answers=row.get("answers"),
             adopted=row.get("adopted"), age_hours=row.get("age_hours"),
             terms=row.get("terms") or [])
    if not exa_rows:
        notes.append("Exa 보관물이 없어 그 갈래는 비었습니다 — "
                     "지식iN 기회 화면을 한 번 열면 뒤에서 모읍니다.")

    # ③ 지식iN 3부류 저장물.
    data = _read_json(ARCHIVE / "지식iN_3부류.json")
    셋 = 0
    if data and not data.get("데모"):
        for bucket in ("지식iN", "답변적은글", "통합검색"):
            for item in (data.get(bucket) or []):
                if not isinstance(item, dict) or item.get("비었음"):
                    continue
                _put(rows, str(item.get("링크") or ""), str(item.get("제목") or ""),
                     str(item.get("검색어") or ""), "kin3",
                     answers=item.get("답변수"))
                셋 += 1
    if not 셋:
        notes.append("지식iN 3부류 저장물이 없습니다 — 「지식iN 3부류」 수집을 한 번 돌리세요.")
    return rows


# ── 본문 · 점수 ─────────────────────────────────────────────────────────

def _age_hours(row: dict, now: datetime | None = None) -> float | None:
    """몇 시간 지난 글인가. 작성 시각이 있으면 그것, 없으면 작성일(0시 기준)."""
    if row.get("age_hours") is not None:
        return row["age_hours"]
    written = row.get("written_at")
    return kin_exa.age_hours(written, now=now) if written else None


def rank(rows: list[dict], keyword_score: dict[str, float], history: dict,
         few_max: int) -> list[dict]:
    """줄 세우기. 점수는 `kin_exa.score` 가 매기고 여기서 새로 만들지 않는다."""
    now = datetime.now(timezone.utc)
    out: list[dict] = []
    for row in rows:
        item = dict(row)
        item["age_hours"] = _age_hours(item, now=now)
        item["length"] = len(item.get("body") or "") or item.get("length")
        if not item.get("terms"):
            item["terms"] = kin_exa.domain_terms(
                f"{item.get('title') or ''} {item.get('body') or ''}")
        item["keyword_score"] = round(float(keyword_score.get(item.get("keyword") or "", 0.0)), 4)
        item["score"], item["parts"] = kin_exa.score(item, few_max=few_max)
        answers = item.get("answers")
        갈래 = set(item.get("sources") or [])
        item["category"] = ("답변적음" if (answers is not None and int(answers) <= few_max)
                            else "통합상위")
        if len(갈래) > 1:
            item["category"] = "교차"
        past = history.get(item["docId"]) if isinstance(history, dict) else None
        past = past if isinstance(past, dict) else {}
        item["first_seen"] = past.get("first_seen") or datetime.now().isoformat(timespec="seconds")
        item["draft"] = ({"path": past["draft_path"], "at": past.get("draft_at")}
                         if past.get("draft_path") else None)
        item["done"] = ({"at": past["done_at"], "by": past.get("done_by")}
                        if past.get("done_at") else None)
        out.append(item)
    out.sort(key=lambda item: float(item.get("score") or 0), reverse=True)
    return out


def _keep_history(entry: dict) -> bool:
    """기억에 계속 둘 것인가.

    🔴 본문을 매일 200건씩 쌓으면 파일이 해마다 수십 MB 로 자란다 — 공유 아카이브에
       올려 두는 파일이라 그대로 두면 모두의 열기가 느려진다. **답한 것·초안을 만든
       것은 영영 남기고**(다시 대기열에 올라오면 안 된다), 그저 읽어만 둔 글은
       `HISTORY_KEEP_DAYS` 가 지나면 버린다. 버려도 손해는 「그 글을 한 번 더 읽는
       것」뿐이고, 그 나이면 어차피 점수가 낮아 대기열에 오르지 않는다.
    """
    if entry.get("done_at") or entry.get("draft_path"):
        return True
    seen = str(entry.get("first_seen") or "")
    if not seen:
        return True
    try:
        then = datetime.fromisoformat(seen)
    except ValueError:
        return True
    return (datetime.now() - then).days <= HISTORY_KEEP_DAYS


def main(argv: list[str] | None = None) -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    args = parse_args(argv)
    n_candidates = _limit("CHIYU_KIN_QUEUE_CANDIDATES", args.candidates, N_CANDIDATES, 1_000)
    n_fetch = _limit("CHIYU_KIN_QUEUE_FETCH", args.fetch, N_FETCH, 1_000)
    n_queue = _limit("CHIYU_KIN_QUEUE_ROWS", args.queue, N_QUEUE, 200)

    say("=" * 62)
    say("  노동법률사무소 치유 — 지식iN 답변 대기열")
    say("=" * 62)

    book = collect_kin3.latest_workbook()
    say(f"입력: {book.name}")
    rec = pd.read_excel(book, sheet_name="추천키워드")

    notes: list[str] = []
    picked = candidates(rec, n_candidates)
    keywords = [row["검색어"] for row in picked]
    keyword_score = {row["검색어"]: row["기회점수정규화"] for row in picked}
    say(f"후보 검색어 {len(keywords):,}개 "
        f"(규모 {sum(1 for r in picked if r['갈래'] == '규모'):,} · "
        f"최우선 {sum(1 for r in picked if r['갈래'] == '최우선'):,})")

    hub = None
    try:
        hub = NaverHubClient.from_env()
    except (HubError, OSError, ValueError, RuntimeError) as exc:
        # 🔴 키가 없으면 **건너뛴다.** 계약이 그렇게 정했다(TASK_CREDENTIAL 에 없다) —
        #    다만 그만큼 질문이 덜 모였다는 사실을 파일에 적어 화면이 읽게 한다.
        notes.append(f"API HUB 인증값이 없어 검색 API 갈래를 건너뛰었습니다 ({exc}).")
        say(f"\n[건너뜀] 검색 API — {exc}")

    say("\n[질문 모으기]")
    모음 = gather(keywords, hub, notes)
    say(f"  합쳐서 {len(모음):,}개 글")

    앞 = kin_queue.load() or {}
    history = 앞.get("history") if isinstance(앞.get("history"), dict) else {}
    few_max = adpush.kin_few_answer_max()

    # 이미 읽어 둔 본문을 먼저 얹는다 — 같은 글을 두 번 읽지 않는다.
    for key, row in 모음.items():
        past = history.get(row["docId"])
        if isinstance(past, dict) and past.get("body"):
            row["body"] = past["body"]
            for name in ("answers", "adopted", "written_at"):
                if row.get(name) is None and past.get(name) is not None:
                    row[name] = past[name]

    # 본문을 읽을 차례를 정한다. **읽기 전 점수**로 위에서부터 — 다 읽을 수 없기 때문이다.
    #
    # 🔴 `rank()` 는 줄을 **복사해서** 돌려준다(점수를 매기며 값을 채우기 때문).
    #    그래서 읽은 본문은 복사본이 아니라 **원본(`모음`)에 적는다** — 복사본에
    #    적으면 아래에서 다시 줄을 세울 때 본문이 통째로 사라진다(실측으로 걸렸다:
    #    「8건 읽음」인데 파일의 본문은 0건이었다).
    문서 = {row["docId"]: row for row in 모음.values()}
    차례 = rank(list(모음.values()), keyword_score, history, few_max)
    읽을것 = [문서[row["docId"]] for row in 차례
              if not 문서[row["docId"]].get("body")][:n_fetch]
    say(f"\n[본문 읽기] {len(읽을것):,}건 (1.2초 간격, 이미 읽은 글 제외)")
    읽음 = 실패 = 0
    연속파싱실패 = 0
    for i, row in enumerate(읽을것, 1):
        try:
            got = kin_queue.fetch_question(row["url"])
        except kin3.ParseChanged as exc:
            실패 += 1
            연속파싱실패 += 1
            say(f"  🔴 [{i}/{len(읽을것)}] 구조를 못 읽었습니다: {exc}")
            if 연속파싱실패 >= PARSE_FAIL_LIMIT:
                say(f"\n[중단] 본문을 못 읽는 일이 {PARSE_FAIL_LIMIT}번 연속입니다 — "
                    "네이버가 질문 페이지 구조를 바꾼 것 같습니다. "
                    "`chiyu/kin_queue.py` 의 파서를 고쳐야 합니다.")
                raise
            continue
        except (urllib.error.URLError, OSError, ValueError) as exc:
            실패 += 1
            연속파싱실패 = 0
            say(f"  ! [{i}/{len(읽을것)}] {row['docId']} 읽기 실패: {type(exc).__name__}")
            continue
        연속파싱실패 = 0
        읽음 += 1
        row["body"] = got["body"]
        row["title"] = got["title"] or row["title"]
        if got["answers"] is not None:
            row["answers"] = got["answers"]
        if got["adopted"] is not None:
            row["adopted"] = got["adopted"]
        if got["written_at"]:
            row["written_at"] = got["written_at"]
        if got["answers"] is None:
            say(f"  ! {row['docId']} 은 답변 수를 못 읽었습니다(빈칸으로 둡니다).")
        if i % 10 == 0 or i == len(읽을것):
            say(f"  [{i}/{len(읽을것)}] 읽음 {읽음:,} · 실패 {실패:,}")
    if 실패:
        notes.append(f"질문 {실패:,}건은 본문을 읽지 못해 제목만으로 점수를 매겼습니다.")

    # 다 읽은 뒤 다시 줄을 세운다(본문이 점수를 바꾼다).
    전체 = rank(list(모음.values()), keyword_score, history, few_max)
    남길것 = [row for row in 전체 if not row.get("done")][:n_queue]

    # 기억: 읽은 본문·처음 본 시각·완료·초안을 남긴다. 오늘 못 본 글도 지우지 않는다.
    새기억 = {key: dict(value) for key, value in history.items()
              if isinstance(value, dict) and _keep_history(value)}
    for row in 전체:
        entry = dict(새기억.get(row["docId"]) or {})
        entry.setdefault("first_seen", row["first_seen"])
        entry["title"] = row["title"]
        if row.get("body"):
            entry["body"] = row["body"]
        for name in ("answers", "adopted", "written_at"):
            if row.get(name) is not None:
                entry[name] = row[name]
        새기억[row["docId"]] = entry

    for row in 남길것:
        row.pop("sources", None)

    payload = {
        "수집일": datetime.now().isoformat(timespec="seconds"),
        "기준파일": book.name,
        "후보검색어수": len(keywords),
        "질문수": len(전체),
        "본문읽음": 읽음,
        "읽기실패": 실패,
        "few_answer_max": few_max,
        "weights": dict(kin_exa.WEIGHTS),
        # 빈 결과에는 **사유가 붙는다.** 조용한 빈 목록을 내보내지 않는다.
        "warning": " / ".join(notes) if notes else None,
        "rows": 남길것,
        "history": 새기억,
    }
    path = kin_queue.save(payload)

    say("\n" + "=" * 62)
    say(f"완료! 후보 검색어 {len(keywords):,} · 모은 글 {len(전체):,} · "
        f"본문 {읽음:,}건 읽음(실패 {실패:,})")
    say(f"  오늘 답할 질문 {len(남길것):,}개 — "
        + (남길것[0]["title"][:40] if 남길것 else "없음"))
    say(f"  저장: {path}")
    for note in notes:
        say(f"  ! {note}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
