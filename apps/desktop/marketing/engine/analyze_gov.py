"""근로복지공단 공공데이터 분석 — 검색 데이터의 사각지대를 메운다.

이 분석이 답하려는 것
    Q-02. 검색량도 광고도 블로그 글도 없는 키워드(#004 C구간의 진짜 공백 27개)는
          "수요가 없는 것"인가, "아직 아무도 안 찾는 것"인가?

          검색 데이터로는 원리적으로 구분할 수 없다. 실제 산재 승인 건수를 보면
          갈린다. 규폐증·중피종·백랍병은 실재하는 직업병이기 때문이다.

부수적으로 확인하는 것
    · diseases.txt 가 실제 승인 상위와 얼마나 맞는가 (어휘의 근거화)
    · 서울/구로 vs 전국 분포 (발견 1 의 공급측 교차검증)
    · 유족급여청구 규모 (유족 갈래 공백의 실제 크기)
    · 성별·연령대·직종 분포 (고객군별 시트의 인구 근거)
    · 요양일수 (사건 규모 = 수임 가치 대리지표)
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))  # embeddable 파이썬(._pth)은 스크립트 폴더를 경로에 안 넣는다 — 2026-09-13 실사고: 기기별 진입가 종료코드 1
from chiyu.paths import output_dir

ROOT = Path(__file__).resolve().parent
GOV = ROOT / "data.go"
OUT = output_dir() / "공공데이터분석.xlsx"


def read_csv(path: Path) -> pd.DataFrame:
    for enc in ("utf-8-sig", "cp949", "utf-8", "euc-kr"):
        try:
            return pd.read_csv(path, encoding=enc, low_memory=False)
        except (UnicodeDecodeError, LookupError):
            continue
    raise OSError(f"인코딩 판별 실패: {path.name}")


def load_approvals() -> pd.DataFrame:
    return read_csv(GOV / "근로복지공단_산재보험 최초요양 승인 정보_20241231.csv")


def load_closures() -> pd.DataFrame:
    """요양종결자 7개년을 하나로 합친다. 연도별로 열 이름이 다르다."""
    frames = []
    for p in sorted(GOV.glob("근로복지공단_요양종결자*.csv")):
        df = read_csv(p)
        df = df.rename(columns={"요양총일수(특진제외)": "요양총일수"})
        df["연도"] = p.stem[-8:-4]
        frames.append(df)
    return pd.concat(frames, ignore_index=True)


def section(title: str) -> None:
    print("\n" + "=" * 78)
    print(title)
    print("=" * 78)


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    ap = load_approvals()
    cl = load_closures()
    print(f"최초요양 승인 {len(ap):,}행 · 요양종결자 {len(cl):,}행 로드")

    # ── 1. Q-02: 공백 키워드의 상병이 실제로 몇 건인가 ────────────────
    section("1. Q-02 — 검색 데이터가 비어 있던 상병의 실제 승인 건수")
    blanks = {
        "규폐증": "규폐",
        "중피종": "중피종",
        "백랍병(진동장해)": "레이노|진동|백랍|말초혈관",
        "급성심장사": "심장사|심정지|급성심근",
        "주물공장 관련": "주물|주조",
        "비계공 관련": "비계",
        "소음성 난청": "난청|청력",
        "진폐증": "진폐",
        "직업성 암": "암|악성신생물",
    }
    print(f"{'검색상 공백이던 상병':<22}{'승인건수':>9}{'전체비중':>9}   대표 세부상병명")
    print("-" * 78)
    for label, pat in blanks.items():
        m = ap["세부상병명"].astype(str).str.contains(pat, na=False) | \
            ap["직업병명(대)"].astype(str).str.contains(pat, na=False)
        n = int(m.sum())
        top = ap.loc[m, "세부상병명"].value_counts().head(1)
        sample = top.index[0][:26] if len(top) else "-"
        print(f"{label:<22}{n:>9,}{n/len(ap)*100:>8.2f}%   {sample}")

    # ── 2. 사고 vs 질병 ────────────────────────────────────────────
    section("2. 재해발생형태 — 사고 vs 질병")
    print(ap["재해발생형태"].value_counts().to_string())

    section("2-1. 질병 중 직업병명(대) 분포 — 사무소 전문분야와 대조")
    dz = ap[ap["직업병명(대)"].notna()]
    print(f"직업병 총 {len(dz):,}건")
    print(dz["직업병명(대)"].value_counts().head(15).to_string())

    # ── 3. 지역 분포 (발견 1 공급측 교차검증) ────────────────────────
    section("3. 사업장 소재지 — 발견 1(전국이 시장) 교차검증")
    loc = ap["사업장(현장) 소재지"].astype(str)
    sido = loc.str.split().str[0]
    vc = sido.value_counts()
    print(f"{'시도':<10}{'승인건수':>10}{'비중':>9}")
    print("-" * 32)
    for k, v in vc.head(12).items():
        print(f"{k:<10}{v:>10,}{v/len(ap)*100:>8.1f}%")
    seoul = int((sido == "서울").sum())
    guro = int(loc.str.contains("구로", na=False).sum())
    print(f"\n서울 {seoul:,}건 ({seoul/len(ap)*100:.1f}%) · 구로구 {guro:,}건 ({guro/len(ap)*100:.2f}%)")
    print(f"→ 서울 외 {len(ap)-seoul:,}건 ({(len(ap)-seoul)/len(ap)*100:.1f}%)")

    # ── 4. 유족급여청구 ────────────────────────────────────────────
    section("4. 유족급여청구 — 유족 갈래의 실제 규모")
    yz = ap["유족급여청구"].notna() & (ap["유족급여청구"].astype(str).str.strip() != "")
    print(f"유족급여청구 {int(yz.sum()):,}건 ({yz.sum()/len(ap)*100:.2f}%)")
    if yz.sum():
        print("\n상위 업종:")
        print(ap.loc[yz, "업종명"].value_counts().head(8).to_string())
        print("\n상위 상병:")
        print(ap.loc[yz, "세부상병명"].value_counts().head(8).to_string())

    # ── 5. 성별·연령 (고객군별 근거) ────────────────────────────────
    section("5. 성별 · 재해당시 연령대 — 고객군별 시트의 인구 근거")
    print(ap["성별"].value_counts().to_string())
    print("\n연령대 분포:")
    print(ap["재해당시 연령대"].value_counts().sort_index().to_string())

    # ── 6. 직종 (jobs.txt 대조) ────────────────────────────────────
    section("6. 직종명 상위 20 — jobs.txt 근거화")
    print(ap["직종명"].value_counts().head(20).to_string())

    section("6-1. 업종명 상위 15")
    print(ap["업종명"].value_counts().head(15).to_string())

    # ── 7. 세부상병명 상위 (diseases.txt 대조) ──────────────────────
    section("7. 세부상병명 상위 25 — diseases.txt 근거화")
    print(ap["세부상병명"].value_counts().head(25).to_string())

    # ── 8. 요양일수 = 사건 규모 ────────────────────────────────────
    section("8. 요양총일수 상위 상병 — 사건 규모(수임 가치) 대리지표")
    cl["요양총일수"] = pd.to_numeric(cl["요양총일수"], errors="coerce")
    g = cl.groupby("주상병명")["요양총일수"].agg(["count", "median", "mean"])
    g = g[g["count"] >= 100].sort_values("median", ascending=False)
    print(f"{'주상병명':<34}{'건수':>7}{'중앙값':>9}{'평균':>9}")
    print("-" * 62)
    for name, r in g.head(20).iterrows():
        print(f"{str(name)[:32]:<34}{int(r['count']):>7,}{r['median']:>9,.0f}{r['mean']:>9,.0f}")

    # ── 9. 인정률 (불승인 전략 근거) ───────────────────────────────
    section("9. 업무상질병판정위원회 인정률 — 불승인 전략의 정량 근거")
    jd = read_csv(GOV / "근로복지공단_업무상질병판정위원회 질병별 판정현황_20251231.csv")
    jd = jd.sort_values("인정률(퍼센트)")
    print(jd.to_string(index=False))
    print("\n→ 인정률이 낮을수록 불승인 모수가 크다 = 심사청구·재심사 수요")

    # ── 저장 ──────────────────────────────────────────────────────
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(OUT, engine="openpyxl") as w:
        ap["세부상병명"].value_counts().head(300).rename("승인건수").to_frame().to_excel(w, sheet_name="상병별승인")
        ap["직종명"].value_counts().head(200).rename("승인건수").to_frame().to_excel(w, sheet_name="직종별승인")
        ap["업종명"].value_counts().head(150).rename("승인건수").to_frame().to_excel(w, sheet_name="업종별승인")
        g.head(200).to_excel(w, sheet_name="상병별요양일수")
        jd.to_excel(w, sheet_name="인정률", index=False)
    print(f"\n저장: {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
