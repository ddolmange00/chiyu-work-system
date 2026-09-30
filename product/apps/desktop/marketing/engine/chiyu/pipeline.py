"""전체 실행 흐름: 시드 생성 -> 수집 -> CPC 보강 -> 스코어링 -> 엑셀 출력."""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Callable, Sequence

import pandas as pd

from . import analyze, divergence, hidden, history, report, segments
from .config import Settings
from .expand import collect
from .seeds import SeedPlan, Vocabulary, account_keywords, generate_seeds


@dataclass
class RunOutput:
    excel_path: Path
    snapshot_path: Path
    recommended: pd.DataFrame
    full: pd.DataFrame
    longtail: pd.DataFrame
    symptoms: pd.DataFrame
    changes: pd.DataFrame
    api_calls: int
    elapsed_seconds: float
    groups: pd.DataFrame | None = None
    local_sign: pd.DataFrame | None = None


def format_elapsed(seconds: float) -> str:
    minutes, secs = divmod(int(seconds), 60)
    return f"{minutes}분 {secs}초" if minutes else f"{secs}초"


def run(
    client,
    settings: Settings,
    vocab: Vocabulary | None = None,
    seeds: Sequence[str] | None = None,
    include_cross: bool = False,
    limit_seeds: int = 0,
    progress: Callable[[str], None] | None = None,
    hub_client=None,
) -> RunOutput:
    say = progress or (lambda msg: None)
    started = time.monotonic()
    run_date = date.today().isoformat()

    vocab = vocab or Vocabulary.load()
    # 광고 계정에서 이미 돈을 걸고 있는 말은 직접 물어 표에 넣는다(`seeds.account_keywords`).
    import json as _json
    try:
        _perf = _json.loads((settings.output_dir / "성과_추세.json").read_text(encoding="utf-8"))
        _clicked = {str(r.get("키워드") or "").strip() for r in (_perf.get("검색어") or [])
                    if int(r.get("클릭수") or 0) > 0}
    except Exception:  # noqa: BLE001 — 없으면 계정 씨앗 없이 돈다
        _clicked = set()
    account = [(k, k in _clicked) for k in account_keywords(settings.output_dir)]
    plan = generate_seeds(vocab, include_cross=include_cross, account=account)
    if account:
        say(f"광고 계정 검색어 {len(account)}개를 씨앗에 더합니다(클릭 난 말 {len(_clicked)}개는 연관어까지)")
    if seeds:
        plan = SeedPlan(broad=list(seeds))
    if limit_seeds > 0:
        plan = SeedPlan(
            broad=plan.broad[:limit_seeds],
            exact=plan.exact[: max(limit_seeds // 2, 0)],
        )

    say(
        f"시드 {plan.total:,}개 준비 "
        f"(발굴용 {len(plan.broad):,} + 조합확인용 {len(plan.exact):,})\n"
        f"어휘: 질병 {len(vocab.diseases)} · 직종 {len(vocab.jobs)} · "
        f"생활어 {len(vocab.symptoms)} · 패턴 {len(vocab.patterns)} · 단독 {len(vocab.base)}"
    )

    checkpoint = settings.output_dir / "cache" / f"checkpoint_{run_date}.json"
    result = collect(
        client, vocab, plan, settings, progress=say, checkpoint_path=checkpoint
    )
    say(f"\n수집 완료: 고유 키워드 {len(result.rows):,}개 / API 호출 {result.api_calls:,}회")
    if result.failed_seeds:
        say(f"  ! 조회 실패 시드 {len(result.failed_seeds)}개 (건너뜀)")

    df = analyze.build_dataframe(result.as_list(), vocab)
    df = analyze.enrich_cpc(df, client, settings, progress=say)

    # 🔴 미공개 구간의 진입가를 따로 채운다 (2026-08-22 연결).
    #
    #    `analyze.enrich_cpc` 는 `총검색량 >= min_monthly_volume`(기본 20)인 것만
    #    조회한다. 그런데 PC·모바일이 둘 다 가려지면 `parse_count("< 10")` 이 각각
    #    9 를 주므로 총검색량은 **18** — **2 포인트 차이로** 질병 롱테일의 87~90%가
    #    진입가 없이 남는다. 진입가가 없으면 `adpush.plan()` 이 "진입가 없음"으로
    #    건너뛰므로, 이 구간은 등록 대상이 되는 경로 자체가 없었다.
    #
    #    `hidden.enrich` 는 그 하한을 적용하지 않고 최소노출입찰가만 따로 받아온다.
    #    예상CPC(1위 노출가)는 조회하지 않는다 — 1위를 사지 않으므로 쓸 데가 없고
    #    호출만 두 배가 된다.
    df = hidden.enrich(df, client, progress=say)

    recommended, full, longtail = analyze.finalize(df, settings)
    symptoms = analyze.symptom_table(df)
    say(
        f"\n필터 통과 추천 키워드: {len(recommended):,}개 / 전체 {len(full):,}개"
        f"\n질병 롱테일(주력): {len(longtail):,}개"
        f"\n증상 유입(보조 채널): {len(symptoms):,}개"
    )

    # ── 블로그 문서수 = 주력 채널(자연검색) 경쟁도 ──────────────────
    # 검색광고 API 의 '경쟁정도'는 광고 입찰 경쟁이라 우리 주력을 재지 못한다.
    # 추천표와 롱테일에만 적용한다(전체 3만개는 과하고 얻는 것도 없다).
    extra_summary: list[tuple[str, str]] = []
    if hub_client is not None:
        # 🔴 척도를 **한 번만** 만들어 두 표에 같이 넘긴다.
        #    전에는 표마다 `attach()` 가 자기 안에서 백분위를 계산했다. 그래서
        #    같은 키워드가 추천표에서는 '함정', 롱테일표에서는 '황금'으로 나왔다
        #    (2026-08-22 재현). 자가 두 개면 비교가 성립하지 않는다.
        population = pd.concat(
            [recommended, longtail], ignore_index=True
        ).drop_duplicates(subset="키워드")

        # 🔴 문서 수는 **기회점수 상위 `doc_count_limit` 개만** 센다 (계약 §15.1).
        #    전에는 추천+롱테일 전부(2,500개 안팎)를 셌다 — API HUB 0.2초 x 2,500 =
        #    8분이고, 그 값을 실제로 보는 자리(글로 먹을 검색어 고르기)는 위쪽
        #    몇백 개뿐이다. 자른 수는 **로그에 남긴다** — 조용히 버리지 않는다.
        ranked = population
        if "기회점수" in ranked.columns:
            ranked = ranked.assign(
                _기회=pd.to_numeric(ranked["기회점수"], errors="coerce")
            ).sort_values("_기회", ascending=False, na_position="last")
        targets = [str(k) for k in ranked["키워드"]]
        limit = max(0, int(settings.doc_count_limit))
        dropped = max(0, len(targets) - limit)
        targets = targets[:limit]
        if dropped:
            say(f"\n[블로그 문서수] 기회점수 상위 {limit:,}개만 조회합니다 "
                f"— 나머지 {dropped:,}개는 「판정불가(문서수 없음)」으로 남습니다 "
                f"(DOC_COUNT_LIMIT 로 조정).")
        counts = divergence.collect_doc_counts(targets, hub_client, progress=say)
        scale = divergence.build_scale(population, counts, label="추천+롱테일 합본")
        say(f"  척도: {scale!r}")
        for 축, 동점 in scale.tie.items():
            if 동점:
                say(f"  ! {축} 축은 동점이 과다해 백분위를 쓰지 않습니다 (#014)")

        recommended = divergence.attach(recommended, counts, scale=scale)
        longtail = divergence.attach(longtail, counts, scale=scale)
        extra_summary = divergence.summary_rows(recommended)
    else:
        say("\n[블로그 문서수] API HUB 키가 없어 건너뜁니다 (.env 의 NCP_APIGW_*)")

    # ── 추가 시트 ─────────────────────────────────────────────────
    groups = segments.customer_group_table(full)
    local_sign = segments.local_sign_table(full)
    say(f"고객군별: {len(groups):,}개 / 지역·간판: {len(local_sign):,}개")

    previous = history.find_previous_snapshot(settings.output_dir)
    changes = history.compare(recommended, previous) if previous else pd.DataFrame()
    if previous:
        say(f"이전 실행({previous.stem.replace('snapshot_', '')})과 비교한 변동 시트를 추가합니다.")

    snapshot_path = history.save_snapshot(recommended, settings.output_dir, run_date)

    elapsed = time.monotonic() - started
    meta = {
        "run_date": run_date,
        "seeds_queried": len(result.seeds_queried),
        "api_calls": result.api_calls,
        "elapsed": format_elapsed(elapsed),
        "min_volume": settings.min_monthly_volume,
        "max_cpc": settings.max_cpc,
        "max_depth": settings.max_depth,
    }

    group_rows: list[tuple[str, str]] = []
    gsum = segments.customer_group_summary(groups)
    if not gsum.empty:
        group_rows = [("", ""), ("── 고객군별 규모 ──", "")]
        group_rows += [
            (str(r["고객군"]), f"{int(r['키워드수']):,}개 / 검색량합 {int(r['검색량합']):,}회")
            for _, r in gsum.iterrows()
        ]

    summary = report.build_summary(
        recommended, full, longtail=longtail, meta=meta,
        extra_rows=group_rows + extra_summary,
    )
    methodology = segments.methodology_table(meta, vocab, df, recommended, longtail)

    excel_path = settings.output_dir / f"키워드발굴_{run_date}.xlsx"
    report.write_report(
        excel_path, recommended, full, summary, changes, longtail, symptoms,
        groups=groups, local_sign=local_sign, methodology=methodology,
    )

    return RunOutput(
        excel_path=excel_path,
        snapshot_path=snapshot_path,
        recommended=recommended,
        full=full,
        longtail=longtail,
        symptoms=symptoms,
        changes=changes,
        api_calls=result.api_calls,
        elapsed_seconds=elapsed,
        groups=groups,
        local_sign=local_sign,
    )
