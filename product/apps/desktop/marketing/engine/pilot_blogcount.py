"""광고-블로그 괴리 가설 검증 (파일럿).

가설
    "광고비는 몰리는데(=시장이 검증한 가치) 블로그 글은 비어 있는" 구간이 존재하고,
    그 구간이 1인 사무소가 콘텐츠로 진입할 수 있는 자리다.

측정
    광고 축   : 예상CPC (검색광고 API, 이미 수집됨)
    블로그 축 : 블로그 문서수 (NAVER API HUB 검색)

주의
    블로그 total 은 토큰 매칭 기반이라 "이 키워드를 노린 글 수"가 아니다.
    절대값으로 해석하지 않고 백분위(상대 순위)로만 쓴다.
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import openpyxl
import pandas as pd
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))  # embeddable 파이썬(._pth)은 스크립트 폴더를 경로에 안 넣는다 — 2026-09-13 실사고: 기기별 진입가 종료코드 1
from chiyu.paths import output_dir

ROOT = Path(__file__).resolve().parent
ARCHIVE = output_dir()
SRC = ARCHIVE / "v7" / "키워드발굴_2026-08-12.xlsx"
OUT = ARCHIVE / "괴리검증_추천223.xlsx"

BLOG_URL = "https://naverapihub.apigw.ntruss.com/search/v1/blog"
DELAY = 0.22


def load_keys() -> dict[str, str]:
    env = {}
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.strip().startswith("#"):
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return {
        "X-NCP-APIGW-API-KEY-ID": env["NCP_APIGW_API_KEY_ID"],
        "X-NCP-APIGW-API-KEY": env["NCP_APIGW_API_KEY"],
    }


def blog_total(session: requests.Session, headers: dict, query: str) -> int | None:
    for attempt in range(3):
        try:
            r = session.get(
                BLOG_URL, headers=headers,
                params={"query": query, "display": 1}, timeout=15,
            )
            if r.status_code == 200:
                return r.json().get("total")
            if r.status_code == 429:
                time.sleep(1.5 * (attempt + 1))
                continue
            return None
        except requests.RequestException:
            time.sleep(1.0 * (attempt + 1))
    return None


def load_recommended() -> pd.DataFrame:
    wb = openpyxl.load_workbook(SRC, read_only=True)
    ws = wb["추천키워드"]
    rows = ws.iter_rows(values_only=True)
    header = list(next(rows))
    data = [r for r in rows if r and r[0]]
    wb.close()
    return pd.DataFrame(data, columns=header)


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    headers = load_keys()
    df = load_recommended()
    print(f"대상 {len(df)}개 · 예상 소요 {len(df)*DELAY/60:.1f}분\n")

    session = requests.Session()
    totals = []
    for i, kw in enumerate(df["키워드"], 1):
        totals.append(blog_total(session, headers, str(kw)))
        if i % 25 == 0:
            print(f"  {i}/{len(df)} …", flush=True)
        time.sleep(DELAY)
    df["블로그문서수"] = totals

    ok = df["블로그문서수"].notna()
    print(f"\n측정 성공 {ok.sum()}/{len(df)}")

    d = df[ok & df["예상CPC"].notna()].copy()
    d["예상CPC"] = pd.to_numeric(d["예상CPC"], errors="coerce")
    d["블로그문서수"] = pd.to_numeric(d["블로그문서수"], errors="coerce")
    d = d.dropna(subset=["예상CPC", "블로그문서수"])
    print(f"CPC·블로그 모두 있는 키워드 {len(d)}개 → 사분면 분석 대상\n")

    d["CPC백분위"] = d["예상CPC"].rank(pct=True) * 100
    d["블로그백분위"] = d["블로그문서수"].rank(pct=True) * 100
    d["괴리도"] = d["CPC백분위"] - d["블로그백분위"]

    cpc_med = d["예상CPC"].median()
    blog_med = d["블로그문서수"].median()
    print(f"기준선(중앙값) — CPC {cpc_med:,.0f}원 / 블로그문서수 {blog_med:,.0f}건\n")

    def quad(r):
        hi_ad = r["예상CPC"] >= cpc_med
        lo_blog = r["블로그문서수"] < blog_med
        if hi_ad and lo_blog:
            return "1_황금(광고高·블로그低)"
        if hi_ad:
            return "2_레드오션(둘다高)"
        if lo_blog:
            return "3_함정(둘다低)"
        return "4_저수익(광고低·블로그高)"

    d["사분면"] = d.apply(quad, axis=1)

    print("=" * 66)
    print("사분면 분포")
    print("=" * 66)
    for name, cnt in d["사분면"].value_counts().sort_index().items():
        print(f"  {name:26} {cnt:3}개  ({cnt/len(d)*100:4.1f}%)")

    gold = d[d["사분면"].str.startswith("1_")].sort_values("괴리도", ascending=False)
    print("\n" + "=" * 66)
    print(f"황금 구간 상위 20 (총 {len(gold)}개)")
    print("=" * 66)
    print(f"{'키워드':<24}{'검색량':>7}{'CPC':>8}{'블로그':>9}{'괴리도':>8}  등급")
    print("-" * 66)
    for _, r in gold.head(20).iterrows():
        print(f"{str(r['키워드']):<24}{int(r['총검색량']):>7,}{int(r['예상CPC']):>8,}"
              f"{int(r['블로그문서수']):>9,}{r['괴리도']:>8.0f}  {r['추천등급']}")

    red = d[d["사분면"].str.startswith("2_")].sort_values("블로그문서수", ascending=False)
    print("\n회피 대상(레드오션) 상위 8")
    print("-" * 66)
    for _, r in red.head(8).iterrows():
        print(f"{str(r['키워드']):<24}{int(r['총검색량']):>7,}{int(r['예상CPC']):>8,}"
              f"{int(r['블로그문서수']):>9,}{r['괴리도']:>8.0f}  {r['추천등급']}")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(OUT, engine="openpyxl") as w:
        d.sort_values("괴리도", ascending=False).to_excel(w, sheet_name="괴리분석", index=False)
        gold.to_excel(w, sheet_name="황금구간", index=False)
    print(f"\n저장: {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
