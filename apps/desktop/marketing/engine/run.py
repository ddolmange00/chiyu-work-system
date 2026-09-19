"""노동법률사무소 치유 — 산재 롱테일 키워드 발굴 도구

사용법
    python run.py                 # 기본 실행 (.env 의 설정 사용)
    python run.py --demo          # API 키 없이 샘플 데이터로 결과물 미리보기
    python run.py --depth 2       # 확장 깊이 지정
    python run.py --limit-seeds 20  # 시드를 20개만 써서 빠르게 테스트
    python run.py --daily         # 발굴 없이 «이미 쓰는 검색어»만 다시 잰다 (매일용)
    python run.py --stats         # 지난달 파워링크 실제 성과 회수 (대시보드 입력값)
    python run.py --stats 2026-07 # 특정 월 성과 회수
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import argparse
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from chiyu.config import ConfigError, Settings  # noqa: E402
from chiyu.pipeline import format_elapsed, run as run_pipeline  # noqa: E402
from chiyu.seeds import Vocabulary  # noqa: E402


def setup_console() -> None:
    """윈도우 터미널에서 한글이 깨지지 않도록 UTF-8 로 맞춘다."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def say(message: str = "") -> None:
    print(message, flush=True)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="산재 롱테일 키워드를 네이버 검색광고 API 로 발굴해 엑셀로 출력합니다.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--demo",
        action="store_true",
        help="API 키 없이 가짜 데이터로 실행 (결과물 형식 미리보기용)",
    )
    parser.add_argument("--depth", type=int, help="눈덩이 확장 깊이 (기본: .env 의 MAX_DEPTH)")
    parser.add_argument("--min-volume", type=int, help="최소 월간 검색량")
    parser.add_argument("--max-cpc", type=int, help="예상 CPC 상한(원). 0 이면 제한 없음")
    parser.add_argument("--cpc-top", type=int, help="입찰가를 조회할 상위 키워드 수. 0 이면 생략")
    parser.add_argument("--limit-seeds", type=int, default=0, help="시드를 앞에서 N개만 사용")
    parser.add_argument(
        "--cross",
        action="store_true",
        help="'직종 x 질병' 조합 시드도 생성 (예: 요양보호사 허리디스크 산재)",
    )
    parser.add_argument("--out", type=Path, help="결과 저장 폴더 (기본: output)")
    parser.add_argument(
        "--no-blog",
        action="store_true",
        help="블로그 문서수 조회를 건너뛴다 (빠름). 기본은 조회함",
    )
    parser.add_argument("--verbose", action="store_true", help="상세 로그 출력")
    parser.add_argument(
        "--daily",
        action="store_true",
        help="발굴은 하지 않고 **이미 쓰는 검색어만** 다시 잰다 "
        "(등급 S·A + 지금 광고에 올라간 것). 매일 돌리는 가벼운 갱신",
    )
    parser.add_argument(
        "--weekly",
        action="store_true",
        help="주간 추가분(등급 B·C 중 총검색량 상위 2,000개)까지 함께 다시 잰다. "
        "--daily 와 함께 쓴다. 일요일이면 이 값 없이도 자동으로 켜진다",
    )
    parser.add_argument(
        "--stats",
        nargs="?",
        const="",
        metavar="YYYY-MM",
        help="키워드 발굴 대신 '내 파워링크 광고의 실제 성과'를 회수한다 "
        "(기본: 지난달). 대시보드에 넣을 노출·클릭·광고비를 뽑는다",
    )
    return parser.parse_args(argv)


def apply_overrides(settings: Settings, args: argparse.Namespace) -> Settings:
    if args.depth is not None:
        settings.max_depth = max(args.depth, 0)
    if args.min_volume is not None:
        settings.min_monthly_volume = max(args.min_volume, 0)
    if args.max_cpc is not None:
        settings.max_cpc = max(args.max_cpc, 0)
    if args.cpc_top is not None:
        settings.cpc_top_n = max(args.cpc_top, 0)
    if args.out is not None:
        settings.output_dir = args.out
    return settings


# ── 매일 갱신 (--daily) ──────────────────────────────────────────────────
#
# 🔴 왜 갈랐나 (2026-09-13, 대표님 "수집이 왜 이렇게 오래 걸리냐").
#    `run.py` 기본 실행은 **발굴**이다 — 시드 2,068개를 눈덩이로 굴려 21,953개를
#    캐낸다. 실측 호출 1,562회 x 0.6초 = 약 16분, 블로그 문서수까지 더하면 20분이
#    넘는다. 그런데 **매일 달라지는 것은 발굴 결과가 아니라 값**이다 — 진입가는
#    경매 상태라 하루면 바뀌고, 검색량은 월 단위로 움직인다.
#    새 검색어를 캐는 일과 **이미 쓰는 검색어의 값을 다시 재는 일**은 주기가 다르다.
#
#    그래서 매일은 이것만 돈다: 등급 S·A + 지금 광고에 올라간 검색어.
#    나머지 19,706개는 오늘 값이 바뀌어도 **아무도 그것을 보고 무엇을 하지 않는다.**
#    발굴(전수)은 `keywords_days`(기본 30일)마다 돈다. 첫 표는 설치본 동봉본이다(`serve.seed_workbook`).
DAILY_FILE = "키워드_일일갱신.json"

# 대상이 이보다 많으면 자른다. 자른 사실은 파일에 남긴다(조용히 버리지 않는다).
# 2026-09-13 실측: S 744 + A 1,503 = 2,247개.
DAILY_MAX = 3_000

# 🔴 주 1회(일요일) 추가분 (계약 §15.1). 등급 B·C 는 19,700개라 매일 다시 잴 수 없다
#    — 그러나 영영 안 재면 그 값은 발굴일에 굳는다. 검색량이 큰 쪽부터 이만큼만
#    주 1회 다시 잰다(5개씩 묶어 400회, 약 4분).
WEEKLY_EXTRA = 2_000
# 일요일. `datetime.weekday()` 는 월=0 … 일=6 이다.
WEEKLY_WEEKDAY = 6

# 다시 재는 값. **워크북의 같은 이름 열 위에 그대로 덮인다** — 이름이 어긋나면
# 화면은 옛 값을 계속 본다(console_data `_frame` 의 덮어쓰기와 한 쌍이다).
DAILY_FIELDS = ("총검색량", "PC검색량", "모바일검색량", "검색량비고",
                "경쟁정도", "노출광고수", "예상CPC", "최소노출입찰가")


def daily_targets(say_fn, weekly: bool = False) -> tuple[list[str], str]:
    """오늘 다시 잴 검색어와 그 근거가 된 워크북 이름.

    워크북 고르는 규칙·광고 원장 읽는 규칙을 **여기서 새로 쓰지 않는다** —
    `console_data` 가 화면에 쓰는 것과 같은 함수를 부른다. 둘이 갈라지면
    「화면에는 등록됐다고 나오는데 갱신 대상에는 없는」 검색어가 생긴다.

    Args:
        weekly: 등급 B·C 중 총검색량 상위 `WEEKLY_EXTRA` 개를 뒤에 더한다
            (계약 §15.1 의 주 1회 층). **뒤에** 붙이는 것이 중요하다 —
            상한에 걸려 잘릴 때 매일 층(S·A·광고)이 먼저 잘리면 안 된다.
    """
    import pandas as pd

    import console_data
    from chiyu.scoring import squash

    book = console_data._latest_workbook()
    if book is None:
        raise FileNotFoundError(
            "키워드발굴_*.xlsx 가 없습니다(동봉 데이터셋도 심기지 않았습니다). "
            "먼저 전수 발굴(`python run.py`)을 한 번 돌리세요."
        )

    df = pd.read_excel(book, sheet_name="전체키워드")
    grades = df.get("추천등급")
    picked: list[str] = []
    seen: set[str] = set()

    def _add(keyword: str) -> None:
        text = str(keyword).strip()
        if not text or text.lower() == "nan":
            return
        key = squash(text)
        if key in seen:
            return
        seen.add(key)
        picked.append(text)

    n_grade = 0
    if grades is not None:
        for keyword in df.loc[grades.isin(["S", "A"]), "키워드"]:
            before = len(picked)
            _add(keyword)
            n_grade += len(picked) - before

    index, _meta = console_data._ad_log_index()
    n_ads = 0
    for keyword in index:
        before = len(picked)
        _add(keyword)
        n_ads += len(picked) - before

    n_weekly = 0
    if weekly and grades is not None:
        # 🔴 검색량이 큰 것부터. B·C 는 2만 개라 「어디를 재는가」를 정해야 하는데,
        #    쓸 일이 생긴다면 검색량이 큰 쪽이다(작은 쪽은 값이 바뀌어도 판단이
        #    달라지지 않는다). 정렬 열이 없으면 시트 순서를 그대로 쓴다.
        추가 = df.loc[grades.isin(["B", "C"])]
        if "총검색량" in 추가.columns:
            추가 = 추가.assign(
                _검색량=pd.to_numeric(추가["총검색량"], errors="coerce")
            ).sort_values("_검색량", ascending=False, na_position="last")
        for keyword in 추가["키워드"].head(WEEKLY_EXTRA * 2):
            if n_weekly >= WEEKLY_EXTRA:
                break
            before = len(picked)
            _add(keyword)
            n_weekly += len(picked) - before

    말 = (f"대상 {len(picked):,}개 — 등급 S·A {n_grade:,} + 광고 등록(추가분) {n_ads:,}")
    if weekly:
        말 += f" + 주간 추가분 B·C {n_weekly:,}"
    say_fn(말)
    say_fn(f"기준 워크북: {book.name}")
    return picked, book.name


# 🔴 인증 실패가 이만큼 연달아 나면 그 자리서 멈춘다 (계약 §13.4).
#
#    2026-09-13 대표님 앱에서 `keywords_daily` 가 `failed` 로 끝났는데 사유가
#    없었다. 더미 인증값으로 돌려 보니 **403 이 540번 반복**됐다 — 묶음마다
#    `NaverAdsAPIError` 를 잡아 "계속 진행" 하도록 짜여 있어서, 키가 틀렸다는
#    한 가지 사실을 확인하는 데 전체 호출을 다 태우고 있었다.
#
#    401·403 은 **다음 묶음에서 나아지지 않는다.** 키·비밀키·CUSTOMER_ID 가
#    틀렸거나 PC 시계가 어긋난 것이라 재시도가 고칠 수 있는 종류가 아니다.
#    5 는 「한두 번은 일시적일 수 있다」와 「더 태우지 않는다」 사이의 값이다.
DAILY_AUTH_FAIL_LIMIT = 5
# 재시도가 뜻이 있는 오류(429·5xx·네트워크)와 가르는 상태코드.
AUTH_STATUS = (401, 403)


def merge_daily(previous: dict | None, rows: dict[str, dict], book_name: str,
                today: str) -> tuple[dict[str, dict], int]:
    """전날 파일 위에 오늘 잰 값을 얹는다 (계약 §15.1).

    🔴 **덮어쓰지 않는다.** 매일 층은 S·A + 광고뿐이고 주간 층은 일요일에만 돈다 —
       덮어쓰면 월요일에 어제 잰 B·C 2,000개가 통째로 사라지고, 화면은 다시
       발굴일의 옛 값을 본다. 오늘 재지 않은 검색어는 **그대로 둔다.**

    ⚠️ `기준파일` 이 다르면 전날 값은 «옛 표에 대한 값»이라 버린다 —
       `console_data._daily_rows` 가 같은 규칙으로 한 번 더 막는다.

    Args:
        previous: 전날 `키워드_일일갱신.json` 을 읽은 것(없으면 None).
        rows: 오늘 잰 값 `{검색어: {열: 값}}`.
        today: 오늘 날짜(YYYY-MM-DD). 오늘 잰 행의 `갱신일` 이 된다.

    Returns:
        (합쳐진 행, 그대로 둔 행 수)
    """
    merged: dict[str, dict] = {}
    today_keys = {str(key) for key in rows}
    kept = 0
    if isinstance(previous, dict) and str(previous.get("기준파일") or "") == book_name:
        # 전에 쓴 파일에는 `갱신일` 이 없다. 그때의 수집일(날짜 부분)을 넣는다 —
        # 지어내는 것이 아니라 그 파일이 이미 갖고 있는 사실이다.
        before = str(previous.get("수집일") or "")[:10]
        for keyword, value in (previous.get("행") or {}).items():
            if not isinstance(value, dict):
                continue
            row = dict(value)
            if not row.get("갱신일") and before:
                row["갱신일"] = before
            merged[str(keyword)] = row
            if str(keyword) not in today_keys:
                kept += 1
    for keyword, value in rows.items():
        merged[str(keyword)] = {**dict(value), "갱신일": today}
    return merged, kept


def run_daily(settings: Settings, weekly: bool = False) -> int:
    """이미 쓰는 검색어의 값만 다시 잰다. 발굴하지 않는다."""
    import json
    from datetime import date, datetime

    from chiyu.api import MAX_HINTS_PER_CALL, NaverAdsAPIError, NaverAdsClient
    from chiyu.scoring import squash

    settings.require_credentials()
    targets, book_name = daily_targets(say, weekly=weekly)
    # 주간 추가분은 상한 위에 얹는다 — 상한은 «매일 층이 커지는 것»을 막는 값이고,
    # 주간 층은 계약이 정한 수(WEEKLY_EXTRA)만큼만 더 붙는 것이라 성질이 다르다.
    상한 = DAILY_MAX + (WEEKLY_EXTRA if weekly else 0)
    잘림 = max(0, len(targets) - 상한)
    if 잘림:
        targets = targets[:상한]
        say(f"  ! 상한 {DAILY_MAX:,}개를 넘어 {잘림:,}개는 재지 않았습니다.")
    if not targets:
        say("\n다시 잴 검색어가 없습니다. 등급 S·A 가 하나도 없고 등록된 광고도 없습니다.")
        return 2

    client = NaverAdsClient(settings)
    rows: dict[str, dict] = {}

    # ① 검색량·경쟁도 — 키워드도구. 힌트 5개씩 묶어 부른다.
    #    응답에는 연관어도 함께 오지만 **우리가 물은 것만** 취한다.
    want = {squash(k): k for k in targets}
    batches = [targets[i:i + MAX_HINTS_PER_CALL]
               for i in range(0, len(targets), MAX_HINTS_PER_CALL)]
    say(f"\n[검색량] {len(targets):,}개 / API {len(batches):,}회"
        f" (예상 {len(batches) * settings.request_delay / 60:.1f}분)")
    실패 = 0
    인증실패 = 0
    첫인증오류: str | None = None
    중단 = False
    for i, batch in enumerate(batches, start=1):
        try:
            got = client.related_keywords(batch)
        except NaverAdsAPIError as exc:
            실패 += 1
            say(f"  ! {i}번째 묶음 실패: {exc}")
            if exc.status in AUTH_STATUS:
                인증실패 += 1
                if 첫인증오류 is None:
                    첫인증오류 = f"네이버 API 오류 {exc.status}: {exc.body}"
                if 인증실패 >= DAILY_AUTH_FAIL_LIMIT:
                    중단 = True
                    break
            else:
                # 🔴 **연속**이어야 한다. 중간에 성공하거나 다른 종류로 실패하면
                #    «키가 틀렸다» 가 아니므로 카운터를 되돌린다.
                인증실패 = 0
            continue
        인증실패 = 0
        for row in got:
            key = squash(row.get("키워드") or "")
            if key not in want:
                continue                      # 연관어는 버린다 — 발굴이 아니다
            rows.setdefault(want[key], {}).update(
                {f: row[f] for f in DAILY_FIELDS if f in row})
        if i % 20 == 0 or i == len(batches):
            say(f"    {i:,}/{len(batches):,} — 값 받은 검색어 {len(rows):,}개")

    # 🔴 인증이 막힌 것이라면 여기서 끝낸다. `exposure_minimum_bid` ·
    #    `average_position_bid` 는 실패를 로그로 내리고 계속 가도록 짜여 있어
    #    (대량 수집을 한 묶음 때문에 버리지 않으려고), 그대로 두면 같은 403 을
    #    수백 번 더 부른다. **마지막 로그 줄이 네이버 본문**이어야 화면이
    #    «왜 failed 인가» 를 읽을 수 있다.
    if 중단:
        say("\n" + "=" * 62)
        say(f"[중단] 인증 실패가 {DAILY_AUTH_FAIL_LIMIT}번 연속이라 멈췄습니다 "
            f"(API 호출 {client.call_count:,}회).")
        say("액세스라이선스·비밀키·CUSTOMER_ID 를 확인하세요. "
            "PC 시계가 5분 이상 어긋나도 401 이 납니다.")
        say(첫인증오류 or "인증 오류 본문을 읽지 못했습니다.")
        return 2

    # ② 진입가·예상CPC — 입찰가 추정. 50개씩 묶여 나간다(`api._chunks`).
    say(f"\n[진입가] 모바일 최소노출입찰가 / 1위 예상CPC {len(targets):,}개")
    min_bids = client.exposure_minimum_bid(targets, device="MOBILE")
    avg_bids = client.average_position_bid(targets, device="MOBILE", position=1)
    say(f"  진입가 {len(min_bids):,}개 / 예상CPC {len(avg_bids):,}개 수집")
    for keyword in targets:
        if keyword in min_bids:
            rows.setdefault(keyword, {})["최소노출입찰가"] = int(min_bids[keyword])
        if keyword in avg_bids:
            rows.setdefault(keyword, {})["예상CPC"] = int(avg_bids[keyword])

    path = settings.output_dir / DAILY_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    전날 = None
    if path.exists():
        try:
            전날 = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            say(f"  ! 전날 파일을 읽지 못해 오늘 잰 것만 남깁니다: {type(exc).__name__}")
    if not isinstance(전날, dict):
        전날 = None
    합본, 유지 = merge_daily(전날, rows, book_name, date.today().isoformat())
    payload = {
        "수집일": datetime.now().isoformat(timespec="seconds"),
        # 🔴 어느 워크북 위에 덮을 값인지 적는다. 다음 전수 발굴이 새 워크북을
        #    만들면 이 파일은 **낡은 것**이고, 화면은 덮지 않아야 한다.
        "기준파일": book_name,
        "대상수": len(targets),
        "주간추가": bool(weekly),
        "잘림": 잘림,
        "실패묶음": 실패,
        "API호출": client.call_count,
        "열": list(DAILY_FIELDS),
        # 오늘 잰 것 + 전날 것 중 오늘 재지 않은 것. 행마다 `갱신일` 이 붙는다.
        "오늘갱신": len(rows),
        "유지": 유지,
        "행": 합본,
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")

    say("\n" + "=" * 62)
    say(f"완료! (API 호출 {client.call_count:,}회)")
    say(f"  갱신된 검색어 {len(rows):,}/{len(targets):,}개"
        + (f" · 전날 값 유지 {유지:,}개 (합계 {len(합본):,})" if 유지 else ""))
    say(f"  저장: {path}")
    if 실패:
        say(f"  ! 검색량 묶음 {실패:,}건이 실패했습니다 — 그 검색어는 옛 값을 그대로 씁니다.")
    return 0


def run_stats(settings: Settings, month: str) -> int:
    """파워링크 실제 성과 회수 모드 (--stats)."""
    from chiyu.api import NaverAdsClient
    from chiyu.performance import collect, previous_month
    from chiyu.report import write_performance_report

    settings.require_credentials()
    client = NaverAdsClient(settings)
    month = month or previous_month()

    output = collect(client, month=month, progress=say)

    path = settings.output_dir / f"광고성과_{month}.xlsx"
    write_performance_report(path, output)

    dash = output.dashboard
    say("\n" + "=" * 62)
    say(f"완료! (API 호출 {output.api_calls:,}회)")
    say(f"  성과 리포트 : {path}")
    say(f"\n대시보드 '파워링크' 행에 넣을 값 ({dash['집계기간']})")
    say("-" * 62)
    say(f"  노출·조회수 : {dash['노출수']:,}")
    say(f"  클릭수      : {dash['클릭수']:,}")
    say(f"  광고비      : {dash['광고비']:,}원")
    ctr = f"{dash['CTR']:.2%}" if dash["CTR"] is not None else "산출 불가(노출 0)"
    cpc = f"{dash['CPC']:,.0f}원" if dash["CPC"] is not None else "산출 불가(클릭 0)"
    say(f"  (참고) CTR  : {ctr}")
    say(f"  (참고) CPC  : {cpc}")

    if output.diagnosis:
        say("\n[확인 필요]")
        for note in output.diagnosis:
            say(f"  ! {note}")
    return 0


def main(argv: list[str] | None = None) -> int:
    setup_console()
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.WARNING,
        format="%(levelname)s | %(message)s",
    )

    say("=" * 62)
    if args.stats is not None:
        say("  노동법률사무소 치유 — 파워링크 광고 성과 회수")
    elif args.daily:
        say("  노동법률사무소 치유 — 쓰는 검색어 매일 갱신")
    else:
        say("  노동법률사무소 치유 — 산재 키워드 발굴")
    say("=" * 62)

    if args.daily:
        try:
            # 일요일이면 주간 추가분을 자동으로 켠다 (계약 §15.1). 스케줄러는
            # 매일 같은 명령을 부르므로, 「주 1회」의 판정은 여기서 한다.
            from datetime import date as _date

            weekly = bool(args.weekly) or _date.today().weekday() == WEEKLY_WEEKDAY
            if weekly:
                say(f"  (주간 추가분 포함 — 등급 B·C 상위 {WEEKLY_EXTRA:,}개를 더 잽니다)")
            return run_daily(apply_overrides(Settings.load(), args), weekly=weekly)
        except ConfigError as exc:
            say(f"\n[설정 오류]\n{exc}")
            return 2
        except FileNotFoundError as exc:
            say(f"\n[파일 오류]\n{exc}")
            return 2
        except KeyboardInterrupt:
            say("\n\n사용자가 중단했습니다.")
            return 130

    if args.stats is not None:
        try:
            settings = apply_overrides(Settings.load(), args)
            return run_stats(settings, args.stats)
        except ConfigError as exc:
            say(f"\n[설정 오류]\n{exc}")
            return 2
        except KeyboardInterrupt:
            say("\n\n사용자가 중단했습니다.")
            return 130

    try:
        settings = apply_overrides(Settings.load(), args)
        vocab = Vocabulary.load()

        if args.demo:
            from chiyu.mock import MockNaverAdsClient

            # 데모 결과가 실제 실행 이력과 섞이면 다음 달 '전월대비변동'이 오염되므로
            # 별도 폴더에 저장한다.
            if args.out is None:
                settings.output_dir = settings.output_dir / "demo"
            say("\n[데모 모드] 네이버 API 를 호출하지 않고 샘플 데이터로 실행합니다.")
            say("            표시되는 검색량·CPC 는 실제 값이 아닙니다.")
            say(f"            결과는 {settings.output_dir} 에 따로 저장됩니다.\n")
            client = MockNaverAdsClient(settings)
        else:
            from chiyu.api import NaverAdsClient

            settings.require_credentials()
            client = NaverAdsClient(settings)

        # 블로그 문서수(주력 채널 경쟁도)는 별개 서비스라 없으면 그냥 건너뛴다.
        hub = None
        if not args.no_blog:
            try:
                from chiyu.naverhub import NaverHubClient

                hub = NaverHubClient.from_env()
            except Exception as exc:  # 키 없음·네트워크 등 — 본 작업을 막지 않는다
                say(f"\n[안내] 블로그 문서수를 건너뜁니다: {exc}")

        output = run_pipeline(
            client,
            settings,
            vocab=vocab,
            include_cross=args.cross,
            limit_seeds=args.limit_seeds,
            progress=say,
            hub_client=hub,
        )
    except ConfigError as exc:
        say(f"\n[설정 오류]\n{exc}")
        return 2
    except FileNotFoundError as exc:
        say(f"\n[파일 오류]\n{exc}")
        return 2
    except KeyboardInterrupt:
        say("\n\n사용자가 중단했습니다. 수집분은 output/cache 에 체크포인트로 남아 있습니다.")
        return 130

    say("\n" + "=" * 62)
    say(f"완료! ({format_elapsed(output.elapsed_seconds)}, API 호출 {output.api_calls:,}회)")
    say(f"  엑셀 리포트 : {output.excel_path}")
    say(f"  비교용 스냅샷: {output.snapshot_path}")

    if not output.recommended.empty:
        say("\n기회점수 상위 10개")
        say("-" * 62)
        top = output.recommended.head(10)
        for rank, (_, row) in enumerate(top.iterrows(), start=1):
            say(
                f"{rank:2d}. [{row['추천등급']}] {row['키워드']:<24} "
                f"월 {int(row['총검색량']):>6,}회  경쟁 {row['경쟁정도']}"
            )
    else:
        say("\n필터를 통과한 키워드가 없습니다. --min-volume 값을 낮춰보세요.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
