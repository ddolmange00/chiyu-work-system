'use strict';
// 링크 설치 폴더 만들기의 가벼운 시험 — 7za·실제 아카이브 없이 돈다.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const web = require('../scripts/publish-web.cjs');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chiyu-publish-web-'));
  try {
    // 주소는 cmd·PowerShell 에 그대로 들어가므로 따옴표·%·공백 등은 거부한다.
    assert.equal(web.normalizeBaseUrl('https://files.example.com/chiyu'), 'https://files.example.com/chiyu/');
    assert.equal(web.normalizeBaseUrl('http://192.168.0.20:8080'), 'http://192.168.0.20:8080/');
    for (const bad of ['', 'ftp://a/', "https://a/'; calc; '", 'https://a/%TEMP%/', 'https://a/b c/', 'https://a/"x"/', 'https://a/x&y']) assert.throws(() => web.normalizeBaseUrl(bad), /BASE_URL_INVALID/, bad);

    // 조각으로 나눈 뒤 다시 합치면 원본과 같고, 조각·전체 SHA-256 이 맞다.
    const source = path.join(dir, 'archive.bin'); fs.writeFileSync(source, crypto.randomBytes(10 * 1024 + 7));
    const out = path.join(dir, 'out'); fs.mkdirSync(out);
    const split = await web.splitFile(source, out, 'public-archive.sqlite3', 4096);
    assert.equal(split.parts.length, 3); assert.deepEqual(split.parts.map(part => part.bytes), [4096, 4096, 2055]);
    assert.equal(split.sha256, await web.sha256File(source));
    const joined = Buffer.concat(split.parts.map(part => fs.readFileSync(path.join(out, part.file))));
    assert.ok(joined.equals(fs.readFileSync(source)));
    for (const part of split.parts) { assert.match(part.file, /^[A-Za-z0-9._-]+$/); assert.equal(part.sha256, await web.sha256File(path.join(out, part.file))); }
    // 조각 크기의 정확한 배수여도 빈 조각을 만들지 않는다.
    fs.writeFileSync(source, crypto.randomBytes(8192));
    assert.equal((await web.splitFile(source, out, 'even', 4096)).parts.length, 2);

    // 링크 설치 스크립트: 목록 주소와 SHA-256 이 박혀 있고, Install-Server 에도 넘긴다. 비밀은 없다.
    const ps = web.renderWebInstall({ manifestUrl: 'https://a.example/chiyu/manifest.json', manifestSha256: 'AB'.repeat(32) });
    assert.ok(ps.includes("$ManifestUrl = 'https://a.example/chiyu/manifest.json'") && ps.includes(`$ManifestSha256 = '${'AB'.repeat(32)}'`));
    assert.ok(ps.includes('-ManifestUrl $ManifestUrl -ManifestSha256 $ManifestSha256'));
    assert.ok(ps.includes(`ChiyuOfficeSetup\\${web.VERSION}`));
    assert.equal(/pairingKey|bootstrap|API_KEY|SECRET/i.test(ps), false);
    const cmd = web.renderCmd('https://a.example/chiyu/');
    assert.ok(cmd.includes("'https://a.example/chiyu/web-install.ps1'") && cmd.includes('-Verb RunAs'));
    assert.equal(/%[^~]/.test(cmd.replace(/%~dp0/g, '')), false, 'cmd 안에 % 변수가 없어야 합니다');
    assert.ok(/^[\x00-\x7f]*$/.test(cmd), 'cmd 는 ASCII 로만 씁니다');
    const html = web.renderIndex({ baseUrl: 'https://a.example/chiyu/', manifest: { archive: { bytes: 4.5 * 1024 ** 3 }, client: { file: 'chiyu-office-client-setup.exe' } } });
    assert.ok(html.includes('chiyu-server-install.cmd') && html.includes('chiyu-office-client-setup.exe') && html.includes('4.5GB'));

    // LAN 에 잠깐 띄우는 정적 서버: 이어받기(Range)를 지원하고 폴더 밖은 못 연다.
    fs.writeFileSync(path.join(out, 'index.html'), 'hello world');
    const server = web.serve(out, 0); await new Promise(resolve => server.once('listening', resolve));
    const port = server.address().port;
    const get = (route, headers = {}) => new Promise((resolve, reject) => require('node:http').get({ host: '127.0.0.1', port, path: route, headers }, response => { const parts = []; response.on('data', part => parts.push(part)); response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(parts).toString('utf8'), headers: response.headers })); }).on('error', reject));
    assert.equal((await get('/')).body, 'hello world');
    const ranged = await get('/index.html', { Range: 'bytes=6-' }); assert.equal(ranged.status, 206); assert.equal(ranged.body, 'world'); assert.equal(ranged.headers['content-range'], 'bytes 6-10/11');
    assert.equal((await get('/index.html', { Range: 'bytes=50-60' })).status, 416);
    assert.equal((await get('/..%2Farchive.bin')).status, 404);
    assert.equal((await get('/%E0%A4%A')).status, 400);
    await new Promise(resolve => server.close(resolve));
    console.log('PASS publish-web: 주소 검사, 아카이브 조각·SHA-256, 링크 설치 스크립트, 이어받기 정적 서버');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
