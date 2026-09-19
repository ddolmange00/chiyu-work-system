"""질병롱테일 1,087개 확대 측정 — 진짜 관문.

묻는 것
    검색량이 미공개(90%)라 지금은 '참고' 등급으로 사실상 버려지는 키워드들을
    블로그 문서수라는 새 축으로 되살릴 수 있는가?

구간을 셋으로 나눠 따로 본다
    A. 실측       — 검색량이 공개된 것 (쉬운 표본)
    B. 미공개+광고 — 검색량은 가렸는데 광고는 붙은 것  <- 가장 흥미로운 구간
    C. 미공개+무광고 — 광고도 없는 것 (광고 축 무효)
"""

from __future__ import annotations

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
OUT = ARCHIVE / "괴리검증_롱테일1087.xlsx"
BLOG_URL = "https://naverapihub.apigw.ntruss.com/search/v1/blog"
DELAY = 0.20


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


def blog_total(session, headers, query):
    for attempt in range(3):
        try:
            r = session.get(BLOG_URL, headers=headers,
                            params={"query": query, "display": 1}, timeout=15)
            if r.status_code == 200:
                return r.json().get("total")
            if r.status_code == 429:
                time.sleep(1.5 * (attempt + 1))
                continue
            return None
        except requests.RequestException:
            time.sleep(1.0 * (attempt + 1))
    return None


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    headers = load_keys()

    wb = openpyxl.load_workbook(SRC, read_only=True)
    ws = wb["질병롱테일"]
    rows = ws.iter_rows(values_only=True)
    hdr = list(next(rows))
    df = pd.DataFrame([r for r in rows if r and r[0]], columns=hdr)
    wb.close()

    print(f"대상 {len(df)}개 · 예상 {len(df)*DELAY/60:.1f}분", flush=True)
    session = requests.Session()
    totals = []
    for i, kw in enumerate(df["키워드"], 1):
        totals.append(blog_total(session, headers, str(kw)))
        if i % 100 == 0:
            print(f"  {i}/{len(df)}", flush=True)
        time.sleep(DELAY)
    df["블로그문서수"] = totals

    df["블로그문서수"] = pd.to_numeric(df["블로그문서수"], errors="coerce")
    df["노출광고수"] = pd.to_numeric(df["노출광고수"], errors="coerce")
    df["총검색량"] = pd.to_numeric(df["총검색량"], errors="coerce")
    df["미공개"] = df["검색량비고"].notna() & (df["검색량비고"] != "")

    def bucket(r):
        if not r["미공개"]:
            return "A_실측"
        return "B_미공개+광고" if (r["노출광고수"] or 0) > 0 else "C_미공개+무광고"

    df["구간"] = df.apply(bucket, axis=1)

    print(f"\n측정 성공 {df['블로그문서수'].notna().sum()}/{len(df)}\n")
    print("=" * 70)
    print("구간별 블로그 문서수 분포")
    print("=" * 70)
    print(f"{'구간':<18}{'개수':>6}{'중앙값':>10}{'최소':>8}{'25%':>9}{'75%':>10}")
    print("-" * 70)
    for name, g in df.groupby("구간"):
        b = g["블로그문서수"].dropna()
        if len(b):
            print(f"{name:<18}{len(g):>6}{b.median():>10,.0f}{b.min():>8,.0f}"
                  f"{b.quantile(.25):>9,.0f}{b.quantile(.75):>10,.0f}")

    # --- B 구간: 광고 붙은 미공개 키워드 = 핵심 발굴 대상 ---
    b = df[(df["구간"] == "B_미공개+광고") & df["블로그문서수"].notna()].copy()
    b = b.sort_values(["노출광고수", "블로그문서수"], ascending=[False, True])
    print("\n" + "=" * 70)
    print(f"B구간 — 검색량 미공개인데 광고가 붙은 키워드 ({len(b)}개) · 블로그 적은 순 상위 25")
    print("=" * 70)
    print(f"{'키워드':<26}{'광고수':>6}{'블로그':>10}  등급")
    print("-" * 70)
    for _, r in b.nsmallest(25, "블로그문서수").iterrows():
        print(f"{str(r['키워드']):<26}{int(r['노출광고수']):>6}"
              f"{int(r['블로그문서수']):>10,}  {r['추천등급']}")

    # --- C 구간: 광고 축이 죽은 곳. 블로그 축만으로 뭐라도 보이나? ---
    c = df[(df["구간"] == "C_미공개+무광고") & df["블로그문서수"].notna()]
    print("\n" + "=" * 70)
    print(f"C구간 — 광고도 검색량도 없는 키워드 ({len(c)}개) · 블로그 문서 최소 20")
    print("=" * 70)
    for _, r in c.nsmallest(20, "블로그문서수").iterrows():
        print(f"  {str(r['키워드']):<30}{int(r['블로그문서수']):>9,}")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(OUT, engine="openpyxl") as w:
        df.to_excel(w, sheet_name="전체", index=False)
        b.to_excel(w, sheet_name="B_미공개+광고", index=False)
    print(f"\n저장: {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
