/* 앱이 실제로 뜨고 화면이 붙는지 확인하는 자체 점검. `npm run smoke` 로 돈다. */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const { existsSync, readFileSync } = require('node:fs');

const ROOT = path.join(__dirname, '..');
const out = (k, v) => console.log(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
const FIXTURE = JSON.parse(readFileSync(path.join(ROOT, 'fixtures', '가명_7탭.json'), 'utf8'));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440, height: 940, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });

  // main.js 의 핸들러를 그대로 불러 붙인다
  require('./main.js');

  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.log('  [console] ' + message);
  });
  win.webContents.on('render-process-gone', (_e, d) => console.log('  [renderer 종료] ' + JSON.stringify(d)));

  const page = path.join(ROOT, '치유_대시보드.html');
  const htmlOk = existsSync(page);
  out('html 존재', htmlOk);
  out('html_exists', htmlOk);
  out('수집기 존재', existsSync(path.join(ROOT, '수집기.mjs')));
  out('v1js_exists', existsSync(path.join(ROOT, 'chiyu_v1.js')));
  out('keyword_engine_exists', existsSync(path.join(ROOT, '키워드_마케팅_엔진', 'keyword_engine.js')));

  await win.loadFile(page);
  await new Promise(r => setTimeout(r, 900));

  const r = await win.webContents.executeJavaScript(`(async()=>{
    const res={};
    res.제목=document.title;
    res.데스크톱감지=!!(window.chiyu&&window.chiyu.isDesktop);
    res.잠금화면=!!document.getElementById('lockGate');
    res.암호화가능=!!(window.crypto&&window.crypto.subtle);
    res.키워드엔진=!!window.ChiyuKeywordEngine;
    res.저장소=(()=>{try{localStorage.setItem('_t','1');localStorage.removeItem('_t');return true}catch(e){return false}})();
    // 잠금 해제 후 화면 점검
    const btn=document.getElementById('lockBtn');
    document.getElementById('lockPw').value='smoke-test-1234';
    const pw2=document.getElementById('lockPw2');
    if(pw2 && pw2.style.display!=='none') pw2.value='smoke-test-1234';
    btn.click();
    for(let i=0;i<40;i++){
      await new Promise(r=>setTimeout(r,200));
      if(document.getElementById('app').classList.contains('on'))break;
    }
    res.잠금오류=document.getElementById('lockErr').textContent||'(없음)';
    res.앱열림=document.getElementById('app').classList.contains('on');
    res.화면수=document.querySelectorAll('.view').length;
    res.사이드바=[...document.querySelectorAll('.nav-item[data-go]')].map(b=>b.textContent.trim().replace(/\\s+/g,''));
    res.수집화면=!!document.getElementById('view-collect');
    try{ if(typeof closeModal==='function') closeModal(); }catch(e){}
    // 수집 화면 렌더
    try{ go('collect'); res.수집화면렌더=document.getElementById('view-collect').innerHTML.length; }catch(e){ res.수집화면렌더='ERR '+e.message; }
    try{ go('archive'); const arch=document.getElementById('view-archive'); res.아카이브화면=!!arch; res.아카이브렌더=arch.innerHTML.length; const t=arch.innerText||''; res.아카이브제목=t.slice(0,80); res.아카이브과정=/질판위/.test(t)&&/심사청구/.test(t)&&/재심사/.test(t)&&/행정소송/.test(t); }catch(e){ res.아카이브화면=false; res.아카이브렌더='ERR '+e.message; }
    // 앱 정보
    try{ res.앱정보=await window.chiyu.info(); }catch(e){ res.앱정보='ERR '+e.message; }
    try{ res.자료파일=await window.chiyu.listData(); }catch(e){ res.자료파일='ERR '+e.message; }
    try{
      const sheets=${JSON.stringify(FIXTURE)};
      if(!window.ChiyuV1){res.v1={ok:false,err:'no ChiyuV1'};}
      else{
        let n=0; const uid=p=>p+'-'+(++n);
        const imp=ChiyuV1.importWorkbook(sheets,{uid,now:'2026-08-19T00:00:00.000Z'});
        const g=imp.cases.find(k=>k.caseNo==='G-01');
        const phone=imp.customers.filter(c=>(c.phone||'').replace(/\\D/g,'')==='01033333003');
        const casesA=phone[0]?imp.cases.filter(k=>k.customerId===phone[0].id):[];
        const layer=ChiyuV1.analysisExport({customers:imp.customers,cases:imp.cases,events:imp.events,payments:[]},{uid,now:'2026-08-19T00:00:00.000Z'});
        const pool=ChiyuV1.recommendPool([{id:'A',usage:'상업용',lat:1,lng:1,name:'c'},{id:'B',usage:'행정용',lat:1,lng:1,name:'a'}]);
        res.v1={
          ok:true,
          bodyCount:imp.bodyCount, indexCount:imp.indexCount, customers:imp.customers.length,
          samePhoneCases:casesA.length, shoulder:g&&g.bodyPart, progress:g&&g.progressLabel,
          channel:g&&g.sourceChannel, mask:ChiyuV1.maskRrn('900101-1234567'),
          forbidden:ChiyuV1.analysisForbiddenFields(layer), commercialPool:pool.length,
          appealDue:ChiyuV1.appealDueFromKnown('2026-06-01'),
          chips:(ChiyuV1.CHANNEL_PRIMARY||[]).join(',')
        };
      }
    }catch(e){ res.v1={ok:false,err:String(e&&e.message||e)}; }
    return res;
  })()`);

  Object.entries(r).forEach(([k, v]) => out(k, v));
  out('app_open', !!(r && r.앱열림));
  out('v1_ok', !!(r && r.v1 && r.v1.ok));
  const v = r && r.v1;
  const v1pass = v && v.ok && v.bodyCount === 4 && v.samePhoneCases === 2 && v.shoulder === '어깨'
    && v.progress === '특진중' && v.channel === '소개' && v.mask === '900101-1******'
    && Array.isArray(v.forbidden) && v.forbidden.length === 0 && v.commercialPool === 1
    && v.appealDue === '2026-08-30';
  out('v1_pass', !!v1pass);
  const fail = !htmlOk || !(r && r.앱열림) || !v1pass || !(r && r.키워드엔진);
  setTimeout(() => app.exit(fail ? 1 : 0), 300);
});
app.on('window-all-closed', () => app.exit(0));
