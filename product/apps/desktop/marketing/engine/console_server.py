"""Electron이 여는 치유 마케팅 콘솔 서버.

기존 ``serve.py``의 CSRF·계정검사·광고 상한·실행 엔드포인트를 그대로 상속하고,
새 화면에 필요한 읽기 전용 검색 API와 정적 자산만 추가한다.
"""

from __future__ import annotations
import sys as _sys, pathlib as _pathlib  # noqa: E402
# embeddable 파이썬은 ._pth 때문에 작업 폴더를 sys.path 에 넣지 않는다.
# 설치본에서 옆 모듈을 못 찾는 것을 막는다.
_here = str(_pathlib.Path(__file__).resolve().parent)
if _here not in _sys.path:
    _sys.path.insert(0, _here)


import argparse
import json
import mimetypes
import sys
import threading
import time
from datetime import datetime
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import console_data
import serve

ROOT = Path(__file__).resolve().parent
APP_ROOT = ROOT.parent
FRONTEND = APP_ROOT / "frontend"


def _flat_query(query: str) -> dict[str, str]:
    return {key: values[-1] for key, values in parse_qs(query).items() if values}


class ConsoleHandler(serve.Handler):
    def _static(self, filename: str) -> None:
        target = (FRONTEND / filename).resolve()
        if FRONTEND.resolve() not in target.parents or not target.is_file():
            self._json({"error": "없는 파일"}, 404)
            return
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in {"application/javascript", "application/json"}:
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/health":
            self._json({"ok": True, "at": datetime.now().isoformat(timespec="seconds")})
        elif path == "/api/console/today":
            self._json(console_data.today_payload())
        elif path == "/api/console/summary":
            self._json(console_data.summary_payload())
        elif path == "/api/console/keywords":
            self._json(console_data.keyword_payload(_flat_query(parsed.query)))
        elif path == "/api/console/algorithms":
            self._json(console_data.algorithm_payload())
        elif path == "/api/console/operations":
            payload = serve.status()
            from chiyu import adpush  # 지연 임포트: 상태 화면에서만 필요하다.
            payload["safety"] = {
                "bid_ceiling": adpush.bid_ceiling(),
                "month_ceiling": adpush.month_ceiling(),
                "daily_budget_ceiling": adpush.MAX_DAILY_BUDGET,
                "max_keywords": adpush.MAX_KEYWORDS,
                "write_default": "일시중지 상태로 등록",
                "confirmation": "계정 진단 + 명시적 확인 필요",
            }
            # 엔진 경고는 「오늘」이 아니라 여기가 자리다. 오늘 화면은 사무소가
            # 고를 것만 담고, 계산이 어디서 막혔는지는 운영에서 읽는다.
            # today_payload 는 산출물 mtime 으로 캐시되므로 두 번째부터는 공짜다.
            try:
                payload["warnings"] = list(console_data.today_payload().get("warnings") or [])
            except Exception as error:  # noqa: BLE001 - 경고를 못 읽어도 운영은 떠야 한다
                payload["warnings_error"] = f"{type(error).__name__}: {error}"
            self._json(payload)
        elif path == "/api/console/knowledge":
            self._json(console_data.knowledge_payload())
        elif path == "/api/console/knowledge/bookmarklet":
            import build_kin_collect

            self._json({"bookmarklet": build_kin_collect.BOOKMARKLET})
        elif path == "/api/console/performance":
            self._json(console_data.performance_payload())
        elif path == "/api/console/archive":
            self._json(console_data.archive_payload())
        elif path == "/api/console/stats":
            self._json(console_data.stats_payload())
        elif path == "/report":
            self._report()
        elif path in {"/app.css", "/app.js"}:
            self._static(path[1:])
        else:
            super().do_GET()

    def _report(self) -> None:
        """분석 리포트(치유_대시보드.html). 1페이지 요금표·지식iN·기기별·성과 추세가 여기에 있다.

        콘솔 화면은 검색과 소재 작성처럼 «지금 손대는» 일을 맡고,
        이 리포트는 «무엇이 얼마나 되는가»를 한 장에 편다. 둘 다 필요해 함께 낸다.
        """
        report = console_data.OUT / "치유_대시보드.html"
        if report.exists():
            data = report.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        # 없으면 빈 화면을 주지 않는다. 무엇을 해야 생기는지 적는다.
        body = (
            "<!doctype html><meta charset='utf-8'>"
            "<title>분석 리포트</title>"
            "<style>body{margin:0;padding:48px;font:14px/1.7 'Malgun Gothic',sans-serif;color:#14221f;background:#f5f8f7}"
            "h1{font-size:19px;margin:0 0 10px}p{margin:0 0 8px;color:#4d605b}"
            "code{padding:2px 6px;border-radius:4px;background:#e3f2ed;color:#056454}</style>"
            "<h1>분석 리포트를 아직 만들지 않았습니다</h1>"
            "<p>키워드 수집을 한 번 돌리면 이 자리에 1페이지 요금표, 지식iN, 기기별 보기, 성과 추세가 채워집니다.</p>"
            "<p>왼쪽 콘솔에서 분석을 실행하거나, 엔진 폴더에서 <code>run.py</code> 실행 후 <code>build_html.py</code>를 실행하세요.</p>"
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _dispatch_post(self, path: str, body: dict) -> None:
        if path == "/api/console/search/live":
            try:
                kind = body.get("kind") or "keywords"
                if kind == "keywords":
                    self._json(console_data.live_keyword_search(body.get("query", "")))
                elif kind == "knowledge":
                    self._json(console_data.live_knowledge_search(body.get("query", "")))
                else:
                    self._json({"error": f"지원하지 않는 실시간 조회 종류입니다: {kind}"}, 400)
            except Exception as exc:  # 읽기 전용 조회: 광고 쓰기 불확실성 안내를 붙이지 않는다.
                self._json({"error": f"{type(exc).__name__}: {exc}"}, 400)
            return
        if path == "/api/console/ad-copy":
            self._json(console_data.ad_copy_payload(body.get("items") or []))
            return
        if path == "/api/console/knowledge/merge":
            from chiyu import kin3

            data, added, skipped = kin3.merge_total(str(body.get("lines") or ""))
            self._json({
                "added": added,
                "skipped": skipped,
                "total": len(data),
                "file": str(kin3.STORE),
            })
            return
        if path == "/api/console/demo":
            if not body.get("confirm"):
                self._json({"error": "데모 분석 실행 확인이 필요합니다."}, 400)
                return
            self._json({"job": _run_demo(), "started": True})
            return
        if path == "/api/console/live":
            if not body.get("confirm"):
                self._json({"error": "실제 API 분석 실행 확인이 필요합니다."}, 400)
                return
            # rebuild=True 여야 분석 뒤에 치유_대시보드.html 이 다시 그려진다.
            # False 로 두면 1페이지 요금표·지식iN·기기별 보기가 만들어져도 화면에 닿지 않는다.
            self._json({"job": serve.run_task("keywords", rebuild=True), "started": True})
            return
        super()._dispatch_post(path, body)


def _run_demo() -> str:
    key = "console_demo"
    with serve._lock:
        current = serve._jobs.get(key)
        if current and current.get("state") == "running":
            return key
        serve._jobs[key] = {
            "state": "running",
            "log": ["격리된 데모 분석을 시작합니다."],
            "started": datetime.now().strftime("%H:%M:%S"),
            "t0": time.monotonic(),
        }
    job = serve._jobs[key]

    def work() -> None:
        try:
            rc = serve._stream(
                [sys.executable, "run.py", "--demo", "--depth", "0", "--no-blog"],
                job,
                timeout=900,
            )
            if not rc:
                job["log"].append("분석 리포트를 다시 그리는 중…")
                serve._stream([sys.executable, "build_html.py"], job, timeout=900)
            if rc:
                job["state"] = "failed"
                job["log"].append(f"[오류] 종료코드 {rc}")
                return
            console_data._read_sheet.cache_clear()
            job["state"] = "done"
            job["log"].append("데모 데이터가 콘솔에 반영됐습니다.")
        except Exception as exc:  # noqa: BLE001
            job["state"] = "failed"
            job["log"].append(f"[예외] {type(exc).__name__}: {exc}")

    threading.Thread(target=work, daemon=True).start()
    return key


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="치유 마케팅 콘솔 서버")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    index = FRONTEND / "index.html"
    if not index.is_file():
        print(f"화면 파일이 없습니다: {index}")
        return 1

    serve.HTML = index
    serve.PORT = args.port
    threading.Thread(target=serve.scheduler, daemon=True).start()
    threading.Thread(target=serve.warm_ad_cache, daemon=True).start()

    class Server(ThreadingHTTPServer):
        allow_reuse_address = False

    url = f"http://127.0.0.1:{args.port}/"
    print(f"치유 마케팅 콘솔 {url}")
    print(f"CSRF 토큰 {serve.CSRF_TOKEN}")
    try:
        Server(("127.0.0.1", args.port), ConsoleHandler).serve_forever()
    except OSError as exc:
        print(f"포트 {args.port}를 사용할 수 없습니다: {exc}")
        return 1
    except KeyboardInterrupt:
        print("종료했습니다.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
