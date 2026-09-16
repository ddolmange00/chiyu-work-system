#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""docs/sosanggonginplan*.html 단일 생성 통로 (손으로 고치지 않는다 — 재생성만).

입력 (이 다섯 + git log 만 읽는다 — PROJECT_LAYOUT.md §7-1):
    STRATEGY.md · PLAN.md · aibrain/state/STATUS.md · CHANGELOG.md · docs/research/README.md
    + CHANGELOG 가 인용한 커밋 해시의 `git log -1 --format=%s --stat <hash>`

규격  = ~/aibrain/main/instructions/PROJECT_LAYOUT.md §7 (2026-09-16 개정판)
계약  = STRATEGY.md 파일 계약 (헤딩·표 머리글 고정)
문법  = ~/aibrain/domains/create/web/design-grammar.md
CSS   = docs/sosanggonginplan.html (2026-09-15 대비 실측본) 을 이 파일 안으로 옮겨 재사용

실행:
    python scripts/viz/build_sosanggonginplan.py                 # 정본 → docs/
    python scripts/viz/build_sosanggonginplan.py --root <dir> --out <dir>   # 시험용

출력은 결정적이다 — 같은 입력이면 같은 바이트가 나온다 (생성 시각은 HTML 에 넣지 않는다).
"""
from __future__ import annotations

import argparse
import html
import re
import subprocess
import sys
from pathlib import Path

SCRIPT_REPO = Path(__file__).resolve().parents[2]
STEM = "sosanggonginplan"
CHAR_BUDGET = 120_000
TITLE = "노무사 사무소 치유 업무 시스템 — 계획"

SOURCES = [
    ("STRATEGY.md", "목표 정본", "완성되면 어떻게 판단·행동하는가"),
    ("PLAN.md", "계획", "열린 작업만"),
    ("aibrain/state/STATUS.md", "커서", "현재·가동·다음·결정 대기"),
    ("CHANGELOG.md", "완료", "닫힌 항목 한 줄"),
    ("docs/research/README.md", "근거 색인", "조사·설계 원문"),
]

# 정본이 쓰는 상태 낱말 — 다섯 중 하나 (계약 §1·§2·§5·§6)
NOW_WORDS = ("목표대로", "다름", "없음", "만들고 안 씀", "미확인")
# 정답지에 안 붙는 파일의 성격 (계약 §6)
NATURE_WORDS = ("작업 도구", "시험 받침", "패키지 표시", "정답지에 없는 기능")
NOW_CLASS = {
    "목표대로": "done",
    "다름": "warn",
    "없음": "open",
    "만들고 안 씀": "warn",
    "미확인": "unk",
}


# ------------------------------------------------------------------ 원본 읽기


class Sources:
    """정본 다섯 파일. 없는 파일은 None 으로 남기고 화면에서 '없음' 으로 낸다."""

    def __init__(self, root: Path):
        self.root = root
        self.text: dict[str, str | None] = {}
        for rel, _label, _desc in SOURCES:
            path = root / rel
            try:
                self.text[rel] = path.read_text(encoding="utf-8")
            except OSError:
                self.text[rel] = None

    def get(self, rel: str) -> str | None:
        return self.text.get(rel)

    def abspath(self, rel: str) -> str:
        return (self.root / rel).as_posix()


def missing_block(src: Sources, rel: str, label: str, todo: str) -> str:
    return (
        '<div class="empty"><b>%s 없음 — <code>%s</code></b>'
        '<div class="k2">만들 절대경로: <code>%s</code></div>'
        '<div class="k2">먼저 할 일: %s</div></div>'
        % (esc(label), esc(rel), esc(src.abspath(rel)), esc(todo))
    )


def parse_fail(what: str, where: str, todo: str) -> str:
    return (
        '<div class="empty"><b>%s 없음 (절 파싱 실패)</b>'
        '<div class="k2">찾은 곳: <code>%s</code></div>'
        '<div class="k2">먼저 할 일: %s</div></div>' % (esc(what), esc(where), esc(todo))
    )


# ------------------------------------------------------------------ 마크다운


def esc(text: str) -> str:
    return html.escape(text or "", quote=False)


def attr(text: str) -> str:
    return html.escape(text or "", quote=True)


_CODE = re.compile(r"`([^`]+)`")
_MDLINK_ANY = re.compile(r"\[([^\]]+)\]\([^)]*\)")
_BOLD = re.compile(r"\*\*([^*]+)\*\*")


def md_inline(text: str) -> str:
    """셀·문단 1개분 인라인 마크다운 → HTML. 외부 요청 0 (링크는 본문 글자로 눕힌다)."""
    out = esc(text)
    stash: list[str] = []

    def keep(m: "re.Match[str]") -> str:
        stash.append(m.group(1))
        return "\x00%d\x00" % (len(stash) - 1)

    out = _CODE.sub(keep, out)
    out = _MDLINK_ANY.sub(r"\1", out)
    out = _BOLD.sub(r"<b>\1</b>", out)
    for i, code in enumerate(stash):
        out = out.replace("\x00%d\x00" % i, "<code>%s</code>" % code)
    return out


def split_row(line: str) -> list[str]:
    return [c.strip() for c in line.strip().strip("|").split("|")]


_SEP = re.compile(r"^\s*\|[\s:\-|]+\|\s*$")


def normalize(cells: list[str], width: int) -> list[str]:
    cells = list(cells)
    while len(cells) > width and cells and cells[-1] == "":
        cells.pop()
    if len(cells) > width:
        cells = cells[: width - 1] + [" ".join(cells[width - 1 :])]
    while len(cells) < width:
        cells.append("")
    return cells


def parse_tables(chunk: str) -> list[tuple[list[str], list[list[str]]]]:
    """(헤더, 행들) 목록. 헤더 행 + 구분 행 형식만 인정한다."""
    tables: list[tuple[list[str], list[list[str]]]] = []
    if not chunk:
        return tables
    lines = chunk.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.lstrip().startswith("|") and i + 1 < len(lines) and _SEP.match(lines[i + 1]):
            header = split_row(line)
            i += 2
            rows = []
            while i < len(lines) and lines[i].lstrip().startswith("|"):
                rows.append(normalize(split_row(lines[i]), len(header)))
                i += 1
            tables.append((header, rows))
        else:
            i += 1
    return tables


def col(header: list[str], *names: str) -> int:
    """머리글 이름으로 칸 번호를 찾는다. 계약이 이름을 고정하므로 이름으로만 찾는다."""
    for name in names:
        for i, h in enumerate(header):
            if h.strip().strip("*") == name:
                return i
    return -1


def cell(row: list[str], idx: int) -> str:
    return row[idx].strip() if 0 <= idx < len(row) else ""


def table_html(header: list[str], rows: list[list[str]], cls: str = "t",
               row_id=None, cell_fn=None) -> str:
    """좁은 폭에서 라벨-값 목록으로 접히므로 `data-h` 를 반드시 붙인다."""
    buf = ['<div class="tw"><table class="%s"><thead><tr>' % cls]
    buf.extend("<th>%s" % md_inline(h) for h in header)
    buf.append("</tr></thead><tbody>")
    for r_i, row in enumerate(rows):
        rid = row_id(r_i, row) if row_id else ""
        buf.append('<tr%s>' % (' id="%s"' % attr(rid) if rid else ""))
        for c_i, text in enumerate(row):
            head = header[c_i] if c_i < len(header) else ""
            body = cell_fn(r_i, c_i, text, head) if cell_fn else md_inline(text)
            buf.append('<td data-h="%s">%s' % (attr(head), body))
    buf.append("</tbody></table></div>")
    return "".join(buf)


def render_md(chunk: str, h_level: int = 4) -> str:
    """산문·목록·인용·표를 그대로 렌더한다. 줄이지 않는다."""
    if not chunk:
        return ""
    out: list[str] = []
    lines = chunk.splitlines()
    i = 0
    para: list[str] = []
    bullets: list[str] = []

    def flush_para():
        if para:
            out.append("<p>%s</p>" % md_inline(" ".join(para)))
            para.clear()

    def flush_bullets():
        if bullets:
            out.append("<ul>%s</ul>" % "".join("<li>%s</li>" % md_inline(b) for b in bullets))
            bullets.clear()

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        if stripped.startswith("|") and i + 1 < len(lines) and _SEP.match(lines[i + 1]):
            flush_para()
            flush_bullets()
            start = i
            i += 2
            while i < len(lines) and lines[i].lstrip().startswith("|"):
                i += 1
            tables = parse_tables("\n".join(lines[start:i]))
            for header, rows in tables:
                out.append(table_html(header, rows))
            continue
        if not stripped:
            flush_para()
            flush_bullets()
        elif stripped.startswith("#"):
            flush_para()
            flush_bullets()
            level = min(6, h_level + max(0, len(stripped) - len(stripped.lstrip("#")) - 2))
            out.append("<h%d>%s</h%d>" % (level, md_inline(stripped.lstrip("# ")), level))
        elif stripped.startswith(">"):
            flush_para()
            flush_bullets()
            out.append("<blockquote><p>%s</p></blockquote>" % md_inline(stripped.lstrip("> ")))
        elif stripped.startswith(("- ", "* ")):
            flush_para()
            bullets.append(stripped[2:])
        else:
            flush_bullets()
            para.append(stripped)
        i += 1
    flush_para()
    flush_bullets()
    return '<div class="prose">%s</div>' % "".join(out)


# ------------------------------------------------------------------ 절 자르기

_STRAT_H = re.compile(r"^(#{2,4})\s*§\s*([0-9]+(?:-[0-9]+)?)\s*\.?\s*(.*)$")
_PLAN_H = re.compile(r"^##\s+([0-9]+)\.\s*(.*)$")


def parse_strategy_sections(text: str | None) -> dict[str, dict]:
    """§0 · §0-1 · §2-0 … 을 절 번호로 연다. 계약이 헤딩 문자열을 고정한다."""
    out: dict[str, dict] = {}
    if not text:
        return out
    key = None
    buf: list[str] = []
    for line in text.splitlines():
        m = _STRAT_H.match(line)
        if m:
            if key is not None:
                out[key]["body"] = "\n".join(buf).strip("\n")
            key = m.group(2)
            out[key] = {"title": m.group(3).strip(), "body": ""}
            buf = []
        elif key is not None:
            buf.append(line)
    if key is not None:
        out[key]["body"] = "\n".join(buf).strip("\n")
    return out


def parse_plan_sections(text: str | None) -> list[dict]:
    out: list[dict] = []
    if not text:
        return out
    cur = None
    buf: list[str] = []
    for line in text.splitlines():
        m = _PLAN_H.match(line)
        if m:
            if cur is not None:
                cur["body"] = "\n".join(buf).strip("\n")
                out.append(cur)
            cur = {"num": m.group(1), "title": m.group(2).strip(), "body": ""}
            buf = []
        elif cur is not None:
            buf.append(line)
    if cur is not None:
        cur["body"] = "\n".join(buf).strip("\n")
        out.append(cur)
    return out


# ------------------------------------------------------------------ 상태 표기


def now_badge(word: str) -> str:
    """색만으로 상태를 전하지 않는다 — 점 + 글자를 같이 낸다."""
    word = (word or "").strip().strip("*")
    if not word:
        return '<span class="st"><i class="dot"></i>—</span>'
    kind = NOW_CLASS.get(word)
    if kind is None:
        kind = "unk" if word in NATURE_WORDS else "open"
    return '<span class="st st-%s"><i class="dot %s"></i>%s</span>' % (kind, kind, esc(word))


def tally(words) -> list[tuple[str, int]]:
    order = list(NOW_WORDS) + list(NATURE_WORDS)
    seen: dict[str, int] = {}
    for w in words:
        w = (w or "—").strip()
        seen[w] = seen.get(w, 0) + 1
    ranked = sorted(seen.items(), key=lambda kv: (order.index(kv[0]) if kv[0] in order else 99, kv[0]))
    return ranked


def kpis(items) -> str:
    cells = []
    for value, label, sub in items:
        cells.append(
            '<div class="kpi"><div class="k">%s</div><div class="v">%s%s</div></div>'
            % (esc(label), value, ("<small> %s</small>" % esc(sub)) if sub else "")
        )
    return '<div class="kpis">%s</div>' % "".join(cells)


def chips(items) -> str:
    if not items:
        return ""
    return '<div class="chips">%s</div>' % "".join(items)


def clip(text: str, limit: int) -> str:
    """SVG 글자는 줄바꿈이 없다 — 자를 때는 잘렸다고 표시한다 (전문은 아래 목록에)."""
    text = (text or "").strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def slug(text: str) -> str:
    out = re.sub(r"[^0-9A-Za-z가-힣]+", "-", text or "").strip("-")
    return out or "x"


# ------------------------------------------------------------------ 장 사이 링크
#
# 장이 쪼개질 수 있으므로 링크는 먼저 자리표(@@A:<앵커>@@)로 두고,
# 쪽 나누기가 끝난 뒤 앵커→파일 대조표로 실제 상대경로를 박는다.

_PLACE = re.compile(r"@@A:([^@]+)@@")


def href(anchor: str) -> str:
    return "@@A:%s@@" % anchor


def resolve_anchors(markup: str, amap: dict[str, str], fallback: str) -> str:
    def repl(m: "re.Match[str]") -> str:
        anchor = m.group(1)
        page = amap.get(anchor)
        if page is None:
            return "%s#%s" % (fallback, anchor)
        return "%s#%s" % (page, anchor)

    return _PLACE.sub(repl, markup)


_TAGSPLIT = re.compile(r"(<[^>]*>)")
# 이미 링크인 곳과 항목 자신의 ID 칸은 건드리지 않는다. 둘 다 중첩되지 않으므로 통째로 들어낸다.
_KEEPOUT = re.compile(r'<a\b[^>]*>.*?</a>|<span class="idk[^"]*">.*?</span>', re.S)


def link_ids(markup: str, ids: list[str]) -> str:
    """본문에 나온 작업 ID·규칙 ID 를 그 항목 자리로 잇는다."""
    if not ids:
        return markup
    pat = re.compile(
        r"(?<![0-9A-Za-z_-])(%s)(?![0-9A-Za-z_-])"
        % "|".join(re.escape(i) for i in sorted(set(ids), key=len, reverse=True))
    )
    rule = re.compile(r"^R\d+$")
    stash: list[str] = []

    def keep(m: "re.Match[str]") -> str:
        stash.append(m.group(0))
        return "\x01%d\x01" % (len(stash) - 1)

    def jump(m: "re.Match[str]") -> str:
        word = m.group(1)
        return '<a class="idl" href="%s">%s</a>' % (
            href(word if rule.match(word) else "id-" + word), word)

    held = _KEEPOUT.sub(keep, markup)
    out = []
    for part in _TAGSPLIT.split(held):
        out.append(part if part.startswith("<") else pat.sub(jump, part))
    text = "".join(out)
    for i, kept in enumerate(stash):
        text = text.replace("\x01%d\x01" % i, kept)
    return text


# ------------------------------------------------------------------ 정본 읽기: PLAN


class PlanData:
    """PLAN.md — 슬라이스 표(진행률) · 큰 계획 BP · 열린 항목 · 결정 대기."""

    def __init__(self, src: Sources):
        self.src = src
        self.text = src.get("PLAN.md")
        self.sections = parse_plan_sections(self.text)
        self.slices: tuple[list[str], list[list[str]]] | None = None
        self.slice_status = -1
        self.bp: tuple[list[str], list[list[str]]] | None = None
        self.bp_prose = ""
        self.open_groups: list[tuple[str, str, list[str], list[list[str]]]] = []
        self.wait_groups: list[tuple[str, str, list[str], list[list[str]]]] = []
        self.ids: list[str] = []
        self._load()

    def _load(self):
        for sec in self.sections:
            tables = parse_tables(sec["body"])
            title = sec["title"]
            if sec["num"] == "0":
                self.bp_prose = sec["body"].split("|")[0]
                if tables:
                    self.bp = tables[0]
            elif sec["num"] == "1" or "슬라이스" in title:
                if tables:
                    self.slices = tables[0]
                    self.slice_status = col(tables[0][0], "상태")
            elif tables:
                header, rows = tables[0]
                bucket = self.wait_groups if "결정 대기" in title else self.open_groups
                bucket.append((sec["num"], title, header, rows))
        for header, rows in ([self.bp] if self.bp else []) + [
            (h, r) for _n, _t, h, r in self.open_groups + self.wait_groups
        ]:
            idx = col(header, "ID", "#")
            if idx < 0:
                continue
            for row in rows:
                value = cell(row, idx).strip("*` ")
                if re.match(r"^[A-Z][A-Z0-9]*-[0-9]+$", value):
                    self.ids.append(value)

    # 진행률 = PLAN §1 완료 행 ÷ 전체 행 (다른 식 금지 — PROJECT_LAYOUT §7-1)
    def progress(self):
        if not self.slices or self.slice_status < 0:
            return None
        header, rows = self.slices
        total = len(rows)
        done = [r for r in rows if cell(r, self.slice_status).strip("*` ").startswith("완료")]
        return {"total": total, "done": len(done), "rows": done, "header": header}

    def open_count(self) -> int:
        return sum(len(rows) for _n, _t, _h, rows in self.open_groups)

    def wait_count(self) -> int:
        return sum(len(rows) for _n, _t, _h, rows in self.wait_groups)


# ------------------------------------------------------------------ 정본 읽기: STRATEGY


class StrategyData:
    """STRATEGY.md — 계약이 고정한 헤딩·표 머리글로만 읽는다."""

    def __init__(self, src: Sources):
        self.src = src
        self.text = src.get("STRATEGY.md")
        self.sec = parse_strategy_sections(self.text)
        self.head_quote = self._head_quote()

    def _head_quote(self) -> list[str]:
        if not self.text:
            return []
        out = []
        for line in self.text.splitlines():
            if line.startswith(">"):
                out.append(line.lstrip("> ").strip())
            elif out and not line.strip():
                break
        return out

    def body(self, key: str) -> str:
        return self.sec.get(key, {}).get("body", "")

    def title(self, key: str) -> str:
        return self.sec.get(key, {}).get("title", "")

    def table(self, key: str, *must: str):
        """그 절의 첫 표. 계약이 정한 머리글 칸이 없으면 실패로 돌려보낸다."""
        for header, rows in parse_tables(self.body(key)):
            if all(col(header, m) >= 0 for m in must):
                return header, rows
        return None

    # ---- §1 파이프라인 9단
    def stages(self):
        got = self.table("1", "단", "단 이름", "지금")
        if not got:
            return None
        header, rows = got
        i_n, i_name = col(header, "단"), col(header, "단 이름")
        i_goal, i_done = col(header, "한 줄 목표"), col(header, "완성 기준")
        i_bp, i_now, i_ev = col(header, "귀속 BP"), col(header, "지금"), col(header, "근거")
        stages = []
        for row in rows:
            num = cell(row, i_n).strip("*` ")
            stages.append(
                {
                    "n": num,
                    "name": cell(row, i_name),
                    "goal": cell(row, i_goal),
                    "done": cell(row, i_done),
                    "bp": cell(row, i_bp),
                    "now": cell(row, i_now).strip("*` "),
                    "ev": cell(row, i_ev),
                    "header": header,
                    "row": row,
                }
            )
        return stages

    # ---- §2-<단> 세부
    def leaves(self, stage_n: str):
        key = "2-%s" % stage_n
        if key not in self.sec:
            return None, "STRATEGY.md 헤딩 “§%s.”" % key
        got = self.table(key, "세부", "목표", "판정 조건")
        if not got:
            return None, "STRATEGY.md §%s 의 세부 표" % key
        header, rows = got
        idx = {name: col(header, name) for name in
               ("세부", "목표", "자료", "처리", "판정 조건", "왜 이렇게", "아직 안 정한 것", "지금", "근거")}
        leaves = []
        for row in rows:
            leaves.append({k: cell(row, i) for k, i in idx.items()})
        return leaves, key

    # ---- §5 업무 규칙
    def rules(self):
        got = self.table("5", "규칙 ID", "귀속 단")
        if not got:
            return None
        header, rows = got
        idx = {name: col(header, name) for name in
               ("규칙 ID", "무엇을 보장하나", "언제 발동", "수치·기한", "귀속 단", "지금", "근거")}
        return header, [{k: cell(row, i) for k, i in idx.items()} for row in rows]

    # ---- §6 코드 지도
    def codemap(self):
        got = self.table("6", "경로", "귀속", "판정")
        if not got:
            return None
        header, rows = got
        idx = {name: col(header, name) for name in ("경로", "무엇을 하나", "귀속", "판정", "근거")}
        return header, [{k: cell(row, i) for k, i in idx.items()} for row in rows]


# ------------------------------------------------------------------ 커서 (STATUS)

_CURSOR_KEYS = ("현재", "가동", "다음", "결정 대기")


def cursor_lines(text: str | None) -> list[tuple[str, str]]:
    """커서 네 줄을 원문 그대로 뽑는다 (요약하지 않는다)."""
    if not text:
        return []
    out = []
    for line in text.splitlines():
        m = re.match(r"^-\s*\*\*(.+?)\*\*\s*:\s*(.*)$", line.strip())
        if m and m.group(1).strip() in _CURSOR_KEYS:
            out.append((m.group(1).strip(), m.group(2).strip()))
    return out


# ------------------------------------------------------------------ git (CHANGELOG 인용 해시)

_HASH = re.compile(r"`([0-9a-f]{7,10})`")
GIT_FILE_CAP = 15


def git_commit(repo: Path, hash_: str):
    try:
        raw = subprocess.run(
            ["git", "-C", str(repo), "log", "-1", "--format=%s", "--stat", hash_],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if raw.returncode != 0 or not raw.stdout.strip():
        return None
    lines = [l for l in raw.stdout.splitlines() if l.strip()]
    subject = lines[0] if lines else ""
    files = []
    for line in lines[1:]:
        m = re.match(r"^\s*(\S.*?)\s+\|\s+\d+", line)
        if m:
            files.append(m.group(1))
    return {"subject": subject, "files": files}


# ------------------------------------------------------------------ 절 만들기


class Build:
    def __init__(self, src: Sources, repo: Path):
        self.src = src
        self.repo = repo
        self.plan = PlanData(src)
        self.strat = StrategyData(src)
        self.cursor = cursor_lines(src.get("aibrain/state/STATUS.md"))
        self.stages = self.strat.stages()
        self.rules = self.strat.rules()
        self.code = self.strat.codemap()
        self.git_calls = 0
        self.notes: list[str] = []
        self.link_pool = list(self.plan.ids)
        if self.rules:
            self.link_pool += [r["규칙 ID"].strip("*` ") for r in self.rules[1]]

    # ---------------------------------------------------------- 공통 조각
    def strategy_missing(self, todo: str) -> str:
        return missing_block(self.src, "STRATEGY.md", "목표 정본", todo)

    # ---------------------------------------------------------- 절 1 지금
    def section_now(self):
        parts = ['<section id="s1"><div class="eyebrow">절 1</div><h2>지금 — 어디까지 왔나</h2>']
        prog = self.plan.progress()
        if prog:
            pct = round(prog["done"] * 100 / prog["total"]) if prog["total"] else 0
            bar = ('<div class="pbar"><i style="width:%d%%"></i></div>' % pct)
            val = '<span class="num">%d/%d</span> %s' % (prog["done"], prog["total"], bar)
        else:
            val = "—"
        stage_done = sum(1 for s in (self.stages or []) if s["now"] == "목표대로")
        rule_rows = self.rules[1] if self.rules else []
        rule_done = sum(1 for r in rule_rows if r["지금"].strip("*` ") == "목표대로")
        parts.append(
            kpis([
                (val, "진행률 — 슬라이스 완료 ÷ 전체", ""),
                ('<span class="num">%d</span>' % self.plan.open_count(), "열린 항목", "건"),
                ('<span class="num">%d</span>' % self.plan.wait_count(), "대표님 결정 대기", "건"),
                ('<span class="num">%d/%d</span>' % (stage_done, len(self.stages or [])), "9단 중 목표대로", ""),
                ('<span class="num">%d/%d</span>' % (rule_done, len(rule_rows)), "업무 규칙 중 목표대로", ""),
            ])
        )
        if prog:
            names = ", ".join(
                (cell(r, 0) + " " + cell(r, 1)).replace("`", "").replace("**", "")
                for r in prog["rows"]) or "—"
            parts.append(
                '<p class="note">진행률 식 = <code>PLAN.md</code> 슬라이스 표의 <b>완료 행 ÷ 전체 행</b> '
                "(다른 식을 쓰지 않는다). 완료로 센 행: %s. 전체 %d행. 세부 = <a href=\"%s\">계획 장</a>.</p>"
                % (esc(names), prog["total"], href("s5"))
            )
        else:
            parts.append(
                parse_fail(
                    "진행률",
                    "PLAN.md 「## 1. 슬라이스 표」의 `상태` 칸",
                    "슬라이스 표에 `상태` 머리글 칸을 두고 완료 행을 `완료` 로 적는다.",
                )
            )
        parts.append('<h3>커서 — <code>aibrain/state/STATUS.md</code> 원문 그대로</h3>')
        if self.cursor:
            rows = "".join(
                '<div class="cur"><div class="k">%s</div><div class="v">%s</div></div>'
                % (esc(k), md_inline(v)) for k, v in self.cursor
            )
            parts.append('<div class="box">%s</div>' % rows)
            miss = [k for k in _CURSOR_KEYS if k not in dict(self.cursor)]
            if miss:
                parts.append(
                    '<p class="note">커서 네 줄 중 %s 줄이 없다 — <code>%s</code> 에 <b>%s</b> 줄을 둔다.</p>'
                    % (esc(", ".join(miss)), esc(self.src.abspath("aibrain/state/STATUS.md")), esc(" · ".join(miss)))
                )
        elif self.src.get("aibrain/state/STATUS.md") is None:
            parts.append(missing_block(self.src, "aibrain/state/STATUS.md", "커서",
                                       "`## 커서` 아래 `- **현재**:` `- **가동**:` `- **다음**:` `- **결정 대기**:` 네 줄을 둔다."))
        else:
            parts.append(parse_fail("커서 네 줄", "aibrain/state/STATUS.md",
                                    "`- **현재**: …` 형식 네 줄로 적는다."))
        parts.append("</section>")
        return "".join(parts), (1 if prog else 0) + len(self.cursor)

    # ---------------------------------------------------------- 절 2 완성 목표
    def section_goal(self):
        parts = ['<section id="s2"><div class="eyebrow">절 2</div><h2>완성 목표 — 무엇이 되면 끝인가</h2>']
        if self.strat.text is None:
            parts.append(self.strategy_missing(
                "계약(`STRATEGY_CONTRACT.md`)대로 `§0-1 한 줄 목표`·`§0-2 판정식` 부터 적는다."))
            parts.append("</section>")
            return "".join(parts), 0
        items = 0
        one = self.strat.body("0-1")
        quote = [l.lstrip("> ").strip() for l in one.splitlines() if l.strip().startswith(">")]
        if quote:
            parts.append('<blockquote class="goal"><p>%s</p></blockquote>' % md_inline(" ".join(quote)))
            items += 1
        else:
            parts.append(parse_fail("한 줄 목표", "STRATEGY.md §0-1",
                                    "`### §0-1. 한 줄 목표` 아래 인용문 한 문단을 둔다."))
        got = self.strat.table("0-2", "축", "판정 조건")
        if got:
            header, rows = got
            parts.append('<h3>판정식 — 이 축이 전부 서면 끝이다</h3>')
            parts.append(table_html(header, rows))
            items += len(rows)
        else:
            parts.append(parse_fail("판정식", "STRATEGY.md §0-2",
                                    "`| # | 축 | 판정 조건 | 근거 |` 표를 둔다."))
        if self.strat.head_quote:
            parts.append('<h3>정본 머리 — 성격·채택·개정 절차·표기 규약</h3>')
            parts.append('<div class="box pad prose">%s</div>'
                         % "".join("<p>%s</p>" % md_inline(l) for l in self.strat.head_quote))
        parts.append("</section>")
        return "".join(parts), items

    # ---------------------------------------------------------- 절 3 파이프라인 (드릴다운)
    def stage_rules(self, n: str):
        if not self.rules:
            return []
        return [r for r in self.rules[1] if r["귀속 단"].strip("*` ") == n]

    def leaf_files(self, n: str, leaf: str):
        if not self.code:
            return []
        want = "%s-%s" % (n, leaf)
        return [r for r in self.code[1] if r["귀속"].strip("*` ") == want]

    def stage_files(self, n: str):
        if not self.code:
            return []
        return [r for r in self.code[1] if r["귀속"].strip("*` ").startswith("%s-" % n)]

    def leaf_diagram(self, stage, leaves):
        """그 단의 세부 다이어그램 — 세부를 누르면 3층(판정 조건)으로 내려간다."""
        per_row, bw, bh, gx, gy = 3, 200, 62, 24, 34
        rows = (len(leaves) + per_row - 1) // per_row
        width = per_row * bw + (per_row - 1) * gx
        height = rows * bh + (rows - 1) * gy + 8
        mid = "ar-%s" % stage["n"]
        out = ['<svg class="dg" viewBox="0 0 %d %d" role="img" aria-label="%s단 세부 흐름">'
               % (width, height, esc(stage["n"]))]
        out.append(
            '<defs><marker id="%s" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" '
            'orient="auto"><path d="M0 0 L8 4 L0 8 z" class="ah"/></marker></defs>' % esc(mid)
        )
        for i, leaf in enumerate(leaves):
            r, c = divmod(i, per_row)
            x, y = c * (bw + gx), r * (bh + gy)
            out.append('<a class="nd" href="%s"><rect x="%d" y="%d" width="%d" height="%d" rx="8"/>'
                       % (href("leaf-%s-%d" % (stage["n"], i)), x, y, bw, bh))
            out.append('<text x="%d" y="%d" class="dl">%s</text>'
                       % (x + 12, y + 26, esc(clip(leaf["세부"] or "—", 15))))
            out.append('<text x="%d" y="%d" class="dm">%s</text>'
                       % (x + 12, y + 46, esc(clip(leaf["지금"] or "—", 18))))
            out.append("</a>")
            if i + 1 < len(leaves):
                if c + 1 < per_row:
                    out.append('<line x1="%d" y1="%d" x2="%d" y2="%d" class="ln" marker-end="url(#%s)"/>'
                               % (x + bw + 3, y + bh / 2, x + bw + gx - 5, y + bh / 2, mid))
                else:
                    out.append('<polyline points="%d,%d %d,%d %d,%d %d,%d" class="ln" marker-end="url(#%s)"/>'
                               % (x + bw / 2, y + bh + 3, x + bw / 2, y + bh + gy / 2,
                                  bw / 2, y + bh + gy / 2, bw / 2, y + bh + gy - 5, mid))
        out.append("</svg>")
        return '<div class="sc">%s</div>' % "".join(out)

    def leaf_panel(self, stage, leaves, i):
        leaf = leaves[i]
        n = stage["n"]
        bc = ('<nav class="bc" aria-label="빵부스러기"><a href="%s">파이프라인 9단</a>'
              '<span>›</span><a href="%s">%s단 %s</a><span>›</span><b>%s</b></nav>'
              % (href("s3"), href("stage-%s" % n), esc(n), esc(stage["name"]), esc(leaf["세부"] or "—")))
        kv = []
        for key in ("목표", "자료", "처리", "판정 조건", "왜 이렇게", "아직 안 정한 것"):
            value = leaf.get(key) or "—"
            kv.append('<div class="kv"><div class="k">%s</div><div class="v">%s</div></div>'
                      % (esc(key), md_inline(value)))
        files = self.leaf_files(n, leaf["세부"])
        rules = self.stage_rules(n)
        # 세부까지 갈린 귀속이 없으면 "0개"로 내지 않는다 — 코드가 없다는 뜻이 아니라
        # 정본 §6 의 귀속이 단 단위로만 적혀 있다는 뜻이다(2026-09-16 실측: 375행 전부 단 단위).
        if files:
            ftally = " · ".join("%s %d" % (w, c) for w, c in tally([f["판정"] for f in files]))
            cross_now = ("코드 지도에서 이 세부에 붙은 파일 <b>%d</b>개 — %s."
                         % (len(files), esc(ftally or "판정 없음")))
        else:
            sfiles = self.stage_files(n)
            stally = " · ".join("%s %d" % (w, c) for w, c in tally([f["판정"] for f in sfiles]))
            cross_now = ("이 세부까지 갈린 파일은 정본에 없다 — 귀속이 <b>%s단</b> 단위로만 적혀 있어 "
                         "단 전체 <b>%d</b>개로 센다(%s). 세부로 가르려면 정본 §6 귀속 칸을 "
                         "<code>%s-&lt;세부&gt;</code> 로 적는다."
                         % (esc(n), len(sfiles), esc(stally or "판정 없음"), esc(n)))
        cross = [
            '<div class="kv"><div class="k">지금</div><div class="v">%s</div></div>' % now_badge(leaf["지금"]),
            '<div class="kv"><div class="k">지금 대조</div><div class="v">%s 근거 = %s</div></div>'
            % (cross_now, md_inline(leaf.get("근거") or "—")),
        ]
        links = ['<a class="chip" href="%s">코드 지도 → %s단</a>' % (href("grp-code-%s" % n), esc(n))]
        links += ['<a class="chip" href="%s">%s</a>' % (href(r["규칙 ID"].strip("*` ")), esc(r["규칙 ID"].strip("*` ")))
                  for r in rules[:12]]
        return ('<div class="lv3" id="leaf-%s-%d" hidden>%s<h4>%s</h4>%s%s%s</div>'
                % (esc(n), i, bc, esc(leaf["세부"] or "—"), "".join(kv), "".join(cross), chips(links)))

    def stage_dialog(self, stage):
        n = stage["n"]
        leaves, where = self.strat.leaves(n)
        head = ('<div class="dlgh"><b id="dt-%s">%s단 · %s</b>'
                '<button type="button" class="x" data-close aria-label="닫기">×</button></div>'
                % (esc(n), esc(n), esc(stage["name"])))
        lv2 = ['<div class="lv2">',
               '<nav class="bc" aria-label="빵부스러기"><a href="%s">파이프라인 9단</a><span>›</span><b>%s단 %s</b></nav>'
               % (href("s3"), esc(n), esc(stage["name"]))]
        for key, value in (("한 줄 목표", stage["goal"]), ("완성 기준", stage["done"]),
                           ("귀속 BP", stage["bp"]), ("근거", stage["ev"])):
            lv2.append('<div class="kv"><div class="k">%s</div><div class="v">%s</div></div>'
                       % (esc(key), md_inline(value or "—")))
        lv2.append('<div class="kv"><div class="k">지금</div><div class="v">%s</div></div>' % now_badge(stage["now"]))
        panels = []
        if leaves is None:
            lv2.append(parse_fail("%s단 세부" % n, where,
                                  "`### §2-%s.` 절과 `| 세부 | 목표 | 자료 | 처리 | 판정 조건 | 왜 이렇게 | "
                                  "아직 안 정한 것 | 지금 | 근거 |` 표를 둔다." % n))
            filled = 0
        else:
            lv2.append('<h4>세부 %d개 — 누르면 판정 조건까지 내려간다</h4>' % len(leaves))
            lv2.append(self.leaf_diagram(stage, leaves))
            lv2.append('<ul class="lf">%s</ul>' % "".join(
                '<li><a href="%s">%s</a> <em>%s</em></li>'
                % (href("leaf-%s-%d" % (n, i)), esc(l["세부"] or "—"), esc(l["판정 조건"] or "—"))
                for i, l in enumerate(leaves)))
            panels = [self.leaf_panel(stage, leaves, i) for i in range(len(leaves))]
            filled = len(leaves)
        rules = self.stage_rules(n)
        files = self.stage_files(n)
        jump = []
        if rules:
            jump.append('<a class="chip" href="%s">업무 규칙 %d개</a>' % (href("grp-rule-%s" % n), len(rules)))
        if files:
            jump.append('<a class="chip" href="%s">코드 지도 %d개</a>' % (href("grp-code-%s" % n), len(files)))
        lv2.append(chips(jump))
        lv2.append("</div>")
        return ('<dialog class="stage" id="stage-%s" aria-labelledby="dt-%s">%s<div class="dlgb">%s%s</div></dialog>'
                % (esc(n), esc(n), head, "".join(lv2), "".join(panels))), filled

    def pipeline_groups(self):
        """머리 = 사다리(9단) · 묶음 = 단별 드릴다운. 쪽이 갈려도 앵커 대조표가 단을 찾아간다."""
        parts = ['<section id="s3"><div class="eyebrow">절 3</div>'
                 '<h2>큰 그림 — 업무 파이프라인 9단</h2>'
                 '<p class="lead">여기 적힌 것은 <b>목표</b>다. 지금 코드가 하는 일이 아니라 사무소가 무엇을 '
                 '어떻게 판단·행동해야 하는가이고, 코드는 이 기준에 대조해 표시한다. '
                 '단을 누르면 그 단의 세부, 세부를 누르면 판정 조건까지 내려간다. 되돌아가기는 빵부스러기, 닫기는 Esc.</p>']
        if self.strat.text is None:
            parts.append(self.strategy_missing("계약대로 `## §1. 업무 파이프라인 9단` 표부터 적는다."))
            return "".join(parts), [], 0
        if not self.stages:
            parts.append(parse_fail("업무 파이프라인 9단", "STRATEGY.md §1",
                                    "`| 단 | 단 이름 | 한 줄 목표 | 완성 기준 | 귀속 BP | 지금 | 근거 |` 표를 둔다."))
            return "".join(parts), [], 0
        parts.append('<div class="legend">%s</div>' % "".join(
            '<span class="st st-%s"><i class="dot %s"></i>%s</span>' % (NOW_CLASS[w], NOW_CLASS[w], w)
            for w in NOW_WORDS))
        ladder = []
        for stage in self.stages:
            leaves, _w = self.strat.leaves(stage["n"])
            ladder.append(
                '<a class="step" href="%s"><span class="n num">%s</span>'
                '<span class="tx"><b>%s</b><em>%s</em></span>'
                '<span class="rt">%s<span class="k2">세부 %s</span></span></a>'
                % (href("stage-%s" % stage["n"]), esc(stage["n"]), esc(stage["name"]),
                   esc(stage["goal"]), now_badge(stage["now"]),
                   ("%d" % len(leaves)) if leaves else "없음")
            )
        parts.append('<div class="lad">%s</div>' % "".join(ladder))
        parts.append('<h3>단 전량 — 완성 기준과 근거</h3>')
        header, _rows = self.strat.table("1", "단", "단 이름", "지금")
        rows = [s["row"] for s in self.stages]
        i_now = col(header, "지금")
        parts.append(table_html(
            header, rows, cls="t",
            row_id=lambda i, r: "stage-row-%s" % cell(r, 0).strip("*` "),
            cell_fn=lambda i, c, t, h: now_badge(t) if c == i_now else md_inline(t),
        ))
        groups = []
        filled = 0
        for stage in self.stages:
            dlg, f = self.stage_dialog(stage)
            groups.append((dlg, f))
            filled += f
        return "".join(parts), groups, filled + len(self.stages)

    # ---------------------------------------------------------- 절 4 전략 (§5 전량)
    def strategy_groups(self):
        """업무 규칙 전량을 귀속 단으로 묶는다. 줄이지 않는다."""
        head_parts = ['<section id="s4"><div class="eyebrow">절 4</div><h2>전략 — 업무 규칙 전량</h2>'
                      '<p class="lead">목표 정본 §5 를 <b>한 줄도 줄이지 않고</b> 귀속 단으로 묶어 옮긴 것이다. '
                      '규칙 하나하나가 앵커라 다른 장에서 바로 걸린다.</p>']
        if self.strat.text is None:
            return head_parts[0] + self.strategy_missing("계약대로 `## §5. 업무 규칙 전량` 표를 적는다."), [], 0
        if not self.rules:
            return (head_parts[0] + parse_fail(
                "업무 규칙 전량", "STRATEGY.md §5",
                "`| 규칙 ID | 무엇을 보장하나 | 언제 발동 | 수치·기한 | 귀속 단 | 지금 | 근거 |` 표를 둔다."), [], 0)
        header, rules = self.rules
        head_parts.append('<div class="legend">%s</div>' % "".join(
            '<span class="st st-%s"><i class="dot %s"></i>%s %d</span>'
            % (NOW_CLASS.get(w, "open"), NOW_CLASS.get(w, "open"), w, c) for w, c in tally(r["지금"] for r in rules)))
        head_parts.append('<div class="qbox"><label for="q4">규칙 찾기</label>'
                          '<input id="q4" class="q" type="search" placeholder="낱말로 거르기" autocomplete="off">'
                          '<span class="qn" id="qn4"></span></div>')
        stage_name = {s["n"]: s["name"] for s in (self.stages or [])}
        order: list[str] = []
        buckets: dict[str, list[dict]] = {}
        for rule in rules:
            key = rule["귀속 단"].strip("*` ") or "—"
            if key not in buckets:
                buckets[key] = []
                order.append(key)
            buckets[key].append(rule)
        order.sort(key=lambda k: (k == "—", k))
        groups = []
        for key in order:
            items = buckets[key]
            label = "%s단 · %s" % (key, stage_name.get(key, "정본 §1 에 없는 단")) if key != "—" else "귀속 단 없음"
            body = []
            for rule in items:
                rid = rule["규칙 ID"].strip("*` ")
                kv = "".join(
                    '<div class="kv"><div class="k">%s</div><div class="v">%s</div></div>' % (esc(k), md_inline(rule[k]))
                    for k in ("무엇을 보장하나", "언제 발동", "수치·기한", "근거") if rule.get(k))
                body.append(
                    '<article class="rule" id="%s"><div class="rh"><span class="idk num">%s</span>%s</div>%s</article>'
                    % (attr(rid), esc(rid), now_badge(rule["지금"]), kv))
            groups.append((
                '<details class="grp" id="grp-rule-%s" open><summary><b>%s</b><em>규칙 %d</em></summary>'
                '<div class="grpb">%s</div></details>' % (attr(key), esc(label), len(items), "".join(body)),
                len(items),
            ))
        return "".join(head_parts), groups, len(rules)

    # ---------------------------------------------------------- 절 5 계획
    def plan_groups(self):
        head = ['<section id="s5"><div class="eyebrow">절 5</div><h2>계획 — 슬라이스·열린 항목·결정 대기</h2>']
        if self.plan.text is None:
            return (head[0] + missing_block(self.src, "PLAN.md", "계획",
                                            "`## 1. 슬라이스 표` 와 ID 표를 둔다."), [], 0)
        prog = self.plan.progress()
        if prog:
            pct = round(prog["done"] * 100 / prog["total"]) if prog["total"] else 0
            head.append('<p class="lead">진행률 <b class="num">%d/%d</b> (완료 행 ÷ 전체 행) '
                        '<span class="pbar"><i style="width:%d%%"></i></span> · 열린 항목 <b class="num">%d</b>건 · '
                        '결정 대기 <b class="num">%d</b>건. 항목마다 앵커가 있어 다른 장에서 바로 걸린다.</p>'
                        % (prog["done"], prog["total"], pct, self.plan.open_count(), self.plan.wait_count()))
        groups: list[tuple[str, int]] = []
        items = 0
        if self.plan.slices:
            header, rows = self.plan.slices
            i_st = self.plan.slice_status
            groups.append((
                '<details class="grp" id="grp-slice" open><summary><b>슬라이스 — 어느 단계가 진행 중인가</b>'
                '<em>%d행</em></summary><div class="grpb">%s</div></details>'
                % (len(rows), table_html(header, rows, row_id=lambda i, r: "id-" + cell(r, 0).strip("*` "),
                                         cell_fn=lambda i, c, t, h: slice_badge(t) if c == i_st else md_inline(t))),
                len(rows)))
            items += len(rows)
        else:
            groups.append((parse_fail("슬라이스 표", "PLAN.md ## 1.",
                                      "`| # | 슬라이스 | 상태 | 내용 | 승인·전제 |` 표를 둔다."), 0))
        if self.plan.bp:
            header, rows = self.plan.bp
            groups.append((
                '<details class="grp" id="grp-bp"><summary><b>큰 계획 — 무엇을 만들면 끝인가</b><em>%d개</em></summary>'
                '<div class="grpb">%s%s</div></details>'
                % (len(rows), render_md(self.plan.bp_prose),
                   table_html(header, rows, row_id=lambda i, r: "id-" + cell(r, 0).strip("*` "))),
                len(rows)))
            items += len(rows)
        for num, title, header, rows in self.plan.open_groups:
            i_st = col(header, "상태")
            groups.append((
                '<details class="grp" id="grp-plan-%s" open><summary><b>%s</b><em>%d건</em></summary>'
                '<div class="grpb">%s</div></details>'
                % (attr(num), esc(title), len(rows),
                   table_html(header, rows, row_id=lambda i, r: "id-" + cell(r, 0).strip("*` "),
                              cell_fn=(lambda ist: lambda i, c, t, h:
                                       ('<span class="idk num">%s</span>' % esc(t.strip("*` "))) if c == 0
                                       else (slice_badge(t) if c == ist else md_inline(t)))(i_st))),
                len(rows)))
            items += len(rows)
        # 트랙 B·C 는 계획 장에 둔다 (lead 지시)
        for key, label, must in (("3", "트랙 B — 공모전 (기한 고정)", ("제출물", "기한")),
                                 ("4", "트랙 C — 인계", ("단계", "판정 조건"))):
            if self.strat.text is None:
                continue
            got = self.strat.table(key, *must)
            if got:
                header, rows = got
                i_now = col(header, "지금")
                groups.append((
                    '<details class="grp" id="grp-track-%s" open><summary><b>%s</b><em>%d건</em></summary>'
                    '<div class="grpb">%s</div></details>'
                    % (key, esc(label), len(rows),
                       table_html(header, rows,
                                  cell_fn=(lambda inow: lambda i, c, t, h:
                                           now_badge(t) if c == inow else md_inline(t))(i_now))),
                    len(rows)))
                items += len(rows)
            else:
                groups.append((parse_fail(label, "STRATEGY.md §%s" % key,
                                          "계약이 정한 머리글 칸으로 표를 둔다."), 0))
        wait_body = []
        wait_n = 0
        for num, title, header, rows in self.plan.wait_groups:
            wait_body.append("<h4>%s</h4>" % esc(title))
            wait_body.append(table_html(header, rows, row_id=lambda i, r: "id-" + cell(r, 0).strip("*` ")))
            wait_n += len(rows)
        if self.strat.text is not None:
            got = self.strat.table("0-3", "쟁점", "권장")
            if got:
                header, rows = got
                wait_body.append("<h4>목표 정본 §0-3 — 절이 막혀 있는 쟁점</h4>")
                wait_body.append(table_html(header, rows))
                wait_n += len(rows)
        if wait_body:
            groups.append((
                '<details class="grp" id="grp-wait" open><summary><b>결정 대기 — 대표님</b><em>%d건</em></summary>'
                '<div class="grpb">%s</div></details>' % (wait_n, "".join(wait_body)), wait_n))
            items += wait_n
        return "".join(head), groups, items

    # ---------------------------------------------------------- 절 6 완성된 사항
    def done_groups(self):
        head = ['<section id="s6"><div class="eyebrow">절 6</div><h2>완성된 사항</h2>'
                '<p class="lead"><code>CHANGELOG.md</code> 한 줄 기록이 원본이다. 줄에 근거 커밋 해시가 '
                '적혀 있으면 <code>git log</code> 로 제목과 바뀐 파일을 펼친다.</p>']
        text = self.src.get("CHANGELOG.md")
        if text is None:
            return (head[0] + missing_block(self.src, "CHANGELOG.md", "완료 기록",
                                            "닫힌 항목을 한 줄씩 적고 근거 커밋 해시를 백틱으로 인용한다."), [], 0)
        groups: list[tuple[str, int]] = []
        items = 0
        cur_title = None
        cur: list[str] = []
        hashes = 0

        def emit(title, entries):
            nonlocal items
            if not entries:
                return
            body = "".join(entries)
            groups.append((
                '<details class="grp" id="grp-done-%s" open><summary><b>%s</b><em>%d건</em></summary>'
                '<div class="grpb"><ul class="done">%s</ul></div></details>'
                % (attr(slug(title)), esc(title), len(entries), body), len(entries)))
            items += len(entries)

        for line in text.splitlines():
            if line.startswith("## "):
                emit(cur_title or "완료", cur)
                cur_title, cur = line[3:].strip(), []
                continue
            stripped = line.strip()
            if not stripped.startswith("- "):
                continue
            entry = stripped[2:]
            extra = []
            for h in _HASH.findall(entry):
                hashes += 1
                info = git_commit(self.repo, h)
                self.git_calls += 1
                if info is None:
                    extra.append('<div class="cm k2">커밋 <code>%s</code> — 이 저장소에서 찾지 못했다</div>' % esc(h))
                    continue
                files = info["files"]
                shown = files[:GIT_FILE_CAP]
                extra.append(
                    '<div class="cm"><b>%s</b><div class="k2">바뀐 파일 %d개%s</div>'
                    '<div class="fl">%s</div></div>'
                    % (md_inline(info["subject"]), len(files),
                       " (앞 %d개만)" % GIT_FILE_CAP if len(files) > GIT_FILE_CAP else "",
                       "".join("<code>%s</code>" % esc(f) for f in shown)))
            cur.append("<li>%s%s</li>" % (md_inline(entry), "".join(extra)))
        emit(cur_title or "완료", cur)
        if hashes:
            head.append('<p class="note">인용 커밋 해시 <b class="num">%d</b>건 — <code>git log</code> 조회 '
                        '<b class="num">%d</b>회(정본 다섯 파일 외 입력 0).</p>' % (hashes, self.git_calls))
        else:
            # 조용히 0 으로 두지 않는다 — 왜 펼칠 것이 없는지와 무엇을 적어야 하는지를 낸다(규격 §7-3).
            head.append(
                '<div class="empty"><b>인용 커밋 해시 0건 — 펼칠 설계 판단이 없다</b>'
                '<div class="k2">완료 줄에 근거 커밋이 적혀 있지 않아 <code>git log</code> 를 부를 것이 없다. '
                "아래는 한 줄 기록뿐이고, 왜 그렇게 만들었는지는 아직 화면에 오지 않는다.</div>"
                '<div class="k2">먼저 할 일: <code>%s</code> 의 각 줄 끝에 근거 커밋 해시를 '
                "백틱으로 적는다(예 <code>`43e620d`</code>). 적는 즉시 이 절이 커밋 제목과 바뀐 파일을 펼친다.</div></div>"
                % esc((self.src.root / "CHANGELOG.md").as_posix()))
        return "".join(head), groups, items

    # ---------------------------------------------------------- 절 7 코드 지도
    def code_groups(self):
        head = ['<section id="s7"><div class="eyebrow">절 7</div><h2>코드 지도 — 코드 ↔ 정답지</h2>'
                '<p class="lead">목표 정본 §6 전량이다. 정답지 갈래에 붙은 파일은 귀속 단으로, '
                '안 붙는 파일은 <b>성격</b>으로 갈라 낸다 — 안 붙는다고 필요 없는 코드가 아니다.</p>']
        if self.strat.text is None:
            return head[0] + self.strategy_missing("계약대로 `## §6. 코드 지도` 표를 적는다."), [], 0
        if not self.code:
            return (head[0] + parse_fail("코드 지도", "STRATEGY.md §6",
                                         "`| 경로 | 무엇을 하나 | 귀속 | 판정 | 근거 |` 표를 둔다."), [], 0)
        header, rows = self.code
        counts = tally(r["판정"] for r in rows)
        head.append(kpis([('<span class="num">%d</span>' % len(rows), "추적 파일", "개")] +
                         [('<span class="num">%d</span>' % c, w, "개") for w, c in counts]))
        head.append('<div class="qbox"><label for="q7">파일 찾기</label>'
                    '<input id="q7" class="q" type="search" placeholder="경로·낱말로 거르기" autocomplete="off">'
                    '<span class="qn" id="qn7"></span></div>')
        stage_name = {s["n"]: s["name"] for s in (self.stages or [])}
        by_stage: dict[str, list[dict]] = {}
        by_nature: dict[str, list[dict]] = {}
        for row in rows:
            owner = row["귀속"].strip("*` ")
            m = re.match(r"^(\d+)-", owner)
            if m:
                by_stage.setdefault(m.group(1), []).append(row)
            else:
                key = row["판정"].strip("*` ")
                by_nature.setdefault(key if key in NATURE_WORDS else "성격 미분류", []).append(row)
        groups: list[tuple[str, int]] = []

        def render(gid, label, note, items):
            i_now = col(header, "판정")
            body = table_html(
                list(header), [[r[h] if h in r else "" for h in header] for r in items], cls="cm",
                cell_fn=(lambda inow: lambda i, c, t, h: now_badge(t) if c == inow else md_inline(t))(i_now))
            groups.append((
                '<details class="grp" id="%s" open><summary><b>%s</b><em>파일 %d</em></summary>'
                '<div class="grpb">%s%s</div></details>'
                % (attr(gid), esc(label), len(items),
                   ('<p class="note">%s</p>' % esc(note)) if note else "", body), len(items)))

        for key in sorted(by_stage, key=lambda k: (len(k), k)):
            label = "%s단 · %s" % (key, stage_name.get(key, "정본 §1 에 없는 단"))
            render("grp-code-%s" % key, label, "", by_stage[key])
        for key in list(NATURE_WORDS) + ["성격 미분류"]:
            if key not in by_nature:
                continue
            note = ("정답지 갈래에 붙지 않는 파일이다. 성격을 갈라 두지 않으면 멀쩡한 부품을 지우게 된다."
                    if key in NATURE_WORDS else
                    "귀속도 성격도 정해지지 않았다 — 정본 §6 의 `귀속`·`판정` 칸을 채워야 한다.")
            render("grp-code-nat-%s" % slug(key), "안 붙는 파일 · %s" % key, note, by_nature[key])
        return "".join(head), groups, len(rows)

    # ---------------------------------------------------------- 절 8 근거·출처
    def section_sources(self):
        parts = ['<section id="s8"><div class="eyebrow">절 8</div><h2>근거·출처</h2>']
        parts.append('<h3>이 다섯 파일만 읽는다</h3>')
        rows = []
        for rel, label, desc in SOURCES:
            text = self.src.get(rel)
            rows.append([
                "`%s`" % rel, label, desc,
                "%s자" % "{:,}".format(len(text)) if text is not None else "없음",
            ])
        parts.append(table_html(["파일", "담는 것", "무엇", "크기"], rows))
        items = 0
        if self.strat.text is not None:
            got = self.strat.table("7", "주장", "출처")
            if got:
                header, srows = got
                parts.append('<h3>근거 대장 — 목표 정본 §7</h3>')
                parts.append(table_html(header, srows))
                items += len(srows)
            else:
                parts.append(parse_fail("근거 대장", "STRATEGY.md §7",
                                        "`| # | 주장 | 출처 | 등급 |` 표를 둔다."))
            got = self.strat.table("0-4", "절", "왜")
            if got:
                header, srows = got
                parts.append('<h3>개정 이력 — 목표 정본 §0-4</h3>')
                parts.append(table_html(header, srows))
                items += len(srows)
        research = self.src.get("docs/research/README.md")
        parts.append('<h3>조사·설계 원문 색인 — <code>docs/research/README.md</code></h3>')
        if research is None:
            parts.append(missing_block(self.src, "docs/research/README.md", "근거 색인",
                                       "조사 보고서 색인을 `docs/research/README.md` 에 둔다."))
        else:
            body = research.split("---", 2)[-1] if research.startswith("---") else research
            parts.append('<details class="grp"><summary><b>색인 전문</b><em>원문 그대로</em></summary>'
                         '<div class="grpb">%s</div></details>' % render_md(body))
            items += 1
        parts.append("</section>")
        return "".join(parts), items


def slice_badge(word: str) -> str:
    """PLAN 의 상태 낱말(완료·진행 중·열림·open·in_progress)은 정본 다섯 낱말과 다르다 — 따로 표기한다."""
    raw = (word or "").strip().strip("*` ")
    if not raw:
        return '<span class="st"><i class="dot"></i>—</span>'
    low = raw.lower()
    if raw.startswith("완료") or low == "done":
        kind = "done"
    elif "진행" in raw or low in ("in_progress", "wip"):
        kind = "warn"
    else:
        kind = "open"
    return '<span class="st st-%s"><i class="dot %s"></i>%s</span>' % (kind, kind, esc(raw))


# ------------------------------------------------------------------ CSS · JS
#
# docs/sosanggonginplan.html (2026-09-15) 의 검증된 토큰·대비 실측 주석·overflow 규칙을 그대로 옮기고
# 드릴다운(dialog·빵부스러기)·묶음(details)·다이어그램(SVG) 에 필요한 것만 더했다.
# 테두리 1종(1px) · radius 8/4 · 간격 8·16·24 · 굵기 600 까지 · 콘텐츠 순백 금지.

CSS = """
:root{
  --font:"Pretendard Variable",Pretendard,-apple-system,"Segoe UI Variable Text",system-ui,
        "Apple SD Gothic Neo","Malgun Gothic",sans-serif;
  --mono:"Geist Mono","JetBrains Mono","Cascadia Code",ui-monospace,monospace;
  --bg:#f5f5f6; --s1:#ffffff; --s2:#eeeef0; --line:#e2e2e5;
  /* 대비 실측(WCAG, 2026-09-15): ink3 은 10~11px 본문 메타라 4.5:1 이 하한이다.
     구 #7d7d86 = s1 4.08 · s2 3.52 로 미달 -> #6a6a74 (s1 5.35 · s2 4.62 · bg 4.91). */
  --ink:#1b1b1d; --ink2:#525259; --ink3:#6a6a74;
  --ok:#2e7d5b; --warn:#9a6008;
  --r:8px; --r-sm:4px; color-scheme:light;
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  --bg:#111112; --s1:#171719; --s2:#1e1e21; --line:#2b2b2e;
  --ink:#e0e0e0; --ink2:#a3a3a3; --ink3:#8a8a8a;
  --ok:#46b98a; --warn:#d99a33; color-scheme:dark;}}
:root[data-theme="dark"]{
  --bg:#111112; --s1:#171719; --s2:#1e1e21; --line:#2b2b2e;
  --ink:#e0e0e0; --ink2:#a3a3a3; --ink3:#8a8a8a;
  --ok:#46b98a; --warn:#d99a33; color-scheme:dark;}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
html{-webkit-text-size-adjust:100%}
body{background:var(--bg);color:var(--ink);font-family:var(--font);font-size:13px;
     line-height:1.55;font-weight:400;-webkit-font-smoothing:antialiased}
body.lock{overflow:hidden}
[hidden]{display:none!important}
/* anywhere 와 break-word 는 다르다: break-word 는 min-content 계산에 관여하지 않아
   `a.b.c_d` 같은 끊을 곳 없는 토큰 하나가 상자 min-content 를 밀어 화면을 가로로 깬다.
   anywhere 는 min-content 를 1글자로 낮춘다(2026-09-15 실측 619px -> 375px). */
p,li,td,th,h1,h2,h3,h4,blockquote,.v,.tx b,.tx em,.kv .v,.cur .v,code,summary,.rh,.fl code
  {overflow-wrap:anywhere}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums}
code{font-family:var(--mono);font-size:11px;color:var(--ink2);overflow-wrap:anywhere;word-break:break-word}
a{color:var(--ink);text-decoration:none}
a:hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--ink2);outline-offset:2px;border-radius:var(--r-sm)}

.top{background:var(--s1);border-bottom:1px solid var(--line);position:sticky;top:0;z-index:20}
.top .wrap{padding:8px 16px}
.top h1{font-size:15px;margin:0;font-weight:600;letter-spacing:-.01em}
.top .sub{font-size:11px;color:var(--ink3);margin:2px 0 0}
nav.pg{display:flex;gap:8px;overflow-x:auto;padding-top:8px}
nav.pg a,nav.pg button{flex:0 0 auto;font:inherit;font-size:11px;color:var(--ink2);background:var(--s1);
  border:1px solid var(--line);border-radius:var(--r-sm);padding:4px 8px;cursor:pointer;white-space:nowrap}
nav.pg a.here{background:var(--s2);color:var(--ink)}
nav.pg .sep{width:1px;background:var(--line);margin:2px 4px;padding:0;border:0}
.wrap{max-width:1080px;margin:0 auto;padding:0 16px;min-width:0}
main.wrap{padding-bottom:48px}
footer.wrap{padding:16px;color:var(--ink3);font-size:11px;border-top:1px solid var(--line);margin-top:24px}

section{padding:24px 0;border-top:1px solid var(--line)}
section:first-of-type{border-top:0}
.eyebrow{font-size:10px;font-weight:600;letter-spacing:.06em;color:var(--ink3);margin-bottom:4px}
h1{font-size:20px;margin:0 0 4px;font-weight:600;letter-spacing:-.01em;text-wrap:balance}
h2{font-size:16px;margin:0 0 8px;font-weight:600;letter-spacing:-.005em;scroll-margin-top:56px}
h3{font-size:12px;margin:24px 0 8px;font-weight:600;color:var(--ink2)}
h4{font-size:12px;margin:16px 0 8px;font-weight:600;color:var(--ink2)}
p{margin:8px 0}
.lead{color:var(--ink2);font-size:12px;margin:0 0 8px;max-width:76ch;text-wrap:pretty}
.note,.k2{color:var(--ink3);font-size:11px;max-width:84ch;text-wrap:pretty}
.note{margin:8px 0 0}
blockquote.goal{margin:8px 0 0;padding:16px;background:var(--s1);border:1px solid var(--line);
  border-radius:var(--r)}
blockquote.goal p{margin:0;font-size:14px;line-height:1.7;color:var(--ink)}

.box{background:var(--s1);border:1px solid var(--line);border-radius:var(--r);margin:8px 0 0;
  overflow:hidden;min-width:0}
.box.pad,.pad{padding:16px}
.prose p{margin:8px 0;max-width:80ch;color:var(--ink2);text-wrap:pretty}
.prose p:first-child{margin-top:0}
.prose b{color:var(--ink);font-weight:600}
.prose blockquote{margin:8px 0;padding:8px 16px;background:var(--s2);border-radius:var(--r-sm);border:0}
.prose blockquote p{margin:0;font-size:12px}
.prose ul{margin:8px 0;padding-left:18px;color:var(--ink2)}
.prose h4,.prose h5{margin:16px 0 8px}

.dot{display:inline-block;width:6px;height:6px;border-radius:50%;flex:0 0 6px;
  background:var(--ink3);vertical-align:middle}
.dot.done{background:var(--ok)}
.dot.warn{background:var(--warn)}
.dot.open{background:var(--ink3)}
.dot.unk{background:var(--ink3);box-shadow:inset 0 0 0 1px var(--s1)}
.st{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--ink2);white-space:nowrap}
.legend{display:flex;flex-wrap:wrap;gap:8px 16px;margin:8px 0 0}
.pbar{display:inline-block;width:80px;height:5px;border-radius:999px;background:var(--s2);
  overflow:hidden;vertical-align:middle;flex:0 0 80px}
.pbar>i{display:block;height:100%;background:var(--ok);border-radius:999px}

/* 같은 종류가 여럿이면 상자를 여러 개 두지 않는다 — 한 덩이 안에 칸을 나눈다.
   격자(gap:1px + 바탕선) 로 하면 홀수 개일 때 빈 칸이 회색 판으로 남는다(2026-09-16 실측). */
.kpis{display:flex;flex-wrap:wrap;background:var(--s1);border:1px solid var(--line);
  border-radius:var(--r);overflow:hidden;margin:8px 0 0;min-width:0}
.kpi{flex:1 1 150px;min-width:0;padding:16px 12px;border-top:1px solid var(--line);
  border-left:1px solid var(--line);margin:-1px 0 0 -1px}
.kpi .k{font-size:10px;color:var(--ink3);font-weight:500;letter-spacing:.02em}
.kpi .v{font-size:17px;font-weight:500;margin-top:2px;min-width:0;display:flex;align-items:center;gap:8px;
  flex-wrap:wrap}
.kpi .v small{font-size:11px;color:var(--ink3);font-weight:400}

.cur{display:grid;grid-template-columns:76px minmax(0,1fr);gap:8px;padding:16px;
  border-top:1px solid var(--line);align-items:baseline;min-width:0}
.cur:first-child{border-top:0}
.cur .k{font-size:11px;font-weight:500;color:var(--ink3)}
.cur .v{font-size:12px;color:var(--ink2);min-width:0;text-wrap:pretty}
.cur .v b{color:var(--ink);font-weight:600}
.kv{display:grid;grid-template-columns:88px minmax(0,1fr);gap:8px;margin:8px 0;min-width:0}
.kv .k{font-size:11px;color:var(--ink3);font-weight:500}
.kv .v{font-size:12px;color:var(--ink2);min-width:0;text-wrap:pretty}

/* 사다리 — 9단을 순서대로. SVG 로 그리면 375px 에서 글자가 5px 로 줄어 읽히지 않는다. */
.lad{margin:8px 0 0;border:1px solid var(--line);border-radius:var(--r);overflow:hidden;background:var(--s1)}
a.step{display:grid;grid-template-columns:28px minmax(0,1fr) auto;gap:8px;align-items:start;
  padding:16px 12px;border-top:1px solid var(--line);color:inherit;text-decoration:none}
a.step:first-child{border-top:0}
a.step:hover{background:var(--s2);text-decoration:none}
a.step .n{font-size:12px;color:var(--ink3);position:relative;padding-top:1px}
a.step:not(:last-child) .n::after{content:"";position:absolute;left:6px;top:20px;bottom:-30px;width:1px;
  background:var(--line)}
a.step .tx{min-width:0}
a.step .tx b{display:block;font-size:13px;font-weight:600;color:var(--ink)}
a.step .tx em{display:block;font-style:normal;font-size:11px;color:var(--ink3);margin-top:2px;text-wrap:pretty}
a.step .rt{display:flex;flex-direction:column;align-items:flex-end;gap:2px;flex:0 0 auto}

.sc{overflow-x:auto;margin:8px 0 0}
svg.dg{display:block;width:620px;max-width:none;height:auto}
svg.dg rect{fill:var(--s2);stroke:var(--line);stroke-width:1}
svg.dg a.nd:hover rect{fill:var(--s1);stroke:var(--ink3)}
svg.dg text.dl{fill:var(--ink);font:600 13px var(--font)}
svg.dg text.dm{fill:var(--ink3);font:400 11px var(--font)}
svg.dg .ln{stroke:var(--ink3);stroke-width:1;fill:none}
svg.dg .ah{fill:var(--ink3)}
ul.lf{margin:8px 0 0;padding-left:18px;color:var(--ink2);font-size:12px}
ul.lf li{margin:4px 0}
ul.lf em{font-style:normal;color:var(--ink3);font-size:11px}

.chips{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 0;min-width:0}
a.chip{font-size:11px;color:var(--ink2);border:1px solid var(--line);border-radius:999px;padding:2px 8px;
  background:var(--s1);white-space:nowrap}
a.idl{color:var(--ink2);border-bottom:1px dotted var(--line)}

details.grp{background:var(--s1);border:1px solid var(--line);border-radius:var(--r);margin:8px 0 0;
  overflow:hidden;min-width:0}
details.grp>summary{display:flex;gap:8px;align-items:baseline;padding:16px 12px;cursor:pointer;
  font-size:12px;color:var(--ink);list-style:none;min-width:0}
details.grp>summary::-webkit-details-marker{display:none}
details.grp>summary::before{content:"\\203A";color:var(--ink3);display:inline-block;flex:0 0 auto;
  transition:transform .14s ease-out}
details.grp[open]>summary::before{transform:rotate(90deg)}
details.grp>summary b{font-weight:600;flex:1 1 auto;min-width:0}
details.grp>summary em{font-style:normal;font-size:11px;color:var(--ink3);flex:0 1 auto;min-width:0}
.grpb{padding:0 12px 16px;min-width:0}

article.rule{border-top:1px solid var(--line);padding:16px 0;min-width:0}
article.rule:first-child{border-top:0}
.rh{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;min-width:0}
.rh .idk{font-size:12px;font-weight:600;color:var(--ink)}
ul.done{margin:0;padding-left:18px;color:var(--ink2);font-size:12px}
ul.done li{margin:8px 0}
.cm{margin:8px 0 0;padding:8px;background:var(--s2);border-radius:var(--r-sm);min-width:0}
.cm b{font-size:12px;color:var(--ink);font-weight:600}
.fl{display:flex;flex-wrap:wrap;gap:4px 8px;margin-top:4px;min-width:0}

.qbox{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:16px 0 0}
.qbox label{font-size:11px;color:var(--ink3)}
input.q{flex:1 1 200px;min-width:0;font:inherit;font-size:12px;padding:5px 8px;color:var(--ink);
  background:var(--s1);border:1px solid var(--line);border-radius:var(--r-sm)}
.qn{font-size:11px;color:var(--ink3)}

.tw{overflow-x:auto;min-width:0;margin:8px 0 0}
table{width:100%;border-collapse:collapse;font-size:12px;min-width:0}
th{text-align:left;font-weight:500;font-size:10px;color:var(--ink3);padding:8px;
  border-bottom:1px solid var(--line);white-space:nowrap;background:var(--s2)}
td{padding:8px;border-bottom:1px solid var(--line);color:var(--ink2);vertical-align:top;min-width:0;
  text-wrap:pretty}
td b{color:var(--ink);font-weight:600}
tr:last-child td{border-bottom:0}
tr:target td{background:var(--s2)}
/* 항목 ID 는 끊지 않는다 — `ARCH-1` 이 두 줄로 갈리면 표가 읽히지 않는다(2026-09-16 실측). */
.idk{white-space:nowrap}

ul.pgs{list-style:none;padding:0;margin:8px 0 0}
ul.pgs li{padding:16px 0;border-top:1px solid var(--line)}
ul.pgs li:first-child{border-top:0}
ul.pgs a{font-size:14px;font-weight:600}
ul.pgs .pd{color:var(--ink2);font-size:12px;margin-top:2px;text-wrap:pretty}
ul.pgs .pm{color:var(--ink3);font-size:11px;margin-top:2px}

.empty{background:var(--s1);border:1px solid var(--line);border-radius:var(--r);padding:16px;margin:8px 0 0}
.empty b{display:block;font-size:12px;font-weight:600;color:var(--ink);margin-bottom:4px}
.empty .k2{margin-top:2px}

dialog.stage{border:1px solid var(--line);border-radius:var(--r);background:var(--s1);color:var(--ink);
  padding:0;width:min(880px,calc(100vw - 32px));max-width:none;max-height:calc(100vh - 48px);overflow:hidden}
dialog.stage::backdrop{background:rgba(0,0,0,.45)}
.dlgh{display:flex;gap:8px;align-items:center;padding:16px;border-bottom:1px solid var(--line);
  position:sticky;top:0;background:var(--s1);z-index:1}
.dlgh b{flex:1 1 auto;min-width:0;font-size:13px;font-weight:600}
.dlgh .x{flex:0 0 auto;font:inherit;font-size:16px;line-height:1;color:var(--ink2);background:var(--s1);
  border:1px solid var(--line);border-radius:var(--r-sm);padding:2px 8px;cursor:pointer}
.dlgb{padding:16px;overflow-y:auto;max-height:calc(100vh - 110px);min-width:0}
nav.bc{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline;font-size:11px;color:var(--ink3);
  margin-bottom:8px;min-width:0}
nav.bc a{color:var(--ink2);border-bottom:1px dotted var(--line)}
nav.bc b{color:var(--ink);font-weight:600}

@media (max-width:860px){
  .main{padding:16px 12px 48px}
  .cur,.kv{grid-template-columns:minmax(0,1fr);gap:2px}
  /* 좁은 폭에서는 표를 라벨-값 목록으로. table 레이아웃 알고리즘을 완전히 벗어나야
     thead 의 고유 폭이 상자 min-content 를 밀어올리지 않는다(2026-09-15 실측 571px). */
  .tw,table,tbody,tr,td{display:block;width:auto;min-width:0;overflow-x:visible}
  thead{display:none}
  td{border-bottom:0;padding:2px 0}
  td:first-child{padding-top:8px}
  tr{border-bottom:1px solid var(--line);padding:8px 0}
  tr:last-child{border-bottom:0}
  td::before{content:attr(data-h);display:block;font-size:10px;color:var(--ink3);margin-top:4px}
  a.step{grid-template-columns:24px minmax(0,1fr);gap:8px}
  a.step .rt{grid-column:2;align-items:flex-start}
  a.step:not(:last-child) .n::after{bottom:-24px}
  .dlgb{padding:12px}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
"""

JS = """
(function(){
var bodyEl=document.body;
var cur=null,curStage=null;
function panels(d){return [].slice.call(d.querySelectorAll('.lv3'));}
function showLevel(d,leaf){
  var two=d.querySelector('.lv2');
  var hit=null;
  panels(d).forEach(function(p){var on=(p.id===leaf);p.hidden=!on;if(on)hit=p;});
  if(two)two.hidden=!!hit;
  if(hit)hit.scrollIntoView({block:'nearest'});
  return !leaf||!!hit;
}
function closeDlg(){
  if(!cur)return;
  var d=cur;cur=null;curStage=null;
  if(d.open&&d.close)d.close();
  bodyEl.classList.remove('lock');
}
function openStage(id,leaf){
  var d=document.getElementById(id);
  if(!d||!d.showModal)return false;
  if(cur&&cur!==d){var p=cur;cur=null;if(p.open)p.close();}
  cur=d;curStage=id;
  if(!d.open){d.showModal();bodyEl.classList.add('lock');}
  showLevel(d,leaf);
  return true;
}
[].forEach.call(document.querySelectorAll('dialog.stage'),function(d){
  d.addEventListener('cancel',function(e){
    e.preventDefault();
    var deep=panels(d).some(function(p){return !p.hidden;});
    if(deep){location.hash='#'+d.id;}
    else{location.hash='#s3';}
  });
  d.addEventListener('click',function(e){
    if(e.target===d){location.hash='#s3';}
    if(e.target&&e.target.hasAttribute&&e.target.hasAttribute('data-close')){location.hash='#s3';}
  });
});
function route(){
  var h=location.hash;
  if(!h||h.length<2){closeDlg();return;}
  var id=h.slice(1);
  var m=/^leaf-([^-]+)-(\\d+)$/.exec(id);
  if(m){if(openStage('stage-'+m[1],id))return;}
  if(/^stage-/.test(id)){if(openStage(id,null))return;}
  closeDlg();
  var el=null;
  try{el=document.getElementById(id);}catch(e){return;}
  if(!el)return;
  var n=el;
  while(n){if(n.tagName==='DETAILS')n.open=true;n=n.parentElement;}
  el.scrollIntoView();
}
route();
window.addEventListener('hashchange',route);
var x=document.getElementById('xall');
if(x)x.addEventListener('click',function(){
  var open=x.getAttribute('data-o')!=='1';
  [].forEach.call(document.querySelectorAll('details.grp'),function(d){d.open=open;});
  x.setAttribute('data-o',open?'1':'0');
  x.textContent=open?'전체 접기':'전체 펼치기';
});
[['q4','qn4','article.rule'],['q7','qn7','table.cm tbody tr']].forEach(function(spec){
  var q=document.getElementById(spec[0]),qn=document.getElementById(spec[1]);
  if(!q)return;
  var groups=[].slice.call(document.querySelectorAll('details.grp')).map(function(g){
    return {el:g,rows:[].slice.call(g.querySelectorAll(spec[2]))};
  }).filter(function(g){return g.rows.length;});
  q.addEventListener('input',function(){
    var v=q.value.trim().toLowerCase(),hit=0;
    groups.forEach(function(g){
      var n=0;
      g.rows.forEach(function(r){
        var ok=!v||r.textContent.toLowerCase().indexOf(v)>=0;
        r.hidden=!ok;if(ok)n++;
      });
      hit+=n;g.el.hidden=!!v&&n===0;if(v)g.el.open=n>0;
    });
    qn.textContent=v?(hit+'건 일치'):'';
  });
});
})();
"""

NOSCRIPT = ('<noscript><style>dialog.stage{display:block;position:static;width:auto;max-height:none;'
            'margin:8px 0 0}.lv3[hidden]{display:block!important}.dlgh .x{display:none}</style>'
            '<p class="note">자바스크립트가 꺼져 있다. 드릴다운 대신 9단의 세부가 모두 펼쳐진 상태로 나온다.</p></noscript>')


# ------------------------------------------------------------------ 쪽 만들기


class Chapter:
    def __init__(self, key, label, desc, sections, head, groups, tail="", items=0, single=False):
        self.key = key
        self.label = label
        self.desc = desc
        self.sections = sections
        self.head = head
        self.groups = groups
        self.tail = tail
        self.items = items
        self.single = single
        self.files: list[str] = []


def chapter_file(key: str, idx: int) -> str:
    if key == "cover":
        return "%s.html" % STEM
    return "%s-%s%s.html" % (STEM, key, "" if idx == 0 else str(idx + 1))


def paginate(chapter: Chapter, budget: int) -> list[str]:
    """한 장이 상한을 넘으면 묶음 경계에서 쪼갠다 (규격 §7-2 '넘으면 장을 쪼갠다').

    `budget` = 본문에 허용된 문자 수. 머리·쪽 차례·**앵커 확장**만큼 줄여서 부른다 —
    쪽을 나눈 뒤에 ID 가 링크로 펼쳐지며 본문이 8% 쯤 자라기 때문에, 나눌 때 재는 길이와
    최종 길이가 다르다(그래서 `assemble` 이 실측으로 되돌이를 돈다)."""
    if chapter.single or not chapter.groups:
        return [chapter.head + "".join(g for g, _n in chapter.groups) + chapter.tail]
    pages: list[str] = []
    cur = chapter.head
    for markup, _n in chapter.groups:
        if cur != chapter.head and len(cur) + len(markup) + len(chapter.tail) > budget:
            pages.append(cur + chapter.tail)
            cur = chapter.head
        cur += markup
    pages.append(cur + chapter.tail)
    return pages


_IDATTR = re.compile(r'\sid="([^"]+)"')


def page_shell(filename: str, chapters: list[Chapter], label: str, body: str) -> str:
    nav = []
    for ch in chapters:
        for i, name in enumerate(ch.files):
            here = ' class="here"' if name == filename else ""
            text = ch.label if i == 0 else "%s %d" % (ch.label, i + 1)
            nav.append('<a href="%s"%s>%s</a>' % (attr(name), here, esc(text)))
    title = TITLE if filename == chapter_file("cover", 0) else "%s — %s" % (TITLE, label)
    return (
        '<!doctype html>\n<html lang="ko"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        "<title>%s</title><style>%s</style></head><body>"
        '<header class="top"><div class="wrap"><h1>%s</h1>'
        '<p class="sub">목표 정본 STRATEGY.md · 계획 PLAN.md · 커서 STATUS.md · 완료 CHANGELOG.md · '
        "근거 docs/research — 다섯 장 전부 그 다섯 파일에서 생성된다</p>"
        '<nav class="pg">%s<span class="sep"></span>'
        '<button id="xall" type="button" data-o="1">전체 접기</button></nav></div></header>'
        '<main class="wrap">%s</main>%s'
        '<footer class="wrap">재생성 = <code>python scripts/viz/build_%s.py</code> · '
        "외부 요청 0 (스크립트·폰트·그림 전부 인라인) · 손으로 고치지 않는다 — 고칠 것은 정본 파일이나 생성기에서.</footer>"
        "<script>%s</script></body></html>"
    ) % (esc(title), CSS, esc(TITLE), "".join(nav), body, NOSCRIPT, STEM, JS)


def cover_index(chapters: list[Chapter], sizes: dict[str, int]) -> str:
    rows = []
    for ch in chapters:
        if ch.key == "cover":
            continue
        for i, name in enumerate(ch.files):
            label = ch.label if i == 0 else "%s (%d쪽)" % (ch.label, i + 1)
            rows.append(
                '<li><a href="%s">%s</a><div class="pd">%s</div>'
                '<div class="pm">절 %s · 항목 %d · %s자 · <code>%s</code></div></li>'
                % (attr(name), esc(label), esc(ch.desc), esc(ch.sections), ch.items,
                   "{:,}".format(sizes.get(name, 0)), esc(name))
            )
    return ('<section id="s0"><div class="eyebrow">안내</div><h2>네 장 — 무엇이 어디에 있나</h2>'
            '<ul class="pgs">%s</ul>'
            '<p class="note">장이 바뀌어도 절 번호는 그대로다. 장 사이 링크는 같은 폴더 상대경로라 '
            "커맨더센터가 <code>/plan?id=&amp;page=</code> 로 고쳐 내도 끊기지 않는다.</p></section>" % "".join(rows))


# ------------------------------------------------------------------ 조립


def build(src: Sources, repo: Path):
    b = Build(src, repo)
    now_html, now_n = b.section_now()
    goal_html, goal_n = b.section_goal()
    pipe_head, pipe_groups, pipe_n = b.pipeline_groups()
    strat_head, strat_groups, strat_n = b.strategy_groups()
    plan_head, plan_groups, plan_n = b.plan_groups()
    done_head, done_groups, done_n = b.done_groups()
    code_head, code_groups, code_n = b.code_groups()
    src_html, src_n = b.section_sources()

    chapters = [
        Chapter("cover", "표지", "진행률·커서 원문·완성 목표와 네 장 안내", "1 지금 · 2 완성 목표",
                now_html + goal_html, [], "", now_n + goal_n, single=True),
        Chapter("bigpicture", "큰 그림", "업무 파이프라인 9단 — 단 → 세부 → 판정 조건 3층", "3 큰 그림",
                pipe_head, pipe_groups, "</section>", pipe_n),
        Chapter("strategy", "전략", "업무 규칙 전량을 귀속 단으로 묶은 것", "4 전략",
                strat_head, strat_groups, "</section>", strat_n),
        Chapter("plan", "계획", "슬라이스·열린 항목·결정 대기·트랙 B·C, 그리고 완성된 사항", "5 계획 · 6 완성된 사항",
                plan_head, plan_groups + [("</section>" + done_head, 0)] + done_groups,
                "</section>", plan_n + done_n),
        Chapter("code", "코드 지도", "추적 파일 전량을 귀속 단·성격으로 갈라 낸 것", "7 코드 지도 · 8 근거·출처",
                code_head, code_groups, "</section>" + src_html, code_n + src_n),
    ]

    # 머리·꼬리·쪽 차례(nav)·앵커 확장은 쪽 수가 정해져야 크기를 아는데 쪽 나누기가 그 앞이다.
    # 어림으로 빼두면 어긋나므로(실측 2026-09-16: 앵커 확장만으로 큰 그림 첫 쪽이 8,389자 초과)
    # **실측 크기로 되돌이를 돈다** — 넘친 장은 넘친 만큼 몫을 줄여 다시 나눈다.
    overhead = len(CSS) + len(JS) + len(NOSCRIPT) + 4000
    budgets = {ch.key: CHAR_BUDGET - overhead for ch in chapters}
    docs, sizes = assemble(chapters, b, budgets)
    for _ in range(8):
        over = {}
        for ch in chapters:
            worst = max(sizes[name] for name in ch.files) - CHAR_BUDGET
            if worst > 0:
                over[ch.key] = worst
        if not over:
            break
        biggest = {ch.key: max((len(g) for g, _n in ch.groups), default=0) for ch in chapters}
        moved = False
        for key, worst in over.items():
            floor = biggest[key] + len(next(c for c in chapters if c.key == key).head)
            new = max(floor, budgets[key] - worst - 2000)
            if new < budgets[key]:
                budgets[key] = new
                moved = True
        if not moved:  # 묶음 하나가 상한보다 커서 더 못 쪼갠다 — main() 이 그 사실을 낸다
            break
        docs, sizes = assemble(chapters, b, budgets)
    return docs, chapters, b


def assemble(chapters: list[Chapter], b: "Build", budgets: dict[str, int]):
    """몫대로 쪽을 나누고, 앵커를 실제 파일로 풀고, 최종 문자 수를 잰다."""
    bodies: dict[str, str] = {}
    for ch in chapters:
        ch.files = []
        for i, page in enumerate(paginate(ch, budgets[ch.key])):
            name = chapter_file(ch.key, i)
            ch.files.append(name)
            bodies[name] = page

    # 앵커 -> 파일 대조표 (쪽이 갈려도 링크가 끊기지 않는다)
    amap: dict[str, str] = {}
    for name, page in bodies.items():
        for anchor in _IDATTR.findall(page):
            amap.setdefault(anchor, name)
    fallback = chapters[0].files[0]
    ids = b.link_pool
    for name in list(bodies):
        bodies[name] = resolve_anchors(link_ids(bodies[name], ids), amap, fallback)

    sizes: dict[str, int] = {}
    for ch in chapters:
        for name in ch.files:
            sizes[name] = len(page_shell(name, chapters, ch.label, bodies[name]))
    cover = chapters[0].files[0]
    bodies[cover] = bodies[cover] + resolve_anchors(cover_index(chapters, sizes), amap, fallback)
    docs: dict[str, str] = {}
    for ch in chapters:
        for name in ch.files:
            docs[name] = page_shell(name, chapters, ch.label, bodies[name])
            sizes[name] = len(docs[name])
    return docs, sizes


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="계획 화면 5장 생성기 (재실행 가능)")
    ap.add_argument("--root", default=str(SCRIPT_REPO), help="정본 다섯 파일이 있는 폴더 (기본: 저장소 루트)")
    ap.add_argument("--out", default=None, help="내보낼 폴더 (기본: <root>/docs)")
    ap.add_argument("--repo", default=str(SCRIPT_REPO), help="CHANGELOG 인용 해시를 조회할 git 저장소")
    args = ap.parse_args(argv)

    root = Path(args.root).resolve()
    out = Path(args.out).resolve() if args.out else root / "docs"
    src = Sources(root)
    missing = [rel for rel, _l, _d in SOURCES if src.get(rel) is None]

    docs, chapters, b = build(src, Path(args.repo).resolve())
    out.mkdir(parents=True, exist_ok=True)
    print("정본 = %s" % root.as_posix())
    print("출력 = %s" % out.as_posix())
    if missing:
        print("없는 정본 %d개 — 화면에 '없음 + 만들 절대경로 + 먼저 할 일' 로 나온다:" % len(missing))
        for rel in missing:
            print("  - %s" % (root / rel).as_posix())
    print("git log 조회 %d회 (CHANGELOG 인용 해시)" % b.git_calls)
    print()
    print("%-38s %-30s %8s %10s" % ("장 (파일)", "절", "항목", "문자수"))
    over = 0
    for ch in chapters:
        for i, name in enumerate(ch.files):
            doc = docs[name]
            (out / name).write_text(doc, encoding="utf-8", newline="\n")
            size = len(doc)
            flag = ""
            if size > CHAR_BUDGET:
                over += 1
                flag = "  <- 상한 %s자 초과" % "{:,}".format(CHAR_BUDGET)
            print("%-38s %-30s %8s %10s%s"
                  % (name, ch.sections if i == 0 else "(이어짐)",
                     ch.items if i == 0 else "", "{:,}".format(size), flag))
    total = sum(len(d) for d in docs.values())
    print()
    print("%d장 합계 %s자 · 장별 상한 %s자" % (len(docs), "{:,}".format(total), "{:,}".format(CHAR_BUDGET)))
    if over:
        print("상한 초과 %d장 — 묶음 하나가 상한보다 커서 더 못 쪼갠다. 정본에서 그 묶음을 나눠야 한다." % over)
    else:
        print("모든 장이 상한 이내.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
