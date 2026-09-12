"""치유 마케팅 콘솔용 읽기 전용 데이터 어댑터.

원본 알고리즘과 엑셀 계약을 UI 형상으로 바꾸는 경계다. 이 파일은 점수나
추천등급을 다시 계산하지 않는다. 원본 리포트에 기록된 값을 검색·정렬·직렬화만
한다. 실측 데이터가 없으면 빈 상태를 돌려주며 예시 데이터를 대신 표시하지 않는다.
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import ast
import collections
import json
import math
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

import pandas as pd

from chiyu.paths import output_dir

ROOT = Path(__file__).resolve().parent
OUT = output_dir()

SHEETS = {
    "all": "전체키워드",
    "recommended": "추천키워드",
    "disease": "질병롱테일",
    "segment": "고객군별",
    "local": "지역·간판",
    "symptom": "증상유입",
}

SORT_COLUMNS = {
    "score": "기회점수",
    "volume": "총검색량",
    "cpc": "예상CPC",
    "keyword": "키워드",
}

def _latest_workbook() -> Path | None:
    files = [p for p in OUT.glob("키워드발굴_*.xlsx") if not p.name.startswith("~$")]
    return max(files, key=lambda p: p.stat().st_mtime) if files else None


@lru_cache(maxsize=24)
def _read_sheet(path: str, mtime_ns: int, sheet: str) -> pd.DataFrame:
    del mtime_ns  # 캐시 키에서 파일 변경을 구분하기 위한 값이다.
    with pd.ExcelFile(path) as book:
        selected = sheet if sheet in book.sheet_names else "전체키워드"
        if selected not in book.sheet_names:
            selected = "추천키워드" if "추천키워드" in book.sheet_names else book.sheet_names[0]
        return pd.read_excel(book, sheet_name=selected)


def _frame(view: str) -> tuple[pd.DataFrame, dict[str, Any]]:
    workbook = _latest_workbook()
    if workbook is None:
        return pd.DataFrame(), {
            "mode": "empty",
            "label": "실측 데이터 없음",
            "warning": "API 키를 연결한 뒤 실제 수집을 실행하세요. 예시 데이터는 표시하지 않습니다.",
            "file": None,
            "updated_at": None,
        }
    mtime = workbook.stat().st_mtime_ns
    df = _read_sheet(str(workbook), mtime, SHEETS.get(view, "전체키워드")).copy()
    # 고정 아카이브의 루트는 실측, ``demo`` 하위만 예시라는 위치 계약을 쓴다.
    # 과거 전역 ``console_meta.json`` 은 마지막 데모 실행이 루트 실측 파일과 같은
    # 이름일 때도 mode=demo로 남아 실측을 가리는 문제가 있었으므로 판정에 쓰지 않는다.
    is_demo = "demo" in {part.lower() for part in workbook.parts}
    if is_demo:
        return pd.DataFrame(), {
            "mode": "empty",
            "label": "실측 데이터 없음",
            "warning": "데모 결과는 실측 콘솔에 섞지 않습니다. 실제 수집을 실행하세요.",
            "file": None,
            "updated_at": None,
        }
    return df, {
        "mode": "live",
        "label": "실측 수집 리포트",
        "warning": "네이버 API가 만든 최신 아카이브 값을 표시합니다.",
        "file": workbook.name,
        "updated_at": datetime.fromtimestamp(workbook.stat().st_mtime).isoformat(timespec="minutes"),
    }


def _clean(value: Any) -> Any:
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    if isinstance(value, pd.Timestamp):
        return value.isoformat()
    if hasattr(value, "item"):
        try:
            return value.item()
        except (TypeError, ValueError):
            pass
    return value


def _action(row: pd.Series) -> str:
    raw = row.get("추천등급")
    grade = "" if _clean(raw) is None else str(raw)
    if grade == "S":
        return "우선 검토"
    if grade == "A":
        return "실행 후보"
    if grade in {"B", "C"}:
        return "콘텐츠 후보"
    if grade == "대형":
        return "회피 권장"
    return "근거 확인"


def _row_dict(row: pd.Series) -> dict[str, Any]:
    fields = (
        "키워드", "총검색량", "검색량비고", "PC검색량", "모바일검색량", "모바일비중",
        "경쟁정도", "노출광고수", "예상CPC", "최소노출입찰가", "검색의도",
        "매칭질병", "매칭직종", "검색표현", "기회점수", "추천등급", "콘텐츠제안",
        "발견깊이", "조회일", "제외사유", "고객군", "구분", "사무소권역",
        # 채널 배정과 괴리. 「광고로 살까 글로 먹을까」와 그 근거다.
        "채널", "채널사유", "블로그문서수", "괴리도", "사분면",
    )
    out = {key: _clean(row.get(key)) for key in fields}
    out["행동"] = _action(row)
    return out


def _channel_cap() -> int:
    """채널 배정에 쓰는 진입가 상한.

    「오늘」 화면과 같은 값을 쓴다. 화면마다 다르면 같은 검색어가 여기서는 광고,
    저기서는 콘텐츠가 된다.
    """
    try:
        book = _latest_workbook()
        stamp = f"{book}|{book.stat().st_mtime_ns}" if book else "demo"
        return int(_today_cached(stamp)["evidence"]["hidden"]["cap"])
    except Exception:  # noqa: BLE001 - 상한을 못 구해도 표는 떠야 한다
        from chiyu import adpush
        return int(adpush.bid_ceiling())


def _with_channel(df: pd.DataFrame) -> pd.DataFrame:
    """엑셀에 채널 열이 없으면 지금 붙인다. 판정에 필요한 열이 없으면 route 가
    스스로 「판정불가」를 낸다 — 없는 근거를 지어내지 않는다."""
    if df.empty or "채널" in df.columns:
        return df
    try:
        from chiyu import channel
        return channel.route(df, bid_cap=_channel_cap())
    except Exception:  # noqa: BLE001
        return df


def keyword_payload(params: dict[str, str]) -> dict[str, Any]:
    view = params.get("view", "all")
    df, source = _frame(view)
    df = _with_channel(df)
    q = params.get("q", "").strip().lower()
    if q:
        searchable = [c for c in ("키워드", "매칭질병", "매칭직종", "검색표현",
                                   "검색의도", "콘텐츠제안", "고객군", "구분") if c in df]
        mask = pd.Series(False, index=df.index)
        for column in searchable:
            mask |= df[column].fillna("").astype(str).str.lower().str.contains(q, regex=False)
        df = df[mask]

    competition = params.get("competition", "")
    if competition and competition != "all" and "경쟁정도" in df:
        df = df[df["경쟁정도"].fillna("").astype(str) == competition]
    grade = params.get("grade", "")
    if grade and grade != "all" and "추천등급" in df:
        df = df[df["추천등급"].fillna("").astype(str) == grade]

    sort_key = params.get("sort", "score")
    sort_col = SORT_COLUMNS.get(sort_key, "기회점수")
    descending = params.get("direction", "desc") != "asc"
    if sort_col in df:
        if sort_col == "키워드":
            df = df.sort_values(sort_col, ascending=not descending, na_position="last")
        else:
            numeric = pd.to_numeric(df[sort_col], errors="coerce")
            df = df.assign(_sort=numeric).sort_values("_sort", ascending=not descending,
                                                      na_position="last").drop(columns="_sort")

    total = int(len(df))
    try:
        page = max(1, int(params.get("page", "1")))
        limit = min(100, max(10, int(params.get("limit", "50"))))
    except ValueError:
        page, limit = 1, 50
    start = (page - 1) * limit
    rows = [_row_dict(row) for _, row in df.iloc[start:start + limit].iterrows()]
    return {
        "rows": rows,
        "total": total,
        "page": page,
        "limit": limit,
        "pages": max(1, math.ceil(total / limit)),
        "source": source,
        "view": view,
    }


def summary_payload() -> dict[str, Any]:
    df, source = _frame("all")
    volume = pd.to_numeric(df.get("총검색량"), errors="coerce") if "총검색량" in df else pd.Series(dtype=float)
    cpc = pd.to_numeric(df.get("예상CPC"), errors="coerce") if "예상CPC" in df else pd.Series(dtype=float)
    grades = df.get("추천등급", pd.Series("", index=df.index)).fillna("").astype(str)
    diseases = df.get("매칭질병", pd.Series("", index=df.index)).fillna("").astype(str)
    hidden = df.get("검색량비고", pd.Series("", index=df.index)).fillna("").astype(str)
    return {
        "total": int(len(df)),
        "recommended": int(grades.isin(["S", "A", "B", "C"]).sum()),
        "priority": int(grades.isin(["S", "A"]).sum()),
        "disease": int(diseases.str.strip().ne("").sum()),
        "hidden": int(hidden.str.strip().ne("").sum()),
        "measured_volume": int(volume.fillna(0).sum()),
        "median_cpc": _clean(cpc.median()) if not cpc.empty else None,
        "source": source,
    }


def _source_for(path: Path, *, label: str) -> dict[str, Any]:
    return {
        "mode": "live",
        "label": label,
        "warning": "실제 수집 산출물입니다. 화면에는 마지막 수집 시각을 함께 표시합니다.",
        "file": path.name,
        "updated_at": datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="minutes"),
    }


def _empty_source(label: str, warning: str) -> dict[str, Any]:
    return {"mode": "empty", "label": label, "warning": warning,
            "file": None, "updated_at": None}


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    return value if isinstance(value, dict) else None


def knowledge_payload() -> dict[str, Any]:
    """지식iN 3부류와 검토 전제 답변 초안을 UI 계약으로 돌려준다."""
    path = OUT / "지식iN_3부류.json"
    data = _read_json(path)
    if not data or data.get("데모"):
        return {
            "summary": {}, "overlap": [], "internal": [], "few": [], "total": [],
            "source": _empty_source(
                "지식iN 실측 없음",
                "지식iN 새로고침을 실행하거나 검색창에서 실시간 조회하세요.",
            ),
        }
    from chiyu import drafts, kin3

    def with_draft(row: dict[str, Any]) -> dict[str, Any]:
        item = dict(row)
        title = str(item.get("제목") or "")
        if item.get("비었음") and item.get("검색어"):
            item["링크"] = kin3.search_url(str(item["검색어"]))
            item["수동수집"] = True
        if title:
            item["답변초안"] = drafts.kin_answer({"q": title, "link": item.get("링크", "")})
        return item

    return {
        "summary": data.get("요약") or {},
        "overlap": [with_draft(x) for x in data.get("겹침") or []],
        "internal": [with_draft(x) for x in data.get("지식iN") or []],
        "few": [with_draft(x) for x in data.get("답변적은글") or []],
        "total": [with_draft(x) for x in data.get("통합검색") or []],
        "collected_at": data.get("수집일"),
        "source": _source_for(path, label="지식iN 실측 수집"),
    }


def performance_payload() -> dict[str, Any]:
    """데모를 실적으로 취급하지 않는 성과 요약."""
    path = OUT / "성과_추세.json"
    data = _read_json(path)
    if not data or data.get("데모"):
        return {
            "totals": {}, "daily": [], "keywords": [], "creatives": [], "warnings": [],
            "source": _empty_source(
                "광고 성과 실측 없음",
                "광고 성과 새로고침을 실행하세요. 예시 성과는 표시하지 않습니다.",
            ),
        }
    daily = data.get("일별") or []
    totals = {key: sum(int(row.get(key) or 0) for row in daily)
              for key in ("노출수", "클릭수", "광고비")}
    totals["클릭률"] = round(totals["클릭수"] / totals["노출수"] * 100, 2) if totals["노출수"] else None
    totals["클릭당비용"] = round(totals["광고비"] / totals["클릭수"]) if totals["클릭수"] else None
    keywords = sorted(data.get("검색어") or [],
                      key=lambda row: (int(row.get("클릭수") or 0), int(row.get("광고비") or 0)),
                      reverse=True)
    return {
        "totals": totals,
        "period": data.get("기간") or {},
        "daily": daily,
        "keywords": keywords,
        "creatives": data.get("소재") or [],
        "warnings": data.get("경고") or [],
        "customer_hint": ("••••" + str(data.get("customer_id") or "")[-4:]
                          if data.get("customer_id") else ""),
        "collected_at": data.get("수집일"),
        "source": _source_for(path, label="검색광고 실측 성과"),
    }


ARTIFACT_LABELS = {
    "키워드발굴_": "키워드 발굴 리포트",
    "지식iN_3부류.json": "지식iN 3부류",
    "작성지원.json": "콘텐츠·순위 지원",
    "기기별_진입가.json": "기기별 진입가",
    "성과_추세.json": "광고 성과",
    "성과_직전.json": "직전 광고 성과",
    "성과_주별.jsonl": "주별 성과 이력",
    "광고등록_로그.jsonl": "광고 실행 감사 로그",
    "대시보드설정.json": "자동 갱신 설정",
}


def _artifact_label(path: Path) -> str:
    for key, label in ARTIFACT_LABELS.items():
        if path.name == key or path.name.startswith(key):
            return label
    return "분석 산출물"


def archive_payload() -> dict[str, Any]:
    OUT.mkdir(parents=True, exist_ok=True)
    files = []
    for path in sorted(
        (p for p in OUT.rglob("*") if p.is_file()),
        key=lambda p: (
            "demo" in {part.lower() for part in p.relative_to(OUT).parts},
            -p.stat().st_mtime,
        ),
    ):
        relative = path.relative_to(OUT)
        if any(part.startswith(".") for part in relative.parts):
            continue
        scope = "demo" if "demo" in {part.lower() for part in relative.parts} else "live"
        files.append({
            "name": path.name,
            "label": _artifact_label(path),
            "relative_path": str(relative),
            "scope": scope,
            "bytes": path.stat().st_size,
            "updated_at": datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="minutes"),
        })
    return {
        "path": str(OUT),
        "files": files,
        "live_count": sum(item["scope"] == "live" for item in files),
        "demo_count": sum(item["scope"] == "demo" for item in files),
        "contract": "이 경로가 앱 업데이트와 관계없이 유지되는 단일 데이터 정본입니다.",
    }


def live_keyword_search(query: str) -> dict[str, Any]:
    query = str(query or "").strip()
    if not 1 <= len(query) <= 100:
        raise ValueError("실시간 조회할 키워드를 1~100자로 입력하세요.")
    from chiyu.api import NaverAdsClient
    from chiyu.config import Settings

    client = NaverAdsClient(Settings.load())
    rows = client.related_keywords([query])
    rows.sort(key=lambda row: int(row.get("총검색량") or 0), reverse=True)
    rows = rows[:50]
    keywords = [str(row.get("키워드") or "") for row in rows]
    bids = client.exposure_minimum_bid(keywords, device="MOBILE", period="MONTH") if keywords else {}
    for row in rows:
        row["최소노출입찰가"] = bids.get(str(row.get("키워드") or ""))
    return {
        "query": query,
        "rows": rows,
        "total": len(rows),
        "calls": client.call_count,
        "source": {
            "mode": "realtime", "label": "네이버 검색광고 실시간 조회",
            "warning": "저장된 리포트가 아니라 방금 공식 API에서 받은 값입니다.",
            "file": None, "updated_at": datetime.now().isoformat(timespec="minutes"),
        },
    }


def live_knowledge_search(query: str) -> dict[str, Any]:
    query = str(query or "").strip()
    if not 1 <= len(query) <= 100:
        raise ValueError("지식iN 검색어를 1~100자로 입력하세요.")
    from chiyu import drafts, kin3
    from chiyu.naverhub import NaverHubClient

    client = NaverHubClient.from_env()
    payload = client.search("kin", query, display=50, sort="sim")
    counts: collections.Counter[str] = collections.Counter()
    meta: dict[str, dict[str, Any]] = {}
    order = []
    for item in payload.get("items") or []:
        doc_id = kin3._docid(item.get("link", ""))
        if not doc_id:
            continue
        counts[doc_id] += 1
        if doc_id not in meta:
            row = {
                "docId": doc_id,
                "검색어": query,
                "제목": kin3._strip(item.get("title", "")),
                "링크": kin3._clean(item.get("link", "")),
            }
            meta[doc_id] = row
            order.append(doc_id)
    rows = []
    for doc_id in order:
        row = {**meta[doc_id], "답변수": counts[doc_id], "답변적음": counts[doc_id] <= 2}
        row["답변초안"] = drafts.kin_answer({"q": row["제목"], "link": row["링크"]})
        rows.append(row)
    return {
        "query": query,
        "rows": rows,
        "total": int(payload.get("total") or 0),
        "returned": len(rows),
        "calls": client.calls,
        "source": {
            "mode": "realtime", "label": "네이버 API HUB 지식iN 실시간 조회",
            "warning": "답변 수는 조회 창에서 같은 문서가 반복된 횟수라 하한입니다.",
            "file": None, "updated_at": datetime.now().isoformat(timespec="minutes"),
        },
    }


def ad_copy_payload(items: list[dict[str, Any]]) -> dict[str, Any]:
    from chiyu import adcopy

    out = []
    for item in (items or [])[:20]:
        draft = adcopy.build(item)
        out.append({
            "키워드": draft["키워드"],
            "제목": draft["제목"],
            "설명": draft["설명"],
            "경고": draft["경고"],
        })
    return {"items": out, "limits": adcopy.limits()}


CATEGORY = {
    "수집·확장": {"auth", "api", "naverhub", "config", "seeds", "expand", "mock", "pipeline"},
    "평가·리포트": {"analyze", "scoring", "history", "report", "frames"},
    "시장·고객군": {"axes", "season", "segments", "divergence", "vocabmine"},
    "콘텐츠·상담": {"content", "drafts", "kin3", "actions", "bridge"},
    "광고 선별": {"adscore", "adpick", "adresolve", "hidden", "bidcurve", "bidfloor",
                  "pagebid", "devsplit", "devview"},
    "광고 운영": {"adops", "channel", "wallet", "ladder", "decisions", "scout", "daypart"},
    "광고 실행": {"adcopy", "adcreative", "adpush", "adpause"},
    "성과·화면": {"performance", "perfdemo", "perfview", "perfchart", "opspanel"},
}

TITLES = {
    "actions": "주간 행동 추천", "adcopy": "광고 소재 계획·등록", "adcreative": "광고 문구 생성",
    "adops": "광고 운영 12기능", "adpause": "광고 중단·재개", "adpick": "광고 후보 선택",
    "adpush": "키워드 광고 안전 등록", "adresolve": "광고 대상 해석", "adscore": "광고 적합도",
    "analyze": "키워드 표 분석", "api": "네이버 광고 API", "auth": "API 요청 서명",
    "axes": "전략 축 측정", "bidcurve": "입찰가 곡선", "bidfloor": "최소 진입가",
    "bridge": "분석-실행 연결", "channel": "광고·콘텐츠 채널 배분", "config": "실행 설정",
    "content": "콘텐츠 기회", "daypart": "시간대 운영", "decisions": "오늘의 결정",
    "devsplit": "기기별 분리", "devview": "기기별 보기", "divergence": "수요·문서 괴리",
    "drafts": "콘텐츠 초안", "expand": "연관 키워드 확장", "frames": "안전한 데이터 열",
    "hidden": "검색량 미공개 구간", "history": "전월 변화", "kin3": "지식iN 3부류",
    "ladder": "예산 사다리", "mock": "격리된 데모 데이터", "naverhub": "네이버 공개 API 허브",
    "opspanel": "운영 패널", "pagebid": "페이지별 입찰", "perfchart": "성과 차트",
    "perfdemo": "성과 데모", "performance": "광고 성과 수집", "perfview": "성과 판독",
    "pipeline": "전체 분석 파이프라인", "report": "엑셀 리포트", "scoring": "기회점수·등급",
    "scout": "생활어 정찰", "season": "계절성", "seeds": "시드 생성",
    "segments": "고객군 분류", "vocabmine": "공공데이터 용어 발굴", "wallet": "예산 지갑 분리",
}


def _module_doc(path: Path) -> str:
    try:
        doc = ast.get_docstring(ast.parse(path.read_text(encoding="utf-8"))) or ""
    except (SyntaxError, UnicodeError, OSError):
        return "모듈 설명을 읽지 못했습니다."
    first = doc.strip().split("\n\n", 1)[0].replace("\n", " ")
    return first[:180] + ("…" if len(first) > 180 else "")


def algorithm_payload() -> dict[str, Any]:
    modules = []
    assigned = set().union(*CATEGORY.values())
    for path in sorted((ROOT / "chiyu").glob("*.py")):
        if path.stem in {"__init__", "paths"}:
            continue
        category = next((name for name, names in CATEGORY.items() if path.stem in names), "기타")
        modules.append({
            "module": path.stem,
            "title": TITLES.get(path.stem, path.stem),
            "category": category,
            "description": _module_doc(path),
            "state": "보호 실행" if path.stem in {"adpush", "adpause", "adcopy"} else "이식 완료",
            "surface": "운영" if category in {"광고 운영", "광고 실행", "성과·화면"} else "분석",
        })
    return {
        "modules": modules,
        "total": len(modules),
        "categories": [{"name": name, "count": sum(m["category"] == name for m in modules)}
                       for name in CATEGORY],
        "unmapped": sorted({p.stem for p in (ROOT / "chiyu").glob("*.py")
                            if p.stem not in {"__init__", "paths"}} - assigned),
    }


# ── 오늘 ──────────────────────────────────────────────────────────────────
# 노무사가 매일 10초 보는 화면. 「결정할 것만, 숫자는 적게」가 규칙이라
# 분석 탭과 정반대다(build_ops.py 머리말).
#
# 계산은 build_ops.compute() 한 곳에서만 한다. 여기서 다시 세면 같은 키워드의
# 등급이 화면마다 달라진다.


def _card_dict(card: dict) -> dict[str, Any]:
    """결정 카드를 화면이 쓸 모양으로. 값은 손대지 않고 이름만 영문으로 바꾼다.

    옵션의 `예산초과`·`추천` 을 화면까지 넘긴다. 예전에는 표시 문자열만 넘겨서
    화면이 「⚠️ 예산 초과」 라는 **글자를 찾아** 위험을 판정해야 했다 — 문구가
    바뀌면 조용히 못 찾는다. 판정은 그것을 계산한 쪽(bidcurve)이 한다.
    """
    추천 = card.get("추천")
    return {
        "title": card.get("제목", ""),
        "detail": card.get("설명", ""),
        "examples": [str(x) for x in (card.get("예시") or [])][:3],
        "options": [{
            # label 은 꼬리까지 붙은 완성 문장(MCP·리포트가 읽는다).
            # 화면은 text + tags 로 그린다 — 꼬리를 뱃지로 내기 위해서다.
            "label": o.get("표시", ""),
            "text": o.get("본문") or o.get("표시", ""),
            "tags": [str(t) for t in (o.get("꼬리") or [])],
            "value": o.get("값"),
            "over": bool(o.get("예산초과")),
            # 추천이 없는 카드(브릿지·정찰 등)에서는 아무 칸도 추천이 아니다.
            "recommended": 추천 is not None and o.get("값") == 추천,
        } for o in (card.get("옵션") or [])],
        "limit": card.get("한계", ""),
        "auto": bool(card.get("자동")),
    }


@lru_cache(maxsize=2)
def _today_cached(stamp: str) -> dict[str, Any]:
    import build_ops
    from chiyu import daypart, ladder

    data = build_ops.compute()
    deck = data["deck"]
    hidden_table = data["t_hidden"]
    return {
        "demo": data["is_demo"],
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        # 상담 건수를 0 으로 넘기지 않는다. 광고로 들어온 상담을 세는 수단이
        # 아직 없어서 «모른다» 인데, 0 으로 적으면 «광고가 헛돌았다» 로 읽힌다.
        "line": ladder.as_line(data["st"], data["month_spend"], None),
        "step": data["st"].get("단계"),
        "cards": [_card_dict(c) for c in deck.오늘 if c.get("가능")],
        "deferred": len(deck.미룸),
        "warnings": list(deck.경고),
        "evidence": {
            "hidden": {
                "count": int(len(hidden_table)),
                "month_cost": int(hidden_table["월최대비용"].sum()) if not hidden_table.empty else 0,
                "cap": int(data["cap"]),
            },
            "channel": {str(k): int(v) for k, v in data["ch"].items()},
            "wallet": {str(k): int(v) for k, v in data["wal"].items()},
            "bridge": {"mapped": int(len(data["mapping"])), "candidates": int(len(data["ad_b"]))},
            "scout": {"ready": bool(data["scout_ok"]), "reason": data["scout_why"]},
            "daypart": list(daypart.warn(data["empty_dp"])),
        },
    }


def today_payload() -> dict[str, Any]:
    """계산이 무거워 산출물이 바뀔 때만 다시 돈다."""
    book = _latest_workbook()
    stamp = f"{book}|{book.stat().st_mtime_ns}" if book else "demo"
    try:
        return _today_cached(stamp)
    except Exception as error:  # noqa: BLE001 - 첫 화면이 오류로 비면 안 된다
        return {
            "demo": True, "cards": [], "deferred": 0, "warnings": [],
            "line": "오늘 화면을 준비하지 못했습니다.",
            "error": f"{type(error).__name__}: {error}",
            "generated_at": datetime.now().isoformat(timespec="seconds"),
        }


def channel_payload(limit: int = 20) -> dict[str, Any]:
    """채널 배정 — 이 검색어를 광고로 살 것인가, 글로 먹을 것인가."""
    from chiyu import channel

    df, source = _frame("all")
    routed = _with_channel(df)
    if routed.empty or "채널" not in routed.columns:
        return {"summary": {}, "ad": [], "content": [], "source": source,
                "limits": channel.limits(), "cap": _channel_cap()}
    return {
        "summary": {str(k): int(v) for k, v in channel.summary(routed).items()},
        "cap": _channel_cap(),
        "ad": [_row_dict(r) for _, r in channel.ad_targets(routed).head(limit).iterrows()],
        "content": [_row_dict(r) for _, r in channel.content_targets(routed).head(limit).iterrows()],
        "source": source,
        "limits": channel.limits(),
    }


def content_payload(limit: int = 20) -> dict[str, Any]:
    """글로 먹을 검색어. 광고비가 들지 않는 쪽이다."""
    data = channel_payload(limit)
    rows = data.get("content", [])
    return {
        "rows": rows,
        "count": len(rows),
        "summary": data.get("summary", {}),
        "source": data.get("source"),
        "note": "채널이 「콘텐츠」 또는 「광고+콘텐츠」인 검색어입니다. 계절 캘린더는 "
                "데이터랩 수집 결과가 있을 때만 붙습니다.",
    }


def _fit(x, y):
    """최소제곱 직선 — 기울기·절편·결정계수·기울기 p값(표본이 커서 정규근사)."""
    import numpy as np
    n = int(len(x))
    if n < 3 or float(np.var(x)) == 0.0:
        return None
    slope, intercept = np.polyfit(x, y, 1)
    pred = intercept + slope * x
    sse = float(((y - pred) ** 2).sum())
    sst = float(((y - y.mean()) ** 2).sum())
    r2 = 1.0 - sse / sst if sst else 1.0
    se = (sse / (n - 2)) ** 0.5 / (float(((x - x.mean()) ** 2).sum()) ** 0.5)
    z = float(slope) / se if se else float("inf")
    from math import erf, sqrt
    p = max(0.0, min(1.0, 1 - erf(abs(z) / sqrt(2)))) if se else 0.0
    return {"n": n, "slope": float(slope), "intercept": float(intercept), "r2": r2, "slope_se": se, "p": p}


def stats_payload() -> dict[str, Any]:
    """키워드 자료의 통계. 화면이 분포·구성비·회귀·거품그림을 그릴 재료만 낸다.

    검색량이 가려진 검색어(«10회 미만»)는 0 이 아니라 «모름» 이다. 회귀에 넣지 않고
    분포에서는 따로 한 칸으로 센다. 예상CPC 는 네이버 추정값이라 실제 입찰가와 자릿수가
    다를 수 있다(#070 — 실측 대비 중앙값 214배). 그 사실을 함께 돌려준다.
    """
    import numpy as np
    book = _latest_workbook()
    if not book:
        return {"available": False, "reason": "아직 수집한 키워드 파일이 없습니다. 「키워드 분석」에서 수집을 한 번 돌리면 채워집니다."}
    df = _read_sheet(str(book), book.stat().st_mtime_ns, "전체키워드")
    total = int(len(df))
    hidden_mask = df["검색량비고"].fillna("").astype(str).str.strip().ne("") if "검색량비고" in df else pd.Series(False, index=df.index)
    volume = pd.to_numeric(df.get("총검색량"), errors="coerce")
    measured = df[~hidden_mask & volume.gt(0)].copy()
    measured["_v"] = pd.to_numeric(measured["총검색량"], errors="coerce")

    edges = [10, 30, 100, 300, 1000, 3000]
    labels = ["10~29", "30~99", "100~299", "300~999", "1,000~2,999", "3,000 이상"]
    bins = [{"label": "10회 미만(미공개)", "count": int(hidden_mask.sum()), "hidden": True}]
    for index, low in enumerate(edges):
        high = edges[index + 1] if index + 1 < len(edges) else None
        mask = measured["_v"].ge(low) & (measured["_v"].lt(high) if high else True)
        bins.append({"label": labels[index], "count": int(mask.sum()), "volume": int(measured.loc[mask, "_v"].sum())})

    competition = []
    comp = df.get("경쟁정도", pd.Series("", index=df.index)).fillna("미상").astype(str)
    for name in ["낮음", "중간", "높음"]:
        mask = comp.eq(name)
        competition.append({"label": name, "count": int(mask.sum()), "volume": int(volume[mask & ~hidden_mask].fillna(0).sum())})

    # 회귀 ① — 검색량(로그)이 클수록 광고가 몇 개나 붙나. 실측끼리의 관계다.
    depth = pd.to_numeric(measured.get("노출광고수"), errors="coerce")
    ok = depth.notna() & measured["_v"].notna()
    x = np.log10(measured.loc[ok, "_v"].to_numpy(dtype=float))
    y = depth[ok].to_numpy(dtype=float)
    depth_fit = _fit(x, y)
    rng = np.random.default_rng(7)
    take = rng.choice(len(x), size=min(500, len(x)), replace=False) if len(x) else []
    depth_points = [[round(float(x[i]), 3), float(y[i])] for i in take]

    # 회귀 ② — 네이버 추정 클릭비용(로그) ~ 검색량(로그). 추정값끼리라 «시장 가격 구조» 로만 읽는다.
    cpc = pd.to_numeric(measured.get("예상CPC"), errors="coerce")
    okc = cpc.gt(0) & measured["_v"].gt(0)
    xc = np.log10(measured.loc[okc, "_v"].to_numpy(dtype=float))
    yc = np.log10(cpc[okc].to_numpy(dtype=float))
    cpc_fit = _fit(xc, yc)
    cpc_points = [[round(float(a), 3), round(float(b), 3)] for a, b in zip(xc, yc)]

    # 질병·증상군 거품그림 — 수요(검색량 합)·경쟁(높음 비율)·크기(검색어 수)
    groups = []
    disease = df.get("매칭질병", pd.Series("", index=df.index)).fillna("").astype(str).str.strip()
    frame = pd.DataFrame({"g": disease, "v": volume.where(~hidden_mask), "hidden": hidden_mask, "high": comp.eq("높음")})
    frame = frame[frame["g"].ne("")]
    for name, part in frame.groupby("g"):
        groups.append({
            "label": str(name), "keywords": int(len(part)), "volume": int(part["v"].fillna(0).sum()),
            "hidden_share": float(part["hidden"].mean()), "high_share": float(part["high"].mean()),
        })
    groups.sort(key=lambda row: row["volume"], reverse=True)

    dates = df.get("조회일")
    return {
        "available": True,
        "source": {"file": book.name, "collected": str(dates.dropna().astype(str).max()) if dates is not None and dates.notna().any() else None},
        "total": total, "hidden": int(hidden_mask.sum()), "measured": int(len(measured)),
        "volume_bins": bins, "competition": competition,
        "depth_fit": depth_fit, "depth_points": depth_points,
        "cpc_fit": cpc_fit, "cpc_points": cpc_points,
        "cpc_note": "예상CPC 는 네이버 추정값입니다. 사무소 실계정 대조에서 실제 입찰가가 중앙값 214배 낮았습니다(#070).",
        "groups": groups[:18],
    }

