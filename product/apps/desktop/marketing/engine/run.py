"""노동법률사무소 치유 — 산재 롱테일 키워드 발굴 도구

사용법
    python run.py                 # 기본 실행 (.env 의 설정 사용)
    python run.py --demo          # API 키 없이 샘플 데이터로 결과물 미리보기
    python run.py --depth 2       # 확장 깊이 지정
    python run.py --limit-seeds 20  # 시드를 20개만 써서 빠르게 테스트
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
    else:
        say("  노동법률사무소 치유 — 산재 키워드 발굴")
    say("=" * 62)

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
