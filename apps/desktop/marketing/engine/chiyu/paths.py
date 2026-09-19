"""치유 실행 산출물의 단일 경로 계약.

데스크톱 앱은 ``OUTPUT_DIR``을 사용자 문서의 고정 아카이브로 넘긴다.
CLI와 테스트는 환경값이 없을 때 기존 ``engine/output``을 그대로 사용한다.
"""

from __future__ import annotations

import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def output_dir() -> Path:
    configured = os.getenv("OUTPUT_DIR", "").strip()
    if not configured:
        return PROJECT_ROOT / "output"
    path = Path(configured).expanduser()
    return path if path.is_absolute() else (PROJECT_ROOT / path).resolve()


def ensure_output_dir() -> Path:
    target = output_dir()
    target.mkdir(parents=True, exist_ok=True)
    return target
