"""생활어 사전 후보 발굴 — 승인 데이터에서 뽑아 검색량으로 검증한다.

    python mine_vocab.py            # 후보 60개
    python mine_vocab.py --top 120

결과는 고정 아카이브의 `생활어후보.xlsx` 로만 나간다. **`data/` 를 직접 고치지 않는다** —
무엇을 사전에 넣을지는 사람이 정한다 (설계 원칙 1).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

from chiyu import vocabmine  # noqa: E402
from chiyu.api import NaverAdsClient  # noqa: E402
from chiyu.config import Settings  # noqa: E402
from chiyu.seeds import Vocabulary  # noqa: E402
from chiyu.paths import output_dir  # noqa: E402

ROOT = Path(__file__).resolve().parent
OUT = output_dir() / "생활어후보.xlsx"


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="생활어 사전 후보 발굴")
    ap.add_argument("--top", type=int, default=60)
    ap.add_argument("--no-verify", action="store_true", help="검색량 검증을 건너뛴다")
    args = ap.parse_args()

    say = lambda m: print(m, flush=True)  # noqa: E731

    approvals = vocabmine.load_approvals(ROOT / "data.go")
    if approvals.empty:
        say("data.go/ 에 요양종결자 CSV 가 없습니다.")
        return 1
    say(f"승인 데이터 {approvals.sum():,}건 · 상병명 {len(approvals):,}종")

    combo = vocabmine.part_state_counts(approvals)
    vocab = Vocabulary.load()
    known = {x.replace(" ", "") for x in vocab.diseases + list(vocab.symptoms.keys())}
    say(f"현재 사전 질병 {len(vocab.diseases)}개 · 생활어 {len(vocab.symptoms)}개")

    rows = vocabmine.candidates(combo, known, top=args.top)
    say(f"후보 {len(rows)}개 생성")

    if not args.no_verify:
        say("검색량으로 검증하는 중…")
        rows = vocabmine.verify(NaverAdsClient(Settings.load()), rows, say=say)

    df = pd.DataFrame(rows)
    if "판정" in df.columns:
        say("\n판정: " + " · ".join(f"{k} {v}개"
                                   for k, v in df["판정"].value_counts().items()))
        say(f"\n{'후보':<14}{'승인건수':>9}{'검색량':>8}  판정")
        for _, r in df.head(20).iterrows():
            say(f"  {r['후보']:<13}{r['승인건수']:>8,}{r['검색량']:>8,}  {r['판정']}")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(OUT, engine="openpyxl") as writer:
        df.to_excel(writer, sheet_name="생활어후보", index=False)
        pd.DataFrame(
            [{"부위": p, "상태": s, "승인건수": c} for (p, s), c in combo.most_common(80)]
        ).to_excel(writer, sheet_name="부위x상태", index=False)
    say(f"\n저장: {OUT}")
    say("  ⚠️ data/ 는 고치지 않았습니다. 채택할 것을 골라 symptoms.txt 에 넣으세요.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
