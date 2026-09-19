"""눈덩이(snowball) 확장 수집 엔진.

  시드 키워드 -> 연관 키워드 조회 -> 그중 산재 관련 키워드를 다시 시드로 투입
  -> 중복 제거 -> 지정한 깊이까지 반복

중간에 중단(Ctrl+C)되거나 오류가 나도 수집분을 잃지 않도록
깊이가 끝날 때마다 체크포인트 JSON 을 남긴다.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Sequence

from .api import MAX_HINTS_PER_CALL, NaverAdsAPIError
from .config import Settings
from .scoring import classify, squash
from .seeds import SeedPlan, Vocabulary

log = logging.getLogger(__name__)

ProgressFn = Callable[[str], None]


@dataclass
class CollectResult:
    rows: dict[str, dict] = field(default_factory=dict)
    seeds_queried: list[str] = field(default_factory=list)
    failed_seeds: list[str] = field(default_factory=list)
    api_calls: int = 0

    def as_list(self) -> list[dict]:
        return list(self.rows.values())


def _chunks(items: Sequence[str], size: int) -> Iterable[list[str]]:
    for i in range(0, len(items), size):
        yield list(items[i : i + size])


def _query_batches(
    client,
    result: CollectResult,
    queried: set[str],
    seeds: Sequence[str],
    batch_size: int,
    depth: int,
    label: str,
    settings: Settings,
    say: ProgressFn,
) -> None:
    """시드 묶음을 조회해 결과에 병합한다."""
    pending = [s for s in seeds if squash(s) not in queried]
    if not pending:
        return

    batches = list(_chunks(pending, batch_size))
    say(
        f"  {label}: 시드 {len(pending):,}개 / API {len(batches):,}회"
        f" (예상 {len(batches) * settings.request_delay / 60:.1f}분)"
    )

    for i, batch in enumerate(batches, start=1):
        try:
            rows = client.related_keywords(batch)
        except NaverAdsAPIError as exc:
            log.warning("시드 조회 실패 %s: %s", batch, exc)
            result.failed_seeds.extend(batch)
            queried.update(squash(s) for s in batch)
            continue

        queried.update(squash(s) for s in batch)
        result.seeds_queried.extend(batch)
        _merge(result.rows, rows, depth)

        if i % 50 == 0 or i == len(batches):
            say(f"    {i:,}/{len(batches):,} — 누적 {len(result.rows):,}개")


def collect(
    client,
    vocab: Vocabulary,
    seeds: "SeedPlan | Sequence[str]",
    settings: Settings,
    progress: ProgressFn | None = None,
    checkpoint_path: Path | None = None,
) -> CollectResult:
    """시드로부터 연관 키워드를 눈덩이식으로 수집한다."""
    say: ProgressFn = progress or (lambda msg: None)

    # 오늘 이미 모아둔 것이 있으면 그것부터 되살린다.
    # 이미 조회한 시드는 `queried` 에 넣어 두므로 다시 호출하지 않는다.
    resumed = _load_checkpoint(checkpoint_path, say) if checkpoint_path else None
    result = resumed or CollectResult()
    # `squash` 로 정규화한다 — `_query_batches` 가 같은 함수로 비교하므로
    # 여기서 다른 정규화를 쓰면 재개해도 전부 다시 조회한다.
    queried: set[str] = {squash(s) for s in result.seeds_queried}

    broad = list(dict.fromkeys(getattr(seeds, "broad", seeds)))
    exact = list(dict.fromkeys(getattr(seeds, "exact", [])))
    current_seeds = broad

    for depth in range(settings.max_depth + 1):
        say(f"\n[깊이 {depth}]")

        # 짧은 시드: 응답 상한을 나눠 갖지 않도록 잘게 쪼개 보낸다.
        _query_batches(
            client, result, queried, current_seeds,
            settings.hints_per_call, depth, "발굴(연관어 캐기)", settings, say,
        )
        # 조합 시드: 어차피 자기 자신만 오므로 5개씩 묶어 호출을 아낀다.
        if depth == 0 and exact:
            _query_batches(
                client, result, queried, exact,
                MAX_HINTS_PER_CALL, depth, "확인(조합 검색량)", settings, say,
            )

        if checkpoint_path:
            _save_checkpoint(checkpoint_path, result)

        if depth >= settings.max_depth:
            break

        current_seeds = _pick_next_seeds(result, vocab, queried, settings)
        if not current_seeds:
            say("  더 확장할 관련 키워드가 없습니다.")
            break

    result.api_calls = getattr(client, "call_count", 0)
    return result


def _merge(store: dict[str, dict], rows: list[dict], depth: int) -> None:
    for row in rows:
        key = squash(row["키워드"])
        existing = store.get(key)
        if existing is None:
            store[key] = {**row, "발견깊이": depth}
        elif row["총검색량"] > existing["총검색량"]:
            # 같은 키워드가 다른 시드에서 다시 나오면 더 큰 값을 신뢰
            existing.update({k: v for k, v in row.items() if k != "키워드"})


def _pick_next_seeds(
    result: CollectResult,
    vocab: Vocabulary,
    queried: set[str],
    settings: Settings,
) -> list[str]:
    """수집된 키워드 중 산재 관련 + 검색량 있는 것을 다음 시드로 고른다."""
    candidates: list[tuple[int, str]] = []
    for key, row in result.rows.items():
        if key in queried:
            continue
        if row["총검색량"] < settings.min_monthly_volume:
            continue
        if not classify(row["키워드"], vocab).relevant:
            continue
        candidates.append((row["총검색량"], row["키워드"]))

    candidates.sort(reverse=True)
    return [kw for _, kw in candidates[: settings.expand_limit_per_depth]]


def _load_checkpoint(path: Path, say: ProgressFn) -> CollectResult | None:
    """저장해 둔 수집 결과를 되살린다.

    🔴 2026-08-22 추가. 그전에는 체크포인트를 **저장만 하고 읽지 않았다.**
       12MB 짜리 파일을 매 깊이마다 쓰면서 아무도 안 읽었다는 뜻이고, 그래서
       중간에 죽으면 처음부터, 같은 날 다시 돌려도 13분을 다시 썼다.
       재개하라고 만든 파일에 재개 경로가 없었다.

    같은 날짜의 것만 쓴다. 파일 이름에 날짜가 들어 있으므로 호출자가 오늘 것을
    가리키면 그것이 곧 "오늘 이미 모은 것"이다. 검색량은 날마다 바뀌므로
    어제 것을 되살리면 안 된다.
    """
    if not path.exists():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        say(f"  ! 체크포인트를 읽지 못해 처음부터 수집합니다 ({exc})")
        return None

    keywords = raw.get("keywords") or []
    if not keywords:
        return None

    result = CollectResult()
    for row in keywords:
        kw = row.get("키워드")
        if kw:
            result.rows[kw] = row
    result.seeds_queried = list(raw.get("seeds_queried") or [])
    result.failed_seeds = list(raw.get("failed_seeds") or [])
    say(f"\n[체크포인트] 오늘 이미 모아둔 {len(result.rows):,}개를 재사용합니다 "
        f"(시드 {len(result.seeds_queried):,}개 조회 완료). "
        "다시 모으려면 이 파일을 지우세요:")
    say(f"  {path}")
    return result


def _save_checkpoint(path: Path, result: CollectResult) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(
                {
                    "keywords": result.as_list(),
                    "seeds_queried": result.seeds_queried,
                    "failed_seeds": result.failed_seeds,
                },
                ensure_ascii=False,
                indent=1,
            ),
            encoding="utf-8",
        )
    except OSError as exc:  # 체크포인트 실패로 수집을 멈추지는 않는다
        log.warning("체크포인트 저장 실패: %s", exc)
