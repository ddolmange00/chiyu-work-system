#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""계획 화면 검사 — 규격 §7-5. headless 로만 연다(대표님 화면에 창을 띄우지 않는다).

검사: 375·390·768·1280 에서 가로 스크롤 0 · 콘솔 오류 0 · 외부 요청 0 · 문자 수 상한
     접은 상태와 전부 펼친 상태 둘 다. 마지막에 390·1280 스크린샷 1장씩.
실행: python scripts/viz/check_sosanggonginplan.py [docs 폴더] [--shots <폴더>]
      생성 = python scripts/viz/build_sosanggonginplan.py
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

WIDTHS = (375, 390, 768, 1280)
CHAR_BUDGET = 120_000


def main() -> int:
    argv, args = sys.argv[1:], []
    skip = False
    for i, a in enumerate(argv):  # `--shots <폴더>` 의 값은 폴더 인자가 아니다
        if skip:
            skip = False
            continue
        if a == "--shots":
            skip = True
        elif not a.startswith("--"):
            args.append(a)
    docs = Path(args[0] if args else Path(__file__).resolve().parents[2] / "docs").resolve()
    shots = (Path(sys.argv[sys.argv.index("--shots") + 1]).resolve()
             if "--shots" in sys.argv else docs / "_shots")
    shots.mkdir(parents=True, exist_ok=True)
    pages = sorted(docs.glob("sosanggonginplan*.html"))
    if not pages:
        print("계획 화면 없음:", docs)
        return 1

    fails: list[str] = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for f in pages:
            chars = len(f.read_text(encoding="utf-8"))
            mark = "OK " if chars <= CHAR_BUDGET else "초과"
            if chars > CHAR_BUDGET:
                fails.append(f"{f.name} 문자 수 {chars:,} > {CHAR_BUDGET:,}")
            print(f"[{mark}] {f.name} {chars:,}자")
            for w in WIDTHS:
                ctx = browser.new_context(viewport={"width": w, "height": 900})
                page = ctx.new_page()
                errs: list[str] = []
                ext: list[str] = []
                page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
                page.on("pageerror", lambda e: errs.append(str(e)))
                page.on("request", lambda r: ext.append(r.url) if not r.url.startswith("file:") else None)
                page.goto(f.as_uri(), wait_until="load")
                for state in ("접은 상태", "펼친 상태"):
                    if state == "펼친 상태":
                        page.evaluate(
                            "document.querySelectorAll('details').forEach(d=>d.open=true);"
                            "document.querySelectorAll('.fold').forEach(d=>d.classList.add('open'));"
                        )
                        page.wait_for_timeout(120)
                    m = page.evaluate(
                        "()=>({cw:document.documentElement.clientWidth,"
                        "sw:document.documentElement.scrollWidth,"
                        "bw:document.body.scrollWidth,"
                        "wide:[...document.querySelectorAll('*')].filter(e=>e.scrollWidth>e.clientWidth+1"
                        "&&getComputedStyle(e).overflowX==='visible').slice(0,3)"
                        ".map(e=>e.tagName+'.'+(e.className||'').toString().slice(0,40))})"
                    )
                    over = max(m["sw"], m["bw"]) - m["cw"]
                    if m["cw"] != w or over > 0:
                        fails.append(f"{f.name} {w}px {state}: clientWidth={m['cw']} 넘침={over} {m['wide']}")
                        print(f"    ✗ {w}px {state} clientWidth={m['cw']} 넘침={over}px {m['wide']}")
                    else:
                        print(f"    · {w}px {state} 넘침 0")
                if errs:
                    fails.append(f"{f.name} {w}px 콘솔 오류 {errs[:2]}")
                    print(f"    ✗ {w}px 콘솔 오류 {errs[:2]}")
                if ext:
                    fails.append(f"{f.name} {w}px 외부 요청 {ext[:2]}")
                    print(f"    ✗ {w}px 외부 요청 {ext[:2]}")
                if w in (390, 1280):
                    page.screenshot(path=str(shots / f"{f.stem}-{w}.png"), full_page=False)
                ctx.close()
        browser.close()

    print("\n=== 결과 ===")
    if fails:
        for line in fails:
            print("실패:", line)
        return 1
    print(f"전부 통과 — 화면 {len(pages)}장 × 폭 {len(WIDTHS)}개 × 접음/펼침. 스크린샷 {shots}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
