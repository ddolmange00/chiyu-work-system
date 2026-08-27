/**
 * 치유 운영 대시보드 — 데스크톱 앱 본체
 *
 * 브라우저로 열 때와 달라지는 것
 *   1) 외부 자료를 앱이 직접 받아온다. 브라우저를 막던 CORS 가 여기서는 없다.
 *      → 뉴스·산재통계·사업장 지형을 "수집" 버튼 하나로 갱신한다.
 *   2) 파일을 직접 다룰 수 있다. → 백업이 자동으로 떨어진다.
 *   3) 주소창 없는 창으로 떠서 프로그램처럼 보인다.
 */

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const nodeCrypto = require('node:crypto');

/* 개발 중에는 운영/ 폴더, exe 로 묶은 뒤에는 exe 가 놓인 폴더를 기준으로 삼는다.
   그래야 사장님이 폴더째 옮겨도 자료와 백업이 함께 따라간다.

   주의 — 설치 없는 exe(portable) 는 실행할 때마다 제 몸을 임시 폴더에 풀고 거기서 돈다.
   그래서 app.getPath('exe') 는 임시 폴더를 가리키고, 그 안에는 화면도 자료도 없다.
   exe 가 실제로 놓인 폴더는 PORTABLE_EXECUTABLE_DIR 로 들어오니 이쪽을 먼저 본다.
   설치판으로 묶었을 때는 이 값이 없고, 그때는 설치 폴더가 맞는 기준이다. */
const ROOT = app.isPackaged
  ? (process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe')))
  : path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const BACKUP = path.join(ROOT, '백업');
const COLLECTOR = path.join(ROOT, '수집기.mjs');
const PAGE = path.join(ROOT, '치유_대시보드.html');

let win = null;

/* ------------------------------------------------------------------ */
/* 여는 중 창                                                            */
/*   묵묵히 기다리게 하면 고장인지 아닌지 알 수가 없다.                    */
/*   지금 무엇을 하고 있는지 글로 띄우고, 준비가 끝나면 스스로 사라진다.    */
/*   (exe 압축을 푸는 동안은 이 창보다 먼저 NSIS 쪽 splash 가 떠 있다)     */
/* ------------------------------------------------------------------ */
let splash = null;
const SPLASH_HTML = `<!doctype html><meta charset="utf-8">
<style>
  html,body{margin:0;height:100%;font-family:'Malgun Gothic','맑은 고딕',sans-serif;
    background:#f4f6f4;color:#22312a;overflow:hidden;user-select:none;cursor:default}
  .top{background:#134735;color:#fff;padding:16px 22px;display:flex;align-items:center;gap:12px;-webkit-app-region:drag}
  .logo{width:38px;height:38px;border-radius:9px;background:#fff;color:#134735;
    display:grid;place-items:center;font-weight:700;font-size:15px}
  .t1{font-weight:700;font-size:15px} .t2{font-size:11px;color:#bed6cb;margin-top:2px}
  .body{padding:22px}
  .say{font-weight:700;font-size:14px;margin-bottom:10px}
  .hint{font-size:11.5px;color:#6e7e76;line-height:1.75}
  .bar{margin-top:18px;height:6px;border-radius:3px;background:#dbe3dd;overflow:hidden}
  .bar i{display:block;height:100%;width:38%;border-radius:3px;background:#134735;
    animation:slide 1.25s ease-in-out infinite}
  @keyframes slide{0%{margin-left:-40%}100%{margin-left:100%}}
</style>
<div class="top"><div class="logo">치유</div>
  <div><div class="t1">노동법률사무소 치유</div><div class="t2">운영 대시보드</div></div></div>
<div class="body">
  <div class="say" id="say">프로그램을 준비하고 있습니다</div>
  <div class="hint">받아 둔 산재 통계·뉴스·사업장·게시대 자료를 읽는 중입니다.<br>
    처음 실행하거나 자료가 많으면 조금 걸립니다. 끄지 말고 기다려 주세요.</div>
  <div class="bar"><i></i></div>
</div>
<script>window.say=t=>{document.getElementById('say').textContent=t};</script>`;

function createSplash() {
  splash = new BrowserWindow({
    width: 460, height: 268, frame: false, resizable: false, maximizable: false,
    alwaysOnTop: true, show: false, backgroundColor: '#f4f6f4',
    title: '치유 운영 대시보드'
  });
  splash.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(SPLASH_HTML));
  splash.once('ready-to-show', () => splash && splash.show());
}
function splashSay(text) {
  if (!splash || splash.isDestroyed()) return;
  splash.webContents.executeJavaScript(`window.say&&say(${JSON.stringify(String(text))})`).catch(() => { });
}
/* 창을 띄우고 여는 중 창을 닫는다. 어디서 불려도 한 번만 일어나게 한다. */
function revealWindow() {
  if (splash && !splash.isDestroyed()) { const s = splash; splash = null; s.destroy(); }
  if (win && !win.isDestroyed() && !win.isVisible()) { win.show(); win.focus(); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 940, minWidth: 1080, minHeight: 700,
    title: '노동법률사무소 치유 · 운영 대시보드',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    backgroundColor: '#f4f6f4',
    autoHideMenuBar: true,
    show: false,                       // 화면이 다 그려진 뒤에 보여 준다 — 빈 창이 먼저 뜨지 않게
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });
  splashSay('화면을 여는 중입니다');
  win.loadFile(PAGE).catch(err => showPageMissing(err));
  /* 화면이 스스로 "다 됐다"고 알려 주지 못하는 경우에도 창은 반드시 뜬다 */
  win.webContents.once('did-finish-load', () => setTimeout(revealWindow, 6000));
  setTimeout(revealWindow, 25000);

  // 외부 링크는 기본 브라우저로
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  const menu = Menu.buildFromTemplate([
    {
      label: '파일',
      submenu: [
        { label: '백업 폴더 열기', click: () => shell.openPath(BACKUP) },
        { label: '자료 폴더 열기', click: () => shell.openPath(DATA) },
        { type: 'separator' },
        { role: 'quit', label: '종료' }
      ]
    },
    {
      label: '보기',
      submenu: [
        { role: 'reload', label: '새로고침' },
        { role: 'zoomIn', label: '확대' },
        { role: 'zoomOut', label: '축소' },
        { role: 'resetZoom', label: '기본 크기' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '개발자 도구' }
      ]
    }
  ]);
  Menu.setApplicationMenu(menu);
}

/* 화면 파일을 못 찾았을 때 — 빈 창으로 두지 않고 무엇이 없는지 창에 그대로 적는다.
   exe 만 따로 옮겼을 때 실제로 벌어지는 일이라, 사장님이 원인을 바로 알아야 한다. */
function showPageMissing(err) {
  const 안내 = `<!doctype html><meta charset="utf-8">
<body style="margin:0;padding:56px 64px;background:#f4f6f4;color:#22312a;font:16px/1.75 'Malgun Gothic','맑은 고딕',sans-serif">
<h2 style="margin:0 0 18px;font-size:22px">화면 파일을 찾지 못했습니다</h2>
<p style="margin:0 0 14px">이 프로그램은 <b>같은 폴더에 있는 파일들</b>을 함께 씁니다.
exe 하나만 따로 옮기면 이 화면이 나옵니다. 받으신 폴더를 통째로 옮겨 주세요.</p>
<p style="margin:0 0 8px">찾아본 자리</p>
<code style="display:block;padding:12px 14px;background:#fff;border:1px solid #dbe3dd;border-radius:8px;word-break:break-all">${PAGE}</code>
<p style="margin:22px 0 6px">이 자리에 함께 있어야 하는 것</p>
<ul style="margin:0;padding-left:20px"><li>치유_대시보드.html</li><li>수집기.mjs</li><li>data 폴더</li></ul>
<p style="margin:24px 0 0;color:#6b7a72;font-size:14px">${String((err && err.message) || err)}</p>
</body>`;
  win?.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(안내));
  revealWindow();                      // 실패했을 때도 창은 보여 준다 — 여는 중 창만 남으면 멈춘 것처럼 보인다
}

/* 화면이 준비를 마쳤다고 알려 오면 그때 창을 보여 준다 */
ipcMain.on('app-ready', () => revealWindow());
ipcMain.on('app-progress', (_e, text) => splashSay(text));

app.whenReady().then(() => {
  createSplash();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

/* ------------------------------------------------------------------ */
/* 수집 — 같은 폴더의 수집기를 앱 안에서 돌린다                            */
/* ------------------------------------------------------------------ */
const TASK_LABEL = {
  news: '산재 뉴스', sanjae: '산재 통계', workplaces: '사업장 지형',
  spots: '현수막 게시대', ads: '네이버 검색광고', stats: '공표 수치',
  precedents: '공개 판례', reasons: '판정 이유'
};

/* 설정 화면에서 넣은 키만 수집기로 넘긴다. 화면이 아무 환경변수나 심지 못하게 이름을 못박는다. */
const KEY_ENV = {
  naverAdKey: 'NAVER_AD_API_KEY', naverAdSecret: 'NAVER_AD_SECRET',
  naverAdCustomer: 'NAVER_AD_CUSTOMER', naverAdHints: 'NAVER_AD_HINTS'
};

ipcMain.handle('collect', async (_e, task, keys) => {
  if (!existsSync(COLLECTOR)) return { ok: false, error: '수집기.mjs 를 찾지 못했습니다.' };
  const { fork } = require('node:child_process');
  const extra = {};
  for (const [k, envName] of Object.entries(KEY_ENV)) {
    const v = keys && keys[k];
    if (typeof v === 'string' && v.trim()) extra[envName] = v.trim().slice(0, 300);
  }
  return new Promise(resolve => {
    const lines = [];
    const child = fork(COLLECTOR, task ? [task] : [], {
      cwd: ROOT, silent: true,
      env: { ...process.env, ...extra, ELECTRON_RUN_AS_NODE: '1' }
    });
    const push = buf => {
      String(buf).split('\n').filter(l => l.trim()).forEach(l => {
        lines.push(l);
        win?.webContents.send('collect-log', l);
      });
    };
    child.stdout?.on('data', push);
    child.stderr?.on('data', push);
    child.on('error', err => resolve({ ok: false, error: err.message, log: lines }));
    child.on('exit', code => resolve({ ok: code === 0, code, log: lines }));
  });
});

/* ------------------------------------------------------------------ */
/* 금고 열쇠 — 비밀번호 대신 이 컴퓨터가 들고 있는다                       */
/*   Windows 계정에 묶인 보호(DPAPI)로 열쇠 파일을 감싼다.                 */
/*   사장님은 아무것도 외우지 않고, 자료는 그대로 암호화된 채 남는다.       */
/*   파일만 다른 컴퓨터로 옮겨서는 열리지 않는다.                          */
/* ------------------------------------------------------------------ */
ipcMain.handle('parse-xlsx', async (_e, arr) => {
  try {
    const { parseXlsxBuffer } = require(path.join(ROOT, 'xlsx_sheets.js'));
    const sheets = parseXlsxBuffer(Buffer.from(arr));
    return { ok: true, sheets };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('vault-key', async () => {
  const file = path.join(app.getPath('userData'), 'vault.key');
  const 보호 = safeStorage.isEncryptionAvailable();
  try {
    if (existsSync(file)) {
      const buf = await fs.readFile(file);
      let key = null;
      if (보호) { try { key = safeStorage.decryptString(buf); } catch { } }
      if (key == null) key = buf.toString('utf8');
      key = String(key).trim();
      if (!/^[A-Za-z0-9+/=]{40,}$/.test(key)) throw new Error('열쇠 파일을 읽지 못했습니다');
      return { ok: true, key, 보호 };
    }
    const key = nodeCrypto.randomBytes(32).toString('base64');
    await fs.writeFile(file, 보호 ? safeStorage.encryptString(key) : Buffer.from(key, 'utf8'));
    return { ok: true, key, 보호, 새로만듦: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

/* ------------------------------------------------------------------ */
/* 검색 자동완성 — 키 없이 "사람들이 실제로 치는 말" 을 확인한다           */
/*   브라우저에서는 CORS 로 막히는 호출이라 앱 본체가 대신 다녀온다.       */
/*   검색량(숫자)은 아니지만, 그 말이 실제 검색어인지와                    */
/*   뒤에 무엇을 더 붙여 찾는지를 알려 준다.                              */
/* ------------------------------------------------------------------ */
ipcMain.handle('suggest', async (_e, terms) => {
  const list = (Array.isArray(terms) ? terms : [terms])
    .filter(t => typeof t === 'string' && t.trim()).slice(0, 40);
  const norm = s => String(s).replace(/\s/g, '');
  const out = {};
  for (const term of list) {
    const url = 'https://ac.search.naver.com/nx/ac?' + new URLSearchParams({
      q: term, con: '0', frm: 'nv', ans: '2', r_format: 'json', r_enc: 'UTF-8',
      r_unicode: '0', t_koreng: '1', run: '2', rev: '4', q_enc: 'UTF-8', st: '100'
    });
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://search.naver.com/' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      const words = ((j.items || [])[0] || [])
        .map(x => Array.isArray(x) ? x[0] : x).filter(w => typeof w === 'string');
      out[term] = { ok: true, 실검색어: words.some(w => norm(w) === norm(term)), 연관: words.slice(0, 10) };
    } catch (e) {
      out[term] = { ok: false, error: e.message };
    }
    await new Promise(r => setTimeout(r, 120));   // 예의상 간격
  }
  return out;
});

/* 수집 결과 파일을 읽어 화면으로 넘긴다 */
ipcMain.handle('read-jsonl', async (_e, rel) => {
  const file = path.join(DATA, rel);
  if (!existsSync(file)) return [];
  let V1 = null;
  try { V1 = require(path.join(ROOT, 'chiyu_v1.js')); } catch { /* 화면 규칙 파일이 없으면 칸만 넘긴다 */ }
  try {
    const t = await fs.readFile(file, 'utf8');
    const out = [];
    t.split(/\n/).forEach(line => {
      if (!line.trim()) return;
      try {
        const r = JSON.parse(line);
        let codes = Array.isArray(r.reason_codes) ? r.reason_codes.slice(0, 8) : [];
        let rline = String(r.reason_line || '').slice(0, 180);
        if (V1 && (r.reason || r.order)) {
          const blob = [r.reason, r.order, r.reason_line].filter(Boolean).join(' ');
          codes = V1.extractReasonCodes(blob, r.result).slice(0, 8);
          if (!rline) rline = V1.reasonLine(r.reason || r.order || '');
        }
        out.push({
          layer: r.layer || '',
          source: r.source || '',
          title: r.title || '',
          result: r.result || '',
          benefit_type: r.benefit_type || '',
          disease_group: r.disease_group || '',
          disease_type: r.disease_type || '',
          body_part: r.body_part || '',
          occupation: r.occupation || r.occupation_text || '',
          url: r.url || '',
          decided_on: r.decided_on || '',
          year: r.year || '',
          case_no: r.case_no || '',
          court: r.court || '',
          instance: r.instance || '',
          reason_codes: codes,
          reason_line: rline,
          origin: r.origin || r.layer || '',
          side: r.side || '',
          why: r.why || rline,
          why_win: r.why_win || '',
          why_lose: r.why_lose || '',
          watch: r.watch || '',
          v: r.v || 0
        });
      } catch { /* skip bad line */ }
    });
    return out;
  } catch (e) { return []; }
});

ipcMain.handle('read-data', async (_e, name) => {
  const file = path.join(DATA, name);
  if (!existsSync(file)) return null;
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (e) { return null; }
});

ipcMain.handle('list-data', async () => {
  if (!existsSync(DATA)) return [];
  const out = [];
  const walk = async (dir, prefix) => {
    const names = await fs.readdir(dir, { withFileTypes: true });
    for (const ent of names) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(full, rel);
      else if (/\.(json|jsonl)$/i.test(ent.name)) {
        const st = await fs.stat(full);
        out.push({ name: rel.replace(/\\/g, '/'), size: st.size, at: st.mtime.toISOString() });
      }
    }
  };
  await walk(DATA, '');
  return out.sort((a, b) => b.at.localeCompare(a.at));
});

/* ------------------------------------------------------------------ */
/* 백업 — 브라우저에서는 못 하던 것                                       */
/* ------------------------------------------------------------------ */
ipcMain.handle('backup', async (_e, payload) => {
  try {
    if (!existsSync(BACKUP)) await fs.mkdir(BACKUP, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const file = path.join(BACKUP, `치유_백업_${stamp}.json`);
    await fs.writeFile(file, JSON.stringify(payload, null, 1), 'utf8');
    // 오래된 백업 정리 — 최근 30개만 남긴다
    const files = (await fs.readdir(BACKUP)).filter(f => f.startsWith('치유_백업_')).sort();
    for (const f of files.slice(0, Math.max(0, files.length - 30)))
      await fs.unlink(path.join(BACKUP, f)).catch(() => { });
    return { ok: true, path: file };
  } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('save-as', async (_e, { name, text }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), name)
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  await fs.writeFile(filePath, text, 'utf8');
  return { ok: true, path: filePath };
});

ipcMain.handle('open-path', async (_e, which) => {
  const map = { backup: BACKUP, data: DATA, root: ROOT };
  const target = map[which] || ROOT;
  if (!existsSync(target)) await fs.mkdir(target, { recursive: true });
  shell.openPath(target);
  return true;
});

ipcMain.handle('app-info', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  node: process.versions.node,
  root: ROOT, data: DATA, backup: BACKUP,
  hasCollector: existsSync(COLLECTOR)
}));
