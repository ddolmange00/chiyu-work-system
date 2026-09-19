"""설정 로딩 (.env + 기본값)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

from .paths import output_dir as resolved_output_dir

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"


class ConfigError(RuntimeError):
    """설정이 없거나 잘못됐을 때."""


def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError as exc:
        raise ConfigError(f".env 의 {name} 값이 숫자가 아닙니다: {raw!r}") from exc


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        return int(float(raw))
    except ValueError as exc:
        raise ConfigError(f".env 의 {name} 값이 숫자가 아닙니다: {raw!r}") from exc


@dataclass
class Settings:
    # --- 인증 ---
    api_key: str = ""
    secret_key: str = ""
    customer_id: str = ""
    base_url: str = "https://api.searchad.naver.com"

    # --- 수집 동작 ---
    request_delay: float = 0.6
    max_depth: int = 1
    # 🔴 1 → 5 (2026-09-13, 계약 §15.1). 키워드도구는 힌트를 **한 번에 5개까지**
    #    받는다(`api.MAX_HINTS_PER_CALL`). 1개씩 물어서 넓은 시드 1,162개가
    #    1,162회(0.6초 간격 = 11.6분)였다 — 같은 것을 5개씩 물으면 233회다.
    #    받는 값은 같다(응답은 힌트마다 연관어를 돌려준다).
    hints_per_call: int = 5
    expand_limit_per_depth: int = 200
    max_retries: int = 4
    # 블로그 문서 수를 조회할 검색어 수 상한(계약 §15.1). 추천+롱테일 전부(2,500개
    # 안팎)를 세면 API HUB 0.2초 x 2,500 = 8분이다. 실제로 **글로 먹을지 고르는 데
    # 쓰이는 것은 기회점수 상위**뿐이라 그만큼만 센다. 나머지는 None(=측정 안 함)이고
    # `divergence.attach` 가 「판정불가(문서수 없음)」으로 적는다.
    doc_count_limit: int = 300

    # --- 필터 / 스코어링 ---
    min_monthly_volume: int = 20
    max_cpc: int = 15000
    cpc_top_n: int = 250

    # --- 출력 ---
    output_dir: Path = field(default_factory=resolved_output_dir)

    @classmethod
    def load(cls, env_file: Path | None = None) -> "Settings":
        """.env 를 읽어 Settings 를 만든다. 인증 정보가 없어도 예외를 던지지 않는다."""
        load_dotenv(dotenv_path=env_file or (PROJECT_ROOT / ".env"), override=False)

        output_dir = os.getenv("OUTPUT_DIR", "").strip() or "output"
        out_path = Path(output_dir)
        if not out_path.is_absolute():
            out_path = PROJECT_ROOT / out_path

        return cls(
            api_key=os.getenv("NAVER_API_KEY", "").strip(),
            secret_key=os.getenv("NAVER_SECRET_KEY", "").strip(),
            customer_id=os.getenv("NAVER_CUSTOMER_ID", "").strip(),
            base_url=os.getenv("NAVER_BASE_URL", "").strip()
            or "https://api.searchad.naver.com",
            request_delay=_env_float("REQUEST_DELAY", 0.6),
            max_depth=_env_int("MAX_DEPTH", 1),
            hints_per_call=max(1, min(_env_int("HINTS_PER_CALL", 5), 5)),
            expand_limit_per_depth=_env_int("EXPAND_LIMIT_PER_DEPTH", 200),
            doc_count_limit=max(0, _env_int("DOC_COUNT_LIMIT", 300)),
            min_monthly_volume=_env_int("MIN_MONTHLY_VOLUME", 20),
            max_cpc=_env_int("MAX_CPC", 15000),
            cpc_top_n=_env_int("CPC_TOP_N", 250),
            output_dir=out_path,
        )

    @property
    def has_credentials(self) -> bool:
        return bool(self.api_key and self.secret_key and self.customer_id)

    def require_credentials(self) -> None:
        missing = [
            name
            for name, value in (
                ("NAVER_API_KEY", self.api_key),
                ("NAVER_SECRET_KEY", self.secret_key),
                ("NAVER_CUSTOMER_ID", self.customer_id),
            )
            if not value
        ]
        if missing:
            raise ConfigError(
                "인증 정보가 없습니다. 데스크톱 앱의 설정 탭 또는 .env에 다음 값을 채워주세요:\n"
                + "\n".join(f"  - {m}" for m in missing)
                + "\n\n(CLI에서는 .env.example 파일을 복사해 .env 로 이름을 바꿀 수 있습니다)"
            )


# ── 입력 파일 찾기 ──────────────────────────────────────────────────────
#
# 🔴 #021 이 여기 있다. 그리고 **2026-08-23 에 그대로 재발했다.**
#
#    처음 사고: `build_html.py` 가 `키워드발굴_2026-08-15.xlsx` 를 이름으로 박아
#    뒀다. 새 파일이 생겨도 계속 옛것을 읽고 **에러도 안 났다** — 지난달 숫자가
#    새 리포트인 척 나왔다. 그때 `build_html.py` 만 고쳤다.
#
#    재발: `collect_support.py` 에 같은 줄이 남아 있었다. 그 파일이 사라지자
#    스크립트가 죽었고, 그래서 `작성지원.json` 이 만들어진 적이 없었다.
#    대시보드 '글쓰기' 탭이 **통째로 비어 있었는데 아무도 몰랐다.**
#
#    한 군데서만 찾게 한다. 파일마다 따로 두면 또 한 곳을 빠뜨린다.
_KW_GLOB = "키워드발굴_[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].xlsx"


def latest_workbook(out_dir=None):
    """가장 최근 키워드발굴 엑셀.

    ⚠️ `glob("키워드발굴_*.xlsx")` 로 정렬하면 안 된다.
       `키워드발굴_2026-08-15_사분면수정전.xlsx` 같은 파일이 날짜 뒤에 와서
       **버그를 고치기 전 파일**을 집는다. 날짜만 있는 이름으로 좁힌다.

    Raises:
        SystemExit: 하나도 없으면. 조용히 None 을 돌려주면 호출부가
            빈 결과를 정상으로 착각한다.
    """
    from pathlib import Path
    d = Path(out_dir) if out_dir else resolved_output_dir()
    files = sorted(d.glob(_KW_GLOB))
    if not files:
        raise SystemExit(f"{d}/ 에 키워드발굴_YYYY-MM-DD.xlsx 가 없습니다. "
                         "python3 run.py 를 먼저 실행하세요.")
    return files[-1]
