"""로컬 대시보드 서버 — 버튼을 누르면 실제로 갱신되게 한다.

    python serve.py            # http://127.0.0.1:8765 열림
    python serve.py --port 9000 --no-open

왜 서버가 필요한가
    대시보드는 지금까지 **정적 HTML 파일**이었다. 브라우저로 파일을 여는 방식이라
    버튼을 눌러도 파이썬이 돌 수 없다. 자동 갱신·시간 설정·광고 등록이 전부 같은 이유로
    불가능했다. #015 2단계에 이미 설계돼 있던 "쓸 때만 켜는 로컬 서버"가 그 답이다.

접근전략 6장과 충돌하지 않는다
    거기서 미채택한 것은 **24시간 외부에 떠 있는 상시 운영 서버**다.
    이것은 쓸 때만 켜고 창을 닫으면 끝나는 로컬 서버라 유지보수 주체도 비용도 없다.

🔴 127.0.0.1 에만 바인딩한다
    0.0.0.0 으로 열면 같은 공유기의 다른 기기에서 접근된다. 이 서버는 **광고 등록
    엔드포인트를 갖고 있다** — 돈이 나가는 경로가 열려 있으면 안 된다.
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
import os
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from chiyu.paths import output_dir

ROOT = Path(__file__).resolve().parent
OUT = output_dir()
HTML = OUT / "치유_대시보드.html"
CONF = OUT / "대시보드설정.json"

# 🔴 CRIT-2 (2026-08-22). 127.0.0.1 바인딩(파일 상단 주석)은 **LAN의 다른 기기**를
# 막을 뿐 **브라우저**는 못 막는다. 이 서버가 떠 있는 동안 사용자가 열어 둔 아무
# 페이지나 `fetch('http://127.0.0.1:PORT/api/ads/push', {method:'POST', ...})` 를
# CORS **단순 요청**(preflight 없음)으로 보낼 수 있어, 광고 등록까지 그대로
# 나갈 수 있었다. 프로세스마다 무작위 토큰을 만들어 콘솔에만 찍는다 — 외부
# 페이지는 이 값을 읽을 방법이 없다. POST 마다 `do_POST` 가 확인한다.
CSRF_TOKEN = secrets.token_urlsafe(32)
PORT = 8765  # main() 이 실제 포트로 덮어쓴다

# 갱신 작업 정의. `cmd` 가 None 이면 파이썬 함수로 처리한다.
# 🔴 화면과 **같이** 고쳐야 하는 목록이다 (2026-08-26).
#
#    기능을 지우면서 이 목록을 안 고쳤다. 「계절 캘린더」·「전략 축 크기」·
#    「생활어 사전」 세 개는 **화면에 없는 기능인데 버튼만 남아 있었다** —
#    누르면 API 를 부르고 파일을 만드는데 아무도 그 파일을 안 읽는다.
#    반대로 새로 만든 「지식iN 3부류」·「광고 성과」는 갱신 수단이 없었다.
#
#    `why` 에 옛 섹션 번호(16~19번, 3·11번)를 적어 뒀는데 **번호도 지웠다.**
#    이제 기능 이름으로 적는다.
# 🔴 **순서 = 가벼운 것부터** (2026-09-13, 대표님 "수집이 왜 이렇게 오래 걸리냐").
#    전에는 `keywords`(20분)가 맨 앞이었다. 자동 최신화는 이 순서대로 하나씩
#    돌므로, 3분이면 끝나는 지식iN 자료가 **20분을 기다린 뒤에야** 화면에 떴다.
#    오래 걸리는 것을 먼저 세울 이유가 없다 — 작업마다 산출 파일이 따로라
#    하나가 끝나는 즉시 `freshness()` 가 그 줄을 「최신」으로 바꾼다.
TASKS = {
    "kin3": {"name": "지식iN 3부류", "cmd": [sys.executable, "collect_kin3.py"],
             "file": "지식iN_3부류.json",
             "why": "지식iN 탭 전체. kin.naver.com 을 1.2초 간격으로 부른다",
             "minutes": 3},
    # 🔴 지식iN ① 통합검색 첫 페이지 자동 수집 (2026-10-13 대표님 결정). search.naver.com 의
    #    robots.txt 는 수집을 허락하지 않는다 — 위험을 알고 정한 일이라 안전장치를 지킨다
    #    (`chiyu/kin3.auto_total`): 40개 상한·3~6초 간격·처음 막히면 그날 중단·
    #    `CHIYU_KIN_TOTAL_AUTO=0` 으로 끔. `kin3` **바로 뒤**에 같은 줄에서 돈다(`TASK_LANE`).
    #    상태 파일은 막힌 날에도 쓰므로 그날 다시 돌지 않는다.
    "kin_total": {"name": "지식iN 통합검색 자동 수집",
                  "cmd": [sys.executable, "collect_kin_total.py"],
                  "file": "지식iN_통합검색_자동상태.json",
                  "why": "통합검색 첫 페이지의 지식iN 글. 검색어 40개까지 3~6초 간격, "
                         "네이버가 막으면 그날은 멈추고 북마클릿이 예비다",
                  "minutes": 5},
    # 🔴 지식iN «답변 대기열» (계약 §15.3). `kin3` 가 «어떤 글이 있나»를 모으면
    #    이쪽은 **오늘 답할 질문 30개**를 본문까지 읽어 줄 세운다. 둘을 한 작업으로
    #    합치지 않는 이유는 주기와 실패 성질이 다르기 때문이다 — 대기열은
    #    kin.naver.com 본문을 1.2초 간격으로 읽어 8분이 걸리고, API HUB 키가 없어도
    #    (Exa 공용 통로·저장물만으로) 반쯤은 선다.
    "kin_queue": {"name": "지식iN 답변 대기열",
                  "cmd": [sys.executable, "collect_kin_queue.py"],
                  "file": "지식iN_답변대기.json",
                  "why": "「오늘 답할 질문」. 질문 본문·답변 수를 읽어 상위 30개를 세운다",
                  "minutes": 8},
    "support": {"name": "블로그 순위·지식iN", "cmd": [sys.executable, "collect_support.py"],
                "file": "작성지원.json",
                "why": "「지난 글 성적표」·「대표 검색어」. 순위는 매일 바뀐다",
                "minutes": 5},
    "device": {"name": "기기별 진입가", "cmd": [sys.executable, "collect_device.py"],
               "file": "기기별_진입가.json",
               "why": "PC 와 모바일은 다른 경매다. 104개 중 63개가 30% 이상 갈린다",
               "minutes": 2},
    # 🔴 «얼마를 걸면 몇 번 뜨나»를 **미리 한 번에** 받아 두는 창고
    #    (대표님 지시 2026-09-21). 이것이 차 있어야 「예산으로 고르기」가
    #    네이버를 부르지 않고 한도 안에서 고를 수 있다. 없으면 그 화면은
    #    빈 채로 사유만 적는다.
    "estimate": {"name": "입찰가별 예상 성과",
                 "cmd": [sys.executable, "collect_estimate.py"],
                 "file": "예상노출_입찰사다리.json",
                 "why": "「예산으로 고르기」의 재료. 검색어 1,792개 × 입찰가 10단 × 기기 2종을 "
                        "미리 받아 둔다 — 화면은 이 창고에서 필터만 한다",
                 "minutes": 36},
    # 필터 C 「글 빈자리」의 재료. 발굴은 기회점수 상위 300개만 세므로(DOC_COUNT_LIMIT)
    # 필터가 보는 말 전부를 따로 센다. 이어받기라 두 번째부터는 새 말만 센다.
    "blogcount": {"name": "블로그 문서수",
                  "cmd": [sys.executable, "collect_blogcount.py"],
                  "file": "블로그문서수.json",
                  "why": "필터 C 「검색은 되는데 글이 적은 말」의 재료. 필터가 보는 말 전부를 센다",
                  "minutes": 7},
    "perf": {"name": "광고 성과", "cmd": [sys.executable, "collect_perf.py"],
             # 🔴 여기가 `None` 이었다 (2026-08-28 발견). 그러면 아래 `status()`
             #    가 **키워드 워크북의 시각을 대신 보여준다** — 「광고 성과」 줄에
             #    남의 갱신 시각이 자기 것처럼 뜬다. 데모를 방금 새로 만들었는데
             #    화면은 이틀 전이라고 말하고 있었다.
             "file": "성과_추세.json",
             "why": "「성과」 탭. 지난달 실적을 회수한다 — 월초에 한 번",
             "minutes": 2},
    # 🔴 `keywords` 를 둘로 갈랐다 (2026-09-13). **발굴과 재측정은 주기가 다르다.**
    #    매일 달라지는 것은 «어떤 검색어가 있나»(발굴)가 아니라 «그 값이 얼마나»
    #    (진입가·검색량)다. 그래서 매일은 실제로 쓰는 것만 다시 잰다 —
    #    등급 S·A + 지금 광고에 올라간 검색어(실측 2,247개, 호출 540회).
    #    전수 발굴은 `auto.keywords_days`(기본 30일)마다 `keywords` 가 한다.
    "keywords_daily": {"name": "쓰는 검색어 값 갱신",
                       "cmd": [sys.executable, "run.py", "--daily"],
                       "file": "키워드_일일갱신.json",
                       "why": "등급 S·A 와 등록 광고의 진입가·검색량만 다시 잰다. "
                              "진입가는 경매라 하루면 달라진다",
                       "minutes": 7},
    "keywords": {"name": "키워드 발굴(전수)", "cmd": [sys.executable, "run.py"],
                 "file": None,
                 "why": "새 검색어를 캐낸다. 21,953개를 전수로 다시 재므로 20분 넘게 "
                        "걸린다 — 그래서 30일에 한 번이다(설치본에 동봉된 표로 시작한다)",
                 "minutes": 20},
    "html": {"name": "대시보드 다시 그리기", "cmd": [sys.executable, "build_html.py"],
             "file": "치유_대시보드.html", "why": "API 안 씀. 공짜라 자주 돌려도 된다",
             "minutes": 1},
}

# 🔴 순서가 중요하다. `html`(다시 그리기)이 **맨 뒤**여야 한다 —
#    앞 작업들이 만든 새 데이터를 읽어 화면에 반영하기 때문이다.
#    `scheduler()` 가 이 목록을 **적힌 순서대로** 실행한다.
#
#    `device` 는 검색어 104개를 두 기기로 각각 재므로 호출이 4회다(100개씩 묶음).
#    진입가는 경매 상태라 하루면 달라진다 — 매일 받는 것이 맞다.
#    `perf` 는 호출이 5회뿐이라(캠페인 단위) 매일 받아도 부담이 없다.
#    일별로 쌓아 두면 추세가 촘촘해지고, 안 받으면 그날치는 영영 못 채운다.
#    `kin3` 는 kin.naver.com 을 검색어 수만큼 부른다(1.2초 간격, 약 3분).
#    지식iN 질문은 매일 바뀌므로 매일 받는 것이 맞다.
# 자동 최신화 기본값(계약 §10.1). `daily` 는 **달력상 오늘**, `keywords`(전수
# 발굴)만 `keywords_days` 로 따로 센다 —
# 🔴 키워드 발굴은 API 호출이 많고 20분 걸린다. 매일 돌리면 호출 한도를 그것이
#    다 먹고, 사무소가 실제로 쓰는 실시간 조회가 상한에 막힌다. 그래서 30일이다
#    (2026-09-13, 7→30 — 설치본이 발굴표를 동봉하므로 첫 표를 만들려고 돌 일이 없고,
#    «어떤 검색어가 있나»는 달 단위로도 거의 안 바뀐다).
#    대신 **실제로 쓰는 검색어만** 다시 재는 `keywords_daily` 가 매일 돈다.
#
# 🔴 `v` 는 이 기본값의 판이다 (2026-09-13). 설정 파일은 한 번 저장되면 그 뒤로
#    기본값이 바뀌어도 따라오지 않는다 — 실제로 `keywords_daily` 를 만들어도
#    이미 저장된 `daily` 목록에는 영영 안 들어갔다. 판이 오르면 `auto_conf()` 가
#    **자동 목록을 새 기본값으로 한 번 맞춘다**(사람이 끈 `enabled` 는 안 건드린다).
# 🔴 판 4 (2026-09-13, 계약 §15.2): 지식iN 답변 대기열(`kin_queue`)을 자동 목록에
#    넣는다. 판이 오르면 `auto_conf()` 가 목록만 새 기본값으로 맞춘다.
# 🔴 판 5 (2026-10-13): 지식iN 통합검색 자동 수집(`kin_total`)을 `kin3` 바로 뒤에 넣는다.
AUTO_VERSION = 5

DEFAULT_AUTO = {"enabled": True,
                "daily": ["kin3", "kin_total", "kin_queue", "support", "device", "perf", "keywords_daily"],
                "keywords_days": 30,
                "v": AUTO_VERSION}
# 판 2 까지의 발굴 주기 기본값. 저장된 값이 이것이면 사람이 정한 값이 아니라 옛 기본값이다.
_OLD_KEYWORDS_DAYS = 7

# 새벽 초안 개수의 허용 범위(계약 §15.2). 0 이면 초안을 만들지 않는다.
DRAFTS_MIN = 0
DRAFTS_MAX = 30
COLLECTOR_MODES = ("local", "server")

DEFAULT_CONF = {"enabled": True, "time": "07:00",
                "tasks": ["kin3", "kin_total", "kin_queue", "support", "device", "perf",
                          "keywords_daily", "html"],
                # 🔴 누가 수집하나 (계약 §15.2). `local` = 이 컴퓨터가 직접 모은다
                #    (1인 사무소). `server` = 24시간 서버 한 대가 새벽에 모으고
                #    나머지 컴퓨터는 **읽기만** 한다 — 여러 명이 같은 아카이브를
                #    보면서 저마다 네이버를 부르면 한도를 나눠 먹고 잠금이 엉킨다.
                "collector": "local",
                # collector=="server" 일 때 수집하는 컴퓨터의 이름(`host_name()`).
                "server_host": "",
                # 새벽에 만들 지식iN 답변 초안 개수(앱이 Claude 로 만든다).
                "drafts": 10,
                "auto": DEFAULT_AUTO}

# 🔴 화면 탭 ↔ 그 탭이 실제로 읽는 산출물의 작업. **화면이 이 표를 하드코딩하지
#    않게** `freshness()` 응답에 그대로 실어 보낸다 — 탭을 열 때 「이 탭 자료만」
#    최신화할 수 있어야 하고, 목록이 두 군데 적히면 화면과 서버가 갈라진다.
#    「지식iN 기회」는 `kin-opportunities` 가 자체 수집·캐시하므로 여기 없다.
TAB_TASKS = {
    "summary": ["kin3", "kin_total", "kin_queue", "support", "device", "perf", "keywords_daily"],
    "keywords": ["keywords_daily"],
    "ads": ["device", "perf"],
    # 지식iN 탭은 **대기열을 읽는다**(계약 §15.3). 맨 앞이 오늘 답할 질문이다.
    "knowledge": ["kin_queue", "kin3", "kin_total", "support"],
    "place": [],
    "local": [],
    "web": [],
}

_jobs: dict[str, dict] = {}
_lock = threading.Lock()

# ── 광고 등록 경로 캐시 ─────────────────────────────────────────────────
#
# 🔴 왜 (2026-08-23, 사용자 지적 "등록까지 너무 오래걸리는데?").
#    한 번 누를 때마다 12.5초가 걸렸고, 흐름이 3단계(미리보기 → 계정승인
#    → 등록)라 **총 36초**였다. 실측 내역:
#
#        diagnose (네이버 계정 전수 조회)   7.2초
#        adresolve (4MB 엑셀 · 33,551행)   5.3초
#        plan                              0.0초
#
#    둘 다 **같은 답을 반복해서 구하고 있었다.** 계정 구성은 몇 초 사이에
#    바뀌지 않고, 엑셀은 파일이 그대로면 결과가 같다.
#
# ⚠️ 캐시하면 안 되는 것: **광고그룹의 기존 키워드 목록.** 그건 등록할 때마다
#    달라지고, 중복 등록을 막는 근거다. 그래서 그것만 매번 새로 부른다.
_DIAG_TTL = 180          # 계정 진단 유효 시간(초)
_ACCT_TTL = 600          # 「검색광고」 첫 화면 캐시(초) — 앱의 쓰기는 invalidate_ad_cache() 로 바로 버린다
_diag_cache: dict = {}   # {키: (시각, 결과)}
_pool_cache: dict = {}   # {(파일, mtime, cap): (rows_pool, sheets)}
_struct_cache: dict = {}  # {customer_id: (시각, 엔티티 목록)} — 내리기 이름 대조용
_cache_lock = threading.Lock()


_dash_cache: dict = {}   # {(customer_id, 기간일수): (시각, 성과 한눈에)} — 「성과 한눈에」 탭
_acct_cache: dict = {}   # {customer_id: (시각, 계정 한눈에 보기)} — 「검색광고」 탭 첫 화면


def invalidate_ad_cache() -> None:
    """등록·내리기가 나간 뒤엔 계정 상태가 달라진다. 캐시를 버린다."""
    with _cache_lock:
        _diag_cache.clear()
        _struct_cache.clear()
        _acct_cache.clear()
        _dash_cache.clear()


def _account_cached(client, fresh: bool = False) -> dict:
    """`adaccount.overview` 의 캐시판. 그룹마다 키워드·소재를 읽어 몇 초 걸린다.

    쓰기(등록·그룹 만들기·예산)가 나가면 `invalidate_ad_cache()` 가 버린다.
    화면의 「다시 읽기」는 `fresh=True` 로 캐시를 건너뛴다.
    """
    from chiyu import adaccount

    키 = str(getattr(client.settings, "customer_id", ""))
    now = time.monotonic()
    if not fresh:
        with _cache_lock:
            got = _acct_cache.get(키)
            if got and now - got[0] < _ACCT_TTL:
                return got[1]
    result = adaccount.overview(client)
    with _cache_lock:
        _acct_cache[키] = (now, result)
    return result


def _structure_cached(client):
    """계정 전수 구조(캠페인→그룹→키워드)의 캐시판.

    🔴 «내리기» 미리보기가 **매번 7초**였다 (2026-08-30 실측, 두 번 재서
       6.9초·7.6초). #032 에서 등록 경로에 대해 이미 고친 것과 **같은 병**이다
       — 계정 구성은 몇 초 사이에 안 바뀌는데 누를 때마다 전수 조회를 했다.

    ⚠️ 여기서 캐시하는 것은 **이름 → 키워드 ID 대조표**다. 사이에 새 키워드가
       생기면 «계정에 없습니다» 로 나올 수 있지만, 그건 **틀린 행동이 아니라
       놓친 것**이고 새로고침하면 잡힌다. 반대로 이미 지워진 ID 를 보내는 경우는
       실행 뒤 **재조회 검증**(`adpause.apply`)이 잡는다.

       그리고 등록·내리기가 나가면 `invalidate_ad_cache()` 가 이 캐시를 버린다.
    """
    from chiyu import performance

    키 = str(getattr(client.settings, "customer_id", ""))
    now = time.monotonic()
    with _cache_lock:
        got = _struct_cache.get(키)
        if got and now - got[0] < _DIAG_TTL:
            return got[1]
    ents = performance.fetch_structure(client)
    with _cache_lock:
        _struct_cache[키] = (now, ents)
    return ents


def warm_console_cache() -> None:
    """서버가 뜨자마자 **화면 첫 진입이 부르는 무거운 계산**을 미리 돌려 둔다.

    🔴 왜 (2026-09-13, 대표님 "첫 화면이 렉이 걸린다"). 「오늘」 화면 하나가
       33,551행 워크북을 훑는 `build_ops.compute()` 를 부르고, 추천·알림이 같은
       표를 또 훑는다. 캐시는 이미 있지만 **첫 사람이 그 비용을 전부 낸다** —
       그리고 그 첫 사람이 늘 사무소다.

    ⚠️ 잠금을 새로 만들지 않는다. 데우는 중에 진짜 요청이 오면 **기다리지 않고**
       자기 계산을 한다(둘 다 같은 `lru_cache` 에 앉는다). 예열이 요청을 막으면
       그것은 예열이 아니라 지연이다.

    실패해도 조용히 넘어간다 — 캐시는 있으면 좋은 것이지 필수가 아니다.
    """
    sys.path.insert(0, str(ROOT))
    started = time.monotonic()
    try:
        import console_data
    except Exception as exc:                           # noqa: BLE001
        print(f"[예열] 콘솔 모듈을 못 읽었습니다 — {type(exc).__name__}: {exc}")
        return
    단계 = (("오늘", console_data.today_payload),
            ("운영표", console_data._ops_data),
            ("추천", console_data.recommendations),
            ("알림", console_data.alerts))
    걸린 = []
    for 이름, fn in 단계:
        t0 = time.monotonic()
        try:
            fn()
        except Exception as exc:                       # noqa: BLE001
            걸린.append(f"{이름} 실패({type(exc).__name__})")
            continue
        걸린.append(f"{이름} {time.monotonic() - t0:.1f}초")
    print(f"[예열] 화면 캐시 준비 완료 {time.monotonic() - started:.1f}초 — "
          + " · ".join(걸린))


def warm_ad_cache() -> None:
    """서버가 뜨자마자 무거운 두 가지를 미리 구해 둔다.

    🔴 왜 (2026-08-23). 캐시를 넣어 두 번째부터는 0.01초가 됐지만
       **첫 클릭은 여전히 12초**였다. 사무소는 그 한 번을 겪고 "느리다"고
       느낀다 — 그리고 실제로 그때가 가장 급한 순간이다.

       대시보드를 열고 검색어를 고르는 동안 백그라운드로 데워 둔다.
       사람이 체크박스를 누르는 데 걸리는 시간이면 충분하다.

    실패해도 조용히 넘어간다. 캐시는 **있으면 좋은 것**이지 필수가 아니다
    — 실제 요청이 오면 그때 다시 구한다.
    """
    sys.path.insert(0, str(ROOT))
    try:
        from chiyu import adresolve
        kw = sorted(OUT.glob("키워드발굴_[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].xlsx"))
        if kw:
            from chiyu import adpush
            adresolve.resolve(kw[-1], ["_예열_"], cap=adpush.bid_ceiling())
    except Exception:      # noqa: BLE001
        pass
    try:
        from chiyu.api import NaverAdsClient
        from chiyu.config import Settings
        _client = NaverAdsClient(Settings.load())
        _diagnose_cached(_client, None)
        # 「검색광고」 첫 화면(계정 한눈에)도 데운다 — 앱을 켜고 들어가면 바로 뜨게(2026-09-28).
        _account_cached(_client)
        # 「내리기」 미리보기가 쓰는 이름 대조표도 함께 데운다 — 첫 클릭이
        # 8.5초였다(2026-08-30 실측). 사무소가 느리다고 느끼는 건 그 한 번이다.
        _structure_cached(_client)
    except Exception:      # noqa: BLE001
        pass


def _diagnose_cached(client, allow_account):
    """`adpush.diagnose` 의 캐시판. 유효 시간 안에는 다시 묻지 않는다.

    ⚠️ 캐시하는 것은 **계정이 누구 것인가**뿐이다. 중복 등록을 막는
       `client.adgroup_keywords()` 는 캐시하지 않고 매번 새로 부른다 —
       그 값은 등록할 때마다 달라진다.
    """
    from chiyu import adpush

    키 = (str(getattr(client.settings, "customer_id", "")), str(allow_account or ""))
    now = time.monotonic()
    with _cache_lock:
        got = _diag_cache.get(키)
        if got and now - got[0] < _DIAG_TTL:
            return got[1]
    result = adpush.diagnose(client, allow_account=allow_account)
    with _cache_lock:
        _diag_cache[키] = (now, result)
    return result


# ── 설정 ────────────────────────────────────────────────────────────────
def load_conf() -> dict:
    if CONF.exists():
        try:
            return {**DEFAULT_CONF, **json.loads(CONF.read_text(encoding="utf-8"))}
        except (OSError, ValueError):
            pass
    return dict(DEFAULT_CONF)


def save_conf(c: dict) -> dict:
    """`DEFAULT_CONF` 에 있는 키만 받아 저장한다(부분 갱신).

    🔴 새 키는 **값도 본다** (계약 §15.2). `collector` 에 오타가 들어가면
       `is_collector()` 가 거짓이 되어 **아무 컴퓨터도 수집하지 않는다** —
       화면에는 「서버가 수집합니다」만 뜨고 자료는 영영 오늘 것이 안 된다.
       초안 개수도 마찬가지다: 음수·300 같은 값이 그대로 저장되면 새벽에
       Claude 를 300번 부른다.
    """
    cur = load_conf()
    받은 = {k: v for k, v in c.items() if k in DEFAULT_CONF}
    if "collector" in 받은:
        mode = str(받은["collector"] or "").strip()
        받은["collector"] = mode if mode in COLLECTOR_MODES else DEFAULT_CONF["collector"]
    if "server_host" in 받은:
        받은["server_host"] = str(받은["server_host"] or "").strip()
    if "drafts" in 받은:
        try:
            drafts = int(받은["drafts"])
        except (TypeError, ValueError):
            drafts = DEFAULT_CONF["drafts"]
        받은["drafts"] = max(DRAFTS_MIN, min(drafts, DRAFTS_MAX))
    cur.update(받은)
    CONF.parent.mkdir(parents=True, exist_ok=True)
    CONF.write_text(json.dumps(cur, ensure_ascii=False, indent=1), encoding="utf-8")
    return cur


def is_collector(conf: dict | None = None) -> bool:
    """이 컴퓨터가 **수집하는 쪽**인가 (계약 §15.2).

    `collector == "local"` 이면 이 컴퓨터가 직접 모은다. `"server"` 면 설정에 적힌
    `server_host` 와 이 컴퓨터 이름이 같을 때만 모으고, 나머지는 읽기만 한다.

    ⚠️ `server` 인데 `server_host` 가 비어 있으면 **아무도 수집하지 않는다.**
       그 상태를 조용히 「내가 수집한다」로 바꾸지 않는다 — 두 대가 동시에
       네이버를 부르는 것보다, 상태줄이 「서버 수집이 오늘 없음」을 말하는 편이 낫다.
    """
    c = conf if conf is not None else load_conf()
    if str(c.get("collector") or "local") != "server":
        return True
    return host_name() == str(c.get("server_host") or "").strip()


def collector_state(conf: dict | None = None) -> dict:
    """상태줄이 읽는 수집 주체 정보(계약 §15.2 의 `freshness().collector`)."""
    c = conf if conf is not None else load_conf()
    return {"mode": str(c.get("collector") or "local"),
            "server_host": str(c.get("server_host") or "").strip(),
            "is_collector": is_collector(c),
            "host": host_name()}


def collector_reason(conf: dict | None = None) -> str:
    """수집 주체가 아닐 때 화면에 그대로 나가는 한국어 사유."""
    c = conf if conf is not None else load_conf()
    server = str(c.get("server_host") or "").strip()
    이름 = f"서버({server})" if server else "수집 담당 컴퓨터(설정에 이름이 비어 있습니다)"
    return f"{이름}가 수집합니다 — 이 컴퓨터는 읽기만 합니다."


# ── 상태 ────────────────────────────────────────────────────────────────
def _age(name: str | None) -> dict:
    if not name:
        return {"exists": None}
    f = OUT / name
    if not f.exists():
        return {"exists": False}
    m = datetime.fromtimestamp(f.stat().st_mtime)
    return {"exists": True, "at": m.strftime("%Y-%m-%d %H:%M"),
            "days": (datetime.now() - m).days}


def status() -> dict:
    kw = sorted(OUT.glob("키워드발굴_[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].xlsx"))
    with _lock:
        jobs = {k: {"state": v["state"], "log": v["log"][-14:],
                    "초": int(time.monotonic() - v["t0"]) if v.get("t0") else 0}
                for k, v in _jobs.items()}
    return {
        "tasks": {k: {**{i: v[i] for i in ("name", "why", "minutes")},
                      # 🔴 **파일이 없는 작업이 남의 시각을 빌리지 않는다.**
                      #    예전에는 `file` 이 없으면 무조건 키워드 워크북 시각을
                      #    돌려줬다. 그래서 「광고 성과」가 워크북 갱신 시각을
                      #    자기 것처럼 말했다. 키워드 발굴만 워크북을 본다 —
                      #    그건 산출물 이름에 날짜가 박혀 있어 고정 이름이 없다.
                      "data": _age(v["file"]) if v["file"]
                              else _age(kw[-1].name if (kw and k == "keywords")
                                        else None)}
                  for k, v in TASKS.items()},
        "conf": load_conf(),
        "jobs": jobs,
        # 🔴 입찰가 절대 상한을 화면에 알려 준다 (2026-08-23).
        #    안 알려 주면 사무소가 5,000원을 넣고 눌렀다가, 3,000원으로
        #    깎인 채 계산된 결과를 보고 **왜 안 되는지 모른다.** 실제로 그랬다.
        "ad_max_bid": _bid_ceiling(),
        "now": datetime.now().strftime("%Y-%m-%d %H:%M"),
    }


def _bid_ceiling() -> int:
    """`adpush.bid_ceiling()` 을 지연 임포트로 읽는다.

    `status()` 는 매 폴링마다 불린다. 무거운 모듈을 최상단에서 끌어오지 않으려고
    `_ads()` 와 같은 방식으로 함수 안에서 임포트한다.
    """
    sys.path.insert(0, str(ROOT))
    try:
        from chiyu import adpush
        return adpush.bid_ceiling()
    except Exception:      # noqa: BLE001 — 상태 조회가 이것 때문에 죽으면 안 된다
        return 3_000


# ── 갱신 실행 ───────────────────────────────────────────────────────────
# ⚠️ 아래 두 함수는 화면에서 뺀 기능(전략 축·계절 캘린더)의 수집기다.
#    갱신 목록에서는 뺐지만 **코드는 남긴다** — 되살릴 때 다시 짜는 비용이 크다.
#    되살리려면 TASKS 에 항목을 넣고 위 dispatcher 에 분기를 되돌리면 된다.
def _run_axes(job: dict) -> None:
    """전략 축 크기. 계절과 마찬가지로 스크립트를 따로 만들 만큼 크지 않다."""
    sys.path.insert(0, str(ROOT))
    from chiyu import axes
    from chiyu.naverhub import NaverHubClient
    res = axes.measure(NaverHubClient.from_env(), "2025-01-01", "2025-12-31",
                       say=lambda m: job["log"].append(m))
    (OUT / "축크기.json").write_text(
        json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    job["log"].append("축 크기 저장")


def _run_season(job: dict) -> None:
    """계절만 함수 호출이다. 별도 스크립트를 만들 만큼 크지 않다."""
    sys.path.insert(0, str(ROOT))
    from chiyu import season
    from chiyu.naverhub import NaverHubClient
    hub = NaverHubClient.from_env()
    res = season.collect(hub, "2023-01-01", "2025-12-31",
                         say=lambda m: job["log"].append(m))
    (OUT / "계절캘린더.json").write_text(
        json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    job["log"].append(f"계절 {len(res)}계열 저장")


def _stream(cmd: list[str], job: dict, timeout: int = 3600) -> int:
    """자식 프로세스 출력을 **한 줄씩 받아서** 로그에 쌓는다.

    🔴 왜 `subprocess.run(capture_output=True)` 를 쓰면 안 되나 (2026-08-21).
        그 함수는 **프로세스가 끝날 때까지 출력을 붙잡고 있는다.** 키워드 발굴은
        20분이 걸리는데 그동안 화면에 "시작"만 떠 있어서 **버튼이 안 먹은 것처럼
        보인다.** 실제로 사용자가 "아무 반응이 없다"고 했다.

    ⚠️ 자식이 파이썬이면 `-u` 를 붙인다. 파이프로 연결되면 파이썬이 stdout 을
       블록 버퍼링해서, 한 줄씩 읽어도 **한참 뒤에 몰아서** 나온다.
    """
    if cmd and cmd[0] == sys.executable and "-u" not in cmd:
        cmd = [cmd[0], "-u", *cmd[1:]]

    started = time.monotonic()
    pr = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True,
                          encoding="utf-8", errors="replace", bufsize=1)
    assert pr.stdout is not None
    for line in pr.stdout:
        line = line.rstrip()
        if line:
            job["log"].append(line)
            del job["log"][:-60]                 # 로그가 무한정 자라지 않게
        if time.monotonic() - started > timeout:
            pr.kill()
            job["log"].append(f"[중단] 상한 {timeout // 60}분 초과로 중단했습니다.")
            return 1
    if time.monotonic() - started > timeout:
        # 출력이 끊긴 채 매달린 경우. 위 루프는 줄이 와야 도는데, 줄이 안 오면
        # 영영 안 돈다. 끝난 뒤 한 번 더 본다.
        pr.kill()
        job["log"].append(f"[중단] 상한 {timeout // 60}분 초과로 중단했습니다.")
        return 1
    return pr.wait()


def task_timeout(key: str) -> int:
    """이 작업에 줄 최대 시간(초) = `TASKS[key]['minutes']` × 3.

    🔴 왜 (2026-09-13). 상한이 작업과 무관하게 3,600초였다. 3분짜리 지식iN 수집이
       어딘가에서 멈추면 **한 시간을 통째로 먹고**, 그동안 잠금이 걸려 있어 다른
       사람도 수집하지 못한다. 예상 시간의 3배면 느린 날을 견디면서도 멈춘 것은
       빨리 잡는다.
    """
    minutes = int((TASKS.get(key) or {}).get("minutes") or 10)
    return max(60, minutes * 3 * 60)


def run_task(key: str, rebuild: bool = True) -> str:
    """작업 하나를 백그라운드로 돌린다. 같은 작업이 이미 돌고 있으면 그것을 돌려준다.

    Args:
        rebuild: 끝나고 화면을 다시 그릴지. **화면 버튼은 True** 여야 한다 —
            하나만 눌러도 결과가 보여야 하기 때문이다. **스케줄러는 False** 다 —
            맨 뒤에 `html` 작업이 따로 있어서 4번 그리는 낭비가 된다.
    """
    with _lock:
        cur = _jobs.get(key)
        if cur and cur["state"] == "running":
            return key
        _jobs[key] = {"state": "running", "log": [f"{TASKS[key]['name']} 시작"],
                      "started": datetime.now().strftime("%H:%M:%S"),
                      "t0": time.monotonic()}
    job = _jobs[key]

    def work() -> None:
        try:
            # 이제 모든 작업이 스크립트다. 함수형(`cmd is None`)이던
            # 계절·축은 화면에서 빠지면서 갱신 목록에서도 뺐다.
            rc = _stream(TASKS[key]["cmd"], job, timeout=task_timeout(key))
            if rc != 0:
                job["log"].append(f"[오류] 종료코드 {rc}")
                job["state"] = "failed"
                return
            # 데이터가 바뀌었으면 HTML 도 다시 그려야 화면에 반영된다.
            if rebuild and key in ("keywords", "keywords_daily", "support", "kin3", "kin_total", "perf"):
                job["log"].append("대시보드 다시 그리는 중…")
                _stream([sys.executable, "build_html.py"], job, timeout=900)
            job["state"] = "done"
            job["log"].append("완료")
        except Exception as exc:                       # noqa: BLE001
            job["state"] = "failed"
            job["log"].append(f"[예외] {type(exc).__name__}: {exc}")

    threading.Thread(target=work, daemon=True).start()
    return key


# ── 스케줄러 ────────────────────────────────────────────────────────────
def _wait_task(key: str, timeout: int = 3600) -> str:
    """작업 하나가 끝날 때까지 기다린다. 끝난 상태를 돌려준다.

    스케줄러가 **순서를 지키게** 하려고 둔다. 화면 버튼(`/api/refresh`)은
    기다리지 않는다 — 사용자는 진행 상황을 보면서 다른 일을 할 수 있어야 한다.
    """
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        with _lock:
            st = (_jobs.get(key) or {}).get("state")
        if st != "running":
            return st or "unknown"
        time.sleep(2)
    return "timeout"


def _wait_collection(owner: str, timeout: int = 2 * 3600, every: int = 20) -> str:
    """`auto_refresh` 가 시작한 수집이 끝날 때까지 기다린다.

    🔴 `auto_refresh` 는 스레드를 띄우고 **바로 돌아온다.** 그래서 새벽 스케줄러가
       그 자리에서 요약을 예열하면 **수집 전 자료로** 데운다 — 예열이 오히려
       낡은 값을 굳힌다. 끝난 것은 **잠금이 지워졌는가**로 안다(수집을 끝낸 쪽이
       기록을 쓰고 잠금을 지운다).

    Returns: `"done"`(잠금이 풀림) · `"timeout"`(상한까지 안 풀림).
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        time.sleep(every)
        lock = read_lock()
        if not lock or str(lock.get("owner") or "") != owner:
            return "done"
    return "timeout"


def scheduler() -> None:
    """일 1회. 매분 확인하고 설정된 시각과 맞으면 돌린다.

    cron 을 쓰지 않는 이유는 **서버가 떠 있을 때만 도는 것이 맞기 때문**이다.
    사무소가 대시보드를 안 볼 때까지 API 를 부를 이유가 없다.
    """
    last = None
    while True:
        try:
            c = load_conf()
            now = datetime.now().strftime("%H:%M")
            today = datetime.now().strftime("%Y-%m-%d")
            if c.get("enabled") and now == c.get("time") and last != today:
                last = today
                # 🔴 수집 주체가 아니면 새벽에도 돌지 않는다 (계약 §15.2).
                #    여러 대가 같은 아카이브를 보는 사무소에서 전부가 06:00 에
                #    깨어나면 한도를 나눠 먹고 잠금을 서로 빼앗는다.
                if not is_collector(c):
                    print(f"[새벽 자동수집] {collector_reason(c)}")
                    time.sleep(60)          # 같은 분에 두 번 판정하지 않는다
                    continue
                # 🔴 **순서대로, 하나씩 끝날 때까지 기다린다** (2026-08-26 교훈).
                #    던져 놓고 돌아오면 `html`(다시 그리기)이 앞 작업보다 먼저
                #    끝나 **새 데이터를 받아 놓고 낡은 화면**을 내보낸다.
                #    그 순서 지키기는 이제 `_run_lanes` 안에 있다.
                # 🔴 자동 최신화와 **같은 경로**로 돈다 (계약 §15.2).
                #    전에는 `_run_lanes` 를 직접 불렀다 — 그러면 잠금도,
                #    `수집_기록.json` 도 남지 않아 **새벽에 누가 무엇을 받았는지**
                #    화면이 알 수 없었고, 같은 아카이브를 보는 다른 컴퓨터는
                #    「오늘 수집 없음」으로 읽고 자기도 돌았다.
                #    `force=True` 는 새벽에는 오늘 것이 아직 없어도, 있어도
                #    한 번은 다시 받는다는 뜻이다(사람이 누른 「지금 최신화」와 같다).
                결과 = auto_refresh(by="새벽 자동수집", force=True)
                시작 = 결과.get("started") or []
                if not 시작:
                    print(f"[새벽 자동수집] 돌리지 않았습니다 — {결과.get('reason') or '사유 없음'}")
                else:
                    print(f"[새벽 자동수집] {len(시작)}개 시작 — {', '.join(시작)}")
                    _wait_collection(owner="새벽 자동수집")
                    # 끝나면 화면 첫 진입이 부르는 무거운 계산을 미리 돌려 둔다.
                    warm_console_cache()
        except Exception as exc:                       # noqa: BLE001
            # 🔴 **조용히 넘기지 않는다.** 예전에는 `pass` 였다 — 새벽 수집이
            #    매일 같은 자리에서 터져도 엔진 로그에 한 줄도 남지 않았다.
            #    여기서 죽으면 안 되므로(다음 날도 돌아야 한다) 잡되, 사유는 적는다.
            print(f"[새벽 자동수집] 실패 — {type(exc).__name__}: {exc}")
        time.sleep(30)


# ── 자동 최신화와 공유 아카이브 (계약 §10.1) ────────────────────────────
#
# 원리: **아카이브 폴더가 공유 저장소다.** 최신 여부를 따로 기록하지 않고
# 산출물 파일의 mtime 으로 판정한다. 기록을 따로 두면 파일과 기록이 갈라지고,
# 그때 화면은 「최신」이라 말하면서 낡은 값을 보여 준다.
#
# 여러 명이 같은 폴더(OneDrive·네트워크 드라이브)를 보면 한 명이 최신화한 것을
# 나머지가 그대로 읽는다. 그래서 **잠금도 폴더 안 파일**이다 — 프로세스 안의
# 변수로 걸면 다른 컴퓨터가 그것을 볼 수 없어 둘이 동시에 네이버를 부른다.

LOCK_FILE = OUT / "수집_잠금.json"
RUN_FILE = OUT / "수집_기록.json"

# 잠금을 죽은 것으로 보는 시간. 가장 긴 작업(키워드 발굴 20분)의 몇 배를 둔다 —
# 짧게 잡으면 정상 수집 중인 남의 잠금을 빼앗아 둘이 같이 돈다.
LOCK_STALE_HOURS = 3
DAILY_THRESHOLD_HOURS = 24

# 잠금 소유자가 살아 있다는 신호를 얼마마다 남기나 / 얼마나 끊기면 죽은 것으로 보나.
# 🔴 3시간 규칙(`LOCK_STALE_HOURS`)은 **다른 컴퓨터의 잠금에 heartbeat 가 없을 때만**
#    쓰는 최후의 잣대다. heartbeat 가 있으면 10분으로 훨씬 빨리 판정한다.
HEARTBEAT_EVERY = 60
HEARTBEAT_STALE_SECONDS = 600

# 이 엔진이 언제 떴나. 잠금에 적어 두면 「같은 컴퓨터의 **옛** 엔진이 남긴 것」을
# 사람이 봐도 알 수 있다.
ENGINE_STARTED_AT = datetime.now().isoformat(timespec="seconds")

# 어느 인증값이 있어야 도는가. 없으면 **부르지 않고 사유를 남긴다** —
# 인증 없이 부르면 실패 로그만 쌓이고 화면은 「수집 중」으로 보인다.
# 🔴 이 표는 «어느 인증값이 필요한가»인 동시에 **«어느 줄에서 도는가»**다
#    (`_run_lanes`). 새 작업을 여기 안 적으면 인증 확인을 건너뛸 뿐 아니라
#    자기만의 세 번째 줄이 생겨 **같은 API 를 두 줄이 동시에 두드린다**
#    (2026-09-13 검증에서 실제로 잡혔다 — keywords_daily 가 device 와 겹쳐 돌았다).
# 인증값은 필요 없지만 **같은 서비스 줄**에서 차례로 돌아야 하는 작업.
# `kin_total` 은 API HUB 를 쓰지 않지만(search.naver.com) **`kin3` 바로 뒤에** 돌아야 하고
# 네이버를 두 줄이 동시에 두드리지 않게 같은 줄에 세운다. 인증값은 필요 없다.
TASK_LANE = {"kin_queue": "apiHub", "kin_total": "apiHub"}
TASK_CREDENTIAL = {
    "keywords": "searchAds", "keywords_daily": "searchAds",
    "device": "searchAds", "perf": "searchAds",
    "support": "apiHub", "kin3": "apiHub",
}
CREDENTIAL_LABEL = {"searchAds": "검색광고 API 인증값", "apiHub": "네이버 API HUB 인증값"}


def host_name() -> str:
    try:
        return socket.gethostname()
    except OSError:
        return "알 수 없는 컴퓨터"


def auto_conf() -> dict:
    """`대시보드설정.json` 의 `auto`. 없으면 기본값을 만들어 **저장한다**.

    🔴 `load_conf()` 가 아니라 **파일을 직접** 읽는다. `load_conf` 는
       `DEFAULT_CONF` 를 덮어 돌려주므로 파일에 `auto` 가 없어도 있는 것처럼
       보이고, 그러면 「없으면 만들어 저장」이 영영 일어나지 않는다
       (2026-09-13 실측 — 설정 파일의 `auto` 키가 계속 None 이었다).
    """
    raw = _read_json_file(CONF) or {}
    stored = raw.get("auto")
    merged = {**DEFAULT_AUTO, **(stored if isinstance(stored, dict) else {})}
    merged["enabled"] = bool(merged.get("enabled", True))

    # 판이 낮으면 **자동 목록만** 새 기본값으로 맞춘다. 켬·끔과 발굴 주기는
    # 사람이 정한 값이라 건드리지 않는다.
    #
    # 🔴 판은 **저장된 것**에서 읽는다 — `merged` 에서 읽으면 기본값의 판이
    #    이미 섞여 들어와 «옛 설정도 최신판» 이 된다(2026-09-13 검증에서 잡음:
    #    이관이 한 번도 일어나지 않았다).
    try:
        version = int((stored or {}).get("v") or 0) if isinstance(stored, dict) else 0
    except (TypeError, ValueError):
        version = 0
    if version < AUTO_VERSION:
        merged["daily"] = list(DEFAULT_AUTO["daily"])
        # 발굴 주기는 사람이 정한 값이면 두고, **옛 기본값 그대로면** 새 기본값으로 올린다.
        if version < 3 and merged.get("keywords_days") in (None, _OLD_KEYWORDS_DAYS):
            merged["keywords_days"] = DEFAULT_AUTO["keywords_days"]
        merged["v"] = AUTO_VERSION

    merged["daily"] = [k for k in (merged.get("daily") or []) if k in TASKS and k != "html"]
    try:
        merged["keywords_days"] = max(1, int(merged.get("keywords_days")))
    except (TypeError, ValueError):
        merged["keywords_days"] = DEFAULT_AUTO["keywords_days"]
    if stored != merged:
        save_conf({"auto": merged})
    if version < AUTO_VERSION:
        # 시각 지정 스케줄러가 도는 목록도 같은 판이어야 한다 — 여기만 고치면
        # 자동 최신화는 새 작업을 돌리는데 07:00 스케줄러는 옛 목록을 돈다.
        tasks = [k for k in (raw.get("tasks") or []) if k in TASKS]
        want = [k for k in DEFAULT_CONF["tasks"] if k in TASKS]
        if tasks != want:
            save_conf({"tasks": want})
    return merged


def seed_workbook(out: Path | None = None) -> Path | None:
    """아카이브에 발굴표가 없으면 **설치본에 동봉된 표**를 심는다. 심은 경로를 돌려준다.

    🔴 전에는 표가 없으면 전수 발굴(20분)을 먼저 돌렸다. 이제 그 자리는 동봉본이 맡고,
       전수 발굴은 동봉본조차 없을 때만 남는다(`_run_lanes`).
    - 심은 파일의 시각은 **이름의 날짜**로 맞춘다. 복사한 시각으로 두면 「오늘 수집한 표」로
      보여 `keywords_days` 가 그날부터 세고, 화면도 오늘 값으로 읽는다.
    - 임시 이름으로 쓴 뒤 바꿔 넣는다 — 공유 아카이브를 두 컴퓨터가 동시에 심어도 반쪽 파일이 남지 않는다.
    - 동봉본이 없거나 못 심으면 None. 사유는 표준 출력(엔진 로그)에 남긴다.
    """
    sys.path.insert(0, str(ROOT))
    import console_data  # noqa: PLC0415

    target = out or OUT
    try:
        existing = [p for p in target.glob("키워드발굴_*.xlsx") if not p.name.startswith("~$")
                    and p.stat().st_size >= 4096]
    except OSError:
        existing = []
    if existing:
        return None
    sources = console_data.dataset_workbooks()
    if not sources:
        print(f"동봉 데이터셋이 없습니다: {console_data.DATASET_DIR}")
        return None
    source = sources[-1]
    try:
        target.mkdir(parents=True, exist_ok=True)
        tmp = target / f"~seed-{os.getpid()}-{source.name}"
        shutil.copyfile(source, tmp)
        stamp = datetime.strptime(source.stem.split("_", 1)[1], "%Y-%m-%d").timestamp()
        os.utime(tmp, (stamp, stamp))
        final = target / source.name
        os.replace(tmp, final)
    except (OSError, ValueError) as exc:
        print(f"동봉 데이터셋을 심지 못했습니다: {source.name} — {type(exc).__name__}: {exc}")
        return None
    print(f"동봉 데이터셋을 심었습니다: {final.name} → {target}")
    return final


def task_file(key: str) -> Path | None:
    """그 작업의 산출물 경로. 키워드 발굴만 이름에 날짜가 박혀 있어 최신을 찾는다.

    🔴 파일이 없는 작업이 **남의 시각을 빌리지 않는다**(`status()` 와 같은 규칙).
    """
    spec = TASKS.get(key) or {}
    if key == "keywords":
        sys.path.insert(0, str(ROOT))
        import console_data          # 워크북 고르는 규칙을 한 곳에서만 쓴다

        return console_data._latest_workbook()
    name = spec.get("file")
    return (OUT / name) if name else None


def _threshold_hours(key: str, auto: dict) -> float | None:
    """화면에 보여 줄 «얼마나 묵으면 오래된 것인가». 판정 자체는 `_is_stale` 이 한다.

    🔴 매일 작업의 24시간은 **표시용 값**이다 (2026-09-13). 판정은 시간이 아니라
       **달력 날짜**로 한다 — 아래 `_is_stale` 참조.
    """
    if key == "keywords":
        return float(auto["keywords_days"]) * 24
    if key in (auto.get("daily") or []):
        return float(DAILY_THRESHOLD_HOURS)
    return None          # 자동 대상이 아니다(예: `html` 은 끝에 한 번 그린다)


def _is_stale(key: str, stamp: datetime | None, auto: dict, now: datetime) -> bool:
    """오늘 다시 받아야 하는가.

    🔴 «24시간»이 아니라 **«오늘 받았나»** 다 (2026-09-13, 대표님 지시).
       24시간으로 재면 어제 09시에 받은 자료가 오늘 08시에는 「최신」이다 —
       사무소는 아침에 열어 놓고 **어제 값을 오늘 값으로 읽는다.** 진입가는
       경매라 자정을 넘기면 다른 날의 값이고, 지식iN 질문도 날 단위로 바뀐다.
       전수 발굴(`keywords`)만 주기가 길어 종전대로 시간으로 센다.
    """
    if key == "keywords":
        threshold = float(auto["keywords_days"]) * 24
        if stamp is None:
            return True
        return (now - stamp).total_seconds() / 3600 >= threshold
    if key in (auto.get("daily") or []):
        # 파일이 없으면 오래된 것이다 — 「모른다」로 두면 영영 안 돈다.
        return stamp is None or stamp.date() != now.date()
    return False


def credentials() -> dict[str, bool]:
    """인증값이 **있는지만** 낸다. 🔴 값은 절대 내보내지 않는다."""
    sys.path.insert(0, str(ROOT))
    search = False
    try:
        from chiyu.config import Settings

        settings = Settings.load()          # `.env` 를 환경으로 올려 둔다
        search = bool(settings.api_key and settings.secret_key and settings.customer_id)
    except Exception:                                  # noqa: BLE001
        pass
    hub = bool(os.getenv("NCP_APIGW_API_KEY_ID", "").strip()
               and os.getenv("NCP_APIGW_API_KEY", "").strip())
    return {"searchAds": search, "apiHub": hub}


def _read_json_file(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    return data if isinstance(data, dict) else None


def read_lock() -> dict | None:
    return _read_json_file(LOCK_FILE)


def last_run() -> dict | None:
    return _read_json_file(RUN_FILE)


def lock_age_hours(lock: dict | None) -> float | None:
    if not lock:
        return None
    try:
        since = datetime.fromisoformat(str(lock.get("since")))
    except (TypeError, ValueError):
        return None
    return round((datetime.now() - since).total_seconds() / 3600, 2)


def _pid_alive(pid: Any) -> bool:
    """그 프로세스가 아직 살아 있나. **확인 못 하면 False**(보수적으로).

    🔴 Windows 에서 `os.kill(pid, 0)` 은 믿을 수 없다 — 권한·좀비 상태에서
       엉뚱한 답을 준다. `OpenProcess` 로 열고 종료코드가 아직 `STILL_ACTIVE`
       인지 본다. 종료된 프로세스도 핸들은 열릴 수 있어서 종료코드까지 봐야 한다.
    """
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes

            kernel32 = ctypes.windll.kernel32
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok) and code.value == STILL_ACTIVE
            finally:
                kernel32.CloseHandle(handle)
        except Exception:                              # noqa: BLE001
            return False                               # 못 물어봤으면 죽은 것으로
    try:
        os.kill(pid, 0)
        return True
    except (OSError, ValueError):
        return False


def _running_here() -> list[str]:
    with _lock:
        return [key for key, job in _jobs.items() if job.get("state") == "running"]


def lock_alive(lock: dict | None) -> tuple[bool, str]:
    """이 잠금이 **정말 살아 있나**, 그리고 그 사유. 상태줄이 그대로 쓴다.

    🔴 왜 필요했나 (2026-09-13 실사고). 07:32 에 시작한 수집이 앱 종료로 엔진째
       죽었는데 `수집_잠금.json` 만 남았다. 새 엔진은 그것을 「대표가 수집 중」으로
       읽어 **3시간 동안 아무것도 걸지 않았고**, 화면 상태줄에는 몇 시간째
       「수집 중 — keywords…(대표, 07:32~)」가 떠 있었다. 파일이 있다는 것은
       «누가 잡았다»는 뜻이지 «지금 돌고 있다»는 뜻이 아니다.
    """
    if not lock:
        return False, "잠금이 없습니다."
    owner = str(lock.get("owner") or "누군가")
    since = str(lock.get("since") or "")[11:16] or "알 수 없는 시각"
    if str(lock.get("host") or "") == host_name():
        # 같은 컴퓨터 = 엔진은 지금 이 프로세스뿐이다. 그러니 잠금을 남긴 pid 가
        # 이 프로세스이고, 실제로 도는 작업이 있어야 살아 있는 것이다.
        if not _pid_alive(lock.get("pid")):
            return False, (f"이 컴퓨터의 옛 엔진이 남긴 잠금입니다 "
                           f"(pid {lock.get('pid')} 없음, {since} 시작).")
        running = _running_here()
        if not running:
            return False, (f"이 컴퓨터의 잠금인데 도는 작업이 없습니다 "
                           f"({since} 시작). 남은 잠금으로 봅니다.")
        return True, f"{owner} 이 {since} 부터 수집 중 — {', '.join(running)}"
    # 다른 컴퓨터. pid 를 물어볼 수 없으니 진행 신호(heartbeat)로 본다.
    beat = lock.get("heartbeat_at")
    if beat:
        try:
            last = datetime.fromisoformat(str(beat))
        except (TypeError, ValueError):
            return False, "다른 컴퓨터의 잠금인데 진행 신호를 읽지 못했습니다."
        gap = (datetime.now() - last).total_seconds()
        if gap >= HEARTBEAT_STALE_SECONDS:
            return False, (f"다른 컴퓨터({lock.get('host')})의 잠금인데 "
                           f"{int(gap // 60)}분째 진행 신호가 없습니다.")
        return True, f"{owner}({lock.get('host')}) 이 {since} 부터 수집 중"
    age = lock_age_hours(lock)
    if age is None or age >= LOCK_STALE_HOURS:
        return False, (f"다른 컴퓨터({lock.get('host')})의 잠금이 "
                       f"{LOCK_STALE_HOURS}시간을 넘겼습니다.")
    return True, f"{owner}({lock.get('host')}) 이 {since} 부터 수집 중"


def clear_stale_local_lock() -> dict | None:
    """**서버 기동 시** 한 번. 같은 컴퓨터의 잠금은 무조건 지운다.

    이 컴퓨터의 엔진은 지금 막 뜬 이 프로세스뿐이다. 그러니 남아 있는 같은 host
    의 잠금은 예외 없이 **죽은 엔진이 남긴 것**이다. 기다릴 이유가 없다.
    """
    lock = read_lock()
    if not lock or str(lock.get("host") or "") != host_name():
        return None
    _clear_lock()
    return lock


def _write_lock(owner: str, tasks: list[str], takeover: dict | None) -> dict:
    now = datetime.now().isoformat(timespec="seconds")
    lock = {"owner": owner, "host": host_name(),
            # 🔴 pid 와 엔진 기동 시각을 함께 적는다. 이 셋이 있어야 「이 컴퓨터의
            #    옛 엔진이 남긴 잠금」을 파일만 보고 가려낼 수 있다.
            "pid": os.getpid(), "engine_started_at": ENGINE_STARTED_AT,
            "heartbeat_at": now,
            "since": now, "tasks": list(tasks)}
    if takeover:
        # 넘겨받았다는 사실을 남긴다. 잠금을 걸어 둔 사람이 "내 잠금이 왜 없나"를
        # 물을 때 답이 되고, 잠금이 자주 죽는지도 여기서 드러난다.
        lock["takeover_from"] = {"owner": takeover.get("owner"), "host": takeover.get("host"),
                                 "since": takeover.get("since"),
                                 "pid": takeover.get("pid"),
                                 "age_hours": lock_age_hours(takeover),
                                 "reason": takeover.get("dead_reason")}
    try:
        LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
        LOCK_FILE.write_text(json.dumps(lock, ensure_ascii=False, indent=1), encoding="utf-8")
    except OSError:
        pass
    return lock


def _beat_lock() -> None:
    """잠금에 「아직 돌고 있다」를 찍는다. 내가 건 잠금일 때만."""
    lock = read_lock()
    if not lock or lock.get("pid") != os.getpid() or lock.get("host") != host_name():
        return
    lock["heartbeat_at"] = datetime.now().isoformat(timespec="seconds")
    try:
        LOCK_FILE.write_text(json.dumps(lock, ensure_ascii=False, indent=1), encoding="utf-8")
    except OSError:
        pass


def _clear_lock() -> None:
    try:
        LOCK_FILE.unlink()
    except OSError:
        pass


def _write_run(owner: str, tasks: list[str], results: dict[str, str],
               takeover: dict | None) -> dict:
    record = {"finished_at": datetime.now().isoformat(timespec="seconds"),
              "by": owner, "host": host_name(),
              "tasks": list(tasks), "results": dict(results)}
    # 실패 사유를 파일에 남긴다. 작업 로그는 프로세스 메모리(`_jobs`)에만 있어 앱을 끄면 사라졌고,
    # 실측(2026-09-13 07:57)에서 keywords_daily 가 「failed」 한 줄만 남아 왜 실패했는지 알 수 없었다.
    logs: dict[str, list[str]] = {}
    for key in list(tasks) + ["html"]:
        job = _jobs.get(key)
        if job and job.get("log"):
            logs[key] = [str(line) for line in job["log"][-30:]]
    if logs:
        record["logs"] = logs
    if takeover:
        record["takeover_from"] = takeover.get("owner")
    try:
        RUN_FILE.parent.mkdir(parents=True, exist_ok=True)
        RUN_FILE.write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
    except OSError:
        pass
    return record


def wanted_tasks(only: "list[str] | str | None") -> list[str]:
    """묻는 쪽이 준 작업 목록을 `TASKS` 순서로 정리한다. 없으면 전부.

    문자열(`"kin3,support"`)도 받는다 — `GET ?tasks=a,b` 가 그렇게 온다.
    모르는 키는 **조용히 버리지 않고** 빠진다는 사실이 호출부 응답에 드러나게
    `freshness()`/`auto_refresh()` 가 각자 알린다.
    """
    if only is None:
        return list(TASKS)
    if isinstance(only, str):
        only = [part.strip() for part in only.split(",")]
    picked = {str(key).strip() for key in only if str(key).strip()}
    return [key for key in TASKS if key in picked]


def freshness(tasks: "list[str] | str | None" = None) -> dict:
    """계약 §10.1 의 읽기. **아무것도 실행하지 않는다.**

    `tasks` 를 주면 그 작업만 계산한다 — 탭 하나를 여는 데 여섯 작업의 파일을
    전부 stat 할 이유가 없고, 화면이 「이 탭 자료」만 묻는 길이기도 하다.
    """
    auto = auto_conf()
    now = datetime.now()
    keys = wanted_tasks(tasks)
    with _lock:
        jobs = {key: {"state": job.get("state"), "log": list(job.get("log") or [])[-8:]}
                for key, job in _jobs.items()}

    rows: list[dict] = []
    stale: list[str] = []
    today_all = True
    for key in keys:
        spec = TASKS[key]
        path = task_file(key)
        stamp = None
        collected_at = age_hours = None
        if path is not None and path.exists():
            stamp = datetime.fromtimestamp(path.stat().st_mtime)
            collected_at = stamp.isoformat(timespec="seconds")
            age_hours = round((now - stamp).total_seconds() / 3600, 1)
        threshold = _threshold_hours(key, auto)
        is_stale = _is_stale(key, stamp, auto, now)
        is_today = stamp is not None and stamp.date() == now.date()
        if threshold is not None and not is_today:
            today_all = False
        job = jobs.get(key) or {}
        rows.append({
            "key": key, "name": spec["name"],
            "file": path.name if path is not None else None,
            "collected_at": collected_at, "age_hours": age_hours,
            "stale": is_stale, "threshold_hours": threshold,
            # 🔴 「오늘 받았나」를 값으로 낸다 — 화면이 `age_hours < 24` 로 다시
            #    계산하면 서버와 판정이 갈라진다(같은 자료가 여기선 최신, 저기선 낡음).
            "today": is_today,
            "state": job.get("state") or "idle",
            "log_tail": job.get("log") or [],
        })
        if is_stale:
            stale.append(key)

    lock = read_lock()
    if lock:
        alive, reason = lock_alive(lock)
        # 🔴 판정을 화면에 맡기지 않는다. 화면이 「파일이 있으니 수집 중」으로
        #    읽는 바람에 죽은 잠금이 몇 시간씩 상태줄에 떠 있었다.
        lock = {**lock, "alive": alive, "reason": reason}
    return {
        "now": now.isoformat(timespec="seconds"),
        "archive": str(OUT),
        "lock": lock,
        "running": [key for key, job in jobs.items() if job.get("state") == "running"],
        "tasks": rows,
        "stale": stale,
        # 물어본 작업이 **전부** 오늘 수집됐는가. 자동 대상이 아닌 작업(`html`)은
        # 세지 않는다 — 그것은 그릴 뿐 수집하지 않는다.
        "today": today_all,
        "tabs": {tab: list(keys_) for tab, keys_ in TAB_TASKS.items()},
        "last_run": last_run(),
        "auto": auto,
        # 누가 수집하나(계약 §15.2). 상태줄이 「서버 <host> 가 hh:mm 수집 완료」를
        # 쓰려면 **이 컴퓨터가 수집 주체인지**를 서버가 말해 줘야 한다.
        "collector": collector_state(),
        "credentials": credentials(),
        # 지금 화면이 읽는 발굴표가 설치본 동봉본이면 그 기준일. 사무소 계정으로 전수 발굴하면 None.
        "dataset": _dataset_state(),
    }


def _dataset_state() -> dict | None:
    sys.path.insert(0, str(ROOT))
    import console_data  # noqa: PLC0415

    book = console_data._latest_workbook()
    date = console_data.bundled_dataset(book)
    return {"file": book.name, "date": date} if (book is not None and date) else None


def _auto_order(auto: dict, only: "list[str] | str | None" = None) -> list[str]:
    """돌릴 순서. `TASKS` 에 적힌 순서를 그대로 따른다(계약 §10.1).

    `only` 를 주면 **그 안에서만** 고른다 — 탭 하나를 여는 화면이 그 탭 자료만
    최신화하는 길이다. 순서·잠금·기록 규칙은 전체 최신화와 똑같다.
    """
    wanted = set(auto.get("daily") or []) | {"keywords"}
    if only is not None:
        picked = set(wanted_tasks(only))
        # 🔴 자동 목록 밖의 작업도 **이름을 대고 부르면** 돈다. 탭에서 「이 자료만
        #    다시」를 눌렀는데 «자동 대상이 아니라 안 돕니다» 로 답하면, 화면은
        #    낡은 값을 띄운 채 사람이 할 수 있는 일이 없다.
        wanted = picked
    return [key for key in TASKS if key in wanted and key != "html"]


# 🔴 두 줄로 나눠 돈다 (2026-09-13). **서로 다른 서비스**를 부르는 작업은 서로를
#    기다릴 이유가 없다 — `support`·`kin3` 는 API HUB(naverapihub), `device`·
#    `perf`·`keywords*` 는 검색광고 API 다. 한 줄로 세우면 지식iN 3분이 진입가
#    2분을 막았다. 같은 서비스 안에서는 **종전대로 하나씩** 돈다 — 같은 한도를
#    나눠 쓰는 호출을 겹쳐 던지면 429 를 부른다.
# 발굴표가 있어야 도는 작업. 표가 없으면 `keywords` 가 먼저 끝난 뒤에 돈다.
WORKBOOK_DEPENDENT = {"kin3", "kin_total", "kin_queue", "support", "device", "keywords_daily", "html"}


def _run_lanes(keys: list[str], rebuild_html: bool = True) -> dict[str, str]:
    """작업들을 서비스별 줄로 나눠 돌리고 결과를 돌려준다. **끝날 때까지 기다린다.**

    `html`(다시 그리기)은 두 줄이 **모두** 끝난 뒤 한 번만 그린다 — 앞 작업이
    만든 새 데이터를 읽어야 하고, 둘 이상 겹쳐 돌면 서로를 덮는다.
    """
    results: dict[str, str] = {}
    guard = threading.Lock()

    import console_data  # noqa: PLC0415
    keys = list(keys)
    # 발굴표가 없으면 동봉본을 심는다. 그래도 없으면(동봉본 부재) 전수 발굴을 **먼저, 혼자**
    # 끝낸다 — 다른 줄(API HUB)의 작업도 그 표를 읽는다.
    if console_data._latest_workbook() is None:
        seed_workbook()
    if "keywords" in keys and console_data._latest_workbook() is None:
        keys.remove("keywords")
        run_task("keywords", rebuild=False)
        results["keywords"] = "done" if _wait_task("keywords") == "done" else "failed"
        if results["keywords"] != "done":
            for key in keys:
                if key in WORKBOOK_DEPENDENT:
                    results[key] = "failed"
                    job = _jobs.setdefault(key, {"state": "failed", "log": [], "started": "", "t0": 0.0})
                    job["log"].append("[중단] 발굴표가 없고 전수 발굴이 실패해 돌리지 않았습니다.")
            keys = [key for key in keys if key not in WORKBOOK_DEPENDENT]

    lanes: dict[str, list[str]] = {}
    for key in keys:
        # 🔴 줄은 «어느 서비스를 두드리나»로 나눈다. 인증값이 없어도 도는 작업(`kin_queue` 는
        #    API HUB 가 있으면 쓴다)은 `TASK_CREDENTIAL` 에 없지만 같은 서비스 한도를 나눠 쓰므로
        #    그 줄에 세운다 — 세 번째 줄로 동시에 두드리면 429 를 부른다.
        lanes.setdefault(TASK_CREDENTIAL.get(key) or TASK_LANE.get(key) or "기타", []).append(key)

    def lane(lane_keys: list[str]) -> None:
        for key in lane_keys:
            # 개별 재빌드는 끈다. 맨 끝에 `html` 을 **한 번만** 그린다.
            run_task(key, rebuild=False)
            state = _wait_task(key)
            with guard:
                results[key] = "done" if state == "done" else "failed"

    threads = [threading.Thread(target=lane, args=(group,), daemon=True)
               for group in lanes.values()]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    if rebuild_html and "done" in results.values():
        run_task("html", rebuild=False)
        results["html"] = "done" if _wait_task("html") == "done" else "failed"
    return results


def auto_refresh(by: str | None = None, force: bool = False,
                 tasks: "list[str] | str | None" = None) -> dict:
    """계약 §10.1 의 쓰기. 잠금을 잡고 오늘 안 받은 작업을 돌린다.

    Args:
        tasks: 주면 그 작업들만 대상. 탭 하나가 「이 자료만 다시」를 누르는 길.
        force: 오늘 이미 받았어도 다시 받는다(화면의 「지금 최신화」 버튼).
    """
    auto = auto_conf()
    owner = str(by or "").strip() or "이름 없음"
    me = host_name()
    current = freshness()
    stale = set(current["stale"])
    creds = current["credentials"]
    running = set(current["running"])

    if not auto.get("enabled") and not force and tasks is None:
        return {"started": [], "skipped": {}, "lock": current["lock"],
                "reason": "자동 최신화가 꺼져 있습니다(설정에서 켜십시오)."}

    # 🔴 수집 주체가 아닌 컴퓨터는 **탭 진입 자동 최신화를 하지 않는다**
    #    (계약 §15.2). 서버가 새벽에 끝냈고 이 컴퓨터는 그 결과를 읽는 쪽이다.
    #    다만 사람이 누른 「지금 최신화」(`force`)는 그대로 돈다 — 서버가 죽은
    #    날 운영자가 대신 돌릴 길까지 막으면 그날 자료가 통째로 빈다.
    conf = load_conf()
    if not force and not is_collector(conf):
        return {"started": [], "skipped": {}, "lock": current["lock"],
                "reason": collector_reason(conf)}

    targets = [key for key in _auto_order(auto, tasks) if force or key in stale]
    skipped: dict[str, str] = {}
    started: list[str] = []
    # 🔴 발굴표(키워드발굴_*.xlsx)가 없으면 kin3·support·device·keywords_daily·html 은 전부 「표가 없다」로
    #    죽는다(2026-09-13 실사고: 시연 금고에서 지식iN 탭 → kin3·support·html 종료코드 1). 표가 없으면
    #    동봉본을 심고, 동봉본도 없으면 전수 발굴(`keywords`)을 먼저 돌리고 나머지는 그 뒤에 잇는다.
    import console_data  # noqa: PLC0415 — 순환 import 를 피하려고 여기서 부른다(파일 위 다른 곳도 같다)
    if console_data._latest_workbook() is None:
        seed_workbook()      # 동봉본이 있으면 전수 발굴 없이 바로 표가 선다
    workbook_missing = console_data._latest_workbook() is None
    if workbook_missing and any(key in WORKBOOK_DEPENDENT for key in targets) and "keywords" not in targets:
        targets.insert(0, "keywords")
    for key in targets:
        # 🔴 도는 중인 작업은 **건너뛰되 나머지는 돈다** (2026-09-13). 전에는
        #    하나라도 돌면 전부 거절했다 — 탭마다 부분 수집을 하게 되면 그 방식은
        #    「키워드 탭이 도는 동안 지식iN 탭은 영영 최신화 못 함」이 된다.
        if key in running:
            skipped[key] = "이미 수집 중"
            continue
        need = TASK_CREDENTIAL.get(key)
        if need and not creds.get(need):
            skipped[key] = f"{CREDENTIAL_LABEL[need]}이 없어 부르지 않았습니다."
            continue
        started.append(key)

    if not started:
        if skipped:
            reason = ("이미 수집 중입니다." if set(skipped.values()) == {"이미 수집 중"}
                      else "인증값이 없어 돌릴 수 있는 작업이 없습니다.")
        else:
            reason = "오늘 받지 않은 자료가 없습니다 — 이미 오늘 것입니다."
        return {"started": [], "skipped": skipped, "lock": current["lock"], "reason": reason}

    existing = read_lock()
    takeover = None
    if existing:
        alive, reason = lock_alive(existing)
        if alive:
            return {"started": [], "skipped": skipped,
                    "lock": {**existing, "alive": True, "reason": reason},
                    "reason": reason}
        # 죽은 잠금이다. **3시간을 기다리지 않고** 지금 넘겨받는다.
        takeover = dict(existing)
        takeover["dead_reason"] = reason

    lock = _write_lock(owner, started, takeover)

    # 잠금을 쥔 동안 60초마다 「아직 돌고 있다」를 찍는다. 다른 컴퓨터는 pid 를
    # 물어볼 수 없으므로, 이 신호가 끊기는 것이 그쪽에서 죽음을 아는 유일한 길이다.
    stop_beat = threading.Event()

    def beat() -> None:
        while not stop_beat.wait(HEARTBEAT_EVERY):
            _beat_lock()

    threading.Thread(target=beat, daemon=True, name="lock-heartbeat").start()

    def work() -> None:
        results: dict[str, str] = {}
        try:
            results = _run_lanes(started)
        except Exception as exc:                       # noqa: BLE001
            results["예외"] = f"{type(exc).__name__}: {exc}"
        finally:
            # 🔴 기록을 먼저 쓰고 잠금을 지운다. 반대로 하면 잠금이 사라진 뒤
            #    기록이 없는 틈에 다른 사람이 같은 수집을 또 돌린다.
            stop_beat.set()
            _write_run(owner, started, results, takeover)
            _clear_lock()

    threading.Thread(target=work, daemon=True).start()
    out = {"started": started, "skipped": skipped,
           "lock": {**lock, "alive": True, "reason": f"{owner} 이 지금 수집을 시작했습니다"}}
    if takeover:
        out["reason"] = (f"{takeover.get('owner') or '이전 사람'} 의 잠금을 넘겨받았습니다 — "
                         f"{takeover.get('dead_reason') or '죽은 잠금'}")
    return out


# ── HTTP ────────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a) -> None:                 # 콘솔을 조용하게
        pass

    def _send(self, code: int, body: bytes, ctype: str) -> None:
        embedded_host = os.getenv("CHIYU_EMBEDDED_HOST", "").strip() == "1"
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if not embedded_host:
            self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        if ctype.startswith("text/html"):
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self'; style-src 'self'; "
                "img-src 'self' data:; connect-src 'self'; font-src 'self'; "
                "object-src 'none'; base-uri 'none'; form-action 'self'; "
                "frame-ancestors file: http://127.0.0.1:43110" if embedded_host else "frame-ancestors 'none'",
            )
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            # 창을 닫거나 새로고침하는 순간 진행 중이던 응답이 끊길 수 있다.
            # 클라이언트 종료는 서버 오류가 아니므로 조용히 정리한다.
            return

    def _json(self, obj, code: int = 200) -> None:
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                   "application/json; charset=utf-8")

    def _body(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            return {}

    def do_GET(self) -> None:                          # noqa: N802
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            if not HTML.exists():
                self._send(404, "대시보드가 없습니다. python build_html.py 먼저 실행하세요."
                           .encode("utf-8"), "text/plain; charset=utf-8")
                return
            html = HTML.read_bytes()
            # `script-src 'self'` 를 유지하면서 프로세스별 토큰을 전달한다.
            # 인라인 스크립트는 CSP에 차단되므로 같은 출처의 동적 JS로 분리한다.
            inject = b'<script src="/csrf.js"></script>'
            html = (html.replace(b"<head>", b"<head>" + inject, 1)
                    if b"<head>" in html else inject + html)
            self._send(200, html, "text/html; charset=utf-8")
        elif path == "/csrf.js":
            script = f"window.CSRF_TOKEN={json.dumps(CSRF_TOKEN)};".encode("utf-8")
            self._send(200, script, "application/javascript; charset=utf-8")
        elif path == "/api/status":
            self._json(status())
        elif path == "/api/ads/groups":
            self._json(self._adgroups())
        elif path == "/api/ads/account":
            self._json(self._ad_account("fresh=1" in (self.path.split("?", 1) + [""])[1]))
        else:
            self._json({"error": "없는 경로"}, 404)

    # ── CRIT-2 CSRF·Origin·Host 확인 ─────────────────────────────────
    def _csrf_reject(self, msg: str) -> dict:
        return {
            "error": msg,
            "안내": ("요청 헤더에 X-CSRF-Token 또는 바디에 token 필드로, 서버를 "
                    "시작할 때 콘솔에 출력된 토큰을 그대로 넣어 다시 요청하세요."),
        }

    def _check_csrf(self, body: dict) -> dict | None:
        """POST 마다 확인한다. 통과하면 None, 실패하면 403 에 실을 dict.

        세 겹으로 막는다.
          ① Origin — 있는데 우리 오리진이 아니면 거부(교차출처 요청의 표시)
          ② Host — DNS 리바인딩 방어. 공격자 도메인이 127.0.0.1 로 리졸브돼도
             브라우저가 보내는 Host 헤더는 그 도메인 이름 그대로라 여기서 걸린다
          ③ CSRF 토큰 — 외부 페이지는 알 수 없는 프로세스별 무작위값
        """
        origin = self.headers.get("Origin")
        if origin and origin != f"http://127.0.0.1:{PORT}":
            return self._csrf_reject(f"Origin이 이 서버가 아닙니다: {origin}")

        host = self.headers.get("Host")
        if host != f"127.0.0.1:{PORT}":
            return self._csrf_reject(f"Host가 올바르지 않습니다: {host}")

        token = self.headers.get("X-CSRF-Token") or body.get("token")
        if not token or not secrets.compare_digest(str(token), CSRF_TOKEN):
            return self._csrf_reject("CSRF 토큰이 없거나 올바르지 않습니다.")

        return None

    def do_POST(self) -> None:                         # noqa: N802
        path = self.path.split("?")[0]
        body = self._body()

        csrf_error = self._check_csrf(body)
        if csrf_error is not None:
            self._json(csrf_error, 403)
            return

        try:
            self._dispatch_post(path, body)
        except Exception as exc:                       # noqa: BLE001
            # 🔴 MEDIUM (2026-08-22). 전에는 `_ads()` 안에서 `adpush.GuardFailed`
            # 만 잡았다. `NaverAdsAPIError`·`JSONDecodeError`(api.py 의
            # `response.json()` 이 무방비)·`ConfigError` 등은 여기를 그대로
            # 빠져나가 **연결이 응답 없이 끊겼다** — 사용자는 등록이 실제로
            # 됐는지 알 방법이 없었다. 여기서 전부 받아 안내와 함께 응답한다.
            self._json({
                "error": f"{type(exc).__name__}: {exc}",
                "확인필요": True,
                "안내": ("요청 처리 중 실패했습니다. 등록·삭제가 실제로 일어났는지 "
                        "네이버 광고관리자에서 확인한 뒤 재시도하세요."),
            }, 500)

    def _dispatch_post(self, path: str, body: dict) -> None:
        if path == "/api/refresh":
            what = body.get("what")
            keys = list(TASKS) if what == "all" else [what]
            bad = [k for k in keys if k not in TASKS]
            if bad:
                self._json({"error": f"모르는 작업: {bad}"}, 400)
                return
            for k in keys:
                run_task(k)
            self._json({"started": keys})

        elif path == "/api/schedule":
            self._json({"conf": save_conf(body)})

        elif path in ("/api/ads/copy/plan", "/api/ads/copy/push"):
            # 🔴 CRIT-2 와 같은 관문을 소재 등록에도 건다. 처음 짤 때
            #    `confirm=True` 를 하드코딩했다가 바로 고쳤다 — 같은 실수를
            #    두 번째 모듈에서 반복할 뻔했다. **돈이 나가는 경로는 전부
            #    바디에 confirm 을 명시하게 한다.**
            cpush = path.endswith("push")
            if cpush and not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 실제로 등록하려면 "
                                     "요청 바디에 confirm: true 를 넣어 다시 요청하세요."}, 400)
                return
            self._json(self._adcopy(body, push=cpush))

        elif path in ("/api/ads/pause/plan", "/api/ads/pause"):
            # ── 광고 내리기 · 다시 켜기 (2026-08-30, 사무소 요청) ─────────
            # 🔴 «내리기» 는 돈을 **덜 쓰는** 쪽이라 등록보다 덜 위험하지만,
            #    남의 계정에서 하면 똑같이 사고다. 관문을 그대로 쓴다.
            from chiyu import adpause                      # noqa: PLC0415
            from chiyu.api import NaverAdsClient           # noqa: PLC0415
            from chiyu.config import Settings              # noqa: PLC0415

            실행 = path == "/api/ads/pause"
            if 실행 and not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다."}, 400)
                return
            kws = [str(k) for k in (body.get("keywords") or []) if str(k).strip()]
            if not kws:
                self._json({"error": "고른 검색어가 없습니다."}, 400)
                return

            # 🔴 **데모 성과로는 실행하지 않는다.** 데모의 검색어 이름은 진짜
            #    발굴표에서 왔으므로 계정에 같은 이름이 있을 수 있다 — 가짜
            #    숫자를 보고 진짜 광고를 내리게 된다. 미리보기까지만 허용한다.
            데모 = False
            try:
                데모 = bool(json.loads((OUT / "성과_추세.json")
                                       .read_text(encoding="utf-8")).get("데모"))
            except (OSError, ValueError):
                pass
            if 실행 and 데모:
                self._json({"error": "지금 성과는 «예시 데이터»입니다. 가짜 숫자를 "
                                     "보고 진짜 광고를 내릴 수는 없습니다. "
                                     "「데이터 갱신 → 광고 성과」로 실측을 받은 뒤에 "
                                     "다시 눌러 주세요."}, 400)
                return

            내린다 = bool(body.get("pause", True))
            try:
                client = NaverAdsClient(Settings.load())
            except Exception as exc:                      # noqa: BLE001
                self._json({"error": f"설정을 읽지 못했습니다: {exc}"}, 400)
                return

            if not 실행:
                out = adpause.plan(client, kws, 내린다=내린다,
                                   entities=_structure_cached(client))
                out["데모"] = 데모
                self._json(out)
                return

            diag = _diagnose_cached(client, body.get("account"))
            if not diag.get("통과"):
                self._json({"diag": diag,
                            "error": "계정 진단을 통과하지 못했습니다: "
                                     + diag.get("사유", "")}, 400)
                return
            try:
                self._json(adpause.apply(client, kws, 내린다=내린다, confirm=True,
                                         diag=diag, entities=_structure_cached(client)))
            except adpause.GuardFailed as exc:
                self._json({"error": str(exc)}, 400)
            invalidate_ad_cache()

        elif path == "/api/ads/bid":
            # ── 입찰가 조정 (계약 §13.2) ─────────────────────────────────
            # 🔴 관문은 `/api/ads/push` 와 **같은 것**을 쓴다. 돈이 나가는
            #    방향(올림)이 섞여 있으므로 «내리기»보다 무겁게 잡는다.
            #      ① CSRF·Origin·Host — `do_POST` 가 이미 봤다
            #      ② `confirm: true` 가 바디에 있어야 한다
            #      ③ 상한(`adpush.bid_ceiling`) 초과는 **네트워크 전에** 거절
            #      ④ 계정 진단 — 남의 계정을 못 건드린다
            #      ⑤ 이름은 계정에서 **다시 찾는다**(`adpause.resolve`) —
            #         화면이 보낸 키워드 ID 를 믿지 않는다
            #      ⑥ 실행 뒤 **재조회로 검증**한다 (#020)
            from chiyu import adpause, adpush, bidfloor   # noqa: PLC0415
            from chiyu.adscore import MIN_BID_FLOOR       # noqa: PLC0415
            from chiyu.api import NaverAdsClient          # noqa: PLC0415
            from chiyu.config import Settings             # noqa: PLC0415

            if not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 실제로 입찰가를 바꾸려면 "
                                     "요청 바디에 confirm: true 를 넣어 다시 요청하세요."}, 400)
                return
            # 🔴 데모 성과로는 입찰가를 바꾸지 않는다 — `/api/ads/pause` 와 같은 이유(가짜 숫자로 진짜 돈).
            try:
                if bool(json.loads((OUT / "성과_추세.json").read_text(encoding="utf-8")).get("데모")):
                    self._json({"error": "지금 성과는 «예시 데이터»입니다. 가짜 숫자를 보고 진짜 입찰가를 "
                                         "바꿀 수는 없습니다. 검색광고 성과가 수집된 뒤에 다시 눌러 주세요."}, 400)
                    return
            except (OSError, ValueError):
                pass

            원하는: dict[str, int] = {}
            for item in (body.get("items") or []):
                if not isinstance(item, dict):
                    self._json({"error": f"items 의 각 항목은 객체여야 합니다: {item!r}"}, 400)
                    return
                keyword = str(item.get("keyword") or "").strip()
                try:
                    bid = int(item.get("bid"))
                except (TypeError, ValueError):
                    self._json({"error": f"bid 는 숫자여야 합니다: {item.get('bid')!r}"}, 400)
                    return
                if not keyword:
                    self._json({"error": "keyword 가 비어 있는 항목이 있습니다."}, 400)
                    return
                if bid < MIN_BID_FLOOR:
                    self._json({"error": f"「{keyword}」 {bid:,}원 — 네이버 최소 입찰가 "
                                         f"{MIN_BID_FLOOR:,}원보다 낮습니다."}, 400)
                    return
                원하는[keyword] = bid
            if not 원하는:
                self._json({"error": "바꿀 입찰가가 없습니다."}, 400)
                return
            if len(원하는) > bidfloor.MAX_ADJUST:
                self._json({"error": f"한 번에 {bidfloor.MAX_ADJUST}개까지만 바꿉니다 "
                                     f"({len(원하는)}개 요청)."}, 400)
                return

            # 🔴 상한은 **네트워크보다 먼저** 본다. 요청 바디가 스스로 한도를
            #    푸는 것을 막는 자리(CRIT-3)이고, 막을 것이면 호출도 하지 않는다.
            #    사무소가 한도를 아직 정하지 않았으면 그 상한 자체가 코드 기본값이다 — 막는다.
            try:
                adpush.require_limits()
            except adpush.GuardFailed as exc:
                self._json({"error": str(exc)}, 400)
                return
            상한 = adpush.bid_ceiling()
            넘음 = [f"{k} {v:,}원" for k, v in 원하는.items() if v > 상한]
            if 넘음:
                self._json({"error": f"입찰가 상한 {상한:,}원을 넘는 항목이 "
                                     f"{len(넘음)}개 있습니다: {', '.join(넘음[:5])}. "
                                     "아무것도 바꾸지 않았습니다.",
                            "ceiling": 상한}, 400)
                return

            try:
                client = NaverAdsClient(Settings.load())
            except Exception as exc:                      # noqa: BLE001
                self._json({"error": f"설정을 읽지 못했습니다: {exc}"}, 400)
                return

            try:
                diag = _diagnose_cached(client, body.get("account"))
            except Exception as exc:                      # noqa: BLE001
                # 🔴 네이버 본문을 **그대로** 올린다. 여기서 「진단 실패」로만
                #    바꿔 적으면 키가 틀린 것인지 권한이 없는 것인지 알 수 없다.
                #    이 자리는 아직 아무것도 바꾸지 않은 지점이라 400 이다.
                self._json({"error": f"계정 진단을 하지 못했습니다 — "
                                     f"{type(exc).__name__}: {exc}"}, 400)
                return
            if not diag.get("통과"):
                self._json({"diag": diag,
                            "error": "계정 진단을 통과하지 못했습니다: "
                                     + diag.get("사유", "")}, 400)
                return

            # 🔴 이름 → 계정의 실제 키워드. `adpause` 와 **같은 함수**를 쓴다.
            #    등록되지 않은 검색어는 여기서 «못찾음» 으로 갈라져 나온다.
            try:
                해석 = adpause.resolve(client, list(원하는), _structure_cached(client))
            except Exception as exc:                      # noqa: BLE001
                self._json({"error": f"계정에서 검색어를 찾지 못했습니다 — "
                                     f"{type(exc).__name__}: {exc}"}, 400)
                return
            찾음, 못찾음 = 해석.get("찾음") or [], 해석.get("못찾음") or []
            if not 찾음:
                self._json({"error": "등록되지 않은 검색어입니다 — 계정에서 하나도 "
                                     "찾지 못했습니다. 먼저 광고에 등록해 주세요.",
                            "못찾음": 못찾음}, 400)
                return

            대상 = [{**x, "목표": 원하는[x["키워드"]]} for x in 찾음]
            # 🔴 `userLock` 을 본문에 넣지 않는다. 등록 시 «일시중지» 가 이
            #    프로젝트의 가장 강한 통제인데, 갱신 본문에 섞이면 조용히 풀린다
            #    (`bidfloor.apply` 와 같은 이유·같은 규칙).
            요청 = [{"nccKeywordId": x["id"], "bidAmt": int(x["목표"]),
                     "useGroupBidAmt": False} for x in 대상]
            assert all("userLock" not in x for x in 요청), "userLock 이 본문에 섞였다"
            try:
                client.update_keywords(요청, fields="bidAmt")
            except Exception as exc:                      # noqa: BLE001 — 네이버 본문을 그대로 올린다
                self._json({"error": f"{type(exc).__name__}: {exc}", "못찾음": 못찾음}, 400)
                return

            # 🔴 **응답이 아니라 조회로 확인한다** (#020). 그룹별로 다시 읽는다.
            현재: dict[str, int | None] = {}
            try:
                for gid in {x["adgroup_id"] for x in 대상}:
                    for kw in client.adgroup_keywords(gid) or []:
                        현재[str(kw.get("nccKeywordId"))] = (
                            int(kw.get("bidAmt")) if kw.get("bidAmt") is not None else None)
                검증실패 = None
            except Exception as exc:                      # noqa: BLE001
                검증실패 = f"{type(exc).__name__}: {exc}"

            확인 = [x for x in 대상 if 현재.get(str(x["id"])) == int(x["목표"])]
            안됨 = [x for x in 대상 if x not in 확인]
            기록 = bidfloor.record({
                "작업": "입찰가조정",
                "경로": "화면",
                "customer_id": diag.get("customer_id"),
                "요청건수": len(대상),
                "확인": len(확인),
                "검증됨": 검증실패 is None and len(확인) == len(대상),
                "항목": [{"키워드": x["키워드"], "이전": x.get("입찰가"),
                          "목표": int(x["목표"])} for x in 대상],
                **({"안된것": [x["키워드"] for x in 안됨]} if 안됨 else {}),
                **({"검증실패": 검증실패} if 검증실패 else {}),
            })
            invalidate_ad_cache()
            self._json({
                "실행": True,
                "요청": len(대상),
                "확인": len(확인),
                "검증됨": 기록["검증됨"],
                "된것": [{"키워드": x["키워드"], "입찰가": int(x["목표"])} for x in 확인],
                "안된것": [x["키워드"] for x in 안됨],
                "못찾음": 못찾음,
                "상태": ("반영됐습니다." if 기록["검증됨"] else
                         "일부만 반영됐거나 재조회로 확인하지 못했습니다. "
                         "네이버 광고관리자에서 확인하세요."),
                "검증실패": 검증실패,
                "로그": str(bidfloor.LOG),
            })

        elif path in ("/api/ads/bulk/plan", "/api/ads/bulk/push"):
            # ── 일괄 등록 (2026-09-28) ── 관문은 `/api/ads/push` 와 같다: confirm 명시 ·
            #    계정 진단 · 금액 상한은 모듈이 다시 검사 · 실행 뒤 재조회.
            bpush = path.endswith("push")
            if bpush and not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 실제로 등록하려면 "
                                     "요청 바디에 confirm: true 를 넣어 다시 요청하세요."}, 400)
                return
            self._json(self._ads_bulk(body, push=bpush))

        elif path in ("/api/ads/group/create", "/api/ads/group/budget"):
            if not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 확인을 누른 뒤에만 계정을 바꿉니다."}, 400)
                return
            self._json(self._ads_group(body, create=path.endswith("create")))

        elif path in ("/api/ads/campaign/create", "/api/ads/campaign/budget", "/api/ads/campaign/delete",
                      "/api/ads/campaign/toggle", "/api/ads/group/toggle", "/api/ads/group/ads",
                      "/api/ads/channel/create"):
            # 캠페인 만들기·하루 예산·지우기, 광고 문구 쓰기·켜기·끄기·지우기 — 전부 확인창 뒤에만.
            if not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 확인을 누른 뒤에만 바꿉니다."}, 400)
                return
            self._json(self._ads_campaign(body, path))

        elif path == "/api/ads/group/keywords":
            # 그룹 안 검색어 끄기·켜기·입찰가·지우기(등록 해제). ID 로, 그 그룹 안에서만.
            if not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 확인을 누른 뒤에만 바꿉니다."}, 400)
                return
            self._json(self._ad_group_keyword_action(body))

        elif path in ("/api/ads/remove/plan", "/api/ads/remove", "/api/ads/group/delete"):
            # ── 지우기 (2026-09-28 대표님 지시 «지우는 기능도 만들자») ── 되돌릴 수 없다.
            #    confirm 명시 · 계정 진단 · 이름은 서버가 계정에서 다시 찾는다(화면이 보낸 ID 를 믿지 않는다).
            if path != "/api/ads/remove/plan" and not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 확인을 누른 뒤에만 지웁니다."}, 400)
                return
            self._json(self._ads_delete(body, path))

        elif path in ("/api/ads/plan", "/api/ads/push"):
            push = path == "/api/ads/push"
            # 🔴 CRIT-2 (2026-08-22). `/api/ads/push` 가 `confirm=True` 를
            # 하드코딩하고 있었다 — CLI(`push_ads.py`)는 `--confirm` 을
            # 명시해야 하는데 이 엔드포인트는 요청만 오면 무조건 확정
            # 등록이었다. 바디에 `confirm: true` 를 명시하도록 요구한다.
            if push and not body.get("confirm"):
                self._json({"error": "confirm 필드가 없습니다. 실제로 등록하려면 "
                                       "요청 바디에 confirm: true 를 넣어 다시 요청하세요."}, 400)
                return
            # MEDIUM (2026-08-22). `int(body.get("max_bid") or ...)` 는 "abc"
            # 같은 값에서 ValueError 로 죽었다. 미리 검증해 400 으로 안내한다.
            for k in ("max_keywords", "max_bid", "max_month_cost"):
                v = body.get(k)
                if v is not None and v != "":
                    try:
                        int(v)
                    except (TypeError, ValueError):
                        self._json({"error": f"{k} 는 숫자여야 합니다: {v!r}"}, 400)
                        return
            # 계약 §14.2 — 최종 URL. 스킴이 틀린 값은 **네트워크 전에** 400 으로
            # 막는다. 잘못된 URL 로 등록되면 클릭이 전부 죽는데 그 사실은 돈이
            # 나간 뒤에야 드러난다(`adpush.normalize_links` 와 같은 판정).
            if body.get("links") is not None:
                sys.path.insert(0, str(ROOT))
                from chiyu import adpush as _adpush
                try:
                    _adpush.normalize_links(body.get("links"))
                except ValueError as exc:
                    self._json({"error": str(exc)}, 400)
                    return
            self._json(self._ads(body, push=push))

        else:
            self._json({"error": "없는 경로"}, 404)

    # ── 광고 등록 ──────────────────────────────────────────────────
    def _adgroups(self) -> dict:
        """등록 가능한 광고그룹 목록.

        🔴 화면이 그룹을 **고르게** 하려고 낸다. 그룹이 하나였을 때는
           `pick_adgroup()` 이 알아서 잡아도 안전했지만, 기기별로 둘이 된
           뒤로는 «첫 번째» 가 곧 «PC 검색어를 모바일 그룹에 넣기» 다.
        """
        sys.path.insert(0, str(ROOT))
        from chiyu import adpush
        from chiyu.api import NaverAdsClient
        from chiyu.config import Settings
        try:
            client = NaverAdsClient(Settings.load())
            return {"groups": adpush.list_adgroups(client)}
        except Exception as exc:                        # noqa: BLE001
            return {"error": f"{type(exc).__name__}: {exc}", "groups": []}

    # ── 광고 계정 한눈에 보기 · 일괄 등록 · 광고그룹 (2026-09-28) ──────────
    def _ad_client(self):
        sys.path.insert(0, str(ROOT))
        from chiyu.api import NaverAdsClient
        from chiyu.config import Settings
        return NaverAdsClient(Settings.load())

    @staticmethod
    def _diag_brief(diag: dict) -> dict:
        return {k: diag.get(k) for k in ("customer_id", "expected", "통과", "사유", "캠페인",
                                         "기존키워드수", "산재계정처럼보임")}

    def _ad_dashboard(self, days: int = 7, fresh: bool = False) -> dict:
        """「성과 한눈에」 — 캠페인·광고그룹·광고 문구·검색어 기간 성과 + 일별 추세. 읽기다. 10분 기억."""
        sys.path.insert(0, str(ROOT))
        from chiyu import addash

        try:
            client = self._ad_client()
        except Exception as exc:                        # noqa: BLE001
            return {"error": f"검색광고 키를 읽지 못했습니다 — 「API 설정」을 확인하세요. ({exc})"}
        키 = (str(getattr(client.settings, "customer_id", "")), int(days))
        now = time.monotonic()
        if not fresh:
            with _cache_lock:
                got = _dash_cache.get(키)
                if got and now - got[0] < _ACCT_TTL:
                    return {**got[1], "cached": True}
        try:
            result = addash.dashboard(client, int(days))
        except Exception as exc:                        # noqa: BLE001
            return {"error": f"성과를 읽지 못했습니다 — {type(exc).__name__}: {exc}"}
        result["collected_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        with _cache_lock:
            _dash_cache[키] = (now, result)
        return result

    def _ad_account(self, fresh: bool = False) -> dict:
        """「검색광고」 탭 첫 화면 — 어느 계정인가 · 확인됐나 · 그룹마다 하루 예산·키워드·소재.

        실패도 200 으로 돌려준다(읽기다). 화면은 `error` 를 보고 무엇이 막혔는지 적는다.
        """
        try:
            client = self._ad_client()
        except Exception as exc:                        # noqa: BLE001
            return {"connected": False,
                    "error": f"검색광고 키를 읽지 못했습니다 — 「API 설정」에서 네이버 검색광고 키를 넣어 주세요. ({exc})"}
        try:
            diag = _diagnose_cached(client, None)
        except Exception as exc:                        # noqa: BLE001 — 네이버 본문을 그대로 올린다
            return {"connected": False,
                    "error": f"네이버 광고 계정에 닿지 못했습니다 — {type(exc).__name__}: {exc}"}
        try:
            acct = _account_cached(client, fresh)
        except Exception as exc:                        # noqa: BLE001
            return {"connected": True, "diag": self._diag_brief(diag),
                    "error": f"광고그룹을 읽지 못했습니다 — {type(exc).__name__}: {exc}"}
        return {"connected": True, "diag": self._diag_brief(diag), **acct}

    def _ads_bulk(self, body: dict, *, push: bool) -> dict:
        """고른 검색어 여럿 → 한 광고그룹. **입찰가는 서버가 `adselect` 로 다시 정한다.**

        화면은 검색어 이름 · 광고그룹 · 검색어별 최종 URL 만 보낸다. 입찰가를 보내도 쓰지
        않는다 — 화면에 보인 값과 같은 함수로 다시 계산하고, 금액 상한은 `push_bulk` 가
        한 번 더 검사한다.
        """
        sys.path.insert(0, str(ROOT))
        import console_data
        from chiyu import adaccount, adpush, adselect

        picked = [str(k).strip() for k in (body.get("keywords") or []) if str(k).strip()]
        if not picked:
            return {"error": "고른 검색어가 없습니다."}
        gid = str(body.get("adgroup") or "").strip()
        if not gid:
            return {"error": "넣을 광고그룹을 먼저 고르세요."}
        links_by = body.get("links") or {}
        if not isinstance(links_by, dict):
            return {"error": "links 는 {검색어: 주소} 모양이어야 합니다."}
        start_now = bool(body.get("start_now"))

        try:
            client = self._ad_client()
        except Exception as exc:                        # noqa: BLE001 — 아직 아무것도 안 보냈다
            return {"error": f"검색광고 키를 읽지 못했습니다 — 「API 설정」을 확인하세요. ({exc})"}
        diag = _diagnose_cached(client, None)
        try:
            state = adaccount.group_state(client, gid)
        except adpush.GuardFailed as exc:
            return {"diag": self._diag_brief(diag), "error": str(exc)}
        # 계정 전체에 이미 있는 이름 — 다른 그룹에 같은 말을 또 넣으면 자기끼리 경쟁한다.
        try:
            registered = {str(e.keyword).strip() for e in _structure_cached(client)}
        except Exception:                               # noqa: BLE001 — 없으면 원장만 본다
            registered = None
        picks = console_data.ad_picks({"device": str(body.get("device") or "모바일"),
                                       "daily": str(state["budget"]["amount"] or "")},
                                      registered=registered)
        chosen, skipped = adselect.pick(picks, picked)
        site = adaccount.host_of(state.get("site"))
        items, rows = [], []
        for r in chosen:
            url = str(links_by.get(r["keyword"]) or "").strip()
            items.append({"keyword": r["keyword"], "bid": r["bid"],
                          "links": {"pc": url, "mobile": url} if url else None})
            rows.append({**r, "url": url or None,
                         "url_ok": (not url) or not site or adaccount.host_of(url) == site})
        preview = {
            "diag": self._diag_brief(diag),
            "group": {"id": gid, "name": state["group"].get("name"),
                      "budget": state["budget"], "blocked": state["blocked"], "site": state.get("site")},
            "rows": rows, "skipped": skipped, "n": len(items),
            "bid_rule": picks["bid_rule"], "start_now": start_now,
            "bids": {"min": min((r["bid"] for r in rows), default=None),
                     "max": max((r["bid"] for r in rows), default=None)},
        }
        if not push:
            return preview
        try:
            out = adpush.push_bulk(client, gid, items, confirm=True, diag=diag, start_now=start_now)
        except adpush.GuardFailed as exc:
            return {**preview, "error": str(exc)}
        finally:
            invalidate_ad_cache()
        return {**preview, "result": out}

    def _ads_group(self, body: dict, *, create: bool) -> dict:
        """광고그룹 만들기 · 하루 예산 켜기. 금액 상한은 `adaccount` 가 다시 검사한다."""
        sys.path.insert(0, str(ROOT))
        from chiyu import adaccount, adpush

        try:
            client = self._ad_client()
        except Exception as exc:                        # noqa: BLE001 — 아직 아무것도 안 보냈다
            return {"error": f"검색광고 키를 읽지 못했습니다 — 「API 설정」을 확인하세요. ({exc})"}
        diag = _diagnose_cached(client, None)
        try:
            if create:
                return adaccount.create_group(
                    client, name=body.get("name"), daily=body.get("daily"),
                    campaign_id=str(body.get("campaign") or "").strip() or None,
                    campaign_name=body.get("campaign_name"),
                    copy_from=str(body.get("copy_from") or "").strip() or None,
                    channel_id=str(body.get("channel") or "").strip() or None,
                    ads=list(body.get("ads") or []) or None,
                    confirm=True, diag=diag)
            return adaccount.set_budget(client, str(body.get("adgroup") or "").strip(),
                                        body.get("daily"), confirm=True, diag=diag)
        except adpush.GuardFailed as exc:
            return {"error": str(exc)}
        finally:
            invalidate_ad_cache()

    def _ad_group_keywords(self, adgroup_id: str, refresh_page1: bool = False) -> dict:
        """그룹 안 검색어 전부 — 지금 상태(네이버) · 성과(수집) · 선별 판단(adselect) · 앱 등록 기록.

        읽기다. 네이버 호출은 그룹 하나를 다시 읽는 두세 번이다.
        """
        sys.path.insert(0, str(ROOT))
        import console_data
        from chiyu import adaccount, adadvice, adpush

        if not adgroup_id:
            return {"error": "광고그룹을 고르세요."}
        try:
            client = self._ad_client()
            state = adaccount.group_state(client, adgroup_id)
            live = client.adgroup_keywords(adgroup_id) or []
        except adpush.GuardFailed as exc:
            return {"error": str(exc)}
        except Exception as exc:                        # noqa: BLE001 — 네이버 본문을 그대로 올린다
            return {"error": f"광고그룹을 읽지 못했습니다 — {type(exc).__name__}: {exc}"}
        group = state["group"]
        rows = [adaccount.keyword_view(k, group) for k in live]

        perf = console_data.performance_payload()
        by_perf = {str(r.get("키워드") or "").strip(): r for r in (perf.get("keywords") or [])
                   if str(r.get("광고그룹") or "") == str(group.get("name") or "")}
        picks = console_data.ad_picks({"device": "모바일", "daily": str(state["budget"]["amount"] or "")},
                                      registered=set())
        by_pick = {r["keyword"].replace(" ", ""): r for r in picks["rows"]}
        by_out = {r["keyword"].replace(" ", ""): r for r in picks["excluded"]}
        gate_name = {g["id"]: g["name"] for g in picks["gates"]}
        index, _meta = console_data._ad_log_index()
        # 관문 ①(산재 관련)에서 빠진 말은 후보 목록에 싣지 않으므로(수가 많다) 워크북에서 사유를 직접 읽는다.
        wb, _src = console_data._frame("all")
        from chiyu import scoring
        from chiyu.seeds import Vocabulary
        vocab = Vocabulary.load()
        wb_reason = ({str(k).replace(" ", ""): str(r or "").strip()
                      for k, r in zip(wb["키워드"], wb["제외사유"] if "제외사유" in wb else [""] * len(wb))}
                     if not wb.empty and "키워드" in wb else {})
        for row in rows:
            key = row["keyword"].replace(" ", "")
            p = by_perf.get(row["keyword"])
            row["perf"] = ({"imp": p.get("노출수"), "clk": p.get("클릭수"), "cost": p.get("광고비"),
                            "avg_rank": p.get("평균순위")} if p else None)
            pick, out = by_pick.get(key), by_out.get(key)
            if pick:
                row["verdict"] = {"in": True, "tier": pick["tier"], "tier_name": pick["tier_name"],
                                  "recommended": pick["recommended"], "volume": pick["volume"],
                                  "hidden": pick["hidden"], "ads": pick["ads"],
                                  "suggested": pick["bid"], "why": pick["why"]}
            elif out:
                row["verdict"] = {"in": False, "gate": gate_name.get(out["gate"], out["gate"]), "why": out["why"]}
            else:
                why = wb_reason.get(key)
                if why:
                    row["verdict"] = {"in": False, "gate": "산재 관련", "why": f"수집 단계에서 걸러졌습니다 — {why}"}
                else:
                    # 🔴 «수집 표에 없음»은 «아직 조회 안 함»이지 «산재와 무관»이 아니다(2026-09-28 — 90일 34클릭·
                    #    평균 1.9위인 「인공관절산재」가 «지워도 됨»으로 나왔다). 지금 규칙으로 산재 관련 판정만 돌린다.
                    judged = scoring.classify(row["keyword"], vocab)
                    row["verdict"] = ({"in": False, "pending": True, "gate": "수집 대기",
                                       "why": "산재 관련 판정은 통과했습니다 — 아직 수집 표에 없어 검색량·광고주 수는 "
                                              "다음 키워드 수집 때 받습니다(광고 계정 검색어로 직접 조회)"}
                                      if judged.relevant else
                                      {"in": False, "gate": "산재 관련", "why": f"지금 규칙으로 판정 — {judged.reason}"})
            app = index.get(row["keyword"])
            row["by_app"] = bool(app and app.get("group") == adgroup_id)
        # 1페이지에 뜨려면 얼마 — 모바일·PC 막차가와 1위가. 그 그룹의 입찰 한도와 함께 판정한다.
        cap = picks["bid_rule"]["cap"]
        page1 = console_data.page_one([r["keyword"] for r in rows], refresh=refresh_page1)
        days = int((perf.get("period") or {}).get("일수") or 0)
        for row in rows:
            value = page1["rows"].get(row["keyword"])
            row["page1"] = value
            row["page1_source"] = page1["source"].get(row["keyword"])
            rank = ((row.get("perf") or {}).get("avg_rank")) or None
            row["page1_mobile"] = console_data.page_one_verdict(value, row["bid"], cap, "모바일", rank, days)
            row["page1_pc"] = console_data.page_one_verdict(value, row["bid"], cap, "PC", rank, days)
            # 확장검색 비중 — 노출이 그 말의 검색량보다 훨씬 많으면 대부분 «비슷한 검색어»에서 떴다.
            # 권장 — 지워도 됨 / 올리세요(1페이지 최소) / 내려도 됨 / 그대로 / 지켜보기 (`chiyu.adadvice`).
            row["advice"] = adadvice.advise(row, picks.get("evidence"), cap)
            volume = (row.get("verdict") or {}).get("volume")
            imp = int(((row.get("perf") or {}).get("imp")) or 0)
            if volume and days and imp > volume * days / 30 * 3:
                row["expanded"] = (f"{days}일 노출 {imp:,}회 — 이 말의 검색은 같은 기간 약 {int(volume * days / 30):,}회뿐이라 "
                                   "노출 대부분이 확장검색(비슷한 검색어)입니다. 평균 순위도 그 노출의 순위라, "
                                   "이 말을 그대로 치면 순위가 다를 수 있습니다.")
        rows.sort(key=lambda r: (not r["on"], -(int((r.get("perf") or {}).get("cost") or 0)), r["keyword"]))
        return {"group": {"id": adgroup_id, "name": group.get("name"), "budget": state["budget"],
                          "blocked": state["blocked"], "site": state.get("site")},
                "rows": rows, "count": len(rows), "on": sum(1 for r in rows if r["on"]),
                "perf_period": perf.get("period") or {}, "perf_collected": perf.get("collected_at"),
                "perf_source": (perf.get("source") or {}).get("mode"),
                "bid_cap": picks["bid_rule"]["cap"], "limits_confirmed": picks["limits"]["confirmed"],
                "evidence": picks.get("evidence"),
                "page1": {"page_last": page1["page_last"], "calls": page1["calls"], "error": page1["error"],
                          "missing": page1["missing"], "hours": page1["hours"]}}

    def _ads_campaign(self, body: dict, path: str) -> dict:
        sys.path.insert(0, str(ROOT))
        from chiyu import adaccount, adpush

        try:
            client = self._ad_client()
        except Exception as exc:                        # noqa: BLE001 — 아직 아무것도 안 보냈다
            return {"error": f"검색광고 키를 읽지 못했습니다 — 「API 설정」을 확인하세요. ({exc})"}
        diag = _diagnose_cached(client, None)
        try:
            if path.endswith("campaign/create"):
                return adaccount.create_campaign(client, name=body.get("name"), daily=body.get("daily"),
                                                 confirm=True, diag=diag)
            if path.endswith("campaign/budget"):
                return adaccount.set_campaign_budget(client, str(body.get("campaign") or "").strip(),
                                                     body.get("daily"), delivery=body.get("delivery") or None,
                                                     confirm=True, diag=diag)
            if path.endswith("channel/create"):
                return adaccount.create_site_channel(client, site=body.get("site"), name=body.get("name"),
                                                     site_name=body.get("site_name"), confirm=True, diag=diag)
            if path.endswith("campaign/toggle"):
                return adaccount.set_campaign_on(client, str(body.get("campaign") or "").strip(),
                                                 body.get("on") is True, confirm=True, diag=diag)
            if path.endswith("group/toggle"):
                return adaccount.set_group_on(client, str(body.get("adgroup") or "").strip(),
                                              body.get("on") is True, confirm=True, diag=diag)
            if path.endswith("campaign/delete"):
                return adaccount.delete_campaign(client, str(body.get("campaign") or "").strip(),
                                                 typed_name=body.get("name"), confirm=True, diag=diag)
            gid = str(body.get("adgroup") or "").strip()
            action = str(body.get("action") or "")
            if action == "add":
                return adaccount.add_ads(client, gid, list(body.get("items") or []),
                                         start_now=body.get("start_now", True) is not False, confirm=True, diag=diag)
            return adaccount.ad_action(client, gid, [str(i) for i in (body.get("ids") or [])], action,
                                       confirm=True, diag=diag)
        except adpush.GuardFailed as exc:
            return {"error": str(exc)}
        finally:
            invalidate_ad_cache()

    def _ad_group_ads(self, adgroup_id: str) -> dict:
        """그룹의 광고 문구 — 제목·설명·검수 상태·켜짐. 읽기다."""
        sys.path.insert(0, str(ROOT))
        from chiyu import adaccount, adpush

        if not adgroup_id:
            return {"error": "광고그룹을 고르세요."}
        try:
            client = self._ad_client()
            state = adaccount.group_state(client, adgroup_id)
            ads = [adaccount.ad_view(a) for a in client.adgroup_ads(adgroup_id) or []]
        except adpush.GuardFailed as exc:
            return {"error": str(exc)}
        except Exception as exc:                        # noqa: BLE001
            return {"error": f"광고 문구를 읽지 못했습니다 — {type(exc).__name__}: {exc}"}
        from chiyu import adcopy
        return {"group": {"id": adgroup_id, "name": state["group"].get("name"), "site": state.get("site")},
                "ads": ads, "rules": {"title": [adcopy.MIN_TITLE, adcopy.MAX_TITLE],
                                      "description": [adcopy.MIN_DESC, adcopy.MAX_DESC]}}

    def _ad_group_keyword_action(self, body: dict) -> dict:
        sys.path.insert(0, str(ROOT))
        from chiyu import adaccount, adpush

        try:
            client = self._ad_client()
        except Exception as exc:                        # noqa: BLE001 — 아직 아무것도 안 보냈다
            return {"error": f"검색광고 키를 읽지 못했습니다 — 「API 설정」을 확인하세요. ({exc})"}
        diag = _diagnose_cached(client, None)
        try:
            return adaccount.keyword_action(client, str(body.get("adgroup") or "").strip(),
                                            [str(i) for i in (body.get("ids") or [])],
                                            str(body.get("action") or ""), bid=body.get("bid"),
                                            confirm=True, diag=diag)
        except adpush.GuardFailed as exc:
            return {"error": str(exc)}
        finally:
            invalidate_ad_cache()

    def _ads_delete(self, body: dict, path: str) -> dict:
        """검색어 지우기(이름 → 계정에서 다시 찾은 ID) · 광고그룹 지우기(이름을 다시 적어야 함)."""
        sys.path.insert(0, str(ROOT))
        from chiyu import adaccount, adpause, adpush

        try:
            client = self._ad_client()
        except Exception as exc:                        # noqa: BLE001 — 아직 아무것도 안 보냈다
            return {"error": f"검색광고 키를 읽지 못했습니다 — 「API 설정」을 확인하세요. ({exc})"}
        diag = _diagnose_cached(client, None)
        try:
            if path == "/api/ads/group/delete":
                return adaccount.delete_group(client, str(body.get("adgroup") or "").strip(),
                                              typed_name=body.get("name"), confirm=True, diag=diag)
            kws = [str(k).strip() for k in (body.get("keywords") or []) if str(k).strip()]
            if not kws:
                return {"error": "지울 검색어를 고르세요."}
            found = adpause.resolve(client, kws, _structure_cached(client))
            if path == "/api/ads/remove/plan":
                return {"diag": self._diag_brief(diag), **found, "대상수": len(found.get("찾음") or [])}
            if not diag.get("통과"):
                return {"diag": self._diag_brief(diag), "error": "계정 진단을 통과하지 못했습니다: " + str(diag.get("사유") or "")}
            by_group: dict[str, list[str]] = {}
            for x in found.get("찾음") or []:
                by_group.setdefault(str(x["adgroup_id"]), []).append(str(x["id"]))
            if not by_group:
                return {"error": "계정에서 찾은 검색어가 없습니다.", "못찾음": found.get("못찾음")}
            done = [adpush.remove(client, gid, ids, confirm=True, diag=diag) for gid, ids in by_group.items()]
            요청 = sum(int(r.get("요청수") or 0) for r in done)
            확인 = sum(int(r.get("삭제수") or 0) for r in done)
            return {"실행": True, "요청": 요청, "확인": 확인, "검증됨": 요청 == 확인,
                    "못찾음": found.get("못찾음"),
                    "요약": (f"검색어 {확인}개를 지웠습니다." if 요청 == 확인 else
                             f"{요청}개 중 {확인}개만 지워진 것으로 확인됩니다 — 네이버 광고관리자에서 확인하세요.")}
        except adpush.GuardFailed as exc:
            return {"error": str(exc)}
        finally:
            if path != "/api/ads/remove/plan":
                invalidate_ad_cache()

    def _adcopy(self, body: dict, *, push: bool) -> dict:
        """광고 **소재**(제목·설명) 등록. 키워드 등록(`_ads`)과 별개다.

        🔴 네이버에서 소재는 **광고그룹**에 붙는다. 검색어별로 달 수 없다.
           그래서 화면이 검색어마다 문구를 보여주더라도 등록은 그룹 단위다.
        """
        sys.path.insert(0, str(ROOT))
        from chiyu import adcreative, adpush
        from chiyu.api import NaverAdsClient
        from chiyu.config import Settings

        items = body.get("items") or []
        if not items:
            return {"error": "등록할 소재가 없습니다."}

        client = NaverAdsClient(Settings.load())
        diag = _diagnose_cached(client, body.get("allow_account"))

        target = None
        if diag["통과"]:
            try:
                target = adpush.pick_adgroup(client, body.get("adgroup"))
            except adpush.GuardFailed as exc:
                return {"diag": diag, "error": str(exc)}

        gid = target["id"] if target else ""
        try:
            p = adcreative.plan(items, client if gid else None, gid)
        except adpush.GuardFailed as exc:
            return {"diag": diag, "error": str(exc)}

        out = {"diag": {k: diag[k] for k in ("customer_id", "통과", "사유")},
               "plan": {k: p[k] for k in ("rows", "skipped", "n", "채널", "요약")},
               "target": {"name": target["name"], "id": gid} if target else None,
               "한계": adcreative.limits()}
        if not push:
            # 이미 그 그룹에 있는 소재도 함께 보여준다 — 중복 등록을 막는다.
            if gid:
                try:
                    out["기존"] = adcreative.inspect_status(client, gid)
                except Exception:                       # noqa: BLE001
                    out["기존"] = []
            return out
        try:
            out["result"] = adcreative.push(client, gid, p, confirm=True, diag=diag)
            invalidate_ad_cache()
        except adpush.GuardFailed as exc:
            out["error"] = str(exc)
        except Exception as exc:                        # noqa: BLE001
            out["error"] = f"{type(exc).__name__}: {exc}"
            out["확인필요"] = True
        return out

    def _ads(self, body: dict, *, push: bool) -> dict:
        """대시보드 체크박스 → 등록.

        🔴 secret key 는 **절대 브라우저로 내려가지 않는다.** 서명은 서버에서만 한다.
        그리고 `push=True` 라도 adpush 의 관문·한도를 그대로 통과해야 한다.
        """
        sys.path.insert(0, str(ROOT))

        from chiyu import adpush, adresolve
        from chiyu.api import NaverAdsClient
        from chiyu.config import Settings

        picked = [str(k) for k in (body.get("keywords") or [])]
        if not picked:
            return {"error": "선택된 검색어가 없습니다."}

        client = NaverAdsClient(Settings.load())
        # 🔴 계정 진단은 캠페인·광고그룹·키워드를 **전수 조회**한다 (실측 7.2초).
        #    몇 초 사이에 달라지는 값이 아닌데 누를 때마다 다시 물었다.
        #    등록이 나가면 `invalidate_ad_cache()` 가 버린다.
        diag = _diagnose_cached(client, body.get("allow_account"))

        # 🔴 2026-08-23. 전에는 `adscore.build(추천키워드)` 하나만 봤다.
        #    광고탭 **전 섹션**에 체크박스를 붙이자 고른 58개 중 24개가
        #    여기서 **조용히 사라졌다** — 롱테일 시트에만 있거나, 미공개
        #    검색량이라 `adscore.build` 가 설계상 빼는 것들이었다.
        #    15번 섹션("아무도 입찰하지 않는 미공개 구간")은 **전부** 후자다.
        #    `adresolve` 가 세 경로를 다 보고, **버린 것은 이유와 함께** 돌려준다.
        kw = sorted(OUT.glob("키워드발굴_[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].xlsx"))
        # 🔴 요청값이 아니라 **실제로 적용될 상한**으로 계산한다 (2026-08-23).
        #    화면에서 5,000원을 넣어도 `plan()` 이 모듈 상한(3,000원)으로 깎는다.
        #    요청값으로 안내를 만들면 "상한(5,000원)을 넘었습니다" 옆에
        #    "> 상한 3,000원"이 나란히 뜬다 — 사용자가 그 화면을 보고 알려줬다.
        요청상한 = int(body.get("max_bid") or adpush.bid_ceiling())
        cap = min(요청상한, adpush.bid_ceiling())
        # 🔴 **어느 그룹에 넣느냐가 어느 가격으로 거느냐를 정한다** (2026-08-27).
        #    사무소가 광고그룹을 PC 용·모바일 용 둘로 나눠 운영하기로 했다.
        #    PC 그룹에 넣을 검색어를 모바일 진입가로 걸면 «PC 가격으로 걸었다»
        #    고 믿으면서 실제로는 다른 값이 나간다. 기기를 안 주면 예전대로
        #    모바일이다 — 지금까지의 「진입가」가 전부 모바일이었다.
        device = body.get("device") or None
        if device and device not in ("PC", "모바일"):
            return {"error": f"device 는 'PC' 또는 '모바일' 이어야 합니다: {device!r}"}
        # 🔴 **무엇을 입찰가로 걸 것인가** (2026-08-30). 지금까지는 늘 「진입가」
        #    (한 달 기준 안전값) 하나뿐이었다. 실측에서 그 값이 모바일 기준
        #    1~2위 수준까지 올라간다는 것이 드러나(#069) 기준을 고르게 했다.
        basis = body.get("basis") or "진입가"
        if basis not in ("진입가", "하루진입가", "막차가"):
            return {"error": f"모르는 입찰 기준입니다: {basis!r}"}
        adtbl, 제외 = adresolve.resolve(
            kw[-1], picked, cap=cap, device=device, basis=basis,
            devfile=OUT / "기기별_진입가.json")

        target, existing = None, []
        if diag["통과"]:
            try:
                target = adpush.pick_adgroup(client, body.get("adgroup"))
                existing = [str(x.get("keyword")) for x in
                            client.adgroup_keywords(target["id"]) or []]
            except adpush.GuardFailed as exc:
                return {"diag": diag, "error": str(exc)}

        p = adpush.plan(adtbl, existing,
                        max_keywords=int(body.get("max_keywords") or adpush.MAX_KEYWORDS),
                        max_bid=요청상한,
                        # ⚠️ `adpush.MAX_MONTH_COST`(상수)가 아니라
                        #    `month_ceiling()`(.env 반영)을 기본값으로 쓴다.
                        max_month_cost=int(body.get("max_month_cost")
                                           or adpush.month_ceiling()),
                        # 계약 §14.2 — 최종 URL(앱이 UTM 까지 조립해 보낸 값).
                        # 라우트에서 이미 스킴을 검사했다. 여기서는 넘기기만 한다.
                        links=body.get("links"))
        cap = p["max_bid"]   # plan 이 실제로 쓴 값. 아래 안내는 전부 이걸 쓴다.
        # 전부 걸러졌다면 **왜** 그런지를 분명히 돌려준다.
        # "등록할 것이 없습니다"만 나오면 도구가 고장난 것처럼 보인다.
        hint = ""
        # 요청값이 깎였으면 **그 사실 자체를 먼저 말한다.** 이걸 안 말하면
        # 사무소는 "5,000원을 넣었는데 왜 3,000원 기준으로 걸리지?"에서 막힌다.
        깎임 = ""
        if p.get("상한깎임"):
            깎임 = (f"입력하신 상한 {p['요청상한']:,}원은 적용되지 않았습니다 — "
                    f"이 도구의 절대 상한이 {cap:,}원이라 그 값으로 계산했습니다. "
                    f"올리시려면 .env 에 CHIYU_MAX_BID 를 넣고 서버를 다시 시작하세요. ")
        if not p["rows"] and p["skipped"]:
            over = [x for x in p["skipped"] if "상한" in x["사유"]]
            if over:
                # 상한을 얼마로 올려야 하나 = **걸러진 것 중 가장 싼 값**
                need = min(int(x["사유"].split("진입가 ")[1].split("원")[0].replace(",", ""))
                           for x in over)
                hint = (깎임
                        + f"고르신 검색어가 전부 입찰가 상한({cap:,}원)을 넘었습니다. "
                          f"가장 싼 것도 {need:,}원입니다. "
                        + (f"CHIYU_MAX_BID 를 {need:,}원 이상으로 올리셔야 등록됩니다."
                           if need > adpush.bid_ceiling() else
                           f"상한을 {need:,}원 이상으로 올리고 다시 누르세요."))
            else:
                hint = 깎임 + "고르신 검색어가 전부 이미 등록돼 있거나 진입가 정보가 없습니다."
        elif 깎임:
            hint = 깎임

        out = {"diag": {k: diag[k] for k in ("customer_id", "통과", "사유", "캠페인")},
               # `links`·`최종URL` 은 각 줄(`rows`)에 실려 있고, 확인창이 한 번에
               # 읽도록 계획 전체에도 같은 값을 둔다(§14.2 «확인창에 최종 URL»).
               "plan": {k: p[k] for k in ("rows", "skipped", "n", "month_cost",
                                          "한도초과", "요약", "links", "최종URL")},
               "hint": hint,
               # 서버가 후보에서 뺀 것 + 이유. **조용히 버리지 않는다.**
               "제외": 제외,
               "max_bid": cap,
               "요청상한": p.get("요청상한"),
               "상한깎임": bool(p.get("상한깎임")),
               "절대상한": adpush.bid_ceiling(),
               "target": {"name": target["name"], "id": target["id"]} if target else None}
        if not push:
            return out
        try:
            out["result"] = adpush.push(client, target["id"] if target else "", p,
                                        confirm=True, diag=diag)
            # 등록이 나갔으면 계정 구성이 달라진다. 캐시를 버려서
            # 다음 조회가 **실제 상태**를 보게 한다.
            invalidate_ad_cache()
        except adpush.GuardFailed as exc:
            out["error"] = str(exc)
        except Exception as exc:                       # noqa: BLE001
            # 🔴 MEDIUM (2026-08-22). `adpush.GuardFailed` 만 잡고 있었다.
            # `NaverAdsAPIError` 나 api.py 의 무방비 `response.json()` 이
            # 던지는 `JSONDecodeError` 가 나면 여기를 그대로 빠져나가
            # 사용자는 등록 성공/실패를 알 방법이 없었다. `do_POST` 의
            # 바깥쪽 try/except 가 한 번 더 받지만, 여기서 잡아 `plan`·`diag`
            # 정보를 함께 돌려주는 편이 사용자에게 더 유용하다.
            out["error"] = f"{type(exc).__name__}: {exc}"
            out["확인필요"] = True
        return out


def main() -> int:
    global PORT
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="치유 대시보드 로컬 서버")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-open", action="store_true")
    args = ap.parse_args()

    if not HTML.exists():
        print("대시보드가 없습니다. python build_html.py 를 먼저 실행하세요.")
        return 1

    PORT = args.port  # CRIT-2 — Origin·Host 확인이 실제 포트를 알아야 한다

    # 이 컴퓨터가 남긴 수집 잠금을 지운다(`clear_stale_local_lock` 주석 참조).
    stale = clear_stale_local_lock()
    if stale:
        print(f"이전 엔진이 남긴 수집 잠금을 지웠습니다 — {stale.get('owner')} "
              f"{stale.get('since')} (pid {stale.get('pid')})")
    seed_workbook()      # 아카이브가 비어 있으면 동봉 발굴표부터 심는다
    threading.Thread(target=scheduler, daemon=True).start()
    # 무거운 조회를 미리 데운다. 첫 클릭이 12초 걸리지 않게.
    threading.Thread(target=warm_ad_cache, daemon=True).start()
    threading.Thread(target=warm_console_cache, daemon=True).start()
    url = f"http://127.0.0.1:{args.port}/"
    c = load_conf()
    print(f"대시보드   {url}")
    print(f"자동 갱신  {'매일 ' + c['time'] if c['enabled'] else '꺼짐'}"
          f"  ({', '.join(TASKS[t]['name'] for t in c['tasks'] if t in TASKS)})")
    # 🔴 CRIT-2 (2026-08-22). POST 요청마다 이 토큰을 요구한다(위 CSRF_TOKEN
    # 주석 참고). 브라우저로 여는 대시보드 페이지에는 `do_GET` 이 자동으로
    # 심어 주지만(`window.CSRF_TOKEN`), curl 등으로 직접 부를 때는 여기
    # 콘솔 출력에서 복사해 써야 한다.
    print(f"CSRF 토큰  {CSRF_TOKEN}  (POST 요청마다 필요)")
    print("종료       Ctrl+C")
    if not args.no_open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    # 🔴 중복 실행을 막는다 (2026-08-21).
    #    `ThreadingHTTPServer` 는 기본값이 `allow_reuse_address = True` 라
    #    **옛 서버가 살아 있는데도 새 서버가 같은 포트에 뜬다.** 그러면 요청이
    #    옛 코드로 가서 "방금 추가한 엔드포인트가 404" 같은 일이 생긴다.
    #    실제로 겪었다 — 포트 8765 에 프로세스가 3개 물려 있었다.
    #    False 로 두면 두 번째 실행이 **즉시 실패**해서 바로 알아챌 수 있다.
    class Server(ThreadingHTTPServer):
        allow_reuse_address = False

    try:
        Server(("127.0.0.1", args.port), Handler).serve_forever()
    except OSError as exc:
        print(f"포트 {args.port} 를 쓸 수 없습니다 — 이미 서버가 떠 있는 것 같습니다.")
        print(f"  기존 서버를 끄거나 --port 로 다른 번호를 쓰세요. ({exc})")
        return 1
    except KeyboardInterrupt:
        print("\n종료했습니다.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
