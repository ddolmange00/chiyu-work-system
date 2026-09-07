"""월별 재실행 이력 관리 — 이전 결과와의 검색량·CPC 변동 비교.

output/history/snapshot_YYYY-MM-DD.csv 로 실행 스냅샷을 남기고,
다음 달 실행 때 가장 최근 스냅샷과 비교한 '변동' 시트를 만든다.
"""

from __future__ import annotations

import logging
from pathlib import Path

import pandas as pd

log = logging.getLogger(__name__)

SNAPSHOT_COLUMNS = ["키워드", "총검색량", "경쟁정도", "예상CPC", "기회점수", "추천등급"]


def history_dir(output_dir: Path) -> Path:
    return output_dir / "history"


def save_snapshot(df: pd.DataFrame, output_dir: Path, run_date: str) -> Path:
    """이번 실행 결과를 비교용 스냅샷으로 저장."""
    directory = history_dir(output_dir)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"snapshot_{run_date}.csv"
    cols = [c for c in SNAPSHOT_COLUMNS if c in df.columns]
    df[cols].to_csv(path, index=False, encoding="utf-8-sig")
    return path


def find_previous_snapshot(output_dir: Path, exclude: Path | None = None) -> Path | None:
    """가장 최근(이번 실행 제외) 스냅샷 경로."""
    directory = history_dir(output_dir)
    if not directory.exists():
        return None
    files = sorted(
        (p for p in directory.glob("snapshot_*.csv") if p != exclude),
        key=lambda p: p.name,
    )
    return files[-1] if files else None


def compare(current: pd.DataFrame, previous_path: Path) -> pd.DataFrame:
    """이전 스냅샷과 비교한 변동표. 실패하면 빈 DataFrame."""
    try:
        previous = pd.read_csv(previous_path, encoding="utf-8-sig")
    except (OSError, pd.errors.ParserError) as exc:
        log.warning("이전 스냅샷을 읽지 못했습니다(%s): %s", previous_path, exc)
        return pd.DataFrame()

    if "키워드" not in previous.columns or current.empty:
        return pd.DataFrame()

    cur = current[[c for c in SNAPSHOT_COLUMNS if c in current.columns]].copy()
    prev = previous[[c for c in SNAPSHOT_COLUMNS if c in previous.columns]].copy()

    merged = cur.merge(prev, on="키워드", how="outer", suffixes=("_현재", "_이전"))

    def diff(col: str) -> pd.Series:
        now = pd.to_numeric(merged.get(f"{col}_현재"), errors="coerce")
        before = pd.to_numeric(merged.get(f"{col}_이전"), errors="coerce")
        return now - before

    merged["검색량증감"] = diff("총검색량")
    before_vol = pd.to_numeric(merged.get("총검색량_이전"), errors="coerce")
    merged["검색량증감률"] = (merged["검색량증감"] / before_vol.replace(0, pd.NA)).round(3)
    merged["CPC증감"] = diff("예상CPC")

    merged["상태"] = "유지"
    merged.loc[merged["총검색량_이전"].isna(), "상태"] = "신규"
    merged.loc[merged["총검색량_현재"].isna(), "상태"] = "이탈"

    merged["이전조회일"] = previous_path.stem.replace("snapshot_", "")

    ordered = [
        "키워드",
        "상태",
        "총검색량_이전",
        "총검색량_현재",
        "검색량증감",
        "검색량증감률",
        "예상CPC_이전",
        "예상CPC_현재",
        "CPC증감",
        "기회점수_이전",
        "기회점수_현재",
        "추천등급_현재",
        "이전조회일",
    ]
    cols = [c for c in ordered if c in merged.columns]
    return merged[cols].sort_values(
        ["상태", "검색량증감"], ascending=[True, False]
    ).reset_index(drop=True)
