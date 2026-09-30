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
            from chiyu import adaccount, adpush  # 지연 임포트: 상태 화면에서만 필요하다.
            payload["safety"] = {
                "bid_ceiling": adpush.bid_ceiling(),
                "month_ceiling": adpush.month_ceiling(),
                "daily_budget_ceiling": adaccount.daily_ceiling(),
                # 한 검색어씩 넣는 상세 팝업 경로의 상한. 일괄 등록은 개수 상한 대신
                # 광고그룹 하루 예산으로 돈을 막는다(`adpush.push_bulk`).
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
        elif path == "/api/console/knowledge-search":
            try:
                self._json(console_data.live_knowledge_search(_flat_query(parsed.query).get("q", "")))
            except Exception as exc:  # noqa: BLE001 — 실시간 조회 실패 이유를 화면에 돌려준다
                self._json({"error": f"{type(exc).__name__}: {exc}"}, 400)
        elif path == "/api/console/keyword-search":
            try:
                self._json(console_data.live_keyword_search(_flat_query(parsed.query).get("q", "")))
            except Exception as exc:  # noqa: BLE001 — 실시간 조회 실패 이유를 화면에 돌려준다
                self._json({"error": f"{type(exc).__name__}: {exc}"}, 400)
        elif path == "/api/console/knowledge-bookmarklet":
            import build_kin_collect

            self._json({"bookmarklet": build_kin_collect.BOOKMARKLET})
        elif path == "/api/console/knowledge/bookmarklet":
            import build_kin_collect

            self._json({"bookmarklet": build_kin_collect.BOOKMARKLET})
        elif path == "/api/console/performance":
            self._json(console_data.performance_payload())
        elif path == "/api/console/archive":
            self._json(console_data.archive_payload())
        elif path == "/api/console/stats":
            self._json(console_data.stats_payload())
        elif path == "/api/console/keyword-detail":
            # 검색어 한 개짜리 팝업 상세. 안에서 keyword-report 를 그대로 품으므로
            # 조회 상한·보관 시간은 그쪽 규칙을 따른다. 광고를 켜거나 돈을 쓰지 않는다.
            try:
                self._json(console_data.keyword_detail(_flat_query(parsed.query)))
            except Exception as exc:  # noqa: BLE001 — 화면이 «왜» 를 그대로 받아야 한다
                self._json({"error": f"{type(exc).__name__}: {exc}"}, 400)
        elif path == "/api/console/kin-opportunities":
            self._json(console_data.kin_opportunities(_flat_query(parsed.query)))
        elif path == "/api/console/kin-queue":
            # 오늘 답할 질문(계약 §15.3). 새벽에 만들어 둔 파일을 **읽기만** 한다.
            self._json(console_data.kin_queue(_flat_query(parsed.query)))
        elif path == "/api/console/schedule":
            # 새벽 자동수집 설정(계약 §15.2). 「이 컴퓨터가 수집 주체인가」를
            # 서버가 판정해서 준다 — 화면이 host 이름을 스스로 견주면 갈라진다.
            self._json({"conf": serve.load_conf(), "host": serve.host_name(),
                        "is_collector": serve.is_collector()})
        elif path == "/api/console/recommendations":
            # 목적별 추천(계약 §12.1). 판정은 채널 배정·지식iN 점수 것을 그대로 쓴다.
            self._json(console_data.recommendations(_flat_query(parsed.query)))
        elif path == "/api/console/actions":
            # 실행 제안(계약 §13.1). 읽기만 한다 — 광고를 바꾸는 것은 화면이
            # 확인창 뒤에 부르는 `/api/ads/bid`·`/api/ads/pause` 다.
            self._json(console_data.actions())
        elif path == "/api/console/estimate":
            # 입찰가별 성과 추정(계약 §13.3). 인증값이 없거나 네이버가 거절하면
            # `available:false` 와 **그 사유**가 온다 — 빈 곡선을 주지 않는다.
            try:
                self._json(console_data.estimate(_flat_query(parsed.query)))
            except Exception as exc:  # noqa: BLE001 — 화면이 «왜» 를 그대로 받아야 한다
                self._json({"error": f"{type(exc).__name__}: {exc}"}, 400)
        elif path == "/api/console/alerts":
            self._json(console_data.alerts())
        elif path == "/api/console/what-if":
            # 입찰 상한 실험. 읽기만 하고 상한을 바꾸지 않는다 — 저장은 설정 화면이 한다.
            self._json(console_data.what_if(_flat_query(parsed.query)))
        elif path == "/api/console/keyword-filters":
            # 필터 A~H. 창고·워크북만 읽는다 — 네이버를 부르지 않는다.
            self._json(console_data.keyword_filters(_flat_query(parsed.query)))
        elif path == "/api/console/budget-plan":
            # 「하루 X 원이면 어느 검색어를 켜나」. 계산만 하고 등록하지 않는다 —
            # 돈이 나가는 경로는 `ads/push` 하나뿐이다(`adpush` 머리말).
            self._json(console_data.budget_plan(_flat_query(parsed.query)))
        elif path == "/api/console/freshness":
            # 자료가 얼마나 묵었나(계약 §10.1). **아무것도 실행하지 않는다** —
            # 화면이 진입할 때마다 부르므로 여기서 수집을 걸면 매번 네이버를 부른다.
            # `?tasks=a,b` 를 주면 그 작업만 센다(탭 하나가 자기 자료만 묻는 길).
            self._json(serve.freshness(_flat_query(parsed.query).get("tasks")))
        elif path == "/api/console/ad-registry":
            self._json(console_data.ad_registry())
        elif path == "/api/console/channel":
            self._json(console_data.channel_payload())
        elif path == "/api/console/content":
            self._json(console_data.content_payload())
        elif path == "/api/console/ad-groups":
            # serve.Handler 가 이미 갖고 있는 /api/ads/groups 핸들러를 **부른다**.
            # 같은 값을 두 곳에서 만들면 언젠가 갈라진다.
            self._json(self._adgroups())
        elif path == "/api/console/ad-account":
            # 「검색광고」 탭 첫 화면 — 계정 확인 · 그룹별 하루 예산·키워드·소재. 읽기다.
            self._json(self._ad_account(_flat_query(parsed.query).get("fresh") == "1"))
        elif path == "/api/console/ad-dashboard":
            # 「성과 한눈에」 — 기간 성과 · 일별 추세. 읽기다.
            query = _flat_query(parsed.query)
            try:
                days = int(query.get("days") or 7)
            except ValueError:
                days = 7
            self._json(self._ad_dashboard(days, query.get("fresh") == "1"))
        elif path == "/api/console/ad-group-ads":
            # 광고그룹의 광고 문구 — 제목·설명·검수·켜짐. 읽기다.
            self._json(self._ad_group_ads(str(_flat_query(parsed.query).get("adgroup") or "").strip()))
        elif path == "/api/console/ad-group-keywords":
            # 광고그룹 안 검색어 목록 — 상태·성과·선별 판단. 읽기다.
            query = _flat_query(parsed.query)
            self._json(self._ad_group_keywords(str(query.get("adgroup") or "").strip(),
                                               refresh_page1=query.get("refresh") == "1"))
        elif path == "/api/console/ad-picks":
            # 「검색어 고르기」 — 등록 후보와 빠진 말(관문·사유). 네이버를 부르지 않는다.
            # 계정에 이미 있는 이름은 계정 구조 캐시에서 받는다(없으면 이 앱의 원장만 본다).
            registered = None
            try:
                registered = {str(e.keyword).strip() for e in serve._structure_cached(self._ad_client())}
            except Exception:  # noqa: BLE001 — 키가 없거나 계정에 못 닿아도 후보는 보여 준다
                registered = None
            self._json(console_data.ad_picks(_flat_query(parsed.query), registered=registered))
        elif path == "/api/console/keyword-report":
            # 검색어 한 개짜리 읽기 조회. 광고를 켜거나 돈을 쓰지 않는다.
            try:
                self._json(console_data.keyword_report(_flat_query(parsed.query)))
            except Exception as exc:  # noqa: BLE001 — 화면이 «왜» 를 그대로 받아야 한다
                self._json({"error": f"{type(exc).__name__}: {exc}"}, 400)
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
        if path == "/api/console/criteria":
            # 키워드 선별 기준(한도·기간·검색어당 최소 클릭·목표 손님·전환율).
            # 🔴 **돈이 나가지 않는다** — 아카이브의 기준 파일 한 장을 고칠 뿐이라
            #    `confirm` 을 받지 않는다. CSRF·Origin 관문은 `do_POST` 가 이미 봤다.
            #    광고를 켜는 것은 여전히 `/api/ads/push` 뿐이다.
            from chiyu import funnel

            patch = {key: body.get(key) for key in ("목표", "전환", "필터")
                     if isinstance(body.get(key), dict)}
            if not patch:
                self._json({"error": "바꿀 값이 없습니다. 목표·전환·필터 중 하나를 주십시오."}, 400)
                return
            self._json({"ok": True, "criteria": funnel.save(console_data.OUT, patch)})
            return
        if path == "/api/console/auto-refresh":
            # 자동 최신화(계약 §10.1). CSRF 관문은 `serve.Handler.do_POST` 가
            # 이미 통과시킨 뒤다. 돈이 나가지 않으므로 `confirm` 은 받지 않는다 —
            # 대신 잠금과 인증값 확인이 관문 노릇을 한다.
            # `tasks` 를 주면 그 작업만 — 탭에서 「이 자료만 다시」를 누르는 길.
            self._json(serve.auto_refresh(by=body.get("by"),
                                          force=bool(body.get("force")),
                                          tasks=body.get("tasks")))
            return
        if path in ("/api/console/kin-queue/done", "/api/console/kin-queue/draft"):
            # 지식iN 대기열 쓰기(계약 §15.3). **돈이 나가지 않는다** — 아카이브
            # 파일에 「답했다」·「초안을 만들었다」를 적을 뿐이라 `confirm` 은 받지
            # 않는다. CSRF·Origin·Host 관문은 `serve.Handler.do_POST` 가 이미 봤다.
            from chiyu import kin_queue

            doc_id = str(body.get("docId") or "").strip()
            if not doc_id:
                self._json({"error": "docId 가 없습니다. 어느 질문인지 알 수 없습니다."}, 400)
                return
            target = console_data.OUT / kin_queue.QUEUE_FILE
            try:
                if path.endswith("/done"):
                    entry = kin_queue.mark_done(doc_id, str(body.get("by") or ""), path=target)
                else:
                    entry = kin_queue.mark_draft(doc_id, str(body.get("path") or ""), path=target)
            except FileNotFoundError as exc:
                self._json({"error": str(exc)}, 400)
                return
            except ValueError as exc:
                self._json({"error": str(exc)}, 400)
                return
            self._json({"docId": doc_id, "history": entry, "file": str(target)})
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
    # 🔴 기동 시 **이 컴퓨터의** 잠금은 무조건 지운다. 이 컴퓨터의 엔진은 지금 막
    #    뜬 이 프로세스뿐이므로, 남아 있는 같은 host 잠금은 예외 없이 죽은 엔진이
    #    남긴 것이다. 안 지우면 그 잠금이 3시간 동안 수집을 막는다(2026-09-13 실사고).
    stale = serve.clear_stale_local_lock()
    if stale:
        print(f"이전 엔진이 남긴 수집 잠금을 지웠습니다 — {stale.get('owner')} "
              f"{stale.get('since')} (pid {stale.get('pid')})")
    # 아카이브에 발굴표가 없으면 동봉본을 심는다 — 첫 진입이 20분 전수 발굴을 기다리지 않게.
    serve.seed_workbook()
    threading.Thread(target=serve.scheduler, daemon=True).start()
    threading.Thread(target=serve.warm_ad_cache, daemon=True).start()
    # 첫 화면 진입의 무거운 계산(오늘·운영표·추천·알림)을 미리 데운다.
    threading.Thread(target=serve.warm_console_cache, daemon=True).start()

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
