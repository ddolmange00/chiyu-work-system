"""지식iN ① 통합검색 첫 페이지 — 서버가 매일 밤 자동으로 받는다(작업 `kin_total`).

## 왜 이것이 생겼나

우리가 정말 알고 싶은 것은 **네이버 통합검색 화면의 지식iN 칸**이다(`chiyu/kin3.py` 머리말).
지금까지는 사람이 검색하고 북마클릿이 화면을 읽는 방식만 썼다. search.naver.com 의
robots.txt 가 `User-agent: * / Disallow: /` 이기 때문이다.

🔴 **2026-10-13 대표님 결정** — 서버가 매일 밤 첫 페이지를 자동으로 받는다. robots.txt 가
   허락하지 않고, 이용약관 위반·차단 위험이 있다는 것을 사무소가 알고 감수한 결정이다.
   그래서 «안 막히게 피하는 기술»은 쓰지 않고, 막히면 그대로 멈춘다(`kin3.auto_total`).

    검색어       `collect_kin3.pick` 그대로(기회점수 상위 + 최우선 1단계)
    상한         한 번에 40개(`CHIYU_KIN_TOTAL_LIMIT`). 오래 전에 모은 것부터 돌아가며 채운다
    간격         3~6초 무작위
    막힘         403·429·5xx·캡차·결과 화면이 아님 → **그날 수집 전체 중단**
    끄기         `CHIYU_KIN_TOTAL_AUTO=0`
    예비 수단    북마클릿(`build_kin_collect.py` → `output/지식iN_수집.html`) — 막힌 날·끈 날

결과는 `지식iN_통합검색_1위.json`(북마클릿과 같은 저장소, `수집방식` 으로 구분)과
`지식iN_통합검색_자동상태.json`(오늘 몇 개·막혔나). 끝나면 `지식iN_3부류.json` 의
①·겹침·요약을 새 값으로 다시 세운다 — 바로 앞 `kin3` 작업이 만든 파일이라 하루를 기다리지 않는다.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from chiyu import kin3  # noqa: E402
from chiyu.paths import output_dir  # noqa: E402

ARCHIVE = output_dir()
KIN3_FILE = ARCHIVE / "지식iN_3부류.json"


def _keywords(say) -> list[str]:
    """오늘 받을 검색어. 3부류와 **같은 고르기**(`collect_kin3.pick`)를 쓴다.

    발굴표를 못 읽으면 바로 앞 `kin3` 가 저장한 검색어 목록을 쓴다 — 그것도 같은 고르기의 결과다.
    """
    try:
        import pandas as pd

        import collect_kin3

        book = collect_kin3.latest_workbook()
        rec = pd.read_excel(book, sheet_name="추천키워드")
        picked = collect_kin3.pick(rec)
        say(f"입력: {book.name}")
        return [p["검색어"] for p in picked]
    except (SystemExit, Exception) as exc:  # noqa: BLE001
        say(f"  발굴표를 읽지 못해 지식iN 3부류의 검색어 목록을 씁니다 — {exc}")
    try:
        data = json.loads(KIN3_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [str(p.get("검색어") or "") for p in (data.get("검색어") or []) if isinstance(p, dict)]


def refresh_kin3_file(say) -> bool:
    """`지식iN_3부류.json` 의 ①(통합검색)·겹침·요약만 새 저장값으로 다시 세운다. ②·③은 건드리지 않는다."""
    try:
        data = json.loads(KIN3_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(data, dict) or data.get("데모"):
        return False
    keywords = [str(p.get("검색어") or "") for p in (data.get("검색어") or []) if isinstance(p, dict)]
    if not keywords:
        return False
    total = kin3.total_rows(keywords)
    kin_rows = data.get("지식iN") or []
    few_rows = data.get("답변적은글") or []
    over = kin3.overlap(total, kin_rows, few_rows)
    data["통합검색"] = total
    data["겹침"] = over
    data["요약"] = kin3.summary(total, kin_rows, few_rows, over)
    KIN3_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    say(f"지식iN 3부류의 ①·겹침·요약을 다시 세웠습니다: {KIN3_FILE.name}")
    return True


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    say = lambda m: print(m, flush=True)  # noqa: E731

    keywords = _keywords(say)
    say(f"① {kin3.TOTAL} 자동 수집 — 검색어 후보 {len(keywords)}개, 상한 {kin3.total_limit()}개")
    result = kin3.auto_total(keywords, progress=say)

    say("")
    say("=" * 58)
    for key in ("fetched", "saved", "empty", "kept", "skipped", "blocked", "stopped_at"):
        say(f"  {key:<12s} {result.get(key)}")
    if result.get("reason"):
        say(f"  사유         {result['reason']}")
    if result.get("blocked"):
        say("⚠️ 네이버가 막아 오늘 자동 수집을 멈췄습니다. 오늘 필요한 검색어는 북마클릿으로 모으세요.")
    if result.get("saved") or result.get("empty"):
        refresh_kin3_file(say)
    say(f"상태: {kin3.status_path()}")
    # 막힘은 «고장»이 아니라 기록된 결과다 — 종료코드 0 으로 끝내 다음 작업을 막지 않는다.
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
