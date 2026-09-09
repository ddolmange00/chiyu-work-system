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
TASKS = {
    "keywords": {"name": "키워드 발굴", "cmd": [sys.executable, "run.py"],
                 "file": None,
                 "why": "광고 탭 전체와 글감의 원재료. API 호출이 많아 월 1회 권장",
                 "minutes": 20},
    "support": {"name": "블로그 순위·지식iN", "cmd": [sys.executable, "collect_support.py"],
                "file": "작성지원.json",
                "why": "「지난 글 성적표」·「대표 검색어」. 순위는 매일 바뀐다",
                "minutes": 5},
    "kin3": {"name": "지식iN 3부류", "cmd": [sys.executable, "collect_kin3.py"],
             "file": "지식iN_3부류.json",
             "why": "지식iN 탭 전체. kin.naver.com 을 1.2초 간격으로 부른다",
             "minutes": 3},
    "device": {"name": "기기별 진입가", "cmd": [sys.executable, "collect_device.py"],
               "file": "기기별_진입가.json",
               "why": "PC 와 모바일은 다른 경매다. 104개 중 63개가 30% 이상 갈린다",
               "minutes": 2},
    "perf": {"name": "광고 성과", "cmd": [sys.executable, "collect_perf.py"],
             # 🔴 여기가 `None` 이었다 (2026-08-28 발견). 그러면 아래 `status()`
             #    가 **키워드 워크북의 시각을 대신 보여준다** — 「광고 성과」 줄에
             #    남의 갱신 시각이 자기 것처럼 뜬다. 데모를 방금 새로 만들었는데
             #    화면은 이틀 전이라고 말하고 있었다.
             "file": "성과_추세.json",
             "why": "「성과」 탭. 지난달 실적을 회수한다 — 월초에 한 번",
             "minutes": 2},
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
DEFAULT_CONF = {"enabled": True, "time": "07:00",
                "tasks": ["support", "kin3", "device", "perf", "html"]}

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
_diag_cache: dict = {}   # {키: (시각, 결과)}
_pool_cache: dict = {}   # {(파일, mtime, cap): (rows_pool, sheets)}
_struct_cache: dict = {}  # {customer_id: (시각, 엔티티 목록)} — 내리기 이름 대조용
_cache_lock = threading.Lock()


def invalidate_ad_cache() -> None:
    """등록·내리기가 나간 뒤엔 계정 상태가 달라진다. 캐시를 버린다."""
    with _cache_lock:
        _diag_cache.clear()
        _struct_cache.clear()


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
    cur = load_conf()
    cur.update({k: v for k, v in c.items() if k in DEFAULT_CONF})
    CONF.parent.mkdir(parents=True, exist_ok=True)
    CONF.write_text(json.dumps(cur, ensure_ascii=False, indent=1), encoding="utf-8")
    return cur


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
            job["log"].append(f"[중단] {timeout}초를 넘겨 종료했습니다.")
            return 1
    return pr.wait()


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
            rc = _stream(TASKS[key]["cmd"], job)
            if rc != 0:
                job["log"].append(f"[오류] 종료코드 {rc}")
                job["state"] = "failed"
                return
            # 데이터가 바뀌었으면 HTML 도 다시 그려야 화면에 반영된다.
            if rebuild and key in ("keywords", "support", "kin3", "perf"):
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
                # 🔴 **순서대로, 하나씩 끝날 때까지 기다린다** (2026-08-26).
                #
                #    전에는 `run_task()` 를 2초 간격으로 던지기만 했다.
                #    `run_task` 는 스레드를 띄우고 바로 돌아오므로 세 작업이
                #    **동시에** 돌았고, 맨 뒤의 `html`(다시 그리기)이
                #    **앞 작업이 끝나기 전에** 화면을 그렸다 — 새 데이터를
                #    받아 놓고 낡은 화면을 내보내는 셈이다.
                #    게다가 `build_html.py` 가 둘 이상 겹쳐 돌 수 있었다.
                for t in c.get("tasks") or []:
                    if t not in TASKS:
                        continue
                    # 맨 뒤 `html` 이 한 번에 그리므로 개별 재빌드는 끈다.
                    run_task(t, rebuild=False)
                    상태 = _wait_task(t)
                    if 상태 != "done":
                        # 하나가 실패해도 나머지는 계속한다. 다만 로그에 남긴다.
                        _jobs.setdefault(t, {}).setdefault("log", []).append(
                            f"[자동 갱신] 상태 {상태} — 다음 작업으로 넘어갑니다")
        except Exception:                              # noqa: BLE001
            pass
        time.sleep(30)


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
                                           or adpush.month_ceiling()))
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
               "plan": {k: p[k] for k in ("rows", "skipped", "n", "month_cost",
                                          "한도초과", "요약")},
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

    threading.Thread(target=scheduler, daemon=True).start()
    # 무거운 조회를 미리 데운다. 첫 클릭이 12초 걸리지 않게.
    threading.Thread(target=warm_ad_cache, daemon=True).start()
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
