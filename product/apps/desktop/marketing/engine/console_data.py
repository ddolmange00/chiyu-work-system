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
import threading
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
# 계약 §14.4 — 화면이 「어느 폴더의 어느 파일인가」를 각주에 적을 수 있게
# 모든 `source` 에 아카이브 폴더의 **절대경로**를 싣는다. 파일 이름만으로는
# 사무소가 그 파일을 찾아갈 수 없다(설치본의 아카이브는 문서 폴더 밑이다).
ARCHIVE = str(OUT.resolve())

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

# ── 동봉 데이터셋 (2026-09-13, 대표님 "산재 키워드를 미리 데이터셋으로 설치파일에 넣어라") ──
#
# 🔴 전수 발굴(20분·호출 1,562회)을 **사무소마다 처음 한 번씩 다시 하지 않는다.**
#    저장소가 발굴표 원본(`dataset/키워드발굴_YYYY-MM-DD.xlsx`)을 품고 설치본에 그대로
#    실린다(`package-windows.ps1` 이 engine 폴더를 통째로 복사한다). 아카이브에 발굴표가
#    없으면 엔진이 이것을 **심는다**(`serve.seed_workbook`). 그 뒤는 여느 발굴표와 같다 —
#    등급 S·A 값은 `keywords_daily` 가 매일 덮고, 전수 발굴은 `keywords_days` 마다 새 표를 만든다.
#    갱신 절차 = 전수 발굴 결과를 이 폴더에 넣고 옛 파일을 지운다(파일 이름의 날짜가 기준일).
DATASET_DIR = ROOT / "dataset"


def dataset_workbooks() -> list[Path]:
    """동봉된 발굴표. 이름의 날짜순(오래된 → 새것). 깨진 파일은 뺀다(`_workbook_candidates` 와 같은 규칙)."""
    found: list[Path] = []
    for path in DATASET_DIR.glob("키워드발굴_[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].xlsx"):
        try:
            if path.stat().st_size < 4096:
                continue
            with path.open("rb") as handle:
                if handle.read(2) != b"PK":
                    continue
        except OSError:
            continue
        found.append(path)
    return sorted(found, key=lambda p: p.name)


def bundled_dataset(workbook: Path | None) -> str | None:
    """이 발굴표가 동봉본 그대로면 기준일(`YYYY-MM-DD`)을, 아니면 None.

    이름과 크기가 같으면 같은 파일로 본다 — 사무소 계정으로 전수 발굴을 하면 그날 날짜의
    **새 이름**으로 저장되므로 동봉본과 겹치지 않는다.
    """
    if workbook is None:
        return None
    for path in dataset_workbooks():
        try:
            if path.name == workbook.name and path.stat().st_size == workbook.stat().st_size:
                return path.stem.split("_", 1)[1]
        except OSError:
            continue
    return None


def _workbook_candidates() -> list[Path]:
    """읽을 수 있는 키워드 워크북을 오래된 순으로. 임시 파일(`~$`)과 **깨진 파일**은 뺀다.

    실측(2026-09-13): 1바이트짜리 `키워드발굴_*.xlsx` 하나가 최신으로 잡히자 모든 화면이
    「Excel file format cannot be determined」로 죽었다. xlsx 는 zip 이라 머리 두 바이트가 `PK` 다 —
    그것도 아니거나 4KB 미만이면 워크북이 아니다.
    """
    found: list[Path] = []
    for path in OUT.glob("키워드발굴_*.xlsx"):
        if path.name.startswith("~$"):
            continue
        try:
            if path.stat().st_size < 4096:
                continue
            with path.open("rb") as handle:
                if handle.read(2) != b"PK":
                    continue
        except OSError:
            continue
        found.append(path)
    return sorted(found, key=lambda p: p.stat().st_mtime)


def _latest_workbook() -> Path | None:
    files = _workbook_candidates()
    return files[-1] if files else None


@lru_cache(maxsize=24)
def _read_sheet(path: str, mtime_ns: int, sheet: str) -> pd.DataFrame:
    del mtime_ns  # 캐시 키에서 파일 변경을 구분하기 위한 값이다.
    with pd.ExcelFile(path) as book:
        selected = sheet if sheet in book.sheet_names else "전체키워드"
        if selected not in book.sheet_names:
            selected = "추천키워드" if "추천키워드" in book.sheet_names else book.sheet_names[0]
        return pd.read_excel(book, sheet_name=selected)


# ── 관련성을 **읽을 때 다시** 잰다 ─────────────────────────────────────
#
# 🔴 왜 (2026-09-21, 대표님 지시 — 「거르는 걸 앱에서 자동으로」).
#    워크북의 `제외사유` 는 **수집할 때의** 규칙으로 적힌다. 그런데 전수 발굴은
#    7일에 한 번이라, 제외어(`data/stopwords.txt`·`other_work.txt`)를 고쳐도
#    다음 발굴까지 화면에 「직장내괴롭힘노무사」가 계속 남았다.
#    그래서 `_apply_daily` 와 같은 방식으로 **읽을 때 덮는다** — 워크북은 고쳐 쓰지
#    않고, 지금 규칙(`scoring.classify`)이 빼라고 하는 줄에만 사유를 붙인다.
#
#    ⚠️ **더 거르기만 한다.** 수집 때 빠진 줄을 되살리지는 않는다 — 되살림은
#       검색량·진입가가 없는 줄을 들이는 일이라 다음 발굴에 맡긴다.
def _vocab_stamp() -> int:
    from chiyu.config import DATA_DIR

    stamps = [p.stat().st_mtime_ns for p in Path(DATA_DIR).glob("*.txt")]
    return max(stamps) if stamps else 0


@lru_cache(maxsize=16)
def _newly_excluded(path: str, mtime_ns: int, sheet: str, vocab_stamp: int) -> dict[str, str]:
    """수집 때는 통과했지만 **지금 규칙으로는** 빠지는 검색어 → 사유."""
    del vocab_stamp  # 사전 파일이 바뀌면 다시 재도록 캐시 키에만 쓴다
    from chiyu import scoring
    from chiyu.seeds import Vocabulary

    df = _read_sheet(path, mtime_ns, sheet)
    if "키워드" not in df.columns or "제외사유" not in df.columns:
        return {}
    vocab = Vocabulary.load()
    out: dict[str, str] = {}
    for keyword, reason in zip(df["키워드"].astype(str).str.strip(), df["제외사유"]):
        if _clean(reason) not in (None, "") or not keyword:
            continue
        judged = scoring.classify(keyword, vocab)
        if not judged.relevant:
            out[keyword] = judged.reason
    return out


LOW_RELEVANCE = "산재 연관성 낮음"


@lru_cache(maxsize=8)
def _newly_included(path: str, mtime_ns: int, sheet: str, vocab_stamp: int) -> frozenset[str]:
    """수집 때 「산재 연관성 낮음」으로 빠졌지만 **지금 규칙으로는** 산재 관련인 검색어.

    🔴 왜 (2026-09-28). 판정 규칙을 고쳐도(「난청노무사」·「난청보상」 — 짧은 질병명 +
       노무사·보상) 워크북에는 옛 판정이 적혀 있어, 다음 전수 발굴(20분)까지 화면·등록에서
       계속 빠졌다. 더 빼는 쪽(`_newly_excluded`)만 즉시 반영하던 것을 **풀리는 쪽도** 반영한다.
       제외어·산재 밖 노무 업무로 빠진 줄은 건드리지 않는다 — 「연관성 낮음」만 다시 본다.
    """
    del vocab_stamp
    from chiyu import scoring
    from chiyu.seeds import Vocabulary

    df = _read_sheet(path, mtime_ns, sheet)
    if "키워드" not in df.columns or "제외사유" not in df.columns:
        return frozenset()
    vocab = Vocabulary.load()
    out = set()
    for keyword, reason in zip(df["키워드"].astype(str).str.strip(), df["제외사유"]):
        if not keyword or str(_clean(reason) or "") != LOW_RELEVANCE:
            continue
        if scoring.classify(keyword, vocab).relevant:
            out.add(keyword)
    return frozenset(out)


def _apply_relevance(df: pd.DataFrame, path: Path, sheet: str) -> int:
    """지금 규칙으로 판정을 다시 적용한다 — 빠지는 줄에는 `제외사유` 를 붙이고,
    「산재 연관성 낮음」이었는데 지금은 관련인 줄은 사유를 지운다. 붙인 줄 수를 돌려준다.

    ⚠️ `df` 는 `_frame` 이 이미 복사한 것이다 — lru_cache 안의 원본을 건드리지 않는다.
    """
    if df.empty or "키워드" not in df.columns or "제외사유" not in df.columns:
        return 0
    stamp = path.stat().st_mtime_ns
    keys = df["키워드"].astype(str).str.strip()
    back = _newly_included(str(path), stamp, sheet, _vocab_stamp())
    if back:
        again = keys.isin(back)
        if again.any():
            df["제외사유"] = df["제외사유"].astype(object)
            df.loc[again, "제외사유"] = None
    hits = _newly_excluded(str(path), stamp, sheet, _vocab_stamp())
    if not hits:
        return 0
    empty = df["제외사유"].map(lambda value: _clean(value) in (None, ""))
    mask = keys.isin(hits.keys()) & empty
    if mask.any():
        df["제외사유"] = df["제외사유"].astype(object)
        df.loc[mask, "제외사유"] = keys[mask].map(hits)
    return int(mask.sum())


# 첫 진입 때 화면이 조회 대여섯 개를 한꺼번에 던진다. 스레드마다 6MB 엑셀을 따로 읽으면
# GIL 아래서 서로 밀려 45초를 넘긴다(2026-09-13 실측). 한 스레드만 읽고 나머지는 캐시를 기다린다.
_SHEET_LOCK = threading.Lock()


# ── 매일 갱신분 덮어쓰기 ────────────────────────────────────────────────
#
# 🔴 왜 워크북을 고쳐 쓰지 않나 (2026-09-13).
#    전수 발굴(20분)을 매일 돌릴 수 없어 **쓰는 검색어만** 매일 다시 잰다
#    (`run.py --daily`). 그 값을 화면에 태우는 길은 둘이었다 —
#      ① 워크북(6MB·8시트)을 다시 써서 그 열만 갈아 끼운다
#      ② 값만 따로 두고 **읽을 때 덮는다**
#    ②를 골랐다. 워크북은 화면·수집기·알림이 모두 보는 **하나뿐인 원본**인데,
#    매일 다시 쓰다가 한 번 깨지면 그날치가 아니라 전부를 잃는다. 덮어쓰기는
#    되돌릴 수 없고, 서식·시트 8개를 보존하며 다시 쓰는 비용도 크다.
#    ②는 파일 하나를 지우면 그대로 원래 값으로 돌아간다.
#
#    🔴 덮는 자리는 **`_frame` 한 곳**이다. 화면이 보는 표(추천·광고·알림·상세·
#       채널)는 전부 이 함수를 지난다 — 여기서 덮으면 소비자를 따로 고칠 일이 없고,
#       두 군데서 덮으면 같은 검색어가 화면마다 다른 진입가를 갖게 된다.
DAILY_FILE = OUT / "키워드_일일갱신.json"


@lru_cache(maxsize=2)
def _daily_rows(path: str, mtime_ns: int, book_name: str) -> dict[str, dict]:
    """일일 갱신 파일. **기준 워크북이 다르면 빈 것으로 본다.**

    전수 발굴이 새 워크북을 만들면 그 전날의 일일 갱신분은 «옛 표에 대한 값»이다.
    그것을 새 표에 덮으면 어제 값이 오늘 값 행세를 한다 — 조용히 틀린 값이 된다.
    """
    del mtime_ns
    data = _read_json(Path(path))
    if not isinstance(data, dict):
        return {}
    if str(data.get("기준파일") or "") != book_name:
        return {}
    rows = data.get("행")
    if not isinstance(rows, dict):
        return {}
    return {str(k).strip(): v for k, v in rows.items() if isinstance(v, dict)}


def _apply_daily(df: pd.DataFrame, book_name: str) -> dict[str, Any] | None:
    """일일 갱신분을 표 위에 덮는다. 덮은 내역을 돌려준다(없으면 None).

    ⚠️ `df` 는 `_frame` 이 이미 복사한 것이다 — lru_cache 안의 원본을 건드리지 않는다.
    """
    if df.empty or "키워드" not in df.columns or not DAILY_FILE.exists():
        return None
    try:
        stat = DAILY_FILE.stat()
    except OSError:
        return None
    rows = _daily_rows(str(DAILY_FILE), stat.st_mtime_ns, book_name)
    if not rows:
        return None

    keys = df["키워드"].astype(str).str.strip()
    touched = 0
    columns: list[str] = []
    for column in ("총검색량", "PC검색량", "모바일검색량", "검색량비고",
                   "경쟁정도", "노출광고수", "예상CPC", "최소노출입찰가"):
        if column not in df.columns:
            continue
        values = keys.map(lambda k, c=column: (rows.get(k) or {}).get(c))
        hit = values.notna()
        if not hit.any():
            continue
        # 🔴 열의 성질을 유지한다. 숫자 열에 문자열을 얹으면 그 뒤의 정렬·비교가
        #    조용히 문자 비교가 되어 「1,000원 < 90원」 같은 일이 생긴다.
        was = df[column].dtype
        merged = df[column].astype(object)
        merged[hit] = values[hit]
        if pd.api.types.is_numeric_dtype(was):
            merged = pd.to_numeric(merged, errors="coerce")
            if pd.api.types.is_integer_dtype(was):
                merged = merged.astype("Int64")
        df[column] = merged
        columns.append(column)
        touched = max(touched, int(hit.sum()))
    if not columns:
        return None
    return {
        "rows": touched,
        "columns": columns,
        "at": datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="minutes"),
    }


def _frame(view: str) -> tuple[pd.DataFrame, dict[str, Any]]:
    """화면이 보는 키워드 표. 계약 §14.4.

    🔴 **워크북이 있으면 「실측 데이터 없음」이 나가지 않는다** (2026-09-13).
       전에는 `_latest_workbook()` 하나만 열고, 그 파일이 안 읽히면 예외가
       그대로 올라가 화면이 통째로 죽었다. 수집이 도는 중에는 가장 새 파일이
       **쓰이는 중**일 수 있다(머리 두 바이트는 `PK` 라 후보 걸러내기를 통과하고,
       `pd.ExcelFile` 에서 깨진다). 그래서 새것부터 차례로 **읽히는 것**을 쓴다 —
       수집 중이어도 어제 워크북으로 표가 선다. 「수집 중」 표시는 `freshness`
       몫이라 여기서는 손대지 않는다.
    """
    candidates = _workbook_candidates()          # 오래된 순
    if not candidates:
        return pd.DataFrame(), {
            "mode": "empty",
            "label": "실측 데이터 없음",
            "warning": "API 키를 연결한 뒤 실제 수집을 실행하세요. 예시 데이터는 표시하지 않습니다.",
            "file": None,
            "archive": ARCHIVE,
            "updated_at": None,
        }
    # 고정 아카이브의 루트는 실측, ``demo`` 하위만 예시라는 위치 계약을 쓴다.
    # 과거 전역 ``console_meta.json`` 은 마지막 데모 실행이 루트 실측 파일과 같은
    # 이름일 때도 mode=demo로 남아 실측을 가리는 문제가 있었으므로 판정에 쓰지 않는다.
    # (후보는 모두 같은 아카이브 폴더에서 나오므로 판정은 한 번이면 된다.)
    if "demo" in {part.lower() for part in candidates[-1].parts}:
        return pd.DataFrame(), {
            "mode": "empty",
            # 「실측 데이터 없음」이라고 적지 않는다 — 워크북은 있고, 그것이
            # 예시라서 안 쓰는 것이다. 두 사정을 같은 문구로 적으면 사무소는
            # 수집이 실패한 줄 안다(§14.4).
            "label": "예시(데모) 아카이브",
            "warning": "데모 결과는 실측 콘솔에 섞지 않습니다. 실제 수집을 실행하세요.",
            "file": None,
            "archive": ARCHIVE,
            "updated_at": None,
        }

    workbook, df, 못읽음 = None, None, []
    for path in reversed(candidates):            # 새것부터
        try:
            with _SHEET_LOCK:
                df = _read_sheet(str(path), path.stat().st_mtime_ns,
                                 SHEETS.get(view, "전체키워드")).copy()
        except Exception as exc:                 # noqa: BLE001 — 사유를 그대로 싣는다
            못읽음.append(f"{path.name}({type(exc).__name__})")
            continue
        workbook = path
        break

    if workbook is None:
        return pd.DataFrame(), {
            "mode": "empty",
            "label": "워크북을 읽지 못했습니다",
            "warning": ("아카이브에 워크북이 " + f"{len(candidates)}개 있지만 모두 열리지 않습니다: "
                        + ", ".join(못읽음[:3])
                        + ". 수집이 도는 중이면 끝난 뒤 다시 열립니다."),
            "file": None,
            "archive": ARCHIVE,
            "updated_at": None,
        }

    rechecked = _apply_relevance(df, workbook, SHEETS.get(view, "전체키워드"))
    daily = _apply_daily(df, workbook.name)
    source = {
        "mode": "live",
        "label": "실측 수집 리포트",
        "warning": "네이버 API가 만든 최신 아카이브 값을 표시합니다.",
        "file": workbook.name,
        # 계약 §14.4 — 어느 폴더의 어느 파일인지 표 각주에 적을 수 있게.
        "archive": ARCHIVE,
        "updated_at": datetime.fromtimestamp(workbook.stat().st_mtime).isoformat(timespec="minutes"),
    }
    if 못읽음:
        # 더 새 파일이 있는데 못 읽었다면 **그 사실을 말한다.** 날짜만 보고
        # 「최신인데 왜 어제 값이지」를 혼자 추측하게 두지 않는다.
        source["warning"] = (f"더 새 워크북 {len(못읽음)}개를 읽지 못해 "
                             f"{workbook.name} 으로 표시합니다: " + ", ".join(못읽음[:3]))
        source["unreadable"] = 못읽음
    bundled = bundled_dataset(workbook)
    if bundled:
        # 🔴 동봉본은 **동봉본이라고 말한다.** 값은 동봉 시점(기준일) 것이다 — 「실측 수집
        #    리포트」라 적으면 사무소는 오늘 계정으로 잰 값으로 읽는다.
        source["label"] = f"동봉 데이터셋 {bundled} 기준"
        source["warning"] = (f"설치본에 동봉된 발굴표({bundled})입니다. 등급 S·A 검색어의 진입가·검색량은 "
                             "매일 갱신되고, 전수 발굴은 설정한 주기마다 사무소 계정으로 다시 합니다.")
        source["dataset_date"] = bundled
    if rechecked:
        # 🔴 걸렀으면 **걸렀다고 말한다** — 워크북에는 남아 있는데 화면에서 빠진 줄이다.
        source["rechecked"] = rechecked
    if daily:
        # 🔴 덮었으면 **덮었다고 말한다.** 표의 진입가가 워크북 날짜보다 새것인데
        #    화면이 워크북 날짜만 보여 주면, 사무소는 오늘 값을 보고 「닷새 묵은
        #    값」이라 읽는다.
        source["daily_at"] = daily["at"]
        source["daily_rows"] = daily["rows"]
        source["daily_columns"] = daily["columns"]
    return df, source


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

    # 🔴 산재와 무관한 줄을 기본으로 숨긴다 (2026-09-20).
    #    엔진은 이미 `제외사유` 에 「산재 연관성 낮음」을 적어 두는데 이 표가 그것을
    #    보지 않았다. 실측 26,093행 중 **24,277행(93%)**이 그런 줄이고, 점수는
    #    관련성과 무관하게 매겨지므로 「곽생로산후조리원 62.5점」이 상위를 점령했다.
    #    지우지는 않는다 — `relevance=all` 로 볼 수 있다(무엇이 왜 빠졌는지 확인용).
    relevance = str(params.get("relevance") or "relevant").strip().lower()
    excluded_total = 0
    if "제외사유" in df:
        reason = df["제외사유"].fillna("").astype(str).str.strip()
        excluded_total = int((reason != "").sum())
        if relevance != "all":
            df = df[reason == ""]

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
        # 「무엇을 숨겼나」를 화면이 말할 수 있어야 한다 — 안 적으면 사무소는
        # 수집이 덜 된 것으로 읽는다.
        "relevance": relevance,
        "excluded": excluded_total,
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
        # 계약 §14.4 — 파일이 **어느 폴더에 있는지**까지 실어 보낸다.
        "archive": str(path.parent.resolve()),
        "updated_at": datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="minutes"),
    }


def _empty_source(label: str, warning: str) -> dict[str, Any]:
    return {"mode": "empty", "label": label, "warning": warning,
            "file": None, "archive": ARCHIVE, "updated_at": None}


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    return value if isinstance(value, dict) else None


def _kin_search_facts() -> dict[str, Any]:
    """지식iN 화면에 덧붙일 두 가지(2026-10-13 대표님 지시). **파일만 읽는다** — 네트워크 없음.

    `search_api`  검색어별 «지식iN 검색 결과 N건»·상위 글(`지식iN_검색API.json`, 공식 검색 API).
                  키가 없으면 `키없음`·`사유` 가 오고 숫자는 지어내지 않는다.
    `total_auto`  통합검색 첫 페이지 자동 수집의 오늘 상태(`지식iN_통합검색_자동상태.json`) —
                  몇 개 받았나·막혔나·언제. 한 번도 안 돌았으면 None.
    """
    from chiyu import kin3, kin_search_api

    picked = _read_json(OUT / "지식iN_3부류.json") or {}
    order = [str(p.get("검색어") or "") for p in (picked.get("검색어") or []) if isinstance(p, dict)]
    try:
        api = kin_search_api.facts(order or None)
    except Exception as exc:  # noqa: BLE001 — 덤 자료라 화면 전체를 막지 않는다
        api = {"available": False, "키없음": False, "사유": f"{type(exc).__name__}: {exc}",
               "수집일": None, "검색어별": []}
    status = kin3.load_auto_status()
    auto = None
    if status:
        auto = {key: status.get(key) for key in (
            "날짜", "끝", "켜짐", "상한", "대상", "fetched", "saved", "empty", "kept",
            "skipped", "blocked", "reason", "stopped_at")}
        auto["오늘"] = str(status.get("날짜") or "") == datetime.now().date().isoformat()
    return {"search_api": api, "total_auto": auto}


def knowledge_payload() -> dict[str, Any]:
    """지식iN 3부류와 검토 전제 답변 초안을 UI 계약으로 돌려준다."""
    path = OUT / "지식iN_3부류.json"
    data = _read_json(path)
    if not data or data.get("데모"):
        return {
            "summary": {}, "overlap": [], "internal": [], "few": [], "total": [],
            **_kin_search_facts(),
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
            # 「지식iN 칸 없음」(자동으로 받아 확인함)도 사람이 눌러 볼 수 있게 통합검색 주소를 단다.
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
        **_kin_search_facts(),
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


# ── 키워드 한 장 보고서 ──────────────────────────────────────────
#
# 화면이 검색어 하나를 주면 「이걸 사도 되나」에 필요한 것만 한 장으로 낸다.
#
# 🔴 **순서가 규칙이다.** 저장된 수집물(엑셀·기기별 JSON·지식iN)을 먼저 읽는다.
#    그것으로 채워지지 않는 칸만 네이버에 묻는다. 이유 둘 —
#      ① 저장물은 공짜고 즉시다. 이미 받아 둔 값을 다시 사지 않는다.
#      ② 네이버 API 는 호출 수에 제한이 있다. 하루 상한을 사무소가 정한다.
#
# 🔴 **모르는 칸은 비운다.** 70원(FLOOR)은 「싸다」가 아니라 「네이버가 값을 모른다」다.
#    진입가로 막차가를 대신 채우지 않는다 — 둘은 다른 질문의 답이다(`pagebid` 참조).

KEYWORD_CACHE_FILE = OUT / "키워드보고서_보관.json"


def _report_cache() -> dict[str, Any]:
    return _read_json(KEYWORD_CACHE_FILE) or {"items": {}, "lookups": {}}


def _save_report_cache(cache: dict[str, Any]) -> None:
    try:
        KEYWORD_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        KEYWORD_CACHE_FILE.write_text(json.dumps(cache, ensure_ascii=False, indent=1), encoding="utf-8")
    except OSError:
        pass          # 보관은 편의다. 못 써도 보고서는 나와야 한다.


def _remember_lookup(cache: dict[str, Any], cache_key: str, row: dict[str, Any],
                     today: str, used_today: int, *, count: bool = True) -> None:
    """방금 산 값을 보관하고 **오늘 조회 수를 하나 올린다**.

    🔴 한 장 보고서와 팝업 상세가 **같은 통로**를 쓴다. 카운터를 따로 두면
       사무소가 정한 「하루 조회 상한」이 실제로는 두 배가 된다.

    Args:
        count: 하루 조회 상한에 셀 것인가. **검색광고 API 호출만 센다** —
            상한은 그 서비스의 호출 한도를 지키려고 둔 것이다. 데이터랩은
            다른 서비스(API HUB)라 같은 카운터로 세면 검색광고를 쓰지도 않고
            상한에 닿는다. 보관은 같은 파일을 쓰되 세지만 않는다.
    """
    cache.setdefault("items", {})[cache_key] = {
        "row": row, "saved_at": datetime.now().isoformat(timespec="minutes")}
    if count:
        cache.setdefault("lookups", {})[today] = used_today + 1
    # 보관은 최근 300건만 둔다. 파일이 끝없이 자라지 않게 한다.
    items = cache["items"]
    if len(items) > 300:
        for key in sorted(items, key=lambda k: str(items[k].get("saved_at") or ""))[:len(items) - 300]:
            items.pop(key, None)
    _save_report_cache(cache)


def _fresh(saved_at: str, hours: int) -> bool:
    try:
        then = datetime.fromisoformat(str(saved_at))
    except (TypeError, ValueError):
        return False
    return (datetime.now() - then).total_seconds() < hours * 3600


def _device_row(keyword: str) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """저장된 기기별 진입가에서 이 검색어 한 줄. 없으면 (None, 출처)."""
    data = _read_json(OUT / "기기별_진입가.json")
    if not data:
        return None, _empty_source("기기별 값 없음", "기기별 진입가 수집을 한 번 실행하면 채워집니다.")
    for row in data.get("검색어") or []:
        if str(row.get("키워드") or "").strip() == keyword:
            return row, {
                "mode": "live", "label": "저장된 기기별 진입가",
                "warning": "수집 시점의 값입니다. 경매가 움직이면 달라집니다.",
                "file": "기기별_진입가.json", "archive": ARCHIVE,
                "updated_at": data.get("수집일"),
            }
    return None, _empty_source("이 검색어의 기기별 값 없음", "수집 대상에 없던 검색어입니다.")


def _stored_row(keyword: str) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """저장된 키워드 리포트에서 이 검색어 한 줄."""
    df, source = _frame("all")
    if df.empty or "키워드" not in df:
        return None, source
    hit = df[df["키워드"].astype(str).str.strip() == keyword]
    if hit.empty:
        return None, source
    return _row_dict(hit.iloc[0]), source


def _kin_row(keyword: str) -> dict[str, Any] | None:
    """저장된 지식iN 3부류에서 이 검색어에 걸린 것. 없으면 None."""
    data = _read_json(OUT / "지식iN_3부류.json")
    if not data or data.get("데모"):
        return None
    few = [x for x in (data.get("답변적은글") or []) if str(x.get("검색어") or "") == keyword]
    top = [x for x in (data.get("통합검색") or []) if str(x.get("검색어") or "") == keyword]
    kin = [x for x in (data.get("지식iN") or []) if str(x.get("검색어") or "") == keyword]
    if not (few or top or kin):
        return None
    return {
        "답변적은글": len(few), "통합검색노출": len(top), "지식iN노출": len(kin),
        "예시": [str(x.get("제목") or "") for x in (few or top or kin)[:3]],
        "수집일": data.get("수집일"),
    }


def _season_row(keyword: str) -> dict[str, Any] | None:
    """계절성. 재 둔 계열에 이 검색어가 들어 있을 때만 낸다.

    🔴 데이터랩 지수는 상대값이라 **검색량과 같은 표에 섞지 않는다**(`season` 참조).
       그래서 성수기 달과 배수만 낸다.
    """
    # 🔴 이 파일은 **리스트**다(`season.collect` 의 반환 그대로). `_read_json` 은
    #    dict 만 돌려주므로 여기서는 쓰지 않는다 — 쓰면 언제나 빈칸이 된다.
    try:
        results = json.loads((OUT / "계절캘린더.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    if not isinstance(results, list):
        return None
    from chiyu import season

    # 🔴 저장물에는 «어떤 검색어가 이 계열인가» 가 없다 — 계열 이름만 남는다.
    #    그래서 계열 사전으로 되짚는다.
    family = next((name for name, keywords in season.CANDIDATES.items() if keyword in keywords), keyword)
    for row in results:
        if not isinstance(row, dict) or str(row.get("계열") or "") != family:
            continue
        return {
            "계열": family,
            "판정": row.get("판정"),
            "성수기": row.get("성수기"),
            "최고배수": row.get("최고배수"),
            "발행월": row.get("발행월"),
            "한줄": row.get("한줄") or row.get("메모"),
        }
    return None


def _quote_from(row: dict[str, Any] | None, device: str) -> dict[str, Any] | None:
    from chiyu import pagebid
    return pagebid.quote(row, device)


def _live_quote(keyword: str, device: str) -> tuple[dict[str, Any] | None, str | None]:
    """네 값을 한 번에 묻는다 — 진입가·하루진입가·막차가·1위가.

    키가 없으면 (None, 사유). 호출은 검색어 1개짜리라 4회로 끝난다.
    """
    from chiyu.api import NaverAdsClient
    from chiyu.config import Settings
    from chiyu.pagebid import PAGE_LAST

    api_device = "MOBILE" if device == "모바일" else "PC"
    try:
        client = NaverAdsClient(Settings.load())
    except Exception as exc:                     # noqa: BLE001 — 키 없음도 여기로 온다
        return None, f"{type(exc).__name__}: {exc}"
    try:
        month = client.exposure_minimum_bid([keyword], device=api_device, period="MONTH")
        day = client.exposure_minimum_bid([keyword], device=api_device, period="DAY")
        last = client.average_position_bid([keyword], device=api_device, position=PAGE_LAST[device])
        first = client.average_position_bid([keyword], device=api_device, position=1)
    except Exception as exc:                     # noqa: BLE001
        return None, f"{type(exc).__name__}: {exc}"
    return {
        f"{device}진입가": month.get(keyword),
        f"{device}하루진입가": day.get(keyword),
        f"{device}막차가": last.get(keyword),
        f"{device}1위가": first.get(keyword),
        "calls": client.call_count,
    }, None


def _gap(quote: dict[str, Any] | None) -> dict[str, Any] | None:
    """세 기준이 서로 얼마나 어긋나는가. 판단의 근거를 숫자로 남긴다."""
    if not quote:
        return None
    month, day, last = quote.get("진입가"), quote.get("하루진입가"), quote.get("막차가")
    out: dict[str, Any] = {"한달대비하루": None, "진입대비막차": None, "말": []}
    if month and day and day > 0:
        out["한달대비하루"] = round(month / day, 2)
        if out["한달대비하루"] >= 1.2:
            out["말"].append(f"한 달 기준이 하루 기준의 {out['한달대비하루']}배입니다 — 하루 기준으로 거는 편이 쌉니다.")
    if month and last and last > 0 and not quote.get("막차모름"):
        out["진입대비막차"] = round(month / last, 2)
        if out["진입대비막차"] >= 1.2:
            out["말"].append(f"막차가가 진입가보다 {out['진입대비막차']}배 쌉니다 — 1페이지 끝자리만 노리면 더 쌉니다.")
    if quote.get("막차모름"):
        out["말"].append("막차가가 70원입니다 — 싸다는 뜻이 아니라 네이버가 값을 모른다는 뜻입니다.")
    if quote.get("진입모름"):
        out["말"].append("진입가가 70원입니다 — 값을 모른다는 뜻입니다.")
    return out


def keyword_report(params: dict[str, str]) -> dict[str, Any]:
    """검색어 하나의 한 장 보고서.

    `q` 검색어 · `device` 「모바일」(기본)·「PC」 · `refresh` 「1」이면 보관을 무시하고 다시 묻는다.
    """
    from chiyu import adpush

    keyword = str(params.get("q") or "").strip()
    if not 1 <= len(keyword) <= 100:
        raise ValueError("분석할 검색어를 1~100자로 입력하세요.")
    device = "PC" if str(params.get("device") or "").upper() == "PC" else "모바일"
    hours = adpush.keyword_cache_hours()
    per_day = adpush.keyword_lookups_per_day()
    today = datetime.now().strftime("%Y-%m-%d")

    stored, stored_source = _stored_row(keyword)
    device_row, device_source = _device_row(keyword)
    quote = _quote_from(device_row, device)

    cache = _report_cache()
    cache_key = f"{keyword}|{device}"
    kept = (cache.get("items") or {}).get(cache_key)
    used_today = int((cache.get("lookups") or {}).get(today) or 0)

    live_note: str | None = None
    live_calls = 0
    if quote is None:
        # 저장물에 없는 값이다. 보관 → 상한 → 실시간 순으로 본다.
        if kept and not params.get("refresh") and _fresh(kept.get("saved_at", ""), hours):
            quote = _quote_from(kept.get("row"), device)
            live_note = f"{hours}시간 안에 받아 둔 값을 다시 씁니다({kept.get('saved_at')})."
        elif used_today >= per_day:
            live_note = (f"오늘 새로 조회한 검색어가 {used_today}개로 상한({per_day}개)에 닿았습니다. "
                         "설정의 「하루 조회 상한」에서 늘리실 수 있습니다.")
        else:
            row, error = _live_quote(keyword, device)
            if row is None:
                live_note = f"실시간 조회를 하지 못했습니다 — {error}"
            else:
                live_calls = int(row.pop("calls", 0) or 0)
                quote = _quote_from(row, device)
                _remember_lookup(cache, cache_key, row, today, used_today)
                live_note = f"방금 네이버에서 받은 값입니다(호출 {live_calls}회)."

    from chiyu import pagebid
    judge = pagebid.judge(quote) if quote else None

    return {
        "keyword": keyword,
        "device": device,
        "stored": stored,
        "quote": quote,
        "judge": judge,
        "gap": _gap(quote),
        "kin": _kin_row(keyword),
        "season": _season_row(keyword),
        "limits": {"보관시간": hours, "하루상한": per_day, "오늘조회": int((cache.get("lookups") or {}).get(today) or 0)},
        "notes": [note for note in [live_note] if note],
        "sources": {"리포트": stored_source, "기기별": device_source},
        "basis": adpush.bid_basis(),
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
            "file": None, "archive": ARCHIVE,
            "updated_at": datetime.now().isoformat(timespec="minutes"),
        },
    }


def live_knowledge_search(query: str) -> dict[str, Any]:
    query = str(query or "").strip()
    if not 1 <= len(query) <= 100:
        raise ValueError("지식iN 검색어를 1~100자로 입력하세요.")
    from chiyu import adpush, drafts, kin3
    from chiyu.naverhub import NaverHubClient

    few_max = adpush.kin_few_answer_max()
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
        row = {**meta[doc_id], "답변수": counts[doc_id], "답변적음": counts[doc_id] <= few_max}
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
            "file": None, "archive": ARCHIVE,
            "updated_at": datetime.now().isoformat(timespec="minutes"),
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


def _actual_month_spend():
    """Budget proposals are not spend. Use only non-demo, account-tagged daily facts."""
    perf = _read_json(OUT / "성과_추세.json") or {}
    if perf.get("데모") or not perf.get("customer_id"):
        return None
    month = datetime.now().strftime("%Y-%m")
    rows = [row for row in perf.get("일별", []) if isinstance(row, dict)
            and str(row.get("날짜", "")).startswith(month)]
    if not rows:
        return None
    try:
        return sum(max(0, int(row["광고비"])) for row in rows)
    except (KeyError, TypeError, ValueError):
        return None


@lru_cache(maxsize=2)
def _today_cached(stamp: str) -> dict[str, Any]:
    import build_ops
    from chiyu import daypart, ladder

    data = build_ops.compute()
    deck = data["deck"]
    hidden_table = data["t_hidden"]
    actual_spend = _actual_month_spend()
    return {
        "demo": data["is_demo"],
        # 「이번 달 광고비」 문장은 성과 파일에서 나온다. 키워드 표가 실측이어도 성과 파일이
        # 미리보기(「데모」: true)면 광고비는 실측이 아니다 — 화면이 예산 페이스에 더하면 안 된다.
        "spend_demo": bool((_read_json(OUT / "성과_추세.json") or {}).get("데모")),
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        # 상담 건수를 0 으로 넘기지 않는다. 광고로 들어온 상담을 세는 수단이
        # 아직 없어서 «모른다» 인데, 0 으로 적으면 «광고가 헛돌았다» 로 읽힌다.
        "line": ladder.as_line(data["st"], actual_spend, None) if actual_spend is not None else "이번 달 실제 광고비 미수집 — 계정 연결 후 성과를 수집하세요.",
        "actual_month_spend": actual_spend,
        "spend_missing": actual_spend is None,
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
    perf = OUT / "성과_추세.json"
    stamp = (f"{book}|{book.stat().st_mtime_ns}" if book else "demo") + f"|{perf.stat().st_mtime_ns if perf.exists() else 0}|{datetime.now().strftime('%Y-%m-%d')}"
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
    with _SHEET_LOCK:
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



# ── 검색어 한 장 상세 · 지식iN 기회 · 광고 원장 ─────────────────────────
#
# 셋 다 **읽기 전용**이고 계산은 여기 한 곳에 둔다(계약 §3.6). 새 점수·새 분류
# 축을 만들지 않는다 — `analyze.INTENT_LABEL` · `axes.AXES` ·
# `segments.CUSTOMER_GROUPS` · `channel.route` · `scoring` 을 그대로 부른다.


def _read_jsonl(path: Path) -> list[dict[str, Any]] | None:
    """한 줄 한 건짜리 로그. 못 읽으면 None(= 파일이 없거나 못 연다)."""
    rows: list[dict[str, Any]] = []
    try:
        with path.open(encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                except ValueError:
                    continue          # 깨진 줄 하나가 원장 전체를 막지 않는다
                if isinstance(item, dict):
                    rows.append(item)
    except OSError:
        return None
    return rows


def _ad_log_index() -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """광고등록 로그를 되짚어 «지금 계정에 무엇이 올라가 있나»를 만든다.

    로그는 `adpush._append_log` 가 남긴 세 종류다.
      · `종류=의도` — 보내기 **직전**. 등록 여부는 아직 모른다
      · `종류=결과` — 응답과 재조회 확인까지 끝난 것. **이것만 원장에 올린다**
      · `작업=삭제|일시중지|재개` — 그 뒤의 상태 변화

    🔴 `의도` 만 있고 `결과` 가 없는 op_id 는 **중간에 끊긴 것**이다. 조용히
       버리지 않고 몇 건인지 경고로 낸다 — 실제로 등록됐을 수 있다.
    """
    from chiyu import adpush

    path = adpush.LOG
    records = _read_jsonl(path)
    if records is None:
        return {}, {"exists": False, "dangling": 0, "file": path.name}

    index: dict[str, dict[str, Any]] = {}
    by_id: dict[str, str] = {}
    intents: dict[str, int] = {}
    confirmed: set[str] = set()
    for record in records:
        kind = str(record.get("종류") or record.get("작업") or "")
        stamp = str(record.get("시각") or "")
        if kind == "의도":
            intents[str(record.get("op_id") or stamp)] = int(record.get("등록예정수") or 0)
            continue
        if kind == "결과":
            confirmed.add(str(record.get("op_id") or stamp))
            group = str(record.get("adgroup") or "")
            for item in record.get("키워드") or []:
                if isinstance(item, dict):
                    name = str(item.get("키워드") or "").strip()
                    bid = item.get("bidAmt")
                    keyword_id = str(item.get("nccKeywordId") or "")
                    lock = item.get("userLock")
                else:
                    name, bid, keyword_id, lock = str(item).strip(), None, "", None
                if not name:
                    continue
                # push() 는 **일시중지 상태로** 등록한다(안전장치 1). 응답에
                # userLock 이 없으면 그 기본값을 따른다 — 모름을 «켜짐»으로
                # 읽으면 원장이 실제보다 더 켜져 있는 것처럼 보인다.
                # 계약 §14.2 — 등록할 때 건 최종 URL(UTM 포함). 옛 기록에는
                # 없다(그때는 광고그룹 URL 을 따랐다) — 그래서 «있으면» 싣는다.
                urls = item.get("최종URL") if isinstance(item, dict) else None
                urls = urls if isinstance(urls, dict) else {}
                index[name] = {
                    "keyword": name,
                    "group": group,
                    "bid": int(bid) if isinstance(bid, (int, float)) else None,
                    "registered_at": stamp,
                    "status": "on" if lock is False else "paused",
                    "keyword_id": keyword_id or None,
                    "url": urls.get("pc") or urls.get("mobile") or None,
                    "urls": urls or None,
                }
                if keyword_id:
                    by_id[keyword_id] = name
            continue
        if kind in ("삭제", "그룹삭제"):   # 그룹을 지우면 안의 키워드도 함께 사라진다
            for keyword_id in record.get("대상") or []:
                name = by_id.pop(str(keyword_id), "")
                index.pop(name, None)
            continue
        if kind in {"일시중지", "재개"}:
            status = "paused" if kind == "일시중지" else "on"
            failed = {str(x) for x in (record.get("안된것") or [])}
            for item in record.get("키워드") or []:
                name = str(item).strip()
                if name in index and name not in failed:
                    index[name]["status"] = status
                    index[name]["status_at"] = stamp
    dangling = [op for op in intents if op not in confirmed]
    return index, {
        "exists": True,
        "file": path.name,
        "dangling": len(dangling),
        "records": len(records),
    }


def _registered_row(keyword: str) -> dict[str, Any] | None:
    """이 검색어가 광고에 올라가 있나. 계약 §3.1 의 `registered` 칸."""
    index, _meta = _ad_log_index()
    hit = index.get(keyword)
    if not hit:
        return None
    return {
        "in_ads": True,
        "bid": hit.get("bid"),
        "group": hit.get("group") or None,
        "since": hit.get("registered_at") or None,
        "status": hit.get("status"),
    }


def _performance_row(keyword: str) -> tuple[dict[str, Any] | None, bool]:
    """성과 원장에서 이 검색어 한 줄. 두 번째 값은 «데모인가»."""
    payload = performance_payload()
    demo = str((payload.get("source") or {}).get("mode")) != "live"
    if demo:
        return None, True
    for row in payload.get("keywords") or []:
        if str(row.get("키워드") or "").strip() != keyword:
            continue
        imp = int(row.get("노출수") or 0)
        clk = int(row.get("클릭수") or 0)
        cost = int(row.get("광고비") or 0)
        return {
            "imp": imp, "clk": clk, "cost": cost,
            "cpc": round(cost / clk) if clk else None,
            "avg_rank": _clean(row.get("평균순위")),
            "group": row.get("광고그룹"),
            "bid": _clean(row.get("입찰가")),
            "days": (payload.get("period") or {}).get("일수"),
        }, False
    return None, False


def _origin_detail(keyword: str, row: dict[str, Any] | None) -> dict[str, Any]:
    """«이 검색어가 왜 표에 있나». `scoring.classify` 의 판정을 그대로 편다.

    🔴 여기서 다시 판정하지 않는다. `classify` 를 한 번 부르고, 그것이 본 것과
       같은 토큰 목록(`STRONG_CORE_TOKENS` 등)으로 **어느 낱말에 걸렸는지만**
       되짚는다. 판정과 설명이 갈라지면 화면이 거짓말을 한다.

    수집 경로는 셋뿐이다 — 사전 조합 시드 · 네이버 연관어 확장 · 실시간 조회.
    저장된 행이 없으면 실시간이고, 있으면 앞의 둘 중 하나다. 시드 자체였는지
    연관어였는지는 워크북에 남지 않으므로 **단정하지 않고** 사전 매칭만 말한다.
    """
    from chiyu import scoring
    from chiyu.seeds import Vocabulary

    try:
        vocab = Vocabulary.load()
    except Exception as exc:  # noqa: BLE001 — 사전이 없으면 근거를 못 만든다
        return {"available": False,
                "why": f"어휘 사전을 읽지 못해 수집 근거를 만들지 못했습니다 — {exc}"}

    cls = scoring.classify(keyword, vocab)
    squashed = scoring.squash(keyword)
    core_text = scoring._mask_false_seams(squashed)
    tier1_text = scoring._mask_tier1_seams(squashed)

    def hits(tokens, text: str) -> list[str]:
        return [t for t in tokens if scoring.squash(t) in text]

    strong = hits(scoring.STRONG_CORE_TOKENS, core_text)
    weak = hits(scoring.WEAK_CORE_TOKENS, core_text)
    tier1 = hits(scoring.TIER1_TOKENS, tier1_text)
    tier2 = hits(scoring.TIER2_TOKENS, squashed)
    tier3 = hits(scoring.TIER3_TOKENS, squashed)

    # 이음매 오탐을 실제로 지웠는지. 지웠으면 그 사실이 근거의 일부다.
    seam_masked = [seam for seam in scoring.FALSE_CORE_SEAMS if seam in squashed]

    steps: list[dict[str, Any]] = []
    steps.append({
        "name": "제외어",
        "value": "걸리지 않음" if cls.relevant or "제외어" not in cls.reason else cls.reason,
        "note": f"data/stopwords.txt 의 {len(vocab.stopwords)}개를 먼저 봅니다.",
    })
    steps.append({
        "name": "산재 핵심어",
        "value": " · ".join(strong) if strong else ("약한 신호만: " + " · ".join(weak) if weak else "없음"),
        "note": ("이 낱말이 있으면 산재 영역으로 확정합니다."
                 if strong else
                 "「노무사·공단·재해·보상」은 단독으로는 인정하지 않습니다 — "
                 "임금체불·부당해고와 노무사 수험생 검색이 섞입니다."),
    })
    steps.append({
        "name": "질병 · 직종",
        "value": " · ".join(x for x in (cls.matched_disease, cls.matched_job) if x) or "없음",
        "note": (f"질병 {len(vocab.diseases)}개(노동부 2024 질병종류별)·"
                 f"직종 {len(vocab.jobs)}개(공단 최초요양 승인 151,753건) 사전과 대조합니다."
                 + (f" 생활어 「{cls.matched_symptom}」로 걸렸습니다."
                    if cls.matched_symptom else "")),
    })
    steps.append({
        "name": "검색의도",
        "value": (" · ".join(tier1) if tier1 else " · ".join(tier2) if tier2
                  else " · ".join(tier3) if tier3 else "없음"),
        "note": ("1단계(불승인·재심사)는 이 낱말 **과** 산재 핵심어가 함께 있어야 붙습니다."
                 if tier1 else
                 "2단계는 급여·절차·비용 같은 실행 낱말, 3단계는 증상·치료 같은 정보 낱말입니다."),
    })
    if seam_masked:
        steps.append({
            "name": "이음매 오탐 제거",
            "value": " · ".join(seam_masked),
            "note": "마「산재」활병원처럼 낱말 이음매에서 우연히 생긴 「산재」를 지우고 판정했습니다.",
        })

    volume = _clean((row or {}).get("총검색량"))
    hidden = bool(str((row or {}).get("검색량비고") or "").strip())
    if row is None:
        collected = {"path": "실시간 조회",
                     "note": "수집 표에 없어 검색광고 API 로 방금 받았습니다. 다음 수집부터 표에 들어옵니다."}
    else:
        collected = {"path": "사전 조합 시드 또는 네이버 연관어",
                     "note": ("시드였는지 연관어였는지는 워크북에 남지 않아 단정하지 않습니다. "
                              "위 「질병·직종」이 걸렸다면 그 사전에서 나온 갈래입니다.")}

    return {
        "available": True,
        "relevant": cls.relevant,
        "reason": cls.reason,
        "steps": steps,
        "collected": collected,
        "volume_gate": {
            "value": volume,
            "hidden": hidden,
            "note": ("네이버가 월 10회 미만이라 값을 가렸습니다 — 0 이 아니라 모름입니다."
                     if hidden else
                     "수집 필터의 최소 월간 검색량은 20회입니다(질병 롱테일은 10회)."),
        },
    }


def _intent_detail(keyword: str, row: dict[str, Any] | None) -> dict[str, Any]:
    """검색의도. `analyze.INTENT_LABEL` 을 그대로 쓰고 새 라벨을 만들지 않는다.

    저장된 행이 있으면 그 라벨을 쓰고, 없으면 `scoring.classify` 로 지금 판정한다
    (`collect_kin3.pick` 과 같은 방식 — 엑셀은 만들어진 시점의 판정을 굳혀 둔다).
    """
    from chiyu.analyze import INTENT_LABEL

    stages = {label: tier for tier, label in INTENT_LABEL.items()}
    why: list[str] = []
    label = str((row or {}).get("검색의도") or "").strip()
    stage = stages.get(label)

    if row:
        for column, prefix in (("매칭질병", "질병"), ("매칭직종", "직종"), ("검색표현", "생활어")):
            value = str(row.get(column) or "").strip()
            if value:
                why.append(f"{prefix} 「{value}」가 걸렸습니다")
        reason = str(row.get("제외사유") or "").strip()
        if reason:
            why.append(f"제외사유: {reason}")

    if stage is None:
        try:
            from chiyu.scoring import classify
            from chiyu.seeds import Vocabulary

            cls = classify(keyword, Vocabulary.load())
            stage = cls.intent_tier
            label = INTENT_LABEL.get(cls.intent_tier, INTENT_LABEL[0])
            why.append(f"지금 판정: {cls.reason}")
            for value, prefix in ((cls.matched_disease, "질병"), (cls.matched_job, "직종"),
                                  (cls.matched_symptom, "생활어")):
                if value:
                    why.append(f"{prefix} 「{value}」가 걸렸습니다")
        except Exception as error:  # noqa: BLE001 - 사전을 못 읽어도 나머지는 나와야 한다
            return {"label": label or None, "stage": None,
                    "why": [f"검색의도를 판정하지 못했습니다 — {type(error).__name__}: {error}"]}
    return {"label": label or None, "stage": stage, "why": why}


def _score_parts(keyword: str, row: dict[str, Any] | None) -> dict[str, Any]:
    """기회점수의 «왜». `scoring.compute_score` 가 곱하는 항을 그대로 분해한다.

    🔴 새 점수를 만들지 않는다. 곱셈식이라 항마다 «이 항이 붙어서 점수가 얼마
       늘었나»를 순서대로 누적차로 낸다 — 기여도의 합 + 검색량 기여 = 총점이다.
    🔴 저장된 `기회점수` 는 **수집 시점의 값**이다. 지금 코드로 다시 곱한 값과
       다르면 그 사실을 `note` 에 적는다(가중치가 중립화된 이력이 있다 — #026).
    """
    from chiyu import scoring

    if not row:
        return {"total": None, "recomputed_total": None, "grade": None, "parts": [],
                "note": "저장된 수집물에 없는 검색어라 점수를 분해할 근거가 없습니다."}

    # 🔴 검색량을 못 받은 줄(네이버가 그 말의 행을 안 준 경우)은 **0 이 아니라
    #    모름**이다. 0 으로 곱하면 「기회점수 0점」이 되어 「가치 없는 검색어」로
    #    읽힌다. 검색량 항만 비우고 나머지 항은 그대로 계산해 보여 준다.
    volume_known = _clean(row.get("총검색량"))
    volume = int(volume_known) if volume_known is not None else 0
    competition = str(row.get("경쟁정도") or "")
    cpc_raw = row.get("예상CPC")
    cpc = int(cpc_raw) if isinstance(cpc_raw, (int, float)) else None
    depth = int(row.get("노출광고수") or 0)
    disease = str(row.get("매칭질병") or "")
    job = str(row.get("매칭직종") or "")
    stage = int(_intent_detail(keyword, row).get("stage") or 0)

    base = scoring.volume_score(volume) if volume_known is not None else None
    factors = [
        ("경쟁정도", competition or "미상", scoring.competition_weight(competition),
         "낮음 {낮음} · 중간 {중간} · 높음 {높음}".format(**scoring.COMPETITION_WEIGHT)),
        ("검색의도", stage, scoring.intent_weight(stage),
         "2026-08-21 중립화 — 실측 근거가 없어 뺐습니다(#026)."),
        ("예상CPC", cpc, scoring.cpc_weight(cpc),
         "쌀수록 가산. 조회 실패(모름)면 중립 1.0 입니다."),
        ("롱테일(글자 수)", len(scoring.squash(keyword)), scoring.longtail_weight(keyword),
         "12자 이상 1.15 · 8자 이상 1.05 · 그 미만 0.95"),
        ("광고밀도", depth, scoring.ad_depth_weight(depth),
         "2026-08-21 중립화 — 광고가 몰리는 곳은 수요가 증명된 곳입니다(#026)."),
        ("타겟적합도", " · ".join(x for x in (disease, job) if x) or "없음",
         scoring.target_fit_weight(disease, job),
         "질병+직종 1.40 · 질병 1.25 · 직종 1.10"),
    ]

    parts = [{
        "name": "검색량(스위트스팟)",
        "value": volume_known,
        "weight": None,
        "contribution": round(base, 2) if base is not None else None,
        "note": ((f"{scoring.SWEET_LOW}회 미만은 완만히 감점, "
                  f"{scoring.SWEET_HIGH:,}회 초과는 대표 키워드 영역이라 체감합니다.")
                 if base is not None else
                 "네이버가 이 검색어의 검색량 행을 주지 않아 **모름**입니다 — 0 이 아닙니다."),
    }]
    running = base
    for name, value, weight, note in factors:
        after = running * weight if running is not None else None
        parts.append({
            "name": name,
            "value": value,
            "weight": round(float(weight), 3),
            "contribution": (round(after - running, 2)
                             if (after is not None and running is not None) else None),
            "note": note,
        })
        running = after

    stored_total = _clean(row.get("기회점수"))
    recomputed = round(running, 1) if running is not None else None
    note = "저장된 점수와 지금 다시 곱한 값이 같습니다."
    if recomputed is None:
        note = ("검색량을 받지 못해 총점을 낼 수 없습니다 — 검색량 항만 비었고 "
                "나머지 항의 가중치는 그대로입니다.")
    elif stored_total is None:
        note = "저장된 기회점수가 없어 지금 곱한 값만 냅니다."
    elif stored_total is not None and abs(float(stored_total) - recomputed) > 0.05:
        note = (f"저장된 기회점수 {stored_total} 와 지금 곱한 값 {recomputed} 이 다릅니다 — "
                "수집 이후 가중치가 바뀌었습니다(#026). 표의 등급은 저장 시점 기준입니다.")
    return {
        "total": stored_total if stored_total is not None else recomputed,
        "recomputed_total": recomputed,
        "grade": _clean(row.get("추천등급")),
        "parts": parts,
        "note": note,
    }


def _axis_rows(keyword: str) -> list[dict[str, Any]]:
    """이 검색어가 걸리는 전략 축. `axes.AXES` 의 그룹 정의를 그대로 쓴다.

    `축크기.json` 이 있으면 그 축의 실측 상대크기를 함께 낸다. 없으면 `value`
    는 null 이다 — **축이 없다는 뜻이 아니라 아직 재지 않았다는 뜻**이다.
    """
    from chiyu import axes as axes_module
    from chiyu.scoring import squash

    sizes: dict[str, Any] = {}
    measured = _read_json(OUT / "축크기.json")
    for rows in ((measured or {}).get("축") or {}).values():
        for row in rows or []:
            if isinstance(row, dict) and row.get("이름") is not None:
                sizes[str(row["이름"])] = _clean(row.get("상대크기"))

    target = squash(keyword)
    out: list[dict[str, Any]] = []
    for family, groups in axes_module.AXES.items():
        for group in groups:
            hits = [word for word in group["keywords"]
                    if squash(word) in target or target in squash(word)]
            if not hits:
                continue
            out.append({
                "axis": group["groupName"],
                "family": family,
                "value": sizes.get(group["groupName"]),
                "matched": hits,
                "measured": group["groupName"] in sizes,
            })
    return out


def _customer_groups(keyword: str, row: dict[str, Any] | None) -> list[str]:
    """고객군. `segments.CUSTOMER_GROUPS` 의 토큰 정의를 그대로 쓴다."""
    from chiyu import segments

    stored = str((row or {}).get("고객군") or "").strip()
    if stored:
        return [stored]
    # `_has` 는 segments 가 「고객군별」 시트를 만들 때 쓰는 것과 **같은 판정**이다.
    # 여기서 다시 짜면 같은 검색어가 시트와 팝업에서 다른 군으로 보인다.
    return [group for group, tokens in segments.CUSTOMER_GROUPS.items()
            if segments._has(keyword, tokens)]


def _channel_detail(keyword: str, row: dict[str, Any] | None) -> dict[str, Any]:
    """채널 배정. `channel.route` 가 이미 붙인 열이 있으면 그대로 읽는다."""
    from chiyu import channel

    if row and row.get("채널"):
        return {"route": row.get("채널"), "why": row.get("채널사유"),
                "note": channel.NOTE.get(str(row.get("채널")), "")}
    if not row:
        return {"route": None,
                "why": "저장된 수집물에 없는 검색어라 채널을 배정할 근거가 없습니다.",
                "note": ""}
    frame = pd.DataFrame([{key: row.get(key) for key in
                           ("키워드", "최소노출입찰가", "블로그문서수", "검색의도")}])
    routed = channel.route(frame, bid_cap=_channel_cap())
    if routed is None or routed.empty or "채널" not in routed.columns:
        return {"route": None, "why": "채널을 배정하지 못했습니다.", "note": ""}
    picked = str(routed.iloc[0]["채널"])
    return {"route": picked, "why": _clean(routed.iloc[0].get("채널사유")),
            "note": channel.NOTE.get(picked, "")}


def _divergence_detail(row: dict[str, Any] | None) -> dict[str, Any] | None:
    """괴리도·사분면. 엑셀에 이미 있는 열을 읽고 뜻풀이만 붙인다."""
    if not row:
        return None
    blog = _clean(row.get("블로그문서수"))
    gap = _clean(row.get("괴리도"))
    quadrant = str(row.get("사분면") or "").strip()
    if blog is None and gap is None and not quadrant:
        return None
    from chiyu import divergence

    return {
        "blog_docs": blog,
        "gap": gap,
        "quadrant": quadrant or None,
        "note": divergence.QUADRANT_NOTE.get(quadrant),
        "limit": "괴리도는 축이 다른 값이 한 열에 섞일 수 있어 정렬·비교에 쓰지 않습니다.",
    }


def _kin_detail(keyword: str) -> dict[str, Any]:
    """팝업의 지식iN 칸. `_kin_row` 가 세는 세 갈래를 그대로 쓴다."""
    kin = _kin_row(keyword)
    # 공식 검색 API 의 «지식iN 검색 결과 N건»(2026-10-13). 저장물만 읽는다 — 팝업이 API 를 부르지 않는다.
    try:
        from chiyu import kin_search_api

        api = kin_search_api.facts([keyword], top=3)
        hit = (api.get("검색어별") or [None])[0]
        search_api = ({"total": hit.get("total"), "top": hit.get("상위글") or [],
                       "collected_at": hit.get("수집일"), "source": api.get("출처")} if hit
                      else {"total": None, "top": [], "collected_at": None,
                            "reason": api.get("사유") or "이 검색어는 지식iN 검색 API 로 모은 적이 없습니다."})
    except Exception as exc:  # noqa: BLE001
        search_api = {"total": None, "top": [], "collected_at": None, "reason": f"{type(exc).__name__}: {exc}"}
    if not kin:
        return {"count": 0, "few": 0, "examples": [], "collected_at": None, "search_api": search_api}
    return {
        "count": sum(int(kin.get(key) or 0)
                     for key in ("답변적은글", "통합검색노출", "지식iN노출")),
        "few": int(kin.get("답변적은글") or 0),
        "examples": kin.get("예시") or [],
        "collected_at": kin.get("수집일"),
        "search_api": search_api,
    }


SUGGEST_LIMIT = 8


def _classified_row(keyword: str) -> dict[str, Any]:
    """검색량이 없어도 **검색어 자체로** 세울 수 있는 칸만 채운 한 줄.

    🔴 왜 (2026-09-13, 대표님: "검색어 그 자체의 결과를 보여줘야지 왜 연관검색어를
       보여주냐"). 네이버 키워드 도구는 「폐암」 같은 말에 **그 말 자체의 행을 안
       주기도 한다.** 그때 연관어를 대신 보여 주면 화면은 「폐암의 상세」라고 말하면서
       다른 검색어의 값을 보여 준다. 검색량 칸만 비우고 **나머지는 검색어에서 직접
       판정한다** — 의도·질병·직종은 사전(`scoring.classify`)만 있으면 나온다.
    """
    from chiyu.analyze import INTENT_LABEL
    from chiyu.scoring import classify
    from chiyu.seeds import Vocabulary

    cls = classify(keyword, Vocabulary.load())
    return {
        "키워드": keyword,
        "총검색량": None, "PC검색량": None, "모바일검색량": None, "모바일비중": None,
        "경쟁정도": None, "노출광고수": None, "예상CPC": None, "최소노출입찰가": None,
        # 🔴 「0」이 아니라 **왜 없는지**를 적는다. 0 으로 두면 「아무도 안 찾는다」다.
        "검색량비고": "네이버가 값을 안 줌",
        "검색의도": INTENT_LABEL.get(cls.intent_tier, INTENT_LABEL[0]),
        "매칭질병": cls.matched_disease,
        "매칭직종": cls.matched_job,
        "검색표현": cls.matched_symptom,
        "기회점수": None, "추천등급": None, "콘텐츠제안": "", "발견깊이": None,
        "조회일": datetime.now().strftime("%Y-%m-%d"),
    }


def _live_detail_row(keyword: str) -> tuple[dict[str, Any] | None, int, str | None,
                                            list[dict[str, Any]]]:
    """수집 표에 없는 검색어의 상세를 **지금** 세운다.

    돌려주는 것은 `(행, 호출수, 사유, 비슷한 검색어)` 다.

    🔴 **검색어 자체의 상세를 항상 세운다.** 행이 `None` 인 경우는 둘뿐이다 —
       인증값이 없거나 API 호출 자체가 실패했을 때. 「네이버가 그 검색어의 행을
       안 줬다」는 실패가 아니다. 검색량 칸만 비우고 나머지는 채운다.

    🔴 **자르기 전 목록에서 찾는다** (2026-09-13 실사고). 전에는
       `live_keyword_search` 가 **검색량순 50개로 자른** 결과에서 정확 일치를
       찾았다. 그래서 「폐암」처럼 **본인보다 큰 연관어가 50개를 채우는** 검색어는
       자기 자신이 잘려 나갔다. 네이버는 줬는데 우리가 버린 것이다.

    🔴 **다른 키워드로 대신하지 않는다.** 연관어는 `suggestions` 라는 보조 칸으로만
       내려보낸다(화면에서는 접힌 「비슷한 검색어」). 상세의 주인은 늘 물은 그 말이다.
    """
    from chiyu.analyze import build_dataframe, finalize
    from chiyu.api import NaverAdsClient
    from chiyu.config import ConfigError, Settings
    from chiyu.seeds import Vocabulary

    settings = Settings.load()
    try:
        settings.require_credentials()
    except ConfigError:
        return None, 0, ("인증 정보 없음 — 검색광고 API 키(NAVER_API_KEY · "
                         "NAVER_SECRET_KEY · NAVER_CUSTOMER_ID)가 없어 "
                         "지금 받아올 수 없습니다."), []

    try:
        client = NaverAdsClient(settings)
        rows = client.related_keywords([keyword])
    except Exception as exc:  # noqa: BLE001 — 사유를 그대로 화면에 올린다
        return None, 0, f"{type(exc).__name__}: {exc}", []

    calls = int(getattr(client, "call_count", 0) or 0)
    target = "".join(keyword.split())
    picked: dict[str, Any] | None = None
    for row in rows or []:
        if "".join(str(row.get("키워드") or "").split()) == target:
            picked = dict(row)
            break

    ranked = sorted(rows or [], key=lambda item: int(item.get("총검색량") or 0), reverse=True)
    suggestions = [{"keyword": str(item.get("키워드") or ""),
                    "총검색량": _clean(item.get("총검색량")),
                    "최소노출입찰가": _clean(item.get("최소노출입찰가"))}
                   for item in ranked[:SUGGEST_LIMIT]
                   if "".join(str(item.get("키워드") or "").split()) != target]

    if picked is None:
        # 네이버가 이 말의 행을 안 줬다. **그래도 상세는 선다** — 입찰가는
        # `keyword_report` 가 검색어 문자열로 직접 받고(검색량 표와 무관하다),
        # 의도·축·고객군은 사전으로 판정한다.
        return _classified_row(keyword), calls, None, suggestions

    # 행을 받았다. 점수는 `chiyu/analyze.py` 의 실제 파이프라인을 그대로 태운다 —
    # 여기서 따로 곱하면 표의 점수와 팝업의 점수가 갈라진다.
    frame = build_dataframe([picked], Vocabulary.load())
    if frame.empty:
        return _classified_row(keyword), calls, None, suggestions
    _recommended, full, _longtail = finalize(frame, settings)
    if full.empty:
        return _classified_row(keyword), calls, None, suggestions

    row = _row_dict(full.iloc[0])
    # 🔴 추천등급은 비운다. 등급은 표본 전체의 백분위(`scoring.assign_grades`)라
    #    한 줄로는 계산할 수 없다. 'C' 로 채우면 「낮게 평가됐다」로 읽힌다.
    row["추천등급"] = None
    return row, calls, None, suggestions


# ── 「이 키워드는 어디에 좋은가」 (계약 §11.1) ───────────────────────────
#
# 🔴 **새 판정 규칙을 만들지 않는다.** 배정은 `chiyu/channel.py` 의 `route()` 가
#    이미 한다(진입가 상한 · 블로그 문서수 · 상담의도 없음). 여기서 또 판정하면
#    표의 「채널」 열과 팝업의 결론이 서로 다른 말을 한다 — 한 화면에서 두 숫자가
#    다른 말을 하던 사고(#069)와 같은 부류다.
#
#    이 함수가 하는 일은 **그 결정에 쓰인 숫자를 문장으로 꺼내 보이는 것**뿐이다.

# 계약 §11.1 의 결론 어휘로 옮긴다. `channel` 의 말(콘텐츠)과 화면의 말(블로그)이
# 달라서 두는 표이고, 여기서 판정이 바뀌지는 않는다.
VERDICT_WHERE = {
    "광고": "광고",
    "광고+콘텐츠": "광고+블로그",
    "콘텐츠": "블로그",
    "건너뜀": "건너뜀",
    # 기관·서식을 찾는 검색어. 광고를 켜도 상담으로 오지 않으므로 손대지 않는다.
    "상담의도없음": "건너뜀",
    "판정불가": "판단 보류",
}

VERDICT_NEXT = {
    "광고": "광고그룹에 등록하고 진입가로 시작하십시오.",
    "광고+블로그": "광고를 켜면서 같은 검색어로 글도 한 편 쓰십시오.",
    "블로그": "광고 대신 이 검색어로 글을 쓰십시오.",
    "건너뜀": "지금은 손대지 마십시오. 다른 검색어를 보십시오.",
    "판단 보류": "아래에 적힌 빠진 자료를 먼저 채우십시오.",
}


def _verdict(keyword: str, row: dict[str, Any] | None, channel: dict[str, Any],
             kin: dict[str, Any], intent: dict[str, Any],
             report: dict[str, Any] | None, *, live: bool = False) -> dict[str, Any]:
    """한 줄 결론 + 숫자가 든 근거. 판정은 `channel.route` 것을 그대로 쓴다."""
    from chiyu import channel as channel_module

    route = channel.get("route")
    where = VERDICT_WHERE.get(str(route or ""), "판단 보류")
    reasons: list[str] = []
    basis: list[str] = []
    missing: list[str] = []

    # ① 진입가 vs 상한 — 광고를 살지 말지의 절대 기준(`channel.route` 의 첫 축).
    cap = _channel_cap()
    bid = _clean((row or {}).get("최소노출입찰가"))
    if bid is None and report:
        bid = _clean((report.get("quote") or {}).get("진입가"))
    if bid is None:
        missing.append("진입가")
        reasons.append(f"진입가를 아직 받지 못했습니다 (상한 {cap:,}원).")
    elif int(bid) > cap:
        reasons.append(f"진입가 {int(bid):,}원이 상한 {cap:,}원을 넘습니다.")
    else:
        reasons.append(f"진입가 {int(bid):,}원으로 상한 {cap:,}원 안입니다.")
    basis.append("입찰가 상한 설정")

    # ② 검색량과 기기 — 얼마나 큰 시장인가.
    devices = _devices(row)
    volume = _clean((row or {}).get("총검색량"))
    if volume is None:
        missing.append("검색량")
        # 🔴 「없다」가 아니라 「네이버가 안 줬다」다. 그래도 판단을 멈추지 않는다 —
        #    입찰가와 의도는 검색어 문자열로 직접 받은 값이라 그대로 쓸 수 있다.
        reasons.append("검색량 미상 — 네이버가 이 검색어의 검색량 행을 주지 않아 "
                       "입찰가와 의도로만 판단했습니다.")
    elif devices["mobile_share"] is not None:
        reasons.append(f"검색량 {int(volume):,}회 중 모바일 "
                       f"{round(devices['mobile_share'] * 100)}%.")
    else:
        reasons.append(f"검색량 {int(volume):,}회 (기기별 내역 없음).")
    if devices["hidden"] and volume is not None:
        note = str((row or {}).get("검색량비고") or "").strip()
        reasons.append(f"검색량이 가려져 있습니다 — {note or '네이버 미공개'}.")

    # ③ 블로그 문서수·사분면 — 글로 이길 수 있는가(`channel.route` 의 둘째 축).
    blog = _clean((row or {}).get("블로그문서수"))
    quadrant = str((row or {}).get("사분면") or "").strip()
    if blog is None:
        missing.append("블로그 문서 수")
        reasons.append("블로그 문서 수 미상 — 글로 이길 수 있는지는 아직 모릅니다.")
    else:
        line = f"블로그 문서 {int(blog):,}건"
        if quadrant:
            line += f" · 사분면 {quadrant}"
            basis.append("괴리도·사분면")
        reasons.append(line + ".")

    # ④ 검색의도 — 상담으로 이어지는 말인가.
    label = intent.get("label")
    if label:
        reasons.append(f"검색의도 {label}.")

    # ⑤ 지식iN — 답할 자리가 남아 있는가.
    if kin.get("count"):
        reasons.append(f"지식iN {int(kin['count'])}건 중 답변 적은 글 {int(kin.get('few') or 0)}건.")
        basis.append("지식iN 3부류 저장물")
    else:
        reasons.append("지식iN 수집물에 이 검색어로 잡힌 글이 없습니다.")

    if row is not None:
        basis.append("검색광고 실시간 조회" if live else "키워드 발굴 워크북")

    if where == "판단 보류":
        label_text = "판단할 근거가 모자랍니다 — " + ", ".join(missing or ["채널 배정 근거"]) + " 가 없습니다."
    else:
        note = channel_module.NOTE.get(str(route or ""), "")
        label_text = f"{where} — {note}" if note else str(where)

    return {
        "where": where,
        "label": label_text,
        # 계약은 2~4줄. 위에서 만든 순서(돈 → 시장 → 경쟁 → 의도 → 지식iN)대로 자른다.
        "reasons": reasons[:4],
        "next": VERDICT_NEXT.get(where, VERDICT_NEXT["판단 보류"]),
        "basis": list(dict.fromkeys(basis)),
    }


def _devices(row: dict[str, Any] | None) -> dict[str, Any]:
    """PC·모바일 검색량. 행에 있는 값 그대로 — 여기서 다시 세지 않는다."""
    pc = _clean((row or {}).get("PC검색량"))
    mobile = _clean((row or {}).get("모바일검색량"))
    share = None
    if pc is not None and mobile is not None and (int(pc) + int(mobile)) > 0:
        share = round(int(mobile) / (int(pc) + int(mobile)), 3)
    return {
        "pc": int(pc) if pc is not None else None,
        "mobile": int(mobile) if mobile is not None else None,
        "mobile_share": share,
        # 🔴 가려진 값을 0 으로 쓰지 않는다. 「10회 미만」은 0 이 아니다.
        "hidden": bool(str((row or {}).get("검색량비고") or "").strip()),
    }


TREND_MONTHS = 12
TREND_SOURCE = "네이버 데이터랩 검색어트렌드(상대지수)"


def _trend(keyword: str, *, refresh: bool = False) -> dict[str, Any]:
    """최근 12개월 검색 추이.

    🔴 **절대 검색량이 아니다.** 데이터랩의 `ratio` 는 조회 기간 안 최대값을 100
       으로 둔 상대 지수다(`naverhub.search_trend` 주석). 검색광고의 검색량과 같은
       표에 섞으면 안 되고, 그림으로만 쓴다.

    🔴 **하루 조회 상한에 세지 않는다.** 그 상한은 검색광고 API 호출을 지키려고
       둔 것이고 데이터랩은 다른 서비스다. 보관(24시간)은 같은 파일을 쓴다.
    """
    from chiyu import adpush

    payload = {"available": False, "unit": "month", "points": [], "peak": None,
               "source": TREND_SOURCE, "warning": None}
    hours = adpush.keyword_cache_hours()
    cache = _report_cache()
    cache_key = f"{keyword}|추이"
    kept = (cache.get("items") or {}).get(cache_key)
    if kept and not refresh and _fresh(kept.get("saved_at", ""), hours) and kept.get("row"):
        stored = {**payload, **kept["row"]}
        stored["warning"] = " / ".join(
            [x for x in [stored.get("warning"),
                         f"{hours}시간 안에 받아 둔 값을 다시 씁니다({kept.get('saved_at')})."] if x])
        return stored

    from chiyu.naverhub import HubError, NaverHubClient

    try:
        client = NaverHubClient.from_env()
    except HubError as exc:
        payload["warning"] = (f"네이버 API HUB 인증값이 없어 추이를 그리지 못했습니다 — {exc}")
        return payload
    except Exception as exc:  # noqa: BLE001
        payload["warning"] = f"{type(exc).__name__}: {exc}"
        return payload

    end = datetime.now()
    # 이번 달을 포함해 12개월. 달의 첫날로 맞춰야 데이터랩이 달을 온전히 준다.
    year = end.year - (1 if end.month <= TREND_MONTHS - 1 else 0)
    month = end.month - (TREND_MONTHS - 1)
    while month <= 0:
        month += 12
    start = datetime(year, month, 1)
    try:
        rows = client.seasonality([keyword], start.strftime("%Y-%m-%d"),
                                  end.strftime("%Y-%m-%d"), group_name=keyword)
    except Exception as exc:  # noqa: BLE001 — 사유를 그대로 화면에 올린다
        payload["warning"] = f"데이터랩을 부르지 못했습니다 — {type(exc).__name__}: {exc}"
        return payload

    points = []
    for item in rows or []:
        if not isinstance(item, dict):
            continue
        period = str(item.get("period") or "")[:7]
        try:
            ratio = float(item.get("ratio"))
        except (TypeError, ValueError):
            continue
        if period:
            points.append({"period": period, "ratio": ratio})
    points = points[-TREND_MONTHS:]
    if not points:
        payload["warning"] = ("데이터랩이 이 검색어의 추이를 돌려주지 않았습니다 — "
                              "검색량이 적으면 빈 값이 옵니다.")
        return payload

    payload["available"] = True
    payload["points"] = points
    payload["peak"] = max(points, key=lambda item: item["ratio"])
    today = datetime.now().strftime("%Y-%m-%d")
    used_today = int((cache.get("lookups") or {}).get(today) or 0)
    _remember_lookup(cache, cache_key, payload, today, used_today, count=False)
    _save_report_cache(cache)
    return payload


def keyword_detail(params: dict[str, str]) -> dict[str, Any]:
    """검색어 하나의 팝업 상세(계약 §3.1).

    `keyword_report` 를 그대로 품는다 — 조회 상한·보관 시간도 그쪽 것을 쓴다.
    """
    keyword = str(params.get("q") or "").strip()
    if not 1 <= len(keyword) <= 100:
        raise ValueError("상세를 볼 검색어를 1~100자로 입력하세요.")
    # 🔴 `keyword_report` 는 `refresh` 가 **비어 있지 않기만 하면** 다시 묻는다.
    #    계약의 기본값이 `refresh=0` 이라 그대로 넘기면 화면을 열 때마다 네이버를
    #    부르고 하루 조회 상한을 태운다. 여기서 참·거짓으로 접어서 넘긴다.
    refresh = "1" if str(params.get("refresh") or "") in {"1", "true", "True"} else ""

    df, source = _frame("all")
    df = _with_channel(df)
    row: dict[str, Any] | None = None
    if not df.empty and "키워드" in df:
        hit = df[df["키워드"].astype(str).str.strip() == keyword]
        if not hit.empty:
            row = _row_dict(hit.iloc[0])

    # 수집 표에 없으면 「없는 검색어입니다」로 끝내지 않는다. 살 수 있으면 산다.
    # 🔴 상한·보관은 한 장 보고서와 **같은 통로**(`_report_cache`)를 쓴다.
    live = False
    live_calls = 0
    live_note: str | None = None
    suggestions: list[dict[str, Any]] = []
    if row is None:
        from chiyu import adpush

        hours = adpush.keyword_cache_hours()
        per_day = adpush.keyword_lookups_per_day()
        today = datetime.now().strftime("%Y-%m-%d")
        cache = _report_cache()
        cache_key = f"{keyword}|상세"
        kept = (cache.get("items") or {}).get(cache_key)
        used_today = int((cache.get("lookups") or {}).get(today) or 0)
        if kept and not refresh and _fresh(kept.get("saved_at", ""), hours) and kept.get("row"):
            row = dict(kept["row"])
            suggestions = list(row.pop("_suggestions", []) or [])
            live = True
            live_note = (f"수집 표에 없어 검색광고 API 로 받아 둔 값입니다 — "
                         f"{hours}시간 안이라 다시 사지 않았습니다({kept.get('saved_at')}).")
        elif used_today >= per_day:
            # 계약 §13.4 의 문장 그대로. 「수집 대상에 안 들어옴」 같은 얼버무림이
            # 아니라 **몇 개 중 몇 개를 썼는지**와 어디서 늘리는지를 적는다.
            live_note = (f"오늘 조회 {used_today}/{per_day} — 설정에서 올릴 수 있습니다.")
        else:
            fetched, live_calls, error, suggestions = _live_detail_row(keyword)
            if fetched is None:
                live_note = f"실시간으로 상세를 만들지 못했습니다 — {error}"
            else:
                row = fetched
                live = True
                _remember_lookup(cache, cache_key,
                                 {**row, "_suggestions": suggestions}, today, used_today)
                live_note = ("수집 표에 없어 검색광고 API 로 지금 받은 값입니다 — "
                             "다음 수집부터 표에 들어옵니다.")
                if row.get("총검색량") is None:
                    live_note += (" 네이버 키워드 도구가 이 말의 검색량 행을 주지 않아 "
                                  "검색량 칸은 비어 있습니다 — 입찰가·의도는 검색어로 "
                                  "직접 받았습니다.")

    performance, perf_demo = _performance_row(keyword)
    report: dict[str, Any] | None = None
    report_error: str | None = None
    try:
        # 기기(모바일·PC)를 그대로 넘긴다. 넘기지 않으면 팝업의 기기 토글이
        # 바뀌어도 입찰가 세 기준은 늘 모바일 값이다(계약 §11.1).
        report = keyword_report({"q": keyword, "refresh": refresh,
                                 "device": str(params.get("device") or "")})
    except Exception as exc:  # noqa: BLE001 — 실패 사유를 화면에 그대로 올린다
        report_error = f"{type(exc).__name__}: {exc}"

    detail_source = dict(source)
    warnings = [detail_source.get("warning")] if detail_source.get("warning") else []
    if live:
        # 🔴 출처를 바꿔 적는다. 저장물이 아니라 방금 산 값이므로, 저장물의
        #    수집 시각을 그대로 두면 화면이 오래된 날짜를 근거로 내세운다.
        detail_source["mode"] = "live"
        detail_source["label"] = "검색광고 API 실시간 상세"
        detail_source["file"] = None
        detail_source["updated_at"] = datetime.now().isoformat(timespec="minutes")
        warnings = ["수집 표에 없어 검색광고 API 로 지금 받은 값입니다 — "
                    "다음 수집부터 표에 들어옵니다.",
                    "추천등급은 표본 전체의 백분위라 한 줄로는 계산할 수 없어 비웠습니다."]
    elif row is None:
        warnings.append(f"저장된 수집물에서 「{keyword}」 행을 찾지 못했습니다. "
                        "점수·축·고객군은 비어 있고 실시간 조회 결과만 채워집니다.")
    if live_note and live_note not in warnings:
        warnings.append(live_note)
    if report_error:
        warnings.append(f"한 장 보고서를 만들지 못했습니다 — {report_error}")
    if perf_demo:
        warnings.append("광고 성과가 실측이 아니라 성과 열을 비웠습니다.")
    detail_source["warning"] = " / ".join(warnings) if warnings else None

    # 🔴 진입가는 검색량 표와 **무관하게** 온다 — `keyword_report` 가 검색어
    #    문자열로 직접 네 번 묻는다. 검색량 행이 없어 비어 있는 줄에 그 값을 앉혀야
    #    채널 배정과 결론이 「판정불가」로 주저앉지 않는다.
    if row is not None and row.get("최소노출입찰가") is None and report:
        quoted = _clean((report.get("quote") or {}).get("진입가"))
        if quoted is not None:
            row = {**row, "최소노출입찰가": int(quoted)}

    intent = _intent_detail(keyword, row)
    channel = _channel_detail(keyword, row)
    kin = _kin_detail(keyword)

    # 1페이지에 뜨려면 얼마 — 두 기기 모두. 광고에 있는 말이면 지금 입찰가·실측 순위와 견준다.
    page1: dict[str, Any] | None = None
    try:
        from chiyu import adaccount, adpush, adselect

        got = page_one([keyword], refresh=bool(refresh))
        value = got["rows"].get(keyword)
        registered = _registered_row(keyword) or {}
        bid = _clean(registered.get("bid")) or _clean((performance or {}).get("bid"))
        cap = adselect.BidRule("모바일", "하루진입가", adpush.bid_ceiling(), adaccount.daily_ceiling()).cap
        rank = _clean((performance or {}).get("avg_rank"))
        days = (performance or {}).get("days")
        page1 = {
            "value": value, "source": got["source"].get(keyword), "error": got["error"],
            "page_last": got["page_last"], "bid": bid, "cap": cap,
            "모바일": page_one_verdict(value, int(bid) if bid else None, cap, "모바일", rank, days),
            "PC": page_one_verdict(value, int(bid) if bid else None, cap, "PC", rank, days),
        }
    except Exception as exc:  # noqa: BLE001 — 1페이지 값을 못 받아도 상세는 뜬다
        page1 = {"value": None, "error": f"{type(exc).__name__}: {exc}"}
    return {
        "keyword": keyword,
        "found": row is not None,
        "live": live,
        "calls": live_calls,
        "row": row,
        "intent": intent,
        # 「이 검색어가 왜 표에 있나」 — 판정 단계를 그대로 편다(새 판정 없음).
        "origin": _origin_detail(keyword, row),
        "verdict": _verdict(keyword, row, channel, kin, intent, report, live=live),
        "trend": _trend(keyword, refresh=bool(refresh)),
        "devices": _devices(row),
        "score": _score_parts(keyword, row),
        "axes": _axis_rows(keyword),
        "customer_groups": _customer_groups(keyword, row),
        "channel": channel,
        "divergence": _divergence_detail(row),
        "kin": kin,
        "season": _season_row(keyword),
        "registered": _registered_row(keyword),
        # 🔴 보조 칸이다. 상세의 주인은 늘 물은 그 검색어이고, 이것은 화면 맨 아래
        #    접힌 「비슷한 검색어」로만 쓴다 — 대신 보여 주는 값이 아니다.
        "suggestions": suggestions,
        "performance": performance,
        "report": report,
        "report_error": report_error,
        "page1": page1,
        "demo": perf_demo,
        "source": detail_source,
    }


def _exa_targets(limit: int) -> list[str]:
    """Exa 에 물을 검색어 — 추천등급 S/A 를 기회점수 순으로 위에서부터."""
    df, _source = _frame("all")
    if df.empty or "키워드" not in df:
        return []
    grades = df.get("추천등급", pd.Series("", index=df.index)).fillna("").astype(str)
    picked = df[grades.isin(["S", "A"])].copy()
    if picked.empty:
        return []
    if "기회점수" in picked:
        picked = picked.assign(_s=pd.to_numeric(picked["기회점수"], errors="coerce")) \
                       .sort_values("_s", ascending=False, na_position="last")
    out: list[str] = []
    for value in picked["키워드"].astype(str).str.strip():
        if value and value not in out:
            out.append(value)
        if len(out) >= limit:
            break
    return out


def _kin_store_rows() -> tuple[list[dict[str, Any]], dict[str, set[str]], str | None]:
    """`지식iN_3부류.json` 의 세 갈래를 한 목록으로. 부류는 `kin3` 저장 구조 그대로."""
    from chiyu import kin_exa

    data = _read_json(OUT / "지식iN_3부류.json")
    if not data or data.get("데모"):
        return [], {}, None
    buckets = {"통합상위": data.get("통합검색") or [],
               "내부": data.get("지식iN") or [],
               "답변적음": data.get("답변적은글") or []}
    membership: dict[str, set[str]] = {}
    rows: list[dict[str, Any]] = []
    for category, items in buckets.items():
        for item in items:
            if not isinstance(item, dict) or item.get("비었음"):
                continue
            url = str(item.get("링크") or "")
            # 🔴 열쇠는 URL 이 아니라 **글 번호**다. 같은 글이 저장물과 Exa 에서
            #    다른 쿼리스트링으로 오기 때문 — URL 로 맞추면 교차가 영영 안 잡힌다.
            key = kin_exa.doc_key(url) or str(item.get("제목") or "")
            if not key:
                continue
            membership.setdefault(key, set()).add(category)
            title = str(item.get("제목") or "(제목 없음)")
            # 🔴 본문은 3부류 저장물에 없다. 경과시간·채택·길이는 **null 로 둔다** —
            #    0 으로 채우면 «오래됐다·채택됐다»로 읽힌다. 도메인어만 제목으로 센다.
            rows.append({
                "title": title,
                "url": url,
                "keyword": str(item.get("검색어") or ""),
                "category": category,
                "answers": _clean(item.get("답변수")),
                "age_hours": None,
                "adopted": None,
                "length": None,
                "terms": kin_exa.domain_terms(f"{title} {item.get('검색어') or ''}"),
                "snippet": "",
                "origin": "kin3",
            })
    return rows, membership, data.get("수집일")


_KIN_BG = {"thread": None}


def _kin_collect_background(targets: list[str], stored: dict[str, Any] | None) -> dict[str, Any]:
    """Exa 수집을 뒤에서 한 번만 돌리고, 지금은 보관물과 사유를 돌려준다."""
    from chiyu import kin_exa

    thread = _KIN_BG["thread"]
    if thread is None or not thread.is_alive():
        thread = threading.Thread(target=lambda: kin_exa.collect(targets, refresh=True), daemon=True,
                                  name="kin-exa-collect")
        _KIN_BG["thread"] = thread
        thread.start()
    rows = [row for row in ((stored or {}).get("rows") or []) if isinstance(row, dict)]
    age = "보관물이 없어" if not stored else "보관물이 24시간을 넘겨"
    return {"collected_at": (stored or {}).get("collected_at"), "calls": 0, "cached": bool(stored),
            "mode": kin_exa.mode(), "dropped": int((stored or {}).get("dropped") or 0),
            "rows": rows, "keywords": list(targets), "collecting": True,
            "warning": f"{age} Exa 로 지식iN 상위 노출 글을 지금 뒤에서 모으는 중입니다 — 잠시 뒤 자동으로 다시 읽습니다."}


def kin_opportunities(params: dict[str, str] | None = None) -> dict[str, Any]:
    """지식iN 답변 기회(계약 §3.2).

    Exa 키가 있으면 `chiyu/kin_exa.py` 로 상위 노출·답변 적은 글을 모으고,
    없으면 `kin3` 저장물만으로 세운 뒤 **왜 비었는지**를 `source.warning` 에 적는다.
    """
    from chiyu import adpush, kin_exa

    params = params or {}
    try:
        limit = min(200, max(1, int(params.get("limit") or 50)))
    except (TypeError, ValueError):
        limit = 50
    refresh = str(params.get("refresh") or "") in {"1", "true", "True"}
    few_max = adpush.kin_few_answer_max()

    targets = _exa_targets(kin_exa.keyword_limit())
    stored = kin_exa.load_store()
    if targets or kin_exa.configured():
        if refresh or (stored and kin_exa.is_fresh(stored.get("collected_at"))):
            # 보관이 신선하면 collect 는 네트워크 없이 보관을 돌려준다. refresh 는 사람이 누른 것이라 기다린다.
            collected = kin_exa.collect(targets, refresh=refresh)
        else:
            # 보관이 없거나 낡았으면 화면을 잡아 두지 않는다 — 검색어당 최대 30초씩 걸리는 Exa 호출을
            # 뒤에서 돌리고, 지금은 있는 보관물 + 「수집 중」 사유를 낸다. 상태줄 폴링이 끝난 결과를 다시 읽는다.
            collected = _kin_collect_background(targets, stored)
    else:
        collected = {"collected_at": None, "calls": 0, "cached": False, "rows": [],
                     "mode": kin_exa.mode(), "dropped": 0,
                     "warning": "추천등급 S·A 검색어가 없어 Exa 에 물을 대상이 없습니다."}

    store_rows, membership, kin_collected = _kin_store_rows()
    for row in store_rows:
        key = kin_exa.doc_key(row["url"]) or row["title"]
        if len(membership.get(key, set())) > 1:
            row["category"] = "교차"

    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in list(collected.get("rows") or []):
        item = dict(row)
        item.setdefault("origin", "exa")
        key = kin_exa.doc_key(item.get("url")) or str(item.get("title") or "")
        answers = item.get("answers")
        item["category"] = ("답변적음" if (answers is not None and int(answers) <= few_max)
                            else "통합상위")
        if key in membership:
            item["category"] = "교차"
        item["score"], item["parts"] = kin_exa.score(item, few_max=few_max)
        seen.add(key)
        rows.append(item)
    for row in store_rows:
        key = kin_exa.doc_key(row["url"]) or row["title"]
        if key in seen:
            continue
        item = dict(row)
        item["score"], item["parts"] = kin_exa.score(item, few_max=few_max)
        seen.add(key)
        rows.append(item)

    rows.sort(key=lambda item: float(item.get("score") or 0), reverse=True)
    rows = rows[:limit]

    few = sum(1 for row in rows if row.get("answers") is not None
              and int(row["answers"]) <= few_max)
    fresh = sum(1 for row in rows if row.get("age_hours") is not None
                and float(row["age_hours"]) <= kin_exa.FRESH_HOURS)

    # 🔴 출처는 **줄이 실제로 어디서 왔는가**로 정한다. Exa 보관이 없어도 3부류
    #    저장물에서 줄이 나왔으면 `empty` 라고 말하지 않는다 — 화면이 「없음」을
    #    띄우면서 목록을 함께 그리게 된다.
    store = kin_exa.store_path()
    kin_store = OUT / "지식iN_3부류.json"
    if store.exists():
        source = _source_for(store, label="지식iN 기회 수집(Exa + 3부류)")
    elif store_rows and kin_store.exists():
        source = _source_for(kin_store, label="지식iN 3부류 저장물(Exa 없이)")
    else:
        source = _empty_source("지식iN 기회 수집 없음",
                               "아직 Exa 로 모은 적이 없습니다. 아래 사유를 확인하세요.")
    reasons = [x for x in [collected.get("warning")] if x]
    # 🔴 「키가 없다」와 「물을 통로가 없다」는 다른 말이다. 공용 통로로 모았으면
    #    키가 없어도 줄이 있다 — 그때 「키가 없어 저장물만으로 세웠다」고 쓰면
    #    화면이 사실과 다른 사유를 띄운다(사유는 `collect` 가 이미 적었다).
    if not kin_exa.configured():
        reasons.append("Exa 키가 없고 공용 통로도 꺼져 있어 지식iN 3부류 저장물만으로 세웠습니다.")
    if not store_rows:
        reasons.append("지식iN 3부류 저장물이 없습니다 — 지식iN 새로고침을 한 번 실행하세요.")
    if reasons:
        source["warning"] = " / ".join([x for x in [source.get("warning")] + reasons if x])

    return {
        "source": source,
        "collected_at": collected.get("collected_at") or kin_collected,
        "exa": {
            "configured": kin_exa.configured(),
            # `key` 는 내 키, `hosted` 는 키 없이 쓰는 공용 통로, `off` 는 둘 다 없음.
            "mode": str(collected.get("mode") or kin_exa.mode()),
            "dropped": int(collected.get("dropped") or 0),
            "calls": int(collected.get("calls") or 0),
            "cached": bool(collected.get("cached")),
            "collecting": bool(collected.get("collecting")),
            "keywords": targets,
            "weights": dict(kin_exa.WEIGHTS),
            "few_answer_max": few_max,
            "fresh_hours": kin_exa.FRESH_HOURS,
        },
        "summary": {
            "total": len(rows),
            "few": few,
            "fresh48h": fresh,
            "top": rows[0]["title"] if rows else None,
        },
        "rows": rows,
        **_kin_search_facts(),
    }


def kin_queue(params: dict[str, str] | None = None) -> dict[str, Any]:
    """지식iN 답변 대기열(계약 §15.3). **읽기만 한다** — 여기서 수집하지 않는다.

    🔴 「지식iN 기회」(`kin_opportunities`)와의 차이는 **누가 언제 만들었나**다.
       기회 목록은 화면이 열릴 때 Exa 를 불러 그 자리서 만든다. 대기열은 새벽에
       본문까지 읽어 **이미 줄이 세워진 파일**이고, 낮에는 그것을 읽기만 한다 —
       그래서 이 함수는 네트워크를 쓰지 않는다.

    `done` 이 찍힌 줄은 내보내지 않는다(답한 글이다). `history` 도 내보내지 않는다 —
    화면이 쓰지 않고, 본문이 전부 들어 있어 응답이 수 MB 가 된다.
    """
    from chiyu import adpush, kin_exa, kin_queue as queue

    params = params or {}
    try:
        limit = min(200, max(1, int(params.get("limit") or 30)))
    except (TypeError, ValueError):
        limit = 30

    path = OUT / queue.QUEUE_FILE
    data = _read_json(path)
    if not data:
        return {
            "source": _empty_source(
                "지식iN 답변 대기열 없음",
                "아직 대기열을 만든 적이 없습니다 — 「지식iN 답변 대기열」 수집을 "
                "한 번 돌리면 오늘 답할 질문이 여기에 섭니다."),
            "collected_at": None, "today": False,
            "summary": {"total": 0, "few": 0, "fresh48h": 0, "drafted": 0, "done_today": 0},
            "rows": [],
            **_kin_search_facts(),
        }

    few_max = adpush.kin_few_answer_max()
    rows = [row for row in (data.get("rows") or [])
            if isinstance(row, dict) and not row.get("done")][:limit]
    collected_at = str(data.get("수집일") or "") or None
    today = False
    if collected_at:
        today = collected_at[:10] == datetime.now().date().isoformat()

    history = data.get("history") if isinstance(data.get("history"), dict) else {}
    오늘 = datetime.now().date().isoformat()
    done_today = sum(1 for entry in history.values()
                     if isinstance(entry, dict) and str(entry.get("done_at") or "")[:10] == 오늘)

    source = _source_for(path, label="지식iN 답변 대기열(새벽 수집)")
    사유 = [x for x in [data.get("warning")] if x]
    if not rows:
        사유.append("오늘 답할 질문이 없습니다 — 후보 질문을 하나도 모으지 못했거나 "
                    "모은 것을 모두 「답변 완료」로 표시했습니다.")
    if not today:
        사유.append("오늘 수집한 대기열이 아닙니다 — 마지막 수집은 "
                    f"{(collected_at or '알 수 없음')[:16]} 입니다.")
    if 사유:
        source["warning"] = " / ".join([x for x in [source.get("warning")] + 사유 if x])

    return {
        "source": source,
        "collected_at": collected_at,
        "today": today,
        "summary": {
            "total": len(rows),
            "few": sum(1 for row in rows if row.get("answers") is not None
                       and int(row["answers"]) <= few_max),
            "fresh48h": sum(1 for row in rows if row.get("age_hours") is not None
                            and float(row["age_hours"]) <= kin_exa.FRESH_HOURS),
            "drafted": sum(1 for row in rows if row.get("draft")),
            "done_today": done_today,
        },
        "rows": rows,
        # 검색어별 «지식iN 검색 결과 N건»과 통합검색 자동 수집 상태 — 같은 화면이 함께 그린다.
        **_kin_search_facts(),
    }


# ── 오늘 할 작업 — 추천 · 알림 · 실험 (계약 §12.1) ──────────────────────
#
# 🔴 **새 점수도 새 규칙도 만들지 않는다.** 여기서 하는 일은 이미 있는 판정을
#    «목적별로 줄 세워 보여 주는 것»뿐이다 —
#      광고 대상 = `channel.ad_targets`   · 글 대상 = `channel.content_targets`
#      지식iN    = `kin_opportunities`     · 상한 곡선 = `bidcurve.scan/recommend`
#    여기서 또 점수를 매기면 표와 요약이 다른 순위를 말한다.


def _reco_rows(frame: pd.DataFrame, limit: int, *, content: bool) -> list[dict[str, Any]]:
    """추천 한 줄. `reason` 은 **숫자를 담은 한 문장**이다."""
    rows: list[dict[str, Any]] = []
    for _, item in frame.head(limit).iterrows():
        row = _row_dict(item)
        volume = row.get("총검색량")
        bid = row.get("최소노출입찰가")
        hidden = bool(str(row.get("검색량비고") or "").strip())
        out = {
            "keyword": row.get("키워드"),
            "volume": volume,
            "hidden": hidden,
            "intent": row.get("검색의도"),
            "bid": bid,
            "score": row.get("기회점수"),
        }
        bits: list[str] = []
        if volume is not None:
            bits.append(f"월 {int(volume):,}회 검색")
        elif hidden:
            bits.append("검색량 10회 미만(네이버 미공개)")
        if content:
            out["blog_docs"] = row.get("블로그문서수")
            out["gap"] = row.get("괴리도")
            if out["blog_docs"] is not None:
                bits.append(f"블로그 문서 {int(out['blog_docs']):,}건")
            else:
                bits.append("블로그 문서 수 미상")
            if bid is not None:
                bits.append(f"진입가 {int(bid):,}원")
        else:
            if bid is not None:
                bits.append(f"진입가 {int(bid):,}원")
            if out["score"] is not None:
                bits.append(f"기회점수 {out['score']}")
        out["reason"] = " · ".join(bits) + "." if bits else "숫자로 댈 근거가 아직 없습니다."
        # 🔴 `reason` 한 줄로는 «왜 이 순위인가» 를 못 말한다 (대표님 지시 2026-09-20).
        #    점수를 다시 매기지 않고 `_score_parts` 가 이미 분해해 둔 항을 빌려,
        #    **점수를 가장 많이 올린 항 둘**과 채널 배정 사유, 그리고 이 추천이
        #    틀릴 수 있는 이유를 함께 낸다. 값이 없으면 그 칸을 만들지 않는다.
        out["reasons"] = _reco_reasons(row, out, content=content)
        rows.append(out)
    return rows


def _reco_reasons(row: dict[str, Any], out: dict[str, Any], *, content: bool) -> list[dict[str, str]]:
    """추천 한 줄의 근거 묶음. 각 칸은 `{label, text}` 다.

    🔴 **새 계산이 없다.** `_score_parts`(점수 분해)와 `채널`·`채널사유` 열을 읽어 옮긴다.
    """
    keyword = str(row.get("키워드") or "")
    reasons: list[dict[str, str]] = []

    parts = (_score_parts(keyword, row) or {}).get("parts") or []
    lifted = [p for p in parts
              if p.get("contribution") is not None and float(p["contribution"]) > 0
              and p.get("name") != "검색량(스위트스팟)"]
    lifted.sort(key=lambda p: float(p["contribution"]), reverse=True)
    if lifted:
        bits = [f"{p['name']} {p['value']}(×{p['weight']})" for p in lifted[:2]]
        reasons.append({"label": "점수를 올린 항", "text": " · ".join(bits)})
    elif parts:
        reasons.append({"label": "점수를 올린 항",
                        "text": "가산된 항이 없습니다 — 검색량만으로 오른 줄입니다."})

    why = str(row.get("채널사유") or "").strip()
    channel = str(row.get("채널") or "").strip()
    if channel or why:
        reasons.append({"label": "이 채널인 이유",
                        "text": " — ".join(x for x in (channel, why) if x)})

    # 반대 근거. 추천을 뒤집을 수 있는 사실을 같은 자리에 둔다.
    against: list[str] = []
    if out.get("hidden"):
        against.append("검색량이 가려져 있어 수요 크기를 모릅니다")
    if str(row.get("경쟁정도") or "").strip() == "높음":
        against.append("검색광고 경쟁이 「높음」입니다")
    depth = _clean(row.get("노출광고수"))
    if depth is not None and int(depth) >= 7:
        against.append(f"광고 자리가 {int(depth)}개로 이미 찼습니다")
    if content and row.get("블로그문서수") is None:
        against.append("블로그 문서 수를 세지 못해 글 경쟁을 모릅니다")
    if against:
        reasons.append({"label": "그래도 걸리는 것", "text": " · ".join(against) + "."})
    return reasons


def _tag_rows(df: pd.DataFrame, limit: int) -> list[dict[str, Any]]:
    """블로그 태그·주제 — 이미 있는 묶음(`axes.AXES`·`segments.CUSTOMER_GROUPS`)으로
    검색어 수와 검색량 합만 센다. **새 분류를 만들지 않는다.**"""
    from chiyu import axes as axes_module
    from chiyu import segments
    from chiyu.scoring import squash

    if df.empty or "키워드" not in df:
        return []
    keywords = df["키워드"].astype(str).fillna("")
    volumes = pd.to_numeric(df.get("총검색량"), errors="coerce").fillna(0)
    squashed = [squash(value) for value in keywords]

    rows: list[dict[str, Any]] = []
    for family, groups in axes_module.AXES.items():
        for group in groups:
            words = [squash(word) for word in group["keywords"]]
            # `_axis_rows` 가 쓰는 것과 **같은 판정**이다. 여기서 다시 짜면 같은
            # 검색어가 팝업과 요약에서 다른 축에 걸린다.
            hit = [i for i, target in enumerate(squashed)
                   if any(word in target or target in word for word in words)]
            if hit:
                rows.append({"tag": group["groupName"], "keywords": len(hit),
                             "volume": int(volumes.iloc[hit].sum()), "source": family})
    for group, tokens in segments.CUSTOMER_GROUPS.items():
        hit = [i for i, value in enumerate(keywords) if segments._has(value, tokens)]
        if hit:
            rows.append({"tag": group, "keywords": len(hit),
                         "volume": int(volumes.iloc[hit].sum()), "source": "고객군"})
    rows.sort(key=lambda item: (-item["volume"], -item["keywords"]))
    return rows[:limit]


# 캐시 열쇠에 넣는 산출물. **여기 빠진 파일이 바뀌면 화면이 안 바뀐다** —
# 캐시를 붙일 때 이 목록을 같이 늘려야 한다(수집기를 새로 만들면 그 산출물도).
_STAMP_FILES = ("키워드_일일갱신.json", "지식iN_3부류.json", "작성지원.json",
                "성과_추세.json", "기기별_진입가.json", "지식iN_기회.json",
                "광고등록_로그.jsonl")


def _archive_stamp() -> str:
    """아카이브의 «지금 상태» 지문. 이것이 그대로면 계산 결과도 그대로다.

    🔴 워크북 하나만 보면 안 된다 (2026-09-13). 매일 갱신분·지식iN·성과는 워크북을
       건드리지 않고 자기 파일만 바꾼다 — 워크북 mtime 으로만 캐시를 걸면 수집을
       돌려도 화면이 안 바뀐다(조용히 낡은 화면).
    """
    book = _latest_workbook()
    parts = [f"{book}|{book.stat().st_mtime_ns}" if book else "demo"]
    for name in _STAMP_FILES:
        try:
            parts.append(f"{name}:{(OUT / name).stat().st_mtime_ns}")
        except OSError:
            parts.append(f"{name}:-")
    return "|".join(parts)


def recommendations(params: dict[str, str] | None = None) -> dict[str, Any]:
    """목적별 추천 — 「오늘 어디에 손을 대나」(계약 §12.1).

    무겁다(21,953행 훑기 + 채널 배정). 산출물이 바뀔 때까지 다시 돌지 않는다 —
    `_today_cached` 와 같은 방식이고, 서버가 뜰 때 `serve.warm_console_cache` 가
    미리 한 번 돌려 둔다.
    """
    params = params or {}
    try:
        limit = min(50, max(1, int(params.get("limit") or 8)))
    except (TypeError, ValueError):
        limit = 8
    return _recommendations_cached(_archive_stamp(), limit)


@lru_cache(maxsize=4)
def _recommendations_cached(stamp: str, limit: int) -> dict[str, Any]:
    del stamp
    from chiyu import channel

    df, source = _frame("all")
    routed = _with_channel(df)
    notes = [source.get("warning")] if source.get("warning") else []

    if routed.empty or "채널" not in routed.columns:
        ad_rows: list[dict[str, Any]] = []
        content_rows: list[dict[str, Any]] = []
        notes.append("채널 배정에 필요한 열이 없어 광고·블로그 추천을 세우지 못했습니다.")
    else:
        scored = routed
        if "기회점수" in routed.columns:
            scored = routed.assign(
                _s=pd.to_numeric(routed["기회점수"], errors="coerce")
            ).sort_values("_s", ascending=False, na_position="last")
        ad_rows = _reco_rows(channel.ad_targets(scored), limit, content=False)
        content_rows = _reco_rows(channel.content_targets(scored), limit, content=True)

    # 지식iN 은 **그쪽 경로를 그대로 부른다** — 백그라운드 수집·사유까지 같이 온다.
    kin = kin_opportunities({"limit": str(limit)})
    kin_rows = [{
        "title": row.get("title"), "url": row.get("url"), "keyword": row.get("keyword"),
        "answers": row.get("answers"), "age_hours": row.get("age_hours"),
        "score": row.get("score"),
        "reason": _kin_reason(row),
    } for row in (kin.get("rows") or [])[:limit]]
    kin_warning = (kin.get("source") or {}).get("warning")
    if not kin_rows and kin_warning:
        notes.append(f"지식iN — {kin_warning}")

    tag_rows = _tag_rows(df, limit)

    # 🔴 빈 갈래는 «없다»가 아니라 «무엇이 없어서 못 세웠나»를 말해야 한다.
    #    블로그 추천은 `블로그문서수` 열이 있어야 나온다 — 그 열이 없는 수집물에서는
    #    `channel.route` 가 글 축을 판정할 수 없어 구조적으로 0건이다.
    if not ad_rows and not routed.empty:
        notes.append("검색광고 추천 0건 — 진입가가 상한 안에 드는 검색어가 없습니다.")
    if not content_rows and not routed.empty:
        if "블로그문서수" not in routed.columns:
            notes.append("블로그 추천 0건 — 수집물에 블로그 문서 수 열이 없어 "
                         "글로 이길 수 있는지를 판정하지 못합니다.")
        else:
            notes.append("블로그 추천 0건 — 글로 들어갈 여지가 있는 검색어가 없습니다.")
    if not tag_rows and not df.empty:
        notes.append("태그 추천 0건 — 어느 묶음에도 걸린 검색어가 없습니다.")

    payload_source = dict(source)
    if notes:
        payload_source["warning"] = " / ".join(dict.fromkeys([x for x in notes if x]))
    return {
        "source": payload_source,
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "groups": [
            {"key": "ads", "label": "검색광고에 넣을 검색어",
             "why": f"진입가가 상한 {_channel_cap():,}원 안이라 싸게 노출되는 검색어입니다.",
             "rows": ad_rows},
            {"key": "content", "label": "블로그로 상위 노출 노릴 검색어",
             "why": "광고로 사기엔 비싸거나, 블로그 문서가 비어 글로 들어갈 여지가 있는 검색어입니다.",
             "rows": content_rows},
            {"key": "kin", "label": "지식iN 에 답할 질문",
             "why": "답변이 적고 최근에 올라온 글일수록 우리 답변이 읽힙니다.",
             "rows": kin_rows},
            {"key": "tags", "label": "블로그 태그·주제",
             "why": "같은 묶음에 걸린 검색어 수와 검색량 합이 큰 주제입니다.",
             "rows": tag_rows},
        ],
    }


def _kin_reason(row: dict[str, Any]) -> str:
    answers = row.get("answers")
    hours = row.get("age_hours")
    bits = []
    bits.append(f"답변 {int(answers)}개" if answers is not None else "답변 수를 읽지 못했습니다")
    if hours is not None:
        bits.append(f"올라온 지 {float(hours):.0f}시간")
    if row.get("terms"):
        bits.append(f"산재 도메인어 {len(row['terms'])}개")
    return " · ".join(bits) + "."


def _previous_workbook() -> Path | None:
    """**두 번째 최신** 워크북. 가격 변동을 재려면 비교 대상이 있어야 한다.

    🔴 `_latest_workbook` 과 **같은 glob 규칙**을 쓴다(임시 파일 `~$` 제외).
       규칙이 갈라지면 최신은 보는데 이전은 못 보는 일이 생긴다.
    """
    files = _workbook_candidates()
    return files[-2] if len(files) >= 2 else None


PRICE_DELTA = 0.30


def alerts() -> dict[str, Any]:
    """「무엇이 바뀌었나」(계약 §12.1). 알림은 **사실과 숫자**만 적는다.

    두 워크북을 견주고 지식iN 기회까지 훑어 무겁다. `recommendations` 와 같은
    지문으로 캐시한다 — 수집이 끝나면 지문이 바뀌므로 그때 다시 돈다.
    """
    return _alerts_cached(_archive_stamp())


@lru_cache(maxsize=2)
def _alerts_cached(stamp: str) -> dict[str, Any]:
    del stamp
    from chiyu import adpush, kin_exa

    now = datetime.now().isoformat(timespec="seconds")
    items: list[dict[str, Any]] = []
    notes: list[str] = []

    df, source = _frame("all")
    if source.get("warning"):
        notes.append(source["warning"])

    registry = ad_registry()
    registered = {str(row.get("keyword") or "").strip()
                  for row in (registry.get("rows") or [])}

    # ── 가격 변동 ────────────────────────────────────────────────────
    previous = _previous_workbook()
    if previous is None:
        items.append({
            "kind": "collection", "severity": "info",
            "title": "비교할 이전 수집이 없습니다",
            "detail": "다음 수집 뒤부터 진입가 변동을 알립니다.",
            "at": now,
        })
    elif not df.empty and "키워드" in df:
        try:
            old = _read_sheet(str(previous), previous.stat().st_mtime_ns, "전체키워드")
        except Exception as exc:  # noqa: BLE001
            notes.append(f"이전 워크북을 읽지 못했습니다 — {type(exc).__name__}: {exc}")
            old = pd.DataFrame()
        if not old.empty and "최소노출입찰가" in old.columns:
            before = {str(k).strip(): v for k, v in
                      zip(old["키워드"].astype(str),
                          pd.to_numeric(old["최소노출입찰가"], errors="coerce"))}
            grades = df.get("추천등급", pd.Series("", index=df.index)).fillna("").astype(str)
            now_bid = pd.to_numeric(df.get("최소노출입찰가"), errors="coerce")
            for index, keyword in enumerate(df["키워드"].astype(str).str.strip()):
                # 🔴 **모든 변동을 알리지 않는다.** 지금 돈이 나가는 검색어(등록분)와
                #    곧 손댈 검색어(S·A)만 — 나머지는 알림이 아니라 소음이다.
                if keyword not in registered and grades.iloc[index] not in ("S", "A"):
                    continue
                old_bid = before.get(keyword)
                new_bid = now_bid.iloc[index] if now_bid is not None else None
                if old_bid is None or pd.isna(old_bid) or new_bid is None or pd.isna(new_bid):
                    continue
                if old_bid <= 0:
                    continue
                delta = (float(new_bid) - float(old_bid)) / float(old_bid)
                if abs(delta) < PRICE_DELTA:
                    continue
                up = delta > 0
                items.append({
                    "kind": "price_up" if up else "price_down",
                    "severity": "warn" if up else "info",
                    "title": f"「{keyword}」 진입가가 {'올랐' if up else '내렸'}습니다",
                    "detail": (f"{int(old_bid):,}원 → {int(new_bid):,}원 "
                               f"({delta * 100:+.0f}%). 이전 수집 {previous.name} 과 비교했습니다."),
                    "keyword": keyword, "delta": round(delta, 3), "at": now,
                })

    # ── 지식iN ──────────────────────────────────────────────────────
    kin = kin_opportunities({"limit": "50"})
    fresh = [row for row in (kin.get("rows") or [])
             if row.get("age_hours") is not None
             and float(row["age_hours"]) <= kin_exa.FRESH_HOURS]
    few_max = adpush.kin_few_answer_max()
    pending = [row for row in (kin.get("rows") or [])
               if row.get("answers") is not None and int(row["answers"]) <= few_max]
    if fresh:
        top = fresh[0]
        items.append({
            "kind": "kin_new", "severity": "info",
            "title": f"지식iN 새 글 {len(fresh)}건 ({kin_exa.FRESH_HOURS}시간 이내)",
            "detail": f"가장 최근: 「{top.get('title')}」 — 올라온 지 "
                      f"{float(top['age_hours']):.0f}시간.",
            "keyword": top.get("keyword"), "url": top.get("url"), "at": now,
        })
    if pending:
        items.append({
            "kind": "kin_pending", "severity": "info",
            "title": f"답변 적은 글 {len(pending)}건",
            "detail": f"답변 {few_max}개 이하라 우리 답변이 묻히지 않습니다.",
            "url": pending[0].get("url"), "at": now,
        })
    kin_warning = (kin.get("source") or {}).get("warning")
    if not (kin.get("rows") or []) and kin_warning:
        notes.append(f"지식iN — {kin_warning}")

    # ── 상한 초과 ────────────────────────────────────────────────────
    cap = _channel_cap()
    for row in (registry.get("rows") or []):
        bid = _clean(row.get("bid"))
        if bid is None or int(bid) <= cap:
            continue
        items.append({
            "kind": "cap", "severity": "warn",
            "title": f"「{row.get('keyword')}」 입찰가가 상한을 넘었습니다",
            "detail": f"등록 입찰가 {int(bid):,}원 > 상한 {cap:,}원.",
            "keyword": row.get("keyword"), "at": now,
        })

    payload_source = dict(source)
    payload_source["label"] = "오늘의 알림"
    if notes:
        payload_source["warning"] = " / ".join(dict.fromkeys(notes))
    return {"source": payload_source, "generated_at": now, "items": items}


@lru_cache(maxsize=2)
def _ops_cached(stamp: str) -> dict[str, Any]:
    """`build_ops.compute()` 결과. 「오늘」 화면이 쓰는 것과 **같은 계산**이다.

    🔴 무겁다(33,551행에서 수 초). 상한 실험은 슬라이더를 움직일 때마다 부르므로
       `_today_cached` 와 **같은 방식**으로 워크북이 바뀔 때만 다시 돈다.
    🔴 열쇠에 **상한(cap)을 넣지 않는다.** 상한은 이 표를 훑는 값일 뿐이고, 넣으면
       슬라이더를 한 칸 움직일 때마다 캐시가 빗나가 캐시가 없는 것과 같아진다.
    """
    import build_ops

    return build_ops.compute()


def _ops_data() -> dict[str, Any]:
    book = _latest_workbook()
    stamp = f"{book}|{book.stat().st_mtime_ns}" if book else "demo"
    return _ops_cached(stamp)


CLICK_BAND = 0.25


def what_if(params: dict[str, str] | None = None) -> dict[str, Any]:
    """입찰 상한 실험(계약 §12.1). **새 계산을 만들지 않는다** — `bidcurve` 를 쓴다.

    🔴 `월최대비용` 은 「그 검색어가 만들 수 있는 클릭을 한 건도 빠짐없이 받았을
       때」의 값이다(`bidcurve` 모듈 주석). «이만큼 쓴다»가 아니라 «이 이상은 안
       나간다»로 읽어야 한다. 그 말을 `note` 에 함께 낸다.
    """
    from chiyu import adpush, bidcurve

    params = params or {}

    def _int(name: str) -> int | None:
        raw = str((params or {}).get(name) or "").strip()
        if not raw:
            return None
        try:
            value = int(float(raw))
        except ValueError:
            return None
        return value if value > 0 else None

    cap = _int("cap") or adpush.bid_ceiling()
    budget = _int("budget")
    empty = {"cap": cap, "budget": budget, "enabled": 0, "monthly_cost": 0,
             "clicks": 0, "cpc_median": None,
             "band": {"low": 0, "high": 0}, "curve": [], "note": ""}
    try:
        data = _ops_data()
    except Exception as exc:  # noqa: BLE001 — 사유를 그대로 화면에 올린다
        empty["note"] = f"광고 후보표를 만들지 못했습니다 — {type(exc).__name__}: {exc}"
        return empty

    table = data.get("t_hidden_all")
    if table is None or table.empty:
        empty["note"] = "진입가가 있는 광고 후보가 없어 곡선을 그릴 수 없습니다."
        return empty
    if budget is None:
        budget = int((data.get("wal") or {}).get("longtail") or adpush.month_ceiling())

    curve = bidcurve.scan(table, budget=budget)
    point = bidcurve.scan(table, steps=(cap,), budget=budget)
    if point.empty:
        empty["budget"] = budget
        empty["note"] = "이 상한에서는 통과하는 검색어가 없습니다."
        return empty
    row = point.iloc[0]
    picked = table[pd.to_numeric(table["진입가"], errors="coerce") <= cap]

    # 클릭 = 월최대비용 ÷ 진입가. `adscore`·`hidden` 이 비용을 만들 때 쓴 관계를
    # 되돌린 것이지 새 모델이 아니다.
    bids = pd.to_numeric(picked["진입가"], errors="coerce")
    costs = pd.to_numeric(picked["월최대비용"], errors="coerce")
    clicks = float((costs / bids.replace(0, pd.NA)).sum()) if not picked.empty else 0.0
    cost = int(row["월최대비용"])

    return {
        "cap": cap,
        "budget": int(budget),
        "enabled": int(row["통과"]),
        "monthly_cost": cost,
        "clicks": int(round(clicks)),
        "cpc_median": int(bids.median()) if not picked.empty and bids.notna().any() else None,
        # 🔴 가정이다. 클릭이 ±25% 흔들린다고 보고 비용 폭을 낸 것이지 측정값이 아니다.
        "band": {"low": int(cost * (1 - CLICK_BAND)), "high": int(cost * (1 + CLICK_BAND))},
        "curve": [{"cap": int(item["상한"]), "enabled": int(item["통과"]),
                   "cost": int(item["월최대비용"])} for _, item in curve.iterrows()],
        "note": (f"월 비용은 상한선입니다 — 그 검색어가 만들 수 있는 클릭을 전부 받았을 때의 "
                 f"값이라 실제 소진은 이보다 적습니다. 폭({CLICK_BAND:.0%})은 클릭이 그만큼 "
                 f"흔들린다고 **가정**한 것이고 측정값이 아닙니다. 예산 {int(budget):,}원 기준."),
    }


# ── 예산으로 키워드 고르기 (계약 외 · 대표님 지시 2026-09-20) ──────────────
#
# 🔴 `what_if` 와 묻는 것이 다르다.
#       what_if     「입찰 상한을 X 로 하면 몇 개가 켜지고 얼마가 드나」
#       budget_plan 「하루 X 원을 쓰겠다면 **어느 검색어를 켜야 하나**」
#    앞의 것은 상한 하나로 전체를 자르고, 이것은 예산이 감당하는 만큼만 담는다.
#
# 🔴 계산은 `adscore` 의 식을 그대로 쓴다 — 상한클릭 = 검색량 × 클릭률 ÷ 100.
#    다만 `adscore.build()` 는 **검색량이 실측된 줄만** 다룬다(그 함수 주석).
#    미공개 구간은 그 식을 잇되 검색량을 「10회 미만」의 최대치로 잡는다.
#    이 구간을 버리면 롱테일이 통째로 사라진다(`hidden.py` 와 같은 판단).
HIDDEN_VOLUME_CEIL = 9      # 「10회 미만」이 취할 수 있는 최대값
# 네이버 월 추정(창고 사다리·검색량)을 기간으로 펼 때 쓰는 한 달 길이.
# 🔴 이름이 `MONTH_DAYS` 였을 때 아래 「실행 제안」의 `MONTH_DAYS = 30` 과 겹쳐
#    **뒤의 30 이 이 값을 덮었다** — 한도로 고르기의 노출·클릭이 1.3% 부풀어
#    있었다(2026-09-21 발견, 필터 화면과 숫자가 어긋나서 드러났다).
LADDER_MONTH_DAYS = 30.4
DAYS_BASE = 14              # 클릭 하한을 말할 때 기준이 되는 기간(2주)
# 한 줄이 그룹 예산을 독식하면 나머지가 통째로 밀린다. 실측에서 검색어 하나가
# 대조군 예산의 80%를 먹어 9줄을 밀어냈다(2026-09-20).
DEFAULT_ROW_CAP = 0.30
# 예산을 꽉 채우지 않는다 — 클릭률 추정이 빗나갈 여지를 남긴다.
DEFAULT_FILL = 0.85

# ── 입찰가별 예상 성과 창고 ────────────────────────────────────────────────
#
# 🔴 **화면이 네이버를 부르지 않는다** (대표님 지시 2026-09-21). 한도를 바꿀
#    때마다 수백 번을 다시 묻던 것을, `collect_estimate.py` 가 미리 받아 둔
#    창고 한 파일에서 **필터만** 하는 것으로 바꿨다. 같은 창고를 계속 쓰므로
#    어제 고른 것과 오늘 고른 것을 대조할 수도 있다.
EST_FILE = "예상노출_입찰사다리.json"
# 2주에 이만큼은 눌려야 켠다.
# 🔴 2.0 → 10.0 (대표님 지시 2026-09-21). 2회는 「없는 것보다 낫다」였지 「쓸 수
#    있다」가 아니었다. 2주 4클릭짜리를 스무 개 켜 봐야 어느 말이 문의를 만드는지
#    알 수 없고, 사무소는 스무 줄을 관리해야 한다. 같은 돈이면 검색어를 줄이고
#    입찰가를 올려 **한 검색어에 클릭을 모으는** 쪽이 판정에 쓸 수 있다.
MIN_CLICKS_BASE = 10.0
# 한 번 클릭이 하루 예산의 절반을 넘으면 그 검색어 하나가 하루를 끝낸다.
BID_CAP_RATIO = 0.5


@lru_cache(maxsize=4)
def _est_store_at(_mtime: float) -> dict[str, Any]:
    try:
        return json.loads((OUT / EST_FILE).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 — 없으면 화면이 「창고가 비었다」를 적는다
        return {}


def _est_store() -> dict[str, Any]:
    """`collect_estimate.py` 가 쌓아 둔 창고. 파일이 바뀌면 다시 읽는다."""
    try:
        mtime = (OUT / EST_FILE).stat().st_mtime
    except OSError:
        return {}
    return _est_store_at(mtime)


_PLAN_GROUPS = (
    ("costly",  "값비싼 구간"),     # 진입가가 높아 예산을 실제로 먹는 줄
    ("denial",  "불승인·재심사"),
    ("job",     "직종·고객군"),
    ("disease", "질병·보상"),
)


def _plan_group(row: dict[str, Any], bid: int, costly_over: int) -> str:
    """어느 지갑에 넣을 것인가. **새 분류를 만들지 않는다** — 엔진의 `검색의도`와
    `매칭직종` 을 그대로 읽고, 비용이 큰 줄만 따로 뗀다(`wallet.py` 의 지갑 분리)."""
    if bid > costly_over:
        return "costly"
    if str(row.get("검색의도") or "").startswith("1_"):
        return "denial"
    if str(row.get("매칭직종") or "").strip():
        return "job"
    return "disease"


def _est_ladder(entry: dict[str, Any]) -> dict[int, float]:
    """창고 한 줄 → {입찰가: 월 노출}. 기기 둘을 **더한다**.

    네이버는 PC 와 모바일을 따로 추정하는데, 등록은 한 키워드에 한 값으로
    한다(기기별 입찰가는 없고 광고그룹 가중치뿐 — `collect_device.py`).
    그래서 「이 값을 걸면 몇 번 뜨나」는 두 기기의 합이다.
    """
    out: dict[int, float] = {}
    for device in ("MOBILE", "PC"):
        for bid, cell in (entry.get(device) or {}).items():
            imp = (cell or {}).get("imp")
            if imp is None:
                continue
            try:
                out[int(bid)] = out.get(int(bid), 0.0) + float(imp)
            except (TypeError, ValueError):
                continue
    return out


def _est_rungs(ladder: dict[int, float], bid_cap: int, days: int,
               ctr: float) -> list[dict[str, Any]]:
    """사다리 → 살 수 있는 칸들, 입찰가 오름차순.

    칸마다 «이 값을 걸면 이 기간에 몇 번 뜨고 몇 번 눌리고 얼마가 나가나».
    """
    rungs: list[dict[str, Any]] = []
    for bid, imp_month in sorted(ladder.items()):
        if bid > bid_cap or imp_month < 1:
            continue
        imp = imp_month * days / LADDER_MONTH_DAYS
        clicks = imp * ctr / 100
        cost = int(round(clicks * bid))
        if cost <= 0:
            continue
        rungs.append({"bid": int(bid), "imp": int(round(imp)),
                      "clicks": round(clicks, 1), "cost": cost})
    return rungs


def _est_entry(rungs: list[dict[str, Any]], min_clicks: float) -> int | None:
    """**클릭 하한을 넘는 가장 싼 칸**의 자리번호. 없으면 `None`.

    🔴 여기가 2026-09-21 에 바뀐 자리다. 전에는 «클릭당 비용이 가장 싼 칸»을
       골랐는데, 그 규칙은 사다리 맨 아래를 고른다 — 「산재보험」을 1,000원에
       사서 **2주 3.7클릭**을 얻고, 그런 줄을 21개 늘어놓았다.

           산재보험  1,000원  3.7클릭   3,658원   (클릭당 1,000원에 1.00클릭)
                    1,500원 12.6클릭  18,916원   (        0.67클릭)
                    2,000원 22.9클릭  45,857원   (        0.50클릭)

       클릭당 단가만 보면 1,000원이 제일 싸다. 그런데 **2주 3.7클릭으로는
       아무것도 판정할 수 없다** — 그 검색어가 문의를 만드는지 아닌지를
       모른 채 돈만 쓴다(대표님 지적 2026-09-21).

       그래서 규칙을 뒤집었다. 먼저 **쓸 만한 클릭 수**를 넘기고, 그 조건을
       넘는 칸 중에서 싼 것을 고른다.
    """
    for i, rung in enumerate(rungs):
        if rung["clicks"] >= min_clicks:
            return i
    return None


def _ctr_by_keyword(df: pd.DataFrame, notes: list[str]) -> dict[str, float]:
    """검색어별 실측 클릭률(%) — `adscore` 가 표본 하한까지 걸러 낸 값만.

    🔴 **클릭을 세는 곳은 모두 이것을 쓴다.** 「한도로 고르기」와 「필터로 뽑기」가
       각자 다른 클릭률을 쓰면 같은 검색어의 2주 클릭이 두 화면에서 다르게
       나온다(2026-09-21 — 한쪽은 `adscore` 의 클릭률, 한쪽은 모바일 클릭률을 써서
       「산재보험」이 23.2회와 16.3회로 갈렸다).
    """
    from chiyu import adscore

    out: dict[str, float] = {}
    try:
        scored = adscore.build(df)
        if not scored.empty:
            for _, item in scored.iterrows():
                value = _clean(item.get("클릭률"))
                if value is not None and str(item.get("클릭률추정") or "") != "추정":
                    out[str(item.get("키워드") or "")] = float(value)
    except Exception as exc:  # noqa: BLE001 — 사유를 화면에 그대로 올린다
        notes.append(f"실측 클릭률을 읽지 못해 전부 기본값({adscore.FALLBACK_CTR}%)으로 셉니다 — {exc}")
    return out


def budget_plan(params: dict[str, str] | None = None) -> dict[str, Any]:
    """한도를 정하면 **그 안에서 켤 검색어만** 돌려준다.

    `limit` 기간 전체 한도(원) — 주면 `daily` 대신 이것을 쓴다 ·
    `daily` 하루 예산(원) · `days` 기간(일) ·
    `minClicks` 검색어당 최소 클릭(2주 기준, 기본 10회) ·
    `rowCap` 한 줄이 한도에서 차지할 수 있는 최대 비율(기본 제한 없음) ·
    `costlyOver` 이 금액을 넘는 입찰가는 「값비싼 구간」으로 분리(원) ·
    `maxPerGroup` 지갑당 등록 상한.

    ## 🔴 API 를 부르지 않는다 — 창고에서 고른다 (대표님 지시 2026-09-21)

    전에는 화면이 한도를 바꿀 때마다 네이버에 물었다. 느리고, 값이 그때그때
    달라져 어제와 오늘을 대조할 수도 없었다. 지금은 `collect_estimate.py` 가
    미리 받아 둔 **창고**(`예상노출_입찰사다리.json`)를 읽고 **필터만** 한다.

    ## 🔴 개수를 늘리지 않는다 — 한 칸씩 올려 산다 (대표님 지시 2026-09-21)

    돈을 쓰는 방법은 둘이다. **검색어를 하나 더 켜거나, 켠 검색어의 입찰가를
    한 칸 올리거나.** 이 함수는 매번 둘 중 «1,000원에 클릭이 더 붙는 쪽»을
    사고, 더 살 게 없으면 멈춘다. 그래서 값이 오를수록 클릭이 많이 붙는
    검색어에는 돈이 모이고, 3~4클릭짜리 줄이 스무 개 늘어서는 일이 없다.

    ⚠️ 이 규칙은 **총 클릭을 최대로 만들지 않는다.** 총 클릭만 보면 맨 아래
       칸을 여러 개 사는 쪽이 크다(사다리 아래가 클릭당 단가가 싸다). 그러나
       2주 3.7클릭짜리로는 그 검색어가 문의를 만드는지 알 수 없다 — 클릭을
       **쓸 수 있는 크기로** 모으는 것이 이 시험의 목적이다.

    ## 🔴 검색량 × 클릭률로 세지 않는다

    그 식은 확장검색을 못 세서 실측보다 37배 낮았고(#070), 그 값으로 자르면
    2주에 0.05회짜리 줄이 목록을 채웠다. 지금 쓰는 노출은 **네이버가 준
    추정**이다 — 「이 값을 걸면 몇 번 뜨나」를 입찰가 10단으로 직접 물은 값.

    ⚠️ 클릭률만은 여전히 우리 값이다(`adscore`). 네이버는 추정 응답에서 클릭을
       대개 0 으로 주기 때문이다. 검색량 200회 이상 72개의 실측 중앙값을 쓴다.
    """
    from chiyu import adscore, funnel
    from chiyu import channel as channel_mod

    params = params or {}

    def _num(name: str, default: float, lo: float, hi: float) -> float:
        raw = str(params.get(name) or "").strip()
        if not raw:
            return default
        try:
            value = float(raw)
        except ValueError:
            return default
        return min(max(value, lo), hi)

    # 🔴 **기준은 파일에 저장해 둔다** (대표님 지시 2026-09-21). 한도·기간·
    #    검색어당 최소 클릭·전환율·목표 손님 수를 매번 다시 넣지 않는다 —
    #    저장해 두면 키워드만 새로 수집해도 **같은 자로** 다시 줄이 선다.
    #    화면이 값을 주면 그 값이 이기고, 안 주면 저장된 기준을 쓴다.
    saved = funnel.load(OUT)
    목표 = saved.get("목표") or {}

    days = int(_num("days", int(목표.get("기간") or DAYS_BASE), 1, 90))
    limit_param = int(_num("limit", int(목표.get("한도") or 0), 0, 100_000_000))
    daily = (max(int(limit_param / days), 70) if limit_param
             else int(_num("daily", 2000, 70, 100_000)))
    limit = limit_param or daily * days
    target = _num("targetCustomers", float(목표.get("손님") or 0), 0, 1000)
    # 🔴 기본값을 1.0 으로 되돌렸다 (2026-09-21). 「한 줄이 한도의 30%를 넘으면
    #    뺀다」는 **개수를 늘리려고** 둔 마개였는데, 지금은 한곳에 모으는 것이
    #    목적이다. 사무소가 굳이 흩고 싶을 때만 이 값을 내린다.
    row_cap = _num("rowCap", 1.0, 0.05, 1.0)
    # 🔴 「값비싼 구간」 지갑을 기본으로 끈다 (2026-09-21). 그 지갑은 진입가
    #    바닥에서 사던 시절에 «비싼 줄이 예산을 먹는다»를 막으려고 둔 것인데,
    #    지금은 값을 **일부러 올려** 사므로 고른 것이 전부 「비싼 줄」이 된다
    #    (실측: 3개 전부 값비싼 구간). 갈래는 값이 아니라 **말의 성격**으로
    #    나누는 것이 사무소에 쓸모 있다. 값으로 가르고 싶으면 이 값을 내린다.
    costly_over = int(_num("costlyOver", 100_000, 70, 100_000))
    # 한 번 클릭이 하루 예산의 절반을 넘으면 그 검색어 하나가 하루를 끝낸다.
    bid_cap = int(daily * BID_CAP_RATIO)
    min_clicks = _num("minClicks", float(목표.get("검색어당최소클릭") or MIN_CLICKS_BASE),
                      0.0, 1000.0) * days / DAYS_BASE
    max_per_group = int(_num("maxPerGroup", 20, 1, 500))

    df, workbook = _frame("all")
    df = _with_channel(df)
    notes: list[str] = [workbook.get("warning")] if workbook.get("warning") else []
    store = _est_store()
    ladders = store.get("행") or {}
    office, office_note = _office_metrics()
    scenario = str(params.get("scenario") or "").strip() or None
    link = funnel.chain(office, saved, scenario=scenario)
    head = {"daily": daily, "days": days, "limit": limit, "bid_cap": bid_cap,
            "rowCap": row_cap, "costlyOver": costly_over,
            "minClicks": round(min_clicks, 1), "target": round(target, 1) or None,
            "criteria": saved, "funnel": link, "funnel_limits": funnel.limits(link),
            "source": _source_for(OUT / EST_FILE, label="입찰가별 예상 성과 창고"),
            "workbook": workbook}
    if office_note:
        notes.append(office_note)
    if df.empty or "키워드" not in df:
        return {**head, "groups": [], "totals": None,
                "notes": notes + ["수집한 키워드 표가 없습니다."]}
    if not ladders:
        return {**head, "groups": [], "totals": None, "notes": notes + [
            "예상 성과 창고가 비어 있습니다. 「수집」에서 **입찰가별 예상 성과**를 "
            "한 번 돌리면 채워집니다. 그 전에는 「얼마를 걸면 몇 번 뜨나」를 알 수 "
            "없어 한도 안에서 고를 수가 없습니다."]}

    # 실측 클릭률은 `adscore` 가 판정한다(검색량이 작으면 못 믿는다는 하한 포함).
    ctr_by_kw = _ctr_by_keyword(df, notes)

    # 🔴 관련성·소음 판정을 여기서 다시 하지 않는다 — 워크북의 `제외사유` 와
    #    `channel.ad_pool`(기관·서식 · 권역 밖)을 그대로 읽는다. 창고를 채운
    #    기준과 같은 기준이라야 화면과 창고가 같은 말을 한다.
    index: dict[str, dict[str, Any]] = {}
    for _, item in df[channel_mod.ad_pool(df)].iterrows():
        row = _row_dict(item)
        kw = str(row.get("키워드") or "").strip()
        if not kw or str(row.get("제외사유") or "").strip():
            continue
        index.setdefault(kw, row)

    # ── 후보 만들기 ────────────────────────────────────────────────────
    # 검색어마다 «살 수 있는 칸»(입찰가별 노출·클릭·금액)과, 그중 클릭 하한을
    # 넘는 가장 싼 칸(`entry`)을 붙여 둔다.
    pool: dict[str, dict[str, Any]] = {}
    무노출 = 하한미달 = 0
    for kw, entry in ladders.items():
        row = index.get(str(kw).strip())
        if row is None:                      # 워크북에서 빠졌거나 광고 대상이 아니다
            continue
        ladder = _est_ladder(entry)
        if not any(value >= 1 for value in ladder.values()):
            무노출 += 1
            continue
        ctr = ctr_by_kw.get(kw, adscore.FALLBACK_CTR)
        rungs = _est_rungs(ladder, bid_cap, days, ctr)
        start = _est_entry(rungs, min_clicks)
        if start is None:
            하한미달 += 1
            continue
        volume = _clean(row.get("총검색량"))
        hidden = bool(str(row.get("검색량비고") or "").strip())
        pool[kw] = {
            "keyword": kw, "rungs": rungs, "entry": start,
            "volume": (None if hidden else (int(volume) if volume is not None else None)),
            "hidden": hidden,
            "ctr": round(ctr, 2), "ctr_measured": kw in ctr_by_kw,
            "ads": int(_clean(row.get("노출광고수")) or 0),
            "intent": row.get("검색의도"), "disease": row.get("매칭질병"),
            "job": row.get("매칭직종"), "grade": row.get("추천등급"),
            "group": _plan_group(row, rungs[start]["bid"], costly_over),
        }

    # ── 한 칸씩 사기 ───────────────────────────────────────────────────
    # 매번 «1,000원당 클릭이 가장 많이 붙는 한 수»를 산다. 그 한 수는
    #   ① 아직 안 켠 검색어를 클릭 하한 칸에서 켜기, 또는
    #   ② 이미 켠 검색어의 입찰가를 한 칸 올리기
    # 둘 중 하나다. 같은 자로 재기 때문에 «개수를 늘릴까 값을 올릴까»를
    # 사람이 고르지 않아도 된다.
    row_limit = limit * row_cap
    at: dict[str, int] = {}        # 켠 검색어 → 지금 서 있는 칸
    used = 0
    per_group: dict[str, int] = {key: 0 for key, _ in _PLAN_GROUPS}

    def _clicks_of(chosen: dict[str, int]) -> float:
        return sum(pool[kw]["rungs"][step]["clicks"] for kw, step in chosen.items())

    # 목표 손님 수를 채우는 데 필요한 클릭. 전환 사슬이 덜 찼으면 `None` 이라
    # 목표로 멈추지 않는다 — 모르는 값으로 예산을 끊지 않는다.
    need_clicks = None
    if target:
        rate_click = (link["클릭당문의"] or {}).get("rate")
        rate_conv = (link["문의당착수"] or {}).get("rate")
        if rate_click and rate_conv:
            need_clicks = target / (rate_click * rate_conv)

    while True:
        if need_clicks is not None and _clicks_of(at) >= need_clicks:
            break
        best: tuple[float, str, int, int] | None = None   # (효율, 검색어, 칸, 추가금액)
        for kw, item in pool.items():
            rungs, here = item["rungs"], at.get(kw)
            if here is None:
                step, base_cost, base_clicks = item["entry"], 0, 0.0
                if per_group[item["group"]] >= max_per_group:
                    continue
            else:
                step = here + 1
                if step >= len(rungs):
                    continue
                base_cost, base_clicks = rungs[here]["cost"], rungs[here]["clicks"]
            add_cost = rungs[step]["cost"] - base_cost
            add_clicks = rungs[step]["clicks"] - base_clicks
            if add_cost <= 0 or add_clicks <= 0:
                continue
            if used + add_cost > limit or rungs[step]["cost"] > row_limit:
                continue
            score = add_clicks / add_cost
            if best is None or score > best[0]:
                best = (score, kw, step, add_cost)
        if best is None:
            break
        _score, kw, step, add_cost = best
        if kw not in at:
            per_group[pool[kw]["group"]] += 1
        at[kw] = step
        used += add_cost

    # ── 고른 결과 펴기 ─────────────────────────────────────────────────
    def _row(kw: str, step: int, **extra: Any) -> dict[str, Any]:
        item, rung = pool[kw], pool[kw]["rungs"][step]
        return {key: item[key] for key in
                ("keyword", "volume", "hidden", "ctr", "ctr_measured", "ads",
                 "intent", "disease", "job", "grade", "group")} | {
            "bid": rung["bid"], "imp": rung["imp"],
            "clicks": rung["clicks"], "cost": rung["cost"],
            # 「한 칸 더 올리면 얼마에 몇 클릭이 붙나」 — 남은 한도가 생겼을 때
            # 사무소가 손으로 올릴 수 있게 다음 칸을 함께 낸다.
            "next": (pool[kw]["rungs"][step + 1]
                     if step + 1 < len(pool[kw]["rungs"]) else None),
            "steps": len(pool[kw]["rungs"]), "step": step,
            # 클릭에서 손님까지. 사슬이 덜 찼으면 `None` — 0 으로 채우지 않는다.
            "funnel": funnel.expect(rung["clicks"], rung["cost"], link)} | extra

    groups: list[dict[str, Any]] = []
    for key, label in _PLAN_GROUPS:
        taken = sorted((_row(kw, step) for kw, step in at.items()
                        if pool[kw]["group"] == key),
                       key=lambda item: -item["clicks"])
        # 못 담은 후보는 **왜 못 담았는지**와 함께 낸다. 값이 비싸서인지,
        # 한도가 다 차서인지가 다른 이야기다.
        rest = []
        for kw, item in pool.items():
            if item["group"] != key or kw in at:
                continue
            entry = item["rungs"][item["entry"]]
            why = ("한 줄이 한도의 {:.0%}를 넘습니다".format(row_cap)
                   if entry["cost"] > row_limit else
                   "남은 한도({:,}원)로는 이 검색어의 {:,}원짜리 칸을 못 삽니다"
                   .format(max(limit - used, 0), entry["cost"]))
            rest.append(_row(kw, item["entry"], why=why))
        rest.sort(key=lambda item: -item["clicks"])
        spent = sum(item["cost"] for item in taken)
        groups.append({
            "key": key, "label": label,
            "candidates": len(taken) + len(rest), "picked": len(taken),
            "clicks": round(sum(item["clicks"] for item in taken), 1),
            "cost": spent, "imp": sum(item["imp"] for item in taken),
            "ratio": round(spent / used, 3) if used else None,
            "rows": taken, "dropped": rest[:20],
        })

    picked = [row for group in groups for row in group["rows"]]
    clicks = round(sum(row["clicks"] for row in picked), 1)
    info = [row for row in picked if str(row.get("intent") or "").startswith("3_")]

    # ── 클릭에서 손님까지 ─────────────────────────────────────────────
    got = funnel.expect(clicks, used, link)
    # 🔴 **점 하나를 내보내지 않는다.** 전환은 업계 평균이라 보수~낙관이 몇 배로
    #    갈린다. 세 줄을 늘 함께 보내 화면이 폭을 숨기지 못하게 한다.
    scale = funnel.scenarios(clicks, used, office, saved)
    # 목표를 못 채웠으면 «얼마가 더 있어야 하나»를 낸다. 한도를 늘리라는 말이
    # 아니라, 이 한도로는 거기까지 못 간다는 사실을 숫자로 보여 주는 것이다.
    target_note = None
    if target and need_clicks is not None:
        if clicks + 0.05 >= need_clicks:
            target_note = {"reached": True, "need_clicks": round(need_clicks, 1),
                           "need_cost": used}
        else:
            # 지금 단가(클릭당 실제 소진)가 그대로 이어진다고 보고 역산한다.
            per_click = used / clicks if clicks else None
            target_note = {
                "reached": False, "need_clicks": round(need_clicks, 1),
                "need_cost": int(round(need_clicks * per_click)) if per_click else None}
    notes.append(
        f"노출은 **네이버가 준 추정**입니다 — 「이 검색어를 얼마에 걸면 몇 번 뜨나」를 "
        f"입찰가 {len(store.get('입찰가단') or [])}단 × 기기 2종으로 미리 받아 둔 "
        f"창고({store.get('수집일') or '수집일 미상'} 수집, 검색어 {len(ladders):,}개)에서 "
        "골랐습니다. 이 화면은 네이버를 부르지 않습니다.")
    보기 = ""
    if picked:
        top = max(picked, key=lambda row: row["clicks"])
        바닥 = pool[top["keyword"]]["rungs"][0]
        if 바닥["bid"] < top["bid"]:
            보기 = (f"「{top['keyword']}」는 {바닥['bid']:,}원에 걸면 {days}일 "
                    f"{바닥['clicks']}클릭인데 {top['bid']:,}원에 걸면 {top['clicks']}클릭입니다 — "
                    f"클릭당 단가는 {바닥['bid']:,}원이 싸지만 {바닥['clicks']}클릭으로는 그 말이 "
                    "문의를 만드는지 알 수 없습니다. ")
    notes.append(
        f"🔴 **검색어 개수를 늘리지 않고 한 칸씩 올려 샀습니다.** {보기}그래서 **검색어당 "
        f"{min_clicks:.0f}회**를 먼저 넘기고, 남은 한도는 «1,000원당 클릭이 가장 많이 붙는 "
        "쪽»에 — 새 검색어를 켜든 입찰가를 한 칸 올리든 — 붙였습니다.")
    notes.append(
        f"클릭은 노출의 {adscore.FALLBACK_CTR}%(검색량 200회 이상 72개의 실측 중앙값)로 "
        "셉니다 — 네이버 추정 응답은 클릭을 대개 0 으로 주기 때문입니다.")
    notes.append(
        f"창고 {len(ladders):,}개 중 {무노출:,}개는 어느 값을 걸어도 네이버가 노출 0 을 "
        f"주고, {하한미달:,}개는 클릭당 최대 {bid_cap:,}원 안에서 {days}일 "
        f"{min_clicks:.0f}회를 못 넘겨 빠졌습니다. 네이버 추정은 보수적입니다 — "
        "「구로노무사」는 사무소 실측에서 90일 13만 노출인데 이 API 는 0 을 줍니다.")
    # 「값비싼 구간」은 기본으로 꺼 둔 지갑이라(`costly_over`), 비어 있는 것이
    # 정상이다. 그것을 「검색량이 작아 못 담았다」로 적으면 거짓말이 된다.
    켜진지갑 = {key for key, _ in _PLAN_GROUPS} - (
        {"costly"} if costly_over >= bid_cap else set())
    없음 = [group["label"] for group in groups
            if group["key"] in 켜진지갑 and not group["picked"] and not group["candidates"]]
    밀림 = [group["label"] for group in groups
            if group["key"] in 켜진지갑 and not group["picked"] and group["candidates"]]
    if 없음:
        notes.append(
            f"🔴 **{' · '.join(없음)} 에는 후보가 하나도 없습니다.** 그 계열은 검색량이 "
            f"작아 클릭당 {bid_cap:,}원까지 올려도 {days}일 {min_clicks:.0f}회를 못 채웁니다 — "
            "돈으로 살 수 있는 말이 아니라 글로 가야 하는 말입니다(플레이북 §10).")
    if 밀림:
        notes.append(
            f"{' · '.join(밀림)} 은 조건을 넘는 후보가 있는데 **한도에 밀렸습니다.** "
            "지갑을 펴면 무엇이 얼마에 밀렸는지 줄마다 적혀 있습니다.")
    if info:
        notes.append(
            f"방법·절차를 알아보는 정보형이 {len(info)}개 들어 있습니다"
            f"({', '.join(row['keyword'] for row in info[:5])}). 플레이북은 이런 말에 "
            "광고 대신 글을 쓰라고 합니다 — 클릭이 나는 구간이 여기뿐이라 담았으니, "
            "빼시려면 그만큼 클릭이 줄어듭니다.")
    if got:
        clk, cvt = link["클릭당문의"], link["문의당착수"]
        notes.append(
            f"손님 수는 **클릭 {clicks}회 × 클릭당 문의 {clk['rate'] * 100:.1f}% × "
            f"문의당 착수 {cvt['rate'] * 100:.0f}%** = 약 {got['customers']}명입니다. "
            f"클릭당 문의는 {clk['source']}, 문의당 착수는 {cvt['source']}입니다.")
        if not link["measured"]:
            폭 = [row for row in scale if row["이름"] in ("보수", "낙관")]
            범위 = (f" 보수~낙관으로 보면 {폭[0]['손님']}~{폭[-1]['손님']}명입니다."
                    if len(폭) == 2 else "")
            notes.append(
                "🔴 **이 전환율은 이 사무소가 잰 값이 아니라 업계 평균입니다.** 공개된 "
                "한국 산재 노무사 수치가 없어 미국 구글애즈 법률 업종과 한국 일반 "
                "랜딩페이지 값을 가져왔습니다 — 시작점일 뿐이고, 틀리면 손님 수와 "
                f"손님당 비용이 그 배수만큼 통째로 틀립니다.{범위}")
    if target_note and not target_note["reached"]:
        notes.append(
            f"🔴 **목표 {target:.0f}명은 이 한도로 못 채웁니다.** 목표를 채우려면 클릭 "
            f"{target_note['need_clicks']}회가 필요한데 한도 {limit:,}원으로는 {clicks}회까지입니다"
            + (f" — 지금 단가면 약 {target_note['need_cost']:,}원이 듭니다."
               if target_note.get("need_cost") else "."))
    return {
        **head, "groups": groups,
        "totals": {"budget": limit, "cost": used,
                   "ratio": round(used / limit, 3) if limit else None,
                   "clicks": clicks,
                   "imp": sum(row["imp"] for row in picked),
                   "picked": len(picked),
                   "candidates": len(pool),
                   "per_keyword": round(clicks / len(picked), 1) if picked else 0,
                   "info": len(info),
                   # 클릭에서 손님까지. 사슬이 덜 찼으면 `None` 이고 `scale` 이 대신 온다.
                   "funnel": got, "scale": scale, "target": target_note},
        "notes": notes,
    }


BLOG_FILE = "블로그문서수.json"


def _blog_counts() -> tuple[dict[str, int], dict[str, Any]]:
    """블로그 문서수 — 워크북(발굴이 센 상위 300개) + `collect_blogcount.py` 창고.

    창고 값이 있으면 그것을 쓴다(더 최근이고, 필터가 보는 말 전부를 센다).
    실패로 남은 `None` 은 **빼고** 돌려준다 — 0건과 섞이면 「글이 비어 있다」가 된다.
    """
    counts: dict[str, int] = {}
    for view in ("recommended", "disease"):
        sheet, _source = _frame(view)
        if sheet.empty or "블로그문서수" not in sheet:
            continue
        for kw, value in zip(sheet["키워드"].astype(str).str.strip(), sheet["블로그문서수"]):
            value = _clean(value)
            if value is not None:
                counts.setdefault(kw, int(value))
    cache = _read_json(OUT / BLOG_FILE) or {}
    for kw, value in (cache.get("문서수") or {}).items():
        if value is not None:
            counts[str(kw).strip()] = int(value)
    return counts, {"file": BLOG_FILE, "collected": cache.get("수집일"),
                    "from_cache": sum(1 for v in (cache.get("문서수") or {}).values()
                                      if v is not None)}


def _filter_row(row: dict[str, Any], member: dict[str, list[str]], fid: str,
                weights: dict[str, float]) -> dict[str, Any]:
    return {
        "keyword": row["kw"], "score": _clean(row["score"]), "grade": row["grade"],
        "rank": int(row["rank"]),
        "volume": _clean(row["vol"]), "masked": bool(row["masked"]),
        "ads": _clean(row["ads"]), "entry": _clean(row["entry"]),
        "blog": _clean(row["blog"]), "ctr": _clean(row["ctr"]),
        "wh_clicks": _clean(row["wh_clicks"]), "wh_bid": _clean(row["wh_bid"]),
        "intent": row["intent"] or None, "disease": row["disease"] or None,
        "job": row["job"] or None, "area": bool(row["area"]),
        # 이 말이 걸린 **다른** 필터. 여럿에 걸릴수록 이유가 겹친다는 뜻이다.
        "also": [other for other in member.get(row["kw"], []) if other != fid],
        "parts": {name: _clean(row.get(f"항목:{name}")) for name in weights},
    }


def keyword_filters(params: dict[str, str] | None = None) -> dict[str, Any]:
    """필터 A~H 로 나눠 뽑은 키워드와 점수. 계약 — 화면 「필터로 뽑기」.

    `filter` 를 주면 그 필터의 줄 **전부**를, 안 주면 필터마다 상위 `top`(기본 10)개와
    요약을 준다. `minScore`(0~100) · `grade`(S·A·B·C, 쉼표로 여럿)로 거른다.

    🔴 **여기도 네이버를 부르지 않는다.** 워크북 · `블로그문서수.json` ·
       `예상노출_입찰사다리.json` 을 키워드로 붙여 필터만 한다. 새 수집을 돌리면
       같은 필터·같은 점수식으로 다시 줄이 선다 — 기준은 `키워드_선별기준.json` 의
       `필터` 칸에 저장된다.
    """
    from chiyu import adscore, funnel
    from chiyu import channel as channel_mod
    from chiyu import filters as filter_mod

    params = params or {}
    saved = funnel.load(OUT)
    목표 = saved.get("목표") or {}
    days = int(목표.get("기간") or DAYS_BASE)
    daily = max(int((목표.get("한도") or 100_000) / max(days, 1)), 70)
    # budget_plan 과 같은 규칙 — 한 번 클릭이 하루 예산의 절반을 넘지 않게.
    bid_cap = int(daily * BID_CAP_RATIO)

    df, source = _frame("all")
    df = _with_channel(df)
    if df.empty or "키워드" not in df:
        return {"filters": [], "overlap": [], "source": source,
                "notes": ["수집한 키워드 표가 없습니다."]}
    reason = df["제외사유"].fillna("").astype(str).str.strip() if "제외사유" in df else ""
    pool = df[(reason == "") & channel_mod.ad_pool(df)]
    local, _local_source = _frame("local")
    # 동네 말(필터 H)은 「구로노무사」처럼 산재 말이 없어도 받으므로 관련성 판정을
    # 건너뛴다. 그래도 **이 사무소가 맡지 않는 일**(제외어·괴롭힘·임금체불…)은 뺀다 —
    # 「구로임금체불노무사」가 동네 말로 올라오면 안 된다.
    if not local.empty and "키워드" in local:
        from chiyu import scoring
        from chiyu.seeds import Vocabulary

        vocab = Vocabulary.load()
        local = local[[scoring.off_target(str(k), vocab) is None for k in local["키워드"]]]
    blog, blog_meta = _blog_counts()
    notes: list[str] = [source.get("warning")] if source.get("warning") else []
    table = filter_mod.frame(pool, local, blog, _est_store().get("행") or {},
                             bid_cap, days, adscore.FALLBACK_CTR,
                             ctr_map=_ctr_by_keyword(df, notes),
                             month_days=LADDER_MONTH_DAYS)
    ran = filter_mod.run(table, saved.get("필터") or {})

    which = str(params.get("filter") or "").strip().upper()
    top = int(_clean(params.get("top")) or (0 if which else 10))
    min_score = float(_clean(params.get("minScore")) or 0)
    grades = {g.strip().upper() for g in str(params.get("grade") or "").split(",") if g.strip()}

    out_filters = []
    for f in ran["filters"]:
        hit = ran["results"][f.id]
        base = filter_mod.BY_ID[f.id]
        shown = hit[hit["score"] >= min_score] if not hit.empty else hit
        if grades and not shown.empty:
            shown = shown[shown["grade"].isin(grades)]
        if which and f.id != which:
            rows = []
        else:
            view = shown.head(top) if top else shown
            rows = [_filter_row(r, ran["member"], f.id, f.weights)
                    for r in view.to_dict("records")]
        out_filters.append({
            "id": f.id, "name": f.name, "what": f.what, "channel": f.channel,
            "basis": f.basis, "caution": f.caution,
            "condition": f.cond_text(f.params) if f.cond_text else "",
            "params": f.params, "defaults": {"params": base.params, "weights": base.weights},
            "changed": f.params != base.params or f.weights != base.weights,
            "weights": [{"key": k, "weight": w, "label": filter_mod.COMPONENTS[k]["label"],
                         "how": filter_mod.COMPONENTS[k]["how"]} for k, w in f.weights.items()],
            "count": int(len(hit)), "shown": int(len(shown)),
            "grades": {g: int((hit["grade"] == g).sum()) for g in ("S", "A", "B", "C")}
                      if not hit.empty else {},
            "rows": rows,
        })

    # 여러 필터에 걸린 말 — 이유가 겹치는 말이 가장 믿을 만하다.
    scores = {f.id: dict(zip(ran["results"][f.id]["kw"], ran["results"][f.id]["score"]))
              for f in ran["filters"]}
    overlap = []
    for kw, ids in ran["member"].items():
        if len(ids) < 2:
            continue
        overlap.append({"keyword": kw, "filters": ids,
                        "avg": round(sum(scores[i][kw] for i in ids) / len(ids), 1)})
    overlap.sort(key=lambda item: (-len(item["filters"]), -item["avg"]))

    with_blog = int(table["blog"].notna().sum())
    if source.get("rechecked"):
        notes.append(
            f"수집 뒤에 바뀐 규칙으로 {source['rechecked']}개를 더 걸렀습니다 — 「산재 밖 노무 업무」"
            "(괴롭힘·임금체불·해고…, `data/other_work.txt`)와 「직종+노무사」만 있는 말입니다. "
            "워크북에는 남아 있고 다음 발굴 때 같은 규칙으로 빠집니다.")
    notes.append(
        f"블로그 문서수는 {with_blog:,}/{len(table):,}개에 있습니다"
        + ("." if with_blog >= len(table) * 0.9 else
           " — 나머지는 필터 C 에서 빠집니다. 「수집」에서 블로그 문서수를 돌리면 채워집니다."))
    notes.append(
        "점수는 **필터 안의 순위**로 매긴 0~100점입니다. 필터끼리 점수를 비교하지 마십시오 — "
        "A 의 90점과 C 의 90점은 각자 무리 안에서 앞쪽이라는 뜻일 뿐입니다.")
    notes.append(
        "가중치는 측정값이 아니라 설계 선택입니다. 필터의 목적을 가장 직접 말하는 항목에 "
        "큰 몫을 줬고, 바꾸면 `키워드_선별기준.json` 에 저장됩니다.")
    return {
        "filters": out_filters, "overlap": overlap[:50], "total": int(len(table)),
        "bid_cap": bid_cap, "days": days, "blog": {**blog_meta, "with": with_blog},
        "source": source, "notes": notes,
    }


PAGE1_FILE = "1페이지_입찰가.json"


def page_one(keywords: list[str], *, refresh: bool = False) -> dict[str, Any]:
    """검색어 여럿의 «1페이지에 뜨려면 얼마» — 모바일 5위·PC 10위(막차가)와 1위가.

    🔴 왜 (2026-09-28, 대표님: "등록했다는데 네이버에 검색하면 1페이지에 안 뜬다 —
       1페이지에 뜨기 위한 입찰가도 알려 달라"). 화면의 평균 순위는 **90일 평균**이고
       대부분이 확장검색(비슷한 검색어) 노출이다. 그 말을 그대로 쳤을 때 1페이지에 드는지는
       네이버의 순위별 입찰가 추정(`average-position-bid`)으로만 알 수 있다.

    값은 세 곳에서 온다 — 먼저 있는 것을 쓴다.
      ① 기기별 진입가 파일(매일 수집, `collect_device.py`)
      ② 보관(`1페이지_입찰가.json`, 설정의 「키워드 보관 시간」 안)
      ③ 네이버에 지금 묻기 — 50개씩 묶어 기기 2 × 순위 2 = 4회
    `refresh=True` 면 ①·②를 건너뛰고 ③을 한다.

    ⚠️ 막차가는 «평균 N위» 추정이라 그 값으로 걸어도 어떤 검색에서는 밀린다(`pagebid` 머리말).
    ⚠️ 70원은 «싸다»가 아니라 «네이버가 값을 모른다»다(#038) — `모름` 으로 표시한다.
    """
    from chiyu import adpush
    from chiyu.pagebid import FLOOR, PAGE_LAST

    want = [k for k in dict.fromkeys(str(k).strip() for k in keywords) if k]
    hours = adpush.keyword_cache_hours()
    out: dict[str, dict[str, Any]] = {}
    source: dict[str, str] = {}

    def cell(last: Any, first: Any) -> dict[str, Any]:
        last_v = int(last) if isinstance(last, (int, float)) else None
        first_v = int(first) if isinstance(first, (int, float)) else None
        return {"last": last_v, "first": first_v,
                "last_unknown": last_v is not None and last_v <= FLOOR,
                "first_unknown": first_v is not None and first_v <= FLOOR}

    dev_file = _read_json(OUT / "기기별_진입가.json") or {}
    dev_rows = dev_file.get("검색어") or []
    dev = ({str(r.get("키워드") or "").strip(): r for r in dev_rows if isinstance(r, dict)}
           if isinstance(dev_rows, list) else {})
    if not refresh:
        for k in want:
            r = dev.get(k)
            if r and (r.get("모바일막차가") is not None or r.get("PC막차가") is not None):
                out[k] = {d: cell(r.get(f"{d}막차가"), r.get(f"{d}1위가")) for d in ("모바일", "PC")}
                source[k] = f"기기별 진입가({dev_file.get('수집일') or '?'} 수집)"
    store = _read_json(OUT / PAGE1_FILE) or {}
    items = store.get("items") or {}
    if not refresh:
        for k in want:
            got = items.get(k)
            if k not in out and got and _fresh(str(got.get("at") or ""), hours):
                out[k] = got["value"]
                source[k] = f"보관({got.get('at')})"
    need = [k for k in want if k not in out]
    error, calls = None, 0
    if need:
        try:
            from chiyu.api import NaverAdsClient
            from chiyu.config import Settings

            client = NaverAdsClient(Settings.load())
            got_bids: dict[tuple[str, str], dict[str, int]] = {}
            for device, api in (("모바일", "MOBILE"), ("PC", "PC")):
                got_bids[(device, "last")] = client.average_position_bid(need, device=api, position=PAGE_LAST[device])
                got_bids[(device, "first")] = client.average_position_bid(need, device=api, position=1)
            calls = client.call_count
            now = datetime.now().isoformat(timespec="seconds")
            for k in need:
                value = {d: cell(got_bids[(d, "last")].get(k), got_bids[(d, "first")].get(k))
                         for d in ("모바일", "PC")}
                if all(value[d]["last"] is None and value[d]["first"] is None for d in value):
                    continue
                out[k] = value
                source[k] = "방금 네이버에서 받음"
                items[k] = {"at": now, "value": value}
            store["items"] = items
            try:
                (OUT / PAGE1_FILE).write_text(json.dumps(store, ensure_ascii=False, indent=1), encoding="utf-8")
            except OSError:
                pass
        except Exception as exc:  # noqa: BLE001 — 키가 없거나 네이버 오류. 사유를 그대로 낸다
            error = f"{type(exc).__name__}: {exc}"
    return {"rows": out, "source": source, "page_last": PAGE_LAST, "hours": hours,
            "calls": calls, "error": error,
            "missing": [k for k in want if k not in out]}


# 실측 평균 순위가 1페이지 안인데 네이버 추정이 지금 입찰가의 이 배수보다 크면 «추정이 크게 비싸다».
ESTIMATE_DOUBT = 3


def page_one_verdict(value: dict[str, Any] | None, bid: int | None, cap: int | None,
                     device: str = "모바일", actual_rank: float | None = None,
                     actual_days: int | None = None) -> dict[str, Any] | None:
    """지금 입찰가로 1페이지(그 기기 막차가)에 드는가 — 한 줄 판정과 올릴 값.

    🔴 **실측이 추정보다 먼저다** (2026-09-28). 네이버 추정(`average-position-bid`)은 이 계정에서
       실측과 크게 어긋났다 — 「폐암산재」 모바일 5위 추정 37,690원인데 실측은 200원 입찰로
       90일 평균 1.8위였다(#070 의 «추정이 214배 비쌌다»와 같은 현상). 추정만 보여 주면 사무소가
       입찰가를 수십 배 올리게 된다. 그래서 실측 평균 순위가 있으면 그것을 먼저 말하고, 추정이
       그보다 `ESTIMATE_DOUBT`배 넘게 비싸면 «추정이 크게 비싸다»고 붙인다.
       ⚠️ 실측 순위는 확장검색 노출까지 합친 평균이다 — 이 말을 그대로 쳤을 때의 순위와 다를 수 있다.
    """
    from chiyu.pagebid import PAGE_LAST

    if not value or device not in value:
        if actual_rank:
            return {"state": "실측", "target": None, "actual_rank": actual_rank,
                    "say": f"실측 평균 {actual_rank:g}위({actual_days or '?'}일, 확장검색 포함) — 네이버 1페이지 추정은 아직 받지 못했습니다"}
        return None
    c = value[device]
    last = c.get("last")
    if last is None:
        return {"state": "모름", "say": f"{device} 1페이지 값을 받지 못했습니다", "target": None}
    page = PAGE_LAST[device]
    estimate = int(-(-int(last) // 10) * 10)
    if actual_rank and bid and actual_rank <= page:
        doubt = estimate > bid * ESTIMATE_DOUBT and not c.get("last_unknown")
        return {"state": "실측 안", "target": None, "actual_rank": actual_rank, "estimate": estimate, "doubt": doubt,
                "say": (f"실측으로는 {bid:,}원에 평균 {actual_rank:g}위({actual_days or '?'}일) — 1페이지({page}위까지) 안입니다"
                        + (f". 네이버 추정({estimate:,}원)은 실측보다 크게 비쌉니다 — 추정만 보고 올리지 마세요"
                           if doubt else ""))}
    if c.get("last_unknown"):
        return {"state": "모름", "target": None,
                "say": (f"네이버가 {device} 1페이지 값을 모릅니다(70원) — 경쟁이 거의 없어 최저가로도 뜰 수 있지만 "
                        "보장은 아닙니다")}
    target = estimate                               # 10원 단위 올림
    first = c.get("first")
    first_text = (f" · 1위는 약 {int(-(-int(first) // 10) * 10):,}원"
                  if isinstance(first, (int, float)) and not c.get("first_unknown") else "")
    if bid is None:
        # 아직 광고에 없는 말 — 견줄 입찰가가 없으니 «얼마면 뜨나»만 말한다.
        return {"state": "미등록", "target": target, "over_cap": cap is not None and target > cap,
                "say": (f"{device} 1페이지 끝({page}위)에 뜨려면 네이버 추정 약 {target:,}원{first_text}"
                        + (f" — 한도 {cap:,}원보다 비쌉니다" if cap is not None and target > cap else "")
                        + ". 추정은 이 계정 실측보다 크게 비싸게 나온 적이 있습니다")}
    if bid >= target:
        return {"state": "안", "target": target,
                "say": f"지금 {bid:,}원 ≥ {device} 1페이지 끝({PAGE_LAST[device]}위) 추정 {target:,}원 — 평균적으로 1페이지 안입니다"}
    over_cap = cap is not None and target > cap
    return {"state": "밖", "target": target, "over_cap": over_cap, "actual_rank": actual_rank,
            "up": (target - bid) if bid is not None else None,
            "say": ((f"실측 평균 {actual_rank:g}위({actual_days or '?'}일)로 1페이지 밖입니다. " if actual_rank else "")
                    + f"지금 {bid or 0:,}원 < {device} 1페이지 끝({PAGE_LAST[device]}위) 네이버 추정 {target:,}원 — "
                    "이 말을 그대로 치면 1페이지 밖일 수 있습니다"
                    + (f". 한도 {cap:,}원으로는 1페이지까지 못 올립니다" if over_cap else
                       f". {target - (bid or 0):,}원 올리면 1페이지 끝에 걸칩니다"))}


# 실측 근거로 쓸 최소 표본 · 기준. 「시작가」는 1페이지 비율이 START_RATE 이상인 가장 싼 입찰가,
# 「안 뜨면 올릴 값」은 STEP_RATE 이상인 가장 싼 입찰가. 표본이 모자라면 실측을 쓰지 않는다.
EVIDENCE_MIN_START = 5
EVIDENCE_MIN_STEP = 3
EVIDENCE_START_RATE = 0.6
EVIDENCE_STEP_RATE = 0.9


def _bid_evidence() -> dict[str, Any]:
    """이 계정의 실측 — **입찰가마다 실제로 몇 위에 떴나.** 추천 입찰가의 근거다.

    🔴 왜 (2026-09-28, 대표님: "네이버가 값 모름인데 어캐 추천 목록에 뜬 건지 … 정확하게 근거를
       제시해 주고 추천 가격도 제시해야 하는 거 아닌가"). 네이버 입찰가 추정은 이 계정에서 거의
       맞지 않았다 — 하루 기준 진입가는 94%가 70원(=모름)이고, 「산재보험」 1페이지 추정은 3,560원인데
       실제로는 70원에 평균 3.4위였다. 믿을 수 있는 가격 근거는 **이 계정이 실제로 건 값과 그 결과**다.

    입찰가별로 줄을 모아 «평균 순위가 1페이지(모바일 5위) 안이었던 비율»과 실제 클릭당 비용을 센다.
    ⚠️ 성과 파일의 입찰가는 **지금 걸린 값**이다 — 90일 동안 바뀌었을 수 있다.
    ⚠️ 평균 순위에는 확장검색(비슷한 검색어) 노출이 섞여 있다.
    """
    from chiyu.pagebid import PAGE_LAST

    perf = performance_payload()
    if str((perf.get("source") or {}).get("mode")) != "live":
        return {"usable": False, "levels": [], "why": "광고 성과 실측이 없습니다(수집 전이거나 예시 값)."}
    page = PAGE_LAST["모바일"]
    by_bid: dict[int, list[dict[str, Any]]] = {}
    for row in perf.get("keywords") or []:
        imp = int(row.get("노출수") or 0)
        rank = _clean(row.get("평균순위"))
        bid = _clean(row.get("입찰가"))
        if imp <= 0 or rank is None or not isinstance(bid, (int, float)):
            continue
        by_bid.setdefault(int(bid), []).append(row)
    levels = []
    for bid in sorted(by_bid):
        rows = by_bid[bid]
        ok = [r for r in rows if float(r["평균순위"]) <= page]
        cpcs = [int(r.get("광고비") or 0) / int(r["클릭수"]) for r in rows if int(r.get("클릭수") or 0) > 0]
        levels.append({
            "bid": bid, "n": len(rows), "page1": len(ok), "rate": round(len(ok) / len(rows), 2),
            "cpc_min": int(min(cpcs)) if cpcs else None, "cpc_max": int(max(cpcs)) if cpcs else None,
            "ok": [(r["키워드"], r["평균순위"]) for r in sorted(ok, key=lambda r: -int(r.get("노출수") or 0))[:3]],
            "bad": [(r["키워드"], r["평균순위"]) for r in rows if r not in ok][:3],
        })
    start = next((lv for lv in levels if lv["n"] >= EVIDENCE_MIN_START and lv["rate"] >= EVIDENCE_START_RATE), None)
    step = next((lv for lv in levels if start and lv["bid"] > start["bid"]
                 and lv["n"] >= EVIDENCE_MIN_STEP and lv["rate"] >= EVIDENCE_STEP_RATE), None)
    days = (perf.get("period") or {}).get("일수") or 90
    return {"usable": bool(start), "levels": levels, "start": start, "step": step, "days": days, "page": page,
            "collected": perf.get("collected_at"),
            "why": None if start else (f"실측 표본이 모자랍니다 — 한 입찰가에 {EVIDENCE_MIN_START}개 이상 걸려 있고 "
                                       f"그중 {int(EVIDENCE_START_RATE * 100)}% 이상이 1페이지였던 값이 없습니다. "
                                       "네이버 추정으로 대신합니다.")}


def ad_picks(params: dict[str, str] | None = None,
             registered: set[str] | None = None) -> dict[str, Any]:
    """광고 등록 후보 — 「검색광고」 탭의 「검색어 고르기」. 규칙은 `chiyu.adselect` 하나다.

    `device` 모바일·PC(기본 모바일) · `daily` 넣을 광고그룹의 하루 예산(입찰 한도를
    정한다 — 안 주면 설정의 하루 최대). `registered` 는 계정에 이미 있는 검색어(부르는
    쪽이 계정 구조 캐시에서 준다). 안 주면 이 앱으로 등록한 원장만 본다.

    🔴 **네이버를 부르지 않는다.** 워크북 · 기기별 진입가 파일만 읽는다. 일괄 등록
       (`serve._ads_bulk`)이 **같은 함수**를 다시 불러 서버에서 입찰가를 정한다 —
       화면이 보낸 입찰가는 쓰지 않는다.
    """
    from chiyu import adaccount, adpush, adselect

    params = params or {}
    device = str(params.get("device") or "모바일")
    if device not in ("모바일", "PC"):
        device = "모바일"
    try:
        daily = int(float(params.get("daily") or 0)) or adaccount.daily_ceiling()
    except (TypeError, ValueError):
        daily = adaccount.daily_ceiling()
    daily = min(daily, adaccount.daily_ceiling())
    rule = adselect.BidRule(device, adpush.bid_basis(), adpush.bid_ceiling(), daily)

    df, source = _frame("all")
    df = _with_channel(df)
    if registered is None:
        index, _meta = _ad_log_index()
        registered = set(index)
    evidence = _bid_evidence()
    result = adselect.select(df, _read_json(OUT / "기기별_진입가.json"), rule,
                             registered=registered, evidence=evidence)
    result["evidence"] = evidence
    # 실측 표를 읽었다는 안내(`mode=live`)는 경고가 아니다 — 그때는 싣지 않는다.
    notes = ([source.get("warning")] if source.get("warning") and source.get("mode") != "live" else [])
    if not (result["bid_rule"].get("prices_collected")):
        notes.append("기기별 입찰가 파일이 없어 워크북의 한 달 기준 진입가로 겁니다(더 비싸게 나옵니다). "
                     "「지금 최신화」로 기기별 진입가를 받으면 하루 기준으로 바뀝니다.")
    return {**result, "source": source, "notes": notes,
            "limits": {"max_bid": adpush.bid_ceiling(), "daily_ceiling": adaccount.daily_ceiling(),
                       "month_ceiling": adpush.month_ceiling(), "basis": adpush.bid_basis(),
                       "confirmed": adpush.limits_confirmed()}}


def ad_registry() -> dict[str, Any]:
    """등록한 광고 키워드 원장(계약 §3.3) — 실행 로그 + 성과 결합."""
    index, meta = _ad_log_index()
    payload = performance_payload()
    demo = str((payload.get("source") or {}).get("mode")) != "live"
    perf = {str(row.get("키워드") or "").strip(): row
            for row in (payload.get("keywords") or [])}

    df, _source = _frame("all")
    intents: dict[str, str] = {}
    if not df.empty and "키워드" in df and "검색의도" in df:
        for keyword, intent in zip(df["키워드"].astype(str).str.strip(),
                                   df["검색의도"].fillna("").astype(str)):
            intents.setdefault(keyword, intent)

    rows: list[dict[str, Any]] = []
    for name, item in index.items():
        stats = perf.get(name) or {}
        clk = None if demo else int(stats.get("클릭수") or 0)
        cost = None if demo else int(stats.get("광고비") or 0)
        rows.append({
            "keyword": name,
            "group": stats.get("광고그룹") or item.get("group") or None,
            "bid": item.get("bid"),
            "registered_at": item.get("registered_at") or None,
            "status": item.get("status"),
            "imp": None if demo else int(stats.get("노출수") or 0),
            "clk": clk,
            "cost": cost,
            "cpc": round(cost / clk) if (cost is not None and clk) else None,
            "avg_rank": None if demo else _clean(stats.get("평균순위")),
            "intent": intents.get(name) or None,
            # 계약 §14.2 — 이 검색어를 **어느 URL 로** 걸었나(UTM 포함).
            # 옛 등록에는 기록이 없어 `None` 이다 — 화면은 그때 「—」를 적는다.
            "url": item.get("url"),
            "urls": item.get("urls"),
        })
    rows.sort(key=lambda row: ((row["cost"] or 0), (row["clk"] or 0)), reverse=True)

    groups: dict[str, dict[str, Any]] = {}
    for row in rows:
        key = str(row.get("group") or "미상")
        entry = groups.setdefault(key, {"id": key, "name": key, "count": 0})
        entry["count"] += 1

    if not meta.get("exists"):
        source = _empty_source(
            "광고 등록 이력 없음",
            "아직 이 앱으로 등록한 광고 키워드가 없습니다. 「검색광고 → 새로 등록하기」에서 "
            "검색어를 넣으면 원장이 채워집니다.")
    else:
        from chiyu import adpush

        source = _source_for(adpush.LOG, label="광고 실행 감사 로그")
        notes = []
        if demo:
            notes.append("광고 성과가 실측이 아니라 노출·클릭·비용 열을 비웠습니다.")
        if meta.get("dangling"):
            notes.append(f"등록을 시도했지만 결과 기록이 없는 건이 {meta['dangling']}건 있습니다 — "
                         "광고관리자에서 직접 확인하세요.")
        if notes:
            source["warning"] = " / ".join(notes)

    return {
        "demo": demo,
        "source": source,
        "rows": rows,
        "totals": {
            "count": len(rows),
            "on": sum(1 for row in rows if row.get("status") == "on"),
            "cost": None if demo else sum(int(row.get("cost") or 0) for row in rows),
            "clk": None if demo else sum(int(row.get("clk") or 0) for row in rows),
        },
        "groups": sorted(groups.values(), key=lambda item: -item["count"]),
    }


# ── 실행 제안 (계약 §13.1) ────────────────────────────────────────────────
#
# 🔴 **새 판정 규칙을 짜지 않는다.** 임계는 전부 이미 이 프로젝트 어딘가에서
#    측정돼 쓰이던 값이고, 여기서는 그 출처를 상수 주석에 적어 둔다. 새 숫자를
#    지어내면 광고 화면과 이 화면이 서로 다른 말을 한다(#069 와 같은 부류).
#
# 🔴 **성과가 실측일 때만 만든다.** 데모 성과로 제안을 만들면 사무소는 가짜
#    숫자를 보고 진짜 광고를 손댄다 — `serve.py` 의 `/api/ads/pause` 가 이미
#    같은 이유로 데모를 막는다.

# 평균 노출순위가 이 이하면 «필요 이상으로 위에 있다». 네이버 모바일 파워링크는
# 1페이지에 5자리(`pagebid.PAGE_LAST`)라, 2위 이내는 막차가보다 한참 위를 산 것이다.
RANK_STRONG = 2
# 평균 노출순위가 이보다 낮으면 1페이지 끝자락이거나 밖이다(모바일 5자리 기준).
RANK_WEAK = 5
# 입찰가가 막차가의 이 배수를 넘으면 «깎을 여지»로 본다.
BID_DOWN_MULT = 1.5
# 깎을 때 목표 배수. 막차가 그대로 걸면 «평균» 이라 밀리는 검색이 생기므로
# (`chiyu/pagebid.py` 모듈 주석) 여유를 조금 둔다.
BID_DOWN_TARGET = 1.2
# 「비싸다」를 말하려면 클릭이 이만큼은 있어야 한다. `adops.MIN_CLICK`(5)의 두 배 —
# 입찰가를 **실제로 바꾸는** 제안이라 카드보다 표본을 더 요구한다.
BID_DOWN_MIN_CLICK = 10
# 중지를 말하려면 이만큼은 눌려 봤어야 한다.
PAUSE_MIN_CLICK = 20
# 한 검색어가 월 예산의 이 몫을 넘게 쓰면 «돈 먹는 검색어»다. `adops.c01` 이
# 상위 몇 개가 광고비의 **절반**을 쓰는지 보는 것과 같은 물음의 1개짜리 판이다.
PAUSE_COST_SHARE = 0.05
# 효과 추정 폭. `what_if` 의 `CLICK_BAND`(±25%)보다 넓게 잡는다 — 입찰가를 바꾼
# 뒤의 CPC 는 클릭 수보다 더 흔들린다(경매라 남의 입찰가에 달렸다).
# 🔴 측정값이 아니라 **가정**이다. 화면에 그렇게 적는다.
EFFECT_BAND = 0.30
# 등록 제안은 한 번에 이만큼만. 계약 §13.1 표의 «상위 5».
REGISTER_TOP = 5
# 글 제안은 이만큼만. 계약 §13.1 표의 «상위 3».
CONTENT_TOP = 3
# 상담 의도가 없는 검색어 라벨. `chiyu/analyze.py` 의 `INTENT_LABEL` 4단계 값 그대로다.
INTENT_OTHER = "4_기타"


def _office_metrics() -> tuple[dict[str, Any] | None, str | None]:
    """앱이 금고에서 써 둔 비식별 집계(`사무소_지표.json`). 없으면 (None, 사유).

    🔴 **없으면 없다고 말한다.** 경로별 문의·착수는 이 파일에만 있고 엔진은
       모른다. 비어 있을 때 0 으로 채우면 「어느 매체도 문의를 못 만든다」는
       거짓 결론이 나온다.
    """
    path = OUT / "사무소_지표.json"
    data = _read_json(path)
    if not data:
        return None, ("사무소 지표 파일이 아직 없습니다 — 앱에서 AI 에이전트를 한 번 열면 "
                      "만들어집니다. 경로별 문의·착수·문의당 비용을 못 읽어 매체 제안은 "
                      "세우지 않았습니다.")
    return data, None


def _last_bid(keyword: str, device: str = "모바일") -> int | None:
    """1페이지 막차가. `기기별_진입가.json` 에 있는 값을 그대로 읽는다.

    🔴 70원은 «싸다»가 아니라 «네이버가 모른다»다(#038 · `adresolve` 와 같은 규칙).
       모르는 값으로 목표 입찰가를 만들면 근거 없는 최저가를 걸게 되므로 None 이다.
    """
    row, _source = _device_row(keyword)
    if not row:
        return None
    value = row.get(f"{device}막차가")
    try:
        value = int(value)
    except (TypeError, ValueError):
        return None
    return value if value > 70 else None


def _entry_bid(row: dict[str, Any] | None) -> int | None:
    """진입가. 수집 표의 `최소노출입찰가` 를 그대로 쓴다 — 새로 조회하지 않는다."""
    if not row:
        return None
    for column in ("최소노출입찰가", "진입가"):
        value = _clean(row.get(column))
        if isinstance(value, (int, float)) and int(value) > 0:
            return int(value)
    return None


# 성과 파일의 창은 30일이 아니다(실측 90일). 「월 예산의 5%」·「월 절감」은
# **한 달치**를 견주는 말이므로 창 길이로 나눠 30일로 환산한다.
# 🔴 환산하지 않으면 90일 지출을 월 예산과 견주게 되어 거의 모든 검색어가
#    「돈 먹는 것」이 된다 — 실제로 첫 판에서 40개 중 34개가 중지 제안으로
#    나왔다(2026-09-13 스크래치 실측). 부풀린 것은 규칙이 아니라 단위였다.
MONTH_DAYS = 30


def _per_month(value: float, days: Any) -> float:
    """창 길이로 나눠 30일치로 환산한다. 창을 모르면 그대로 둔다."""
    try:
        span = int(days)
    except (TypeError, ValueError):
        return float(value)
    return float(value) * MONTH_DAYS / span if span > 0 else float(value)


def _effect(label: str, value: float, unit: str = "원", *,
            band: float = EFFECT_BAND) -> dict[str, Any]:
    low, high = value * (1 - band), value * (1 + band)
    return {"label": label, "low": int(round(min(low, high))),
            "high": int(round(max(low, high))), "unit": unit}


def _monthly_budget(office: dict[str, Any] | None) -> tuple[int | None, str]:
    """이 달에 쓰기로 한 돈과 그 출처. 없으면 (None, 사유).

    금고(`limits.monthlyBudget` → `pacing.budget`)가 1차 출처다. 앱이 아직
    지표를 쓰지 않았으면 엔진 쪽 값(`CHIYU_MONTHLY_BUDGET`)을 쓴다.
    """
    pacing = (office or {}).get("pacing") or {}
    budget = pacing.get("budget")
    if isinstance(budget, (int, float)) and budget > 0:
        return int(budget), "금고의 월 예산(사무소_지표.json · pacing.budget)"
    from chiyu import adpush

    env_budget = adpush.monthly_budget()
    if env_budget:
        return int(env_budget), "엔진 설정의 월 예산(CHIYU_MONTHLY_BUDGET)"
    return None, "월 예산이 정해져 있지 않습니다"


def _ctr_median(rows: list[dict[str, Any]]) -> float | None:
    """노출이 충분한 검색어들의 클릭률 중앙값. 표본이 없으면 None.

    하한은 `adops.MIN_IMP` 를 그대로 빌린다 — 「노출이 이만큼은 있어야 클릭률을
    말한다」는 이미 정해 둔 값이고, 여기서 새 숫자를 정하면 두 곳이 어긋난다.
    """
    from chiyu import adops

    values = [int(row.get("클릭수") or 0) / int(row["노출수"])
              for row in rows if int(row.get("노출수") or 0) >= adops.MIN_IMP]
    if not values:
        return None
    values.sort()
    middle = len(values) // 2
    return values[middle] if len(values) % 2 else (values[middle - 1] + values[middle]) / 2


def actions() -> dict[str, Any]:
    """오늘 무엇을 실행할까(계약 §13.1). 성과가 실측일 때만 만든다.

    한 표로 엮는 것들 — `adops` 의 카드 판정(돈 먹는 검색어·노출 0·클릭 0),
    `bidfloor` 의 «진입가를 유지한다», `adpause` 의 «사람이 고른 것만 내린다»,
    `channel.route` 의 배정, `recommendations` 의 줄, 그리고 앱이 쓴
    `사무소_지표.json` 의 경로별 문의·착수·페이스.

    🔴 **여기서 광고를 바꾸지 않는다.** 각 항의 `execute` 는 화면이 확인창 뒤에
       그대로 보낼 요청일 뿐이고, 관문은 `/api/ads/bid`·`/api/ads/pause` 에 있다.
    """
    from chiyu import adpush

    now = datetime.now().isoformat(timespec="seconds")
    perf = performance_payload()
    perf_source = perf.get("source") or {}
    demo = str(perf_source.get("mode")) != "live"
    period = perf.get("period") or {}
    window = {"from": period.get("since"), "to": period.get("until"),
              "days": period.get("일수")}

    if demo:
        return {
            "demo": True,
            "source": _empty_source(
                "실행 제안 — 성과 실측 대기",
                "검색광고 성과가 오늘 수집되면 채워집니다. 예시 성과로는 제안을 "
                "만들지 않습니다 — 가짜 숫자를 보고 진짜 광고를 손대게 됩니다."),
            "generated_at": now,
            "window": window,
            "items": [],
            "summary": {"savings_low": 0, "savings_high": 0, "spend_room": None},
        }

    office, office_note = _office_metrics()
    notes: list[str] = [note for note in [office_note] if note]
    cap = adpush.bid_ceiling()
    budget, budget_basis = _monthly_budget(office)

    perf_rows = [row for row in (perf.get("keywords") or []) if row.get("키워드")]
    perf_by_keyword = {str(row["키워드"]).strip(): row for row in perf_rows}
    median_ctr = _ctr_median(perf_rows)

    registry = ad_registry()
    registered = {str(row.get("keyword") or "").strip(): row
                  for row in (registry.get("rows") or [])}

    frame, frame_source = _frame("all")
    frame = _with_channel(frame)
    if frame_source.get("warning"):
        notes.append(frame_source["warning"])
    stored: dict[str, dict[str, Any]] = {}
    if not frame.empty and "키워드" in frame:
        for _index, record in frame.iterrows():
            stored.setdefault(str(record["키워드"]).strip(), _row_dict(record))

    # 검색어별 문의 귀속. 🔴 **표가 비어 있으면 «0건» 이 아니라 «모른다» 다.**
    #    금고가 검색어를 하나도 귀속하지 못한 상태에서 «이 검색어는 문의를 못
    #    만든다» 로 읽으면 등록분 전부가 중지 후보가 된다.
    lead_rows = ((office or {}).get("marketing") or {}).get("keywords") or []
    lead_by_keyword: dict[str, int] = {}
    for row in lead_rows:
        name = str(row.get("name") or "").strip()
        if name:
            lead_by_keyword[name] = int(row.get("n") or 0)
    lead_known = bool(lead_rows)
    if office is not None and not lead_known:
        notes.append("금고에 검색어별 문의 귀속이 아직 한 건도 없어 「문의를 못 만든다」는 "
                     "판정은 쓰지 않았습니다(0건이 아니라 모르는 것입니다).")

    items: list[dict[str, Any]] = []
    savings = 0.0

    # ── 1) bid_down — 필요 이상으로 위에 있다 ───────────────────────────
    for keyword, entry in registered.items():
        stats = perf_by_keyword.get(keyword)
        if not stats:
            continue
        bid = _clean(entry.get("bid"))
        rank = _clean(stats.get("평균순위"))
        clicks = int(stats.get("클릭수") or 0)
        cost = int(stats.get("광고비") or 0)
        last = _last_bid(keyword)
        if not (isinstance(bid, (int, float)) and isinstance(rank, (int, float)) and last):
            continue
        if not (float(rank) <= RANK_STRONG and int(bid) >= last * BID_DOWN_MULT
                and clicks >= BID_DOWN_MIN_CLICK):
            continue
        target = max(int(round(last * BID_DOWN_TARGET)), 70)
        if target >= int(bid):
            continue
        cpc = cost / clicks
        # CPC 가 입찰가에 비례한다고 **가정**한다. 경매라 실제로는 남의 입찰가에
        # 달렸고, 그래서 폭(±30%)을 붙여 낸다.
        new_cpc = cpc * target / int(bid)
        saved = _per_month((cpc - new_cpc) * clicks, window.get("days"))
        savings += saved
        items.append({
            "id": f"bid_down:{keyword}",
            "kind": "bid_down",
            "title": f"「{keyword}」 입찰가를 {int(bid):,}원에서 {target:,}원으로 내립니다",
            "why": [
                f"평균 노출순위가 {float(rank):.1f}위입니다 — 1페이지 안쪽이라 "
                "지금보다 덜 내도 보입니다.",
                f"입찰가 {int(bid):,}원이 1페이지 막차가 {last:,}원의 "
                f"{int(bid) / last:.1f}배입니다.",
                f"최근 {window.get('days') or '?'}일 클릭 {clicks:,}회 · 광고비 "
                f"{cost:,}원 · 클릭당 {round(cpc):,}원.",
            ],
            "effect": _effect(
                f"한 달 절감 (클릭당 {round(cpc):,}원에서 {round(new_cpc):,}원으로 × "
                f"클릭 {clicks:,}회를 30일로 환산)",
                saved),
            "keyword": keyword,
            "current": {"bid": int(bid), "avg_rank": float(rank), "clk": clicks,
                        "cost": cost, "cpc": round(cpc)},
            "proposal": {"bid": target},
            "execute": {"route": "ads/bid",
                        "body": {"items": [{"keyword": keyword, "bid": target}],
                                 "confirm": True}},
            "priority": 1,
            "basis": [
                f"막차가 {last:,}원 × {BID_DOWN_TARGET} (기기별_진입가.json · 모바일막차가)",
                f"기준: 평균순위 {RANK_STRONG}위 이하 · 입찰가 막차가×{BID_DOWN_MULT} 이상 · "
                f"클릭 {BID_DOWN_MIN_CLICK}회 이상",
                "CPC 가 입찰가에 비례한다고 가정한 추정입니다 — 측정값이 아닙니다.",
            ],
        })

    # ── 2) bid_up — 노출은 되는데 자리가 밀린다 ─────────────────────────
    if median_ctr is None:
        notes.append("클릭률 중앙값을 낼 표본이 없어 「입찰가 올리기」 제안은 세우지 않았습니다.")
    else:
        from chiyu import adops

        for keyword, entry in registered.items():
            stats = perf_by_keyword.get(keyword)
            if not stats:
                continue
            imp = int(stats.get("노출수") or 0)
            clicks = int(stats.get("클릭수") or 0)
            rank = _clean(stats.get("평균순위"))
            bid = _clean(entry.get("bid"))
            entry_bid = _entry_bid(stored.get(keyword))
            if imp < adops.MIN_IMP or not isinstance(rank, (int, float)):
                continue
            ctr = clicks / imp
            if not (float(rank) > RANK_WEAK and ctr < median_ctr
                    and entry_bid and entry_bid <= cap):
                continue
            if isinstance(bid, (int, float)) and entry_bid <= int(bid):
                continue          # 이미 진입가 이상으로 걸려 있다
            extra_clicks = _per_month(imp * (median_ctr - ctr), window.get("days"))
            extra_cost = extra_clicks * entry_bid
            cost = int(stats.get("광고비") or 0)
            items.append({
                "id": f"bid_up:{keyword}",
                "kind": "bid_up",
                "title": f"「{keyword}」 입찰가를 진입가 {entry_bid:,}원으로 올립니다",
                "why": [
                    f"평균 노출순위가 {float(rank):.1f}위입니다 — 1페이지({RANK_WEAK}자리) "
                    "바깥이라 보이고도 안 눌립니다.",
                    f"클릭률 {ctr * 100:.2f}% 로 등록분 중앙값 {median_ctr * 100:.2f}% 보다 "
                    f"낮습니다 (노출 {imp:,}회).",
                    f"진입가 {entry_bid:,}원은 상한 {cap:,}원 안입니다.",
                ],
                "effect": _effect(
                    f"한 달 추가 클릭 (노출 {imp:,}회 × 클릭률 차 "
                    f"{(median_ctr - ctr) * 100:.2f}%p 를 30일로 환산)",
                    extra_clicks, unit="클릭"),
                "keyword": keyword,
                "current": {"bid": int(bid) if isinstance(bid, (int, float)) else None,
                            "avg_rank": float(rank), "clk": clicks, "cost": cost,
                            "cpc": round(cost / clicks) if clicks else None},
                "proposal": {"bid": entry_bid},
                "execute": {"route": "ads/bid",
                            "body": {"items": [{"keyword": keyword, "bid": entry_bid}],
                                     "confirm": True}},
                "priority": 2,
                "basis": [
                    f"진입가 {entry_bid:,}원 (수집 표의 최소노출입찰가)",
                    f"기준: 노출 {adops.MIN_IMP:,}회 이상 · 평균순위 {RANK_WEAK}위 초과 · "
                    "클릭률이 등록분 중앙값 미만 · 진입가가 상한 이하",
                    f"비용은 클릭당 {entry_bid:,}원으로 월 {round(extra_cost):,}원쯤 늘 수 "
                    "있습니다 (추가 클릭이 전부 일어났을 때의 상한).",
                ],
            })

    # ── 3) pause — 돈만 먹는다 ──────────────────────────────────────────
    if budget is None:
        notes.append(f"{budget_basis} — 「중지」 제안은 월 예산 대비 비중으로 판정하므로 "
                     "세우지 않았습니다.")
    else:
        threshold = budget * PAUSE_COST_SHARE
        for keyword, entry in registered.items():
            stats = perf_by_keyword.get(keyword)
            if not stats or entry.get("status") != "on":
                continue
            cost = int(stats.get("광고비") or 0)
            clicks = int(stats.get("클릭수") or 0)
            monthly_cost = _per_month(cost, window.get("days"))
            if monthly_cost < threshold or clicks < PAUSE_MIN_CLICK:
                continue
            intent = str((stored.get(keyword) or {}).get("검색의도") or "").strip()
            no_lead = lead_known and not lead_by_keyword.get(keyword)
            if not (no_lead or intent == INTENT_OTHER):
                continue
            reasons = [
                f"최근 {window.get('days') or '?'}일 광고비 {cost:,}원 = 한 달 "
                f"{round(monthly_cost):,}원 — 월 예산 {budget:,}원의 "
                f"{monthly_cost / budget * 100:.0f}% 입니다"
                f"(기준 {PAUSE_COST_SHARE:.0%}).",
                f"클릭 {clicks:,}회로 판단할 만큼은 눌렸습니다(기준 {PAUSE_MIN_CLICK}회).",
            ]
            if no_lead:
                reasons.append("이 검색어로 귀속된 문의가 0건입니다"
                               "(사무소_지표.json · marketing.keywords).")
            if intent == INTENT_OTHER:
                reasons.append(f"검색의도가 「{intent}」 입니다 — 상담을 찾는 검색이 아닙니다.")
            savings += monthly_cost
            items.append({
                "id": f"pause:{keyword}",
                "kind": "pause",
                "title": f"「{keyword}」 광고를 내립니다(일시중지)",
                "why": reasons,
                "effect": _effect(f"한 달 절감 (최근 {window.get('days') or '?'}일 "
                                  f"{cost:,}원을 30일로 환산)",
                                  monthly_cost, band=0.0),
                "keyword": keyword,
                "current": {"bid": _clean(entry.get("bid")),
                            "avg_rank": _clean(stats.get("평균순위")),
                            "clk": clicks, "cost": cost,
                            "cpc": round(cost / clicks) if clicks else None},
                "proposal": {"action": "pause"},
                "execute": {"route": "ads/pause",
                            "body": {"keywords": [keyword], "pause": True, "confirm": True}},
                "priority": 1,
                "basis": [
                    f"기준: 한 달로 환산한 비용이 월 예산의 {PAUSE_COST_SHARE:.0%} 이상 · "
                    f"클릭 {PAUSE_MIN_CLICK}회 이상 · "
                    f"(문의 귀속 0 또는 검색의도 {INTENT_OTHER})",
                    budget_basis,
                    "지우는 것이 아니라 일시중지입니다 — 언제든 다시 켤 수 있습니다(adpause).",
                ],
            })

    # ── 4) budget — 페이스 ──────────────────────────────────────────────
    pacing = (office or {}).get("pacing") or {}
    status = str(pacing.get("status") or "")
    spend_room: int | None = None
    if status in {"under", "over"}:
        spent = int(pacing.get("spent") or 0)
        ideal = float(pacing.get("idealToDate") or 0)
        spend_room = int(round(ideal - spent))
        if status == "under":
            title = f"이번 달 예산이 {abs(spend_room):,}원 남는 속도입니다 — 등록 후보에 씁니다"
            proposal = {"action": "register_more"}
        else:
            title = (f"이번 달 예산을 {abs(spend_room):,}원 초과하는 속도입니다 — "
                     "입찰가부터 내립니다")
            proposal = {"action": "bid_down_first"}
        items.append({
            "id": f"budget:{pacing.get('month')}",
            "kind": "budget",
            "title": title,
            "why": [
                f"{pacing.get('month')} — {pacing.get('daysElapsed')}/"
                f"{pacing.get('daysInMonth')}일에 {spent:,}원을 썼습니다"
                f"(같은 속도면 예정 {int(pacing.get('projected') or 0):,}원).",
                f"오늘까지의 기준선은 {int(ideal):,}원입니다"
                f"(월 예산 {int(pacing.get('budget') or 0):,}원).",
            ],
            "effect": {"label": "기준선 대비 여유액" if status == "under" else "기준선 대비 초과액",
                       "low": abs(spend_room), "high": abs(spend_room), "unit": "원"},
            "proposal": proposal,
            "priority": 2,
            "basis": ["금고의 예산 페이스(사무소_지표.json · pacing) 를 그대로 읽었습니다 — "
                      "여기서 다시 계산하지 않습니다."],
        })

    # ── 5) register — 아직 안 켠 것 ─────────────────────────────────────
    if status == "under" and not frame.empty and "추천등급" in frame:
        # 🔴 진입가·월최대비용은 **`adscore.build`** 가 만든다 — `what_if` 의
        #    곡선(`hidden.build` → `bidcurve.scan`)도 같은 primitive 에서 온다.
        #    수집 시트에는 월최대비용 열이 없어서 여기서 다시 곱하면 실험 위젯과
        #    제안이 서로 다른 숫자를 말하게 된다.
        #    ⚠️ `_ops_data()["t_hidden_all"]` 을 쓰면 안 된다 — 그 표는 **검색량
        #       미공개 롱테일** 전용이라 등급이 붙은 줄이 구조적으로 하나도 없다
        #       (실측 400줄 중 S·A 0건, 2026-09-13).
        candidates: dict[str, tuple[int, float]] = {}
        table = None
        try:
            from chiyu import adscore

            graded = frame[frame["추천등급"].astype(str).str.strip().isin(["S", "A"])]
            table = adscore.build(graded) if not graded.empty else None
        except Exception as exc:  # noqa: BLE001 — 사유를 그대로 화면에 올린다
            notes.append(f"광고 후보표를 만들지 못해 「등록」 제안은 세우지 않았습니다 — "
                         f"{type(exc).__name__}: {exc}")
        if table is not None and not table.empty:
            for _index, record in table.iterrows():
                name = str(record.get("키워드") or "").strip()
                bid_value = pd.to_numeric(record.get("진입가"), errors="coerce")
                cost_value = pd.to_numeric(record.get("월최대비용"), errors="coerce")
                if not name or pd.isna(bid_value) or pd.isna(cost_value) or int(bid_value) <= 0:
                    continue
                candidates.setdefault(name, (int(bid_value), float(cost_value)))

        picked = 0
        for keyword, row in stored.items():
            if picked >= REGISTER_TOP:
                break
            if keyword in registered or keyword not in candidates:
                continue
            if str(row.get("추천등급") or "").strip() not in {"S", "A"}:
                continue
            entry_bid, month_cost = candidates[keyword]
            if entry_bid > cap:
                continue
            # 예상 클릭 = 월최대비용 ÷ 진입가. `what_if` 가 곡선을 그릴 때 쓰는
            # 관계를 그대로 되돌린 것이고 새 모델이 아니다.
            clicks = month_cost / entry_bid
            picked += 1
            items.append({
                "id": f"register:{keyword}",
                "kind": "register",
                "title": f"「{keyword}」 를 진입가 {entry_bid:,}원으로 등록합니다",
                "why": [
                    f"추천등급 {row.get('추천등급')} · 월 검색 "
                    f"{int(_clean(row.get('총검색량')) or 0):,}회입니다.",
                    f"진입가 {entry_bid:,}원으로 상한 {cap:,}원 안입니다.",
                    f"이번 달 예산이 기준선보다 {abs(spend_room or 0):,}원 남는 속도입니다.",
                ],
                "effect": _effect(
                    f"월 비용 (진입가 {entry_bid:,}원 × 예상 클릭 {clicks:.1f}회)",
                    month_cost),
                "keyword": keyword,
                "proposal": {"bid": entry_bid, "action": "register"},
                "execute": {"route": "ads/plan", "body": {"keywords": [keyword]}},
                "priority": 2,
                "basis": [
                    "예상 클릭 = 월최대비용 ÷ 진입가 (what-if 곡선과 같은 관계)",
                    "월최대비용은 그 검색어가 만들 수 있는 클릭을 전부 받았을 때의 "
                    "상한입니다 — 실제 소진은 이보다 적습니다(bidcurve 모듈 주석).",
                    f"기준: 추천등급 S·A · 진입가가 상한 이하 · 미등록 · 예산 페이스 under · "
                    f"상위 {REGISTER_TOP}",
                ],
            })

    # ── 6) channel — 매체를 옮긴다 ──────────────────────────────────────
    sources = [row for row in (((office or {}).get("marketing") or {}).get("sources") or [])
               if isinstance(row.get("cpl"), (int, float)) and float(row.get("cost") or 0) > 0]
    if len(sources) >= 2:
        ordered = sorted(sources, key=lambda row: float(row["cpl"]))
        best, worst = ordered[0], ordered[-1]
        if best["name"] != worst["name"] and float(worst["cpl"]) > float(best["cpl"]):
            moved = int(float(worst.get("cost") or 0))
            best_rate = (best.get("rate") or {}).get("low")
            worst_rate = (worst.get("rate") or {}).get("low")
            why = [
                f"「{worst['name']}」 문의당 {int(float(worst['cpl'])):,}원 "
                f"(문의 {int(worst.get('n') or 0)}건 · 지출 {moved:,}원).",
                f"「{best['name']}」 문의당 {int(float(best['cpl'])):,}원 "
                f"(문의 {int(best.get('n') or 0)}건 · "
                f"지출 {int(float(best.get('cost') or 0)):,}원).",
            ]
            if isinstance(best_rate, (int, float)) and isinstance(worst_rate, (int, float)):
                why.append(f"착수율 하한은 {worst['name']} {float(worst_rate) * 100:.0f}% · "
                           f"{best['name']} {float(best_rate) * 100:.0f}% 입니다"
                           "(95% 구간의 아래끝).")
            items.append({
                "id": f"channel:{worst['name']}->{best['name']}",
                "kind": "channel",
                "title": f"「{worst['name']}」 지출을 「{best['name']}」 로 옮깁니다",
                "why": why,
                "effect": {"label": f"옮길 수 있는 지출 (「{worst['name']}」 이번 창의 지출 전액)",
                           "low": moved, "high": moved, "unit": "원"},
                "proposal": {"action": "reallocate", "from": worst["name"], "to": best["name"]},
                "priority": 3,
                "basis": [
                    "경로별 문의·착수·문의당 비용은 금고 집계"
                    "(사무소_지표.json · marketing.sources)를 그대로 읽었습니다 — "
                    "여기서 다시 계산하지 않습니다.",
                    "표본이 얇으면 순위가 뒤집힙니다. 얼마를 옮길지는 분석 탭의 "
                    "예산 재배분이 정합니다.",
                ],
            })
    elif office is not None:
        notes.append("지출이 잡힌 경로가 둘 미만이라 매체 제안은 세우지 않았습니다.")

    # ── 7) content — 글로 먹을 것 ───────────────────────────────────────
    reco = recommendations({"limit": str(CONTENT_TOP)})
    content_rows = next((group.get("rows") or [] for group in (reco.get("groups") or [])
                         if group.get("key") == "content"), [])
    if not content_rows:
        # 🔴 «글감 없음» 을 조용히 넘기지 않는다. 왜 0건인지는 추천 쪽이 이미
        #    알고 있다(블로그 문서 수 열이 없다 등) — 그 사유를 그대로 옮긴다.
        reco_warning = (reco.get("source") or {}).get("warning")
        notes.append(f"글감 제안 0건 — {reco_warning}" if reco_warning
                     else "글감 제안 0건 — 채널 배정에서 블로그 쪽으로 난 검색어가 없습니다.")
    for row in content_rows[:CONTENT_TOP]:
        keyword = str(row.get("keyword") or "").strip()
        if not keyword:
            continue
        items.append({
            "id": f"content:{keyword}",
            "kind": "content",
            "title": f"이번 주 글 1건 — 「{keyword}」",
            "why": [str(row.get("reason") or "").strip()
                    or "채널 배정이 「블로그」 쪽으로 났습니다."],
            "effect": {"label": "유입 추정 없음", "low": None, "high": None, "unit": None},
            "keyword": keyword,
            "proposal": {"action": "write"},
            "priority": 3,
            "basis": ["채널 배정(channel.route)과 추천 목록을 그대로 씁니다 — "
                      "새 점수를 매기지 않습니다.",
                      "글이 얼마나 유입을 만들지는 이 도구가 모릅니다. 효과를 비워 둡니다."],
        })

    items.sort(key=lambda item: (item["priority"], item["kind"]))
    source = dict(perf_source)
    source["label"] = "실행 제안 — 실측 성과 기반"
    if notes:
        source["warning"] = " / ".join(dict.fromkeys([note for note in notes if note]))
    return {
        "demo": False,
        "source": source,
        "generated_at": now,
        "window": window,
        "items": items,
        "summary": {
            "savings_low": int(round(savings * (1 - EFFECT_BAND))),
            "savings_high": int(round(savings * (1 + EFFECT_BAND))),
            "spend_room": spend_room,
        },
    }


# ── 입찰 시뮬레이터 (계약 §13.3) ──────────────────────────────────────────

# 슬라이더 기본 눈금. 계약 §13.3 의 값 그대로다.
ESTIMATE_BIDS = (100, 300, 500, 1000, 2000, 3000)
# 한 번에 물을 입찰가 수의 상한. 네이버 공식 상한은 명시가 없어, 화면 곡선에
# 필요한 점 수를 넘지 않게 우리가 건다.
ESTIMATE_MAX_BIDS = 12


def _current_bid(keyword: str) -> int | None:
    """지금 걸려 있는 입찰가. 곡선 위에 현재 점을 찍으려고 낸다.

    이 앱으로 넣은 원장을 먼저 보고, 없으면 계정 성과 수집(광고관리자에서 직접 넣은 검색어 포함)을 본다.
    """
    for row in (ad_registry().get("rows") or []):
        if str(row.get("keyword") or "").strip() == keyword:
            value = _clean(row.get("bid"))
            return int(value) if isinstance(value, (int, float)) else None
    actual, _demo = _performance_row(keyword)
    value = _clean((actual or {}).get("bid"))
    return int(value) if isinstance(value, (int, float)) else None


def _sim_shape(keyword: str, points: list[dict[str, Any]]) -> dict[str, Any]:
    """네이버 추정 곡선을 **쓸 수 있는 모양**으로 고치고, 실측과 기간 환산을 붙인다.

    🔴 왜 (2026-09-28, 대표님: "시뮬레이터 수치가 아무것도 안 뜨네"). 네이버 예상 성과는
       ① 노출은 주면서 클릭을 0 으로 주거나(「산재보험」 1,500~3,000원 구간), ② 모든 입찰가에서
       노출 0 을 준다(「폐암산재」 — 그런데 이 계정 실측은 200원에 90일 노출 8,692·클릭 37).
       그대로 그리면 0 곡선이 된다. 그래서
         · 노출이 있는데 클릭이 0 이면 **노출 × 클릭률**로 채우고 `estimated` 로 표시한다
           (클릭률은 이 검색어 실측 → `adscore` 실측 → 표본 중앙값 순). 비용은 클릭 × 입찰가 —
           네이버는 입찰가 이하로만 받으므로 **최대치**다.
         · 모든 입찰가에서 노출 0 이면 곡선을 버리고 그 사실을 말한다.
         · 실측(90일 성과)이 있으면 **먼저** 붙인다 — 지금 입찰가에서 실제로 난 값과 기간 환산.
       값은 사무소가 정한 광고 기간(`adaccount.ad_period`, 기본 14일)으로 환산한다. 네이버 추정은
       한 달 기준이다(`collect_estimate` 와 같은 해석).
    """
    from chiyu import adaccount, adscore

    period = adaccount.ad_period()["days"]
    actual, _demo = _performance_row(keyword)
    ctr, ctr_from = None, None
    if actual and actual.get("imp"):
        ctr, ctr_from = actual["clk"] / actual["imp"] * 100, "이 검색어 실측 클릭률"
    if ctr is None or ctr <= 0:
        df, _src = _frame("all")
        measured = _ctr_by_keyword(df, []) if not df.empty else {}
        if keyword in measured:
            ctr, ctr_from = measured[keyword], "네이버 모바일 클릭률(검색량 200회 이상)"
        else:
            ctr, ctr_from = adscore.FALLBACK_CTR, f"표본 중앙값 {adscore.FALLBACK_CTR}%"
    scale = period / LADDER_MONTH_DAYS
    shaped, any_imp, filled = [], False, 0
    for point in points:
        imp = float(point.get("impressions") or 0)
        clk = float(point.get("clicks") or 0)
        cost = float(point.get("cost") or 0)
        bid = int(point.get("bid") or 0)
        any_imp = any_imp or imp > 0
        estimated = False
        if imp > 0 and clk <= 0:
            clk, cost, estimated = imp * ctr / 100, imp * ctr / 100 * bid, True
            filled += 1
        shaped.append({"bid": bid, "impressions": round(imp * scale), "clicks": round(clk * scale, 1),
                       "cost": int(round(cost * scale)), "estimated": estimated})
    real = None
    if actual and actual.get("days"):
        days = int(actual["days"]) or 90
        real = {**actual, "period": period,
                "clicks_period": round(actual["clk"] * period / days, 1),
                "cost_period": int(round(actual["cost"] * period / days)),
                "imp_period": int(round(actual["imp"] * period / days))}
    notes = []
    if not any_imp:
        notes.append("네이버 추정이 이 검색어에 모든 입찰가에서 노출 0 을 줍니다 — 곡선을 그릴 수 없습니다."
                     + (f" 이 계정 실측은 {actual.get('bid') or '?'}원에 {actual.get('days')}일 노출 {actual['imp']:,}회라 "
                        "추정과 맞지 않습니다. 아래 실측을 보십시오." if actual and actual.get("imp") else ""))
    elif filled:
        notes.append(f"네이버가 클릭을 0 으로 준 {filled}개 입찰가는 노출 × 클릭률 {ctr:.2f}%({ctr_from})로 채웠습니다. "
                     "비용은 클릭 × 입찰가라 최대치입니다(네이버는 입찰가 이하로만 받습니다).")
    notes.append(f"값은 광고 기간 {period}일로 환산했습니다(네이버 추정은 한 달 기준).")
    return {"points": shaped if any_imp else [], "actual": real, "ctr": round(ctr, 2), "ctr_from": ctr_from,
            "period": period, "sim_notes": notes, "usable": any_imp}


def estimate(params: dict[str, str] | None = None) -> dict[str, Any]:
    """입찰가별 성과 추정(계약 §13.3). **광고를 바꾸지 않는다.**

    보관은 한 장 보고서·팝업 상세와 **같은 파일**(`_report_cache`)을 쓰되
    하루 조회 상한에는 세지 않는다(`count=False`) — 상한은 검색어를 새로
    «발굴»하는 조회를 막으려고 둔 것이고, 이것은 이미 아는 검색어의 곡선이다.
    """
    from chiyu import adpush

    params = params or {}
    keyword = str(params.get("q") or "").strip()
    if not 1 <= len(keyword) <= 100:
        raise ValueError("추정할 검색어를 1~100자로 입력하세요.")
    device = "PC" if str(params.get("device") or "").upper() == "PC" else "모바일"
    api_device = "PC" if device == "PC" else "MOBILE"

    bids: list[int] = []
    for chunk in str(params.get("bids") or "").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        try:
            value = int(float(chunk))
        except ValueError:
            continue
        if 0 < value <= adpush.bid_ceiling() * 10:
            bids.append(value)
    bids = sorted(dict.fromkeys(bids))[:ESTIMATE_MAX_BIDS] or list(ESTIMATE_BIDS)

    hours = adpush.keyword_cache_hours()
    cache = _report_cache()
    cache_key = f"{keyword}|{device}|추정|{','.join(str(b) for b in bids)}"
    kept = (cache.get("items") or {}).get(cache_key)
    refresh = str(params.get("refresh") or "") in {"1", "true", "True"}
    if kept and not refresh and _fresh(kept.get("saved_at", ""), hours) and kept.get("row"):
        shape = _sim_shape(keyword, list((kept["row"] or {}).get("points") or []))
        return {
            "keyword": keyword, "device": device, "bids": bids,
            **shape, "available": shape["usable"],
            "current_bid": _current_bid(keyword),
            "source": {"mode": "cache", "label": "입찰가별 성과 추정(보관분)",
                       "file": KEYWORD_CACHE_FILE.name, "archive": ARCHIVE,
                       "updated_at": kept.get("saved_at"),
                       "warning": f"{hours}시간 안에 받아 둔 값이라 다시 사지 않았습니다."},
            "warning": f"{hours}시간 안에 받아 둔 값입니다({kept.get('saved_at')}).",
        }

    from chiyu.api import NaverAdsAPIError, NaverAdsClient
    from chiyu.config import Settings

    def _unavailable(reason: str) -> dict[str, Any]:
        shape = _sim_shape(keyword, [])
        return {
            "keyword": keyword, "device": device, "bids": bids, **shape,
            "available": False, "points": [], "current_bid": _current_bid(keyword),
            "source": _empty_source("입찰가별 성과 추정 없음", reason),
            "warning": reason,
        }

    try:
        settings = Settings.load()
        settings.require_credentials()
        client = NaverAdsClient(settings)
    except Exception as exc:  # noqa: BLE001 — 인증값 없음(ConfigError)도 여기로 온다
        return _unavailable("검색광고 API 인증값이 없거나 설정을 읽지 못했습니다 — "
                            f"{type(exc).__name__}: {exc}")

    try:
        points = client.estimate_performance(keyword, device=api_device, bids=bids)
    except NaverAdsAPIError as exc:
        # 🔴 네이버가 준 본문을 **그대로** 올린다. 「조회하지 못했습니다」로
        #    바꿔 적으면 무엇이 틀렸는지(키·시계·권한) 알 길이 없다.
        return _unavailable(f"네이버 검색광고 API 오류 {exc.status}: {exc.body}")
    except Exception as exc:  # noqa: BLE001
        return _unavailable(f"{type(exc).__name__}: {exc}")

    if not points:
        return _unavailable(f"네이버가 「{keyword}」 의 입찰가별 추정을 돌려주지 "
                            "않았습니다 — 검색량이 너무 작아 추정이 없는 검색어일 수 있습니다.")

    _remember_lookup(cache, cache_key, {"points": points},
                     datetime.now().strftime("%Y-%m-%d"), 0, count=False)
    shape = _sim_shape(keyword, points)
    return {
        "keyword": keyword, "device": device, "bids": bids,
        **shape, "available": shape["usable"],
        "current_bid": _current_bid(keyword),
        "source": {"mode": "live", "label": "입찰가별 성과 추정(검색광고 API)",
                   "file": None, "archive": ARCHIVE,
                   "updated_at": datetime.now().isoformat(timespec="minutes"),
                   "warning": "네이버의 추정치입니다. 실제 클릭·비용은 경매 상황에 "
                              "따라 달라집니다."},
        "warning": None,
    }
