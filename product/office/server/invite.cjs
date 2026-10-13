'use strict';
// 직원 초대 링크(https://서버:43120/i/<토큰>)로 여는 페이지와 내려받기.
// 링크로 받는 것은 설치 파일과 연결 파일뿐이다. 연결 파일로 등록을 «요청»한 뒤에도 운영자가 승인해야 쓸 수 있다.
const fs = require('node:fs');
const path = require('node:path');

const INVITE_ROUTE = /^\/i\/([A-Za-z0-9_-]{43})(\/connection\.json|\/setup\.exe)?$/;
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY'
};
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const groupFingerprint = value => String(value || '').toUpperCase().replace(/[^0-9A-F]/g, '').replace(/(.{4})(?=.)/g, '$1 ');

function shell(title, body) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)}</title>
<style>body{margin:0;background:#f6f7f9;color:#1d232b;font:16px/1.6 "Malgun Gothic","Apple SD Gothic Neo",sans-serif}main{max-width:640px;margin:0 auto;padding:32px 16px}h1{font-size:22px;margin:0 0 4px}.muted{color:#5a6573;font-size:14px}ol{padding-left:20px}li{margin:14px 0}a.button{display:inline-block;background:#1f5eff;color:#fff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600}a.button.secondary{background:#fff;color:#1f5eff;border:1px solid #1f5eff}code{background:#e9edf2;padding:2px 6px;border-radius:4px;font-size:13px;word-break:break-all}.box{background:#fff;border:1px solid #dde2e8;border-radius:10px;padding:16px 18px;margin-top:20px}</style></head><body><main>${body}</main></body></html>`;
}
function invitePage({ token, officeName, fingerprint, expiresAt, remaining, hasInstaller, installerName }) {
  // /i/<토큰> 아래 상대 주소는 /i/ 로 풀리므로 절대 경로로 건다. 토큰은 경로 검사에서 base64url 43자로 이미 확인했다.
  const base = `/i/${escapeHtml(token)}`;
  const until = new Date(expiresAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' });
  const step1 = hasInstaller
    ? `<a class="button" href="${base}/setup.exe" download>설치 파일 받기</a><div class="muted">${escapeHtml(installerName)} — 받은 뒤 실행해 설치합니다. 코드서명 없는 내부용이라 Windows가 경고하면 «추가 정보 → 실행»을 누르세요.</div>`
    : `<div class="muted">이 서버에는 설치 파일이 올라와 있지 않습니다. 운영자에게 «치유 사무소 공유판» 설치 파일을 받아 설치하세요.</div>`;
  return shell('치유 사무소 공유판 초대', `<h1>${escapeHtml(officeName || '치유 노무사사무소')} 초대</h1>
<div class="muted">이 링크는 ${escapeHtml(until)}까지, 연결 파일을 ${escapeHtml(remaining)}번 더 받을 수 있습니다. 다른 사람에게 전달하지 마세요.</div>
<ol>
<li><b>설치</b><br>${step1}</li>
<li><b>연결 파일 받기</b><br><a class="button secondary" href="${base}/connection.json" download="사무소연결.chiyuoffice.json">연결 파일 받기</a><div class="muted">받을 때마다 남은 횟수가 하나 줄어듭니다.</div></li>
<li><b>연결</b><br>프로그램을 열고 «연결 파일 불러오기»로 방금 받은 파일을 고른 뒤 이름을 넣어 등록을 요청합니다.</li>
<li><b>승인 기다리기</b><br>운영자가 승인하면 바로 쓸 수 있습니다.</li>
</ol>
<div class="box"><b>보안 확인</b><div class="muted">프로그램이 보여 주는 서버 지문이 아래와 같아야 합니다. 다르면 연결하지 말고 운영자에게 알리세요.</div><code>${escapeHtml(groupFingerprint(fingerprint))}</code></div>`);
}
function notFoundPage() {
  return shell('초대 링크 없음', '<h1>초대 링크를 쓸 수 없습니다</h1><p class="muted">링크가 틀렸거나 기한·횟수가 끝났거나 운영자가 무효로 했습니다. 운영자에게 새 초대 링크를 받으세요.</p>');
}
/** 서버 설치 폴더의 client\ 안에 있는 대표·직원용 설치 파일(.exe). 없으면 null. */
function clientInstaller(installRoot) {
  const folder = path.join(installRoot, 'client');
  try {
    const found = fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile() && /\.exe$/i.test(entry.name)).map(entry => entry.name).sort();
    if (!found.length) return null;
    const file = path.join(folder, found[found.length - 1]);
    return { file, name: found[found.length - 1], size: fs.statSync(file).size };
  } catch { return null; }
}
/** 초대로 내주는 연결 파일. 대표최초등록 코드나 복구 코드는 절대 넣지 않는다. */
function inviteConnection({ serverUrl, fingerprint, pairingKey }) {
  return { format: 'chiyu-office-connection', version: 1, serverUrl, fingerprint, pairingKey };
}
/**
 * GET /i/<토큰>[/connection.json|/setup.exe] 처리기.
 * pairingKey(): 지금의 연결 비밀, connection(): {serverUrl, fingerprint}, onFailure(ip, code): 실패 잠금에 알림.
 */
function createInviteHandler({ auth, installRoot, pairingKey, connection, onFailure = () => {} }) {
  return async function serveInvite(response, raw, part, ip) {
    const page = (status, html) => { response.writeHead(status, PAGE_HEADERS); response.end(html); };
    const download = (type, fallback, name, extra = {}) => ({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra });
    try {
      if (part === '/connection.json') {
        const key = pairingKey();
        if (!key) { const error = new Error('서버에 연결 비밀이 없습니다.'); error.code = 'PAIRING_KEY_NOT_SET'; throw error; }
        auth.consumeInvite(raw, ip);   // 연결 비밀이 있을 때만 한 번 쓴 것으로 센다
        response.writeHead(200, download('application/json; charset=utf-8', 'chiyuoffice.json', '사무소연결.chiyuoffice.json'));
        response.end(JSON.stringify(inviteConnection({ ...connection(), pairingKey: key }), null, 2));
        return;
      }
      const state = auth.checkInvite(raw), installer = clientInstaller(installRoot);
      if (part === '/setup.exe') {
        if (!installer) { page(404, notFoundPage()); return; }
        response.writeHead(200, download('application/octet-stream', 'chiyu-office-setup.exe', installer.name, { 'Content-Length': installer.size }));
        await new Promise((resolve, reject) => { const stream = fs.createReadStream(installer.file); stream.on('error', reject); response.on('close', resolve); stream.pipe(response); });
        return;
      }
      page(200, invitePage({ token: raw, officeName: auth.get('office_name'), fingerprint: connection().fingerprint, expiresAt: state.expiresAt, remaining: state.remaining, hasInstaller: Boolean(installer), installerName: installer?.name }));
    } catch (error) {
      onFailure(ip, error.code);
      if (response.headersSent) { response.destroy(); return; }
      if (error.code === 'INVITE_INVALID') page(404, notFoundPage());
      else { page(500, notFoundPage()); process.stderr.write(`INVITE_ERROR ${error.code || error.name || 'Error'}\n`); }
    }
  };
}
module.exports = { createInviteHandler, INVITE_ROUTE, PAGE_HEADERS, escapeHtml, groupFingerprint, invitePage, notFoundPage, clientInstaller, inviteConnection };
