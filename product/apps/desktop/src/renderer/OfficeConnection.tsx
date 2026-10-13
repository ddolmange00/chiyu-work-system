import { useEffect, useState, type ReactNode } from 'react';
import './office.css';

type State = { status: string; role?: string; displayName?: string; serverUrl?: string; officeName?: string; code?: string; error?: string };
type Bridge = {
  defaults(): Promise<{deviceName:string;profile?:{serverUrl:string;fingerprint:string;displayName:string}|null;version:string}>;
  status(): Promise<State>;
  importConnection(): Promise<{serverUrl:string;fingerprint:string;pairingKey?:string}|null>;
  enroll(input:Record<string,unknown>): Promise<{ok:boolean;error?:string}>;
  manage(operation:string,payload?:Record<string,unknown>): Promise<any>;
  refresh(): Promise<void>;
  forget(): Promise<void>;
};
export const officeBridge = (window as unknown as { chiyuOffice?: Bridge }).chiyuOffice;
const roleName = (role?: string) => role === 'owner' ? '운영자' : '직원';

export function OfficeRoot({ children }: { children: ReactNode }) {
  const api = officeBridge!;
  const [status, setStatus] = useState<State>({ status: 'checking' });
  const [connected, setConnected] = useState(false);
  const [serverUrl, setServerUrl] = useState('https://');
  const [fingerprint, setFingerprint] = useState('');
  const [pairingKey, setPairingKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [firstOwner, setFirstOwner] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [manageOpen, setManageOpen] = useState(false);
  const [overview, setOverview] = useState<any>(null);
  const [server, setServer] = useState<any>(null);
  const [choices, setChoices] = useState<Record<string,string>>({});
  const [invite, setInvite] = useState<{url:string;expiresAt:string;maxUses:number;hasInstaller:boolean}|null>(null);
  async function check() {
    const next = await api.status(); setStatus(next);
    if (next.status === 'active') setConnected(true);
    if (['DEVICE_REVOKED','ACCOUNT_DISABLED','AUTH_REQUIRED'].includes(next.code || '') || next.status === 'not_configured') setConnected(false);
  }
  useEffect(() => {
    let live = true;
    void api.defaults().then(value => { if (!live) return; setDeviceName(value.deviceName); if (value.profile) { setServerUrl(value.profile.serverUrl); setFingerprint(value.profile.fingerprint); setDisplayName(value.profile.displayName); } });
    const refresh = () => { void api.status().then(value => { if (!live) return; setStatus(value); if (value.status === 'active') setConnected(true); if (['DEVICE_REVOKED','ACCOUNT_DISABLED','AUTH_REQUIRED'].includes(value.code || '') || value.status === 'not_configured') setConnected(false); }).catch(error => { if (live) setStatus({status:'unavailable',error:String(error)}); }); };
    refresh(); const timer = window.setInterval(refresh, 5000);
    return () => { live = false; window.clearInterval(timer); };
  }, []);
  async function enroll(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('');
    try { const result = await api.enroll({serverUrl,fingerprint,displayName,deviceName,...(firstOwner ? {code} : {pairingKey})}); if (!result.ok) throw new Error(result.error); setCode(''); setPairingKey(''); await check(); }
    catch(error) { setMessage((error as Error).message); } finally { setBusy(false); }
  }
  async function loadManagement() {
    const [people, system] = await Promise.all([api.manage('accessOverview'), api.manage('office.serverStatus')]); setOverview(people); setServer(system);
  }
  async function action(operation: string, payload: Record<string,unknown>) {
    setBusy(true); setMessage('');
    try { const result = await api.manage(operation,payload); if (operation === 'office.backup') setMessage(`서버에 암호화 백업을 만들었습니다: ${result.filename}${result.secondaryError ? ' / 2차 백업 실패: '+result.secondaryError : ''}`); else setMessage('반영했습니다.'); await loadManagement(); }
    catch(error) { setMessage((error as Error).message); } finally { setBusy(false); }
  }
  const revoked = ['DEVICE_REVOKED','ACCOUNT_DISABLED'].includes(status.code || '');
  if (!connected) return <main className="office-connect-page">
    <section className="office-connect-card">
      <div className="office-eyebrow">CHIYU · OFFICE</div><h1>사무소 서버에 연결</h1>
      <p>고객·사건·일정은 24시간 서버 한 곳에 저장합니다.<br/>대표와 직원은 같은 앱을 설치하고 서로 다른 권한으로 사용합니다.</p>
      {status.status === 'pending' ? <div className="office-wait"><h2>대표의 승인을 기다리고 있습니다.</h2><p>대표 PC의 <b>서버·직원 관리</b>에서 이 기기를 승인하면 자동으로 열립니다.</p><button onClick={() => void check()}>승인 상태 확인</button></div> : <>
      {revoked && <div className="office-alert">이 기기의 접속 권한이 해제되었습니다. 대표에게 재등록 승인을 요청하세요. 서버 자료는 이 PC에 저장하지 않습니다.</div>}
      {status.status === 'profile_error' && <div className="office-alert">기기 인증정보를 읽지 못했습니다. 기존 연결 초기화 후 다시 등록하세요.</div>}
      <form onSubmit={enroll}>
        <button type="button" className="office-secondary" onClick={async () => { try { const file = await api.importConnection(); if(file){setServerUrl(file.serverUrl);setFingerprint(file.fingerprint);setPairingKey(file.pairingKey||'');setMessage(file.pairingKey?'연결 정보를 불러왔습니다.':'연결 파일에 연결 비밀이 없습니다. 운영자에게 최신 연결 파일을 받으세요(직원 등록 요청에 필요합니다).');} } catch(error){setMessage((error as Error).message);} }}>사무소 연결 파일 불러오기</button>
        <label>서버 주소<input aria-label="서버 주소" value={serverUrl} onChange={e=>setServerUrl(e.target.value)} placeholder="https://192.168.0.50:43120" required/></label>
        <label>서버 인증서 지문<input aria-label="서버 인증서 지문" className="office-fingerprint" value={fingerprint} onChange={e=>setFingerprint(e.target.value)} placeholder="서버 설치 때 발급한 64자리 지문" required/></label>
        <div className="office-input-row"><label>사용자 이름<input aria-label="사용자 이름" value={displayName} onChange={e=>setDisplayName(e.target.value)} maxLength={80} required/></label><label>컴퓨터 이름<input aria-label="컴퓨터 이름" value={deviceName} onChange={e=>setDeviceName(e.target.value)} maxLength={80} required/></label></div>
        {!firstOwner && <label>연결 비밀<input aria-label="연결 비밀" type="password" value={pairingKey} onChange={e=>setPairingKey(e.target.value)} autoComplete="off" required/><small>연결 파일을 불러오면 자동으로 채워집니다. 이 값을 아는 사람만 등록을 요청할 수 있으니 연결 파일을 사무소 밖에 올리지 마세요.</small></label>}
        <label className="office-checkbox"><input type="checkbox" checked={firstOwner} onChange={e=>setFirstOwner(e.target.checked)}/> 대표 PC의 최초 운영자 등록</label>
        {firstOwner && <label>일회용 운영자 등록 코드<input aria-label="운영자 등록 코드" type="password" value={code} onChange={e=>setCode(e.target.value)} autoComplete="off" required/><small>서버 설치 폴더의 ‘대표최초등록.txt’. 직원에게 전달하지 마세요.</small></label>}
        <button type="submit" disabled={busy || revoked || status.status === 'profile_error'}>{busy ? '서버 확인 중…' : firstOwner ? '운영자로 등록' : '직원 기기 등록 요청'}</button>
      </form></>}
      {message && <div className="office-message" role="status">{message}</div>}
      {status.error && <p className="office-error">{status.error}</p>}
      {!['not_configured','checking'].includes(status.status) && <button className="office-link" onClick={async () => { if(window.confirm('이 PC의 연결 정보만 지웁니다. 서버 자료는 삭제하지 않습니다. 계속할까요?')) await api.forget(); }}>이 PC의 연결 정보 초기화</button>}
      <footer>사무소 공유판 · 마케팅 자료도 24시간 서버에서 수집·저장합니다.<br/>서버가 꺼지면 저장할 수 없습니다. 개인금고로 우회 저장하지 않습니다.</footer>
    </section>
  </main>;
  return <div className="office-connected">
    <header className="office-headbar"><strong>치유 · 사무소 공유판</strong><span>{status.officeName} · {status.displayName} / {roleName(status.role)}</span><span className="office-connection-label">{status.status === 'active' ? '서버 연결됨' : '연결 확인 중'}</span><button onClick={() => { if(window.confirm('작성 중인 내용을 보관한 뒤 새로고침하세요. 화면을 다시 열까요?')) void api.refresh(); }}>자료 새로고침</button>{status.role === 'owner' && <button onClick={() => {setManageOpen(true);setMessage('');void loadManagement().catch(error=>setMessage(error.message));}}>서버·직원 관리</button>}</header>
    <div className="office-app-content" key={status.role}>{children}</div>
    {status.status !== 'active' && <div className="office-overlay"><div className="office-dialog"><h2>서버 연결을 확인하고 있습니다.</h2><p>작성 중인 화면은 유지합니다. 연결이 복구될 때까지 저장하지 않습니다.</p><p>{status.error}</p><button onClick={()=>void check()}>다시 연결</button></div></div>}
    {manageOpen && <div className="office-overlay"><section className="office-dialog office-management"><header><div><div className="office-eyebrow">OFFICE ADMINISTRATION</div><h2>서버·직원 관리</h2></div><button className="office-secondary" onClick={()=>setManageOpen(false)}>닫기</button></header>
      <p>운영자 권한은 대표 계정에 있습니다. 서버 PC를 직접 사용하거나 대표 PC를 계속 켜 둘 필요가 없습니다.</p>
      {message && <div className="office-message" role="status">{message}</div>}
      {server && <div className="office-server-summary"><div><small>마지막 서버 백업</small><strong>{server.lastBackupAt ? new Date(server.lastBackupAt).toLocaleString('ko-KR') : '아직 없음'}</strong></div><div><small>공공 아카이브</small><strong>{Number(server.archiveCount).toLocaleString()}건</strong></div><button disabled={busy} onClick={()=>void action('office.backup',{})}>지금 백업</button></div>}
      {server?.backupError && <div className="office-alert">백업 경고: {server.backupError}</div>}
      <h3>직원 초대 링크</h3>
      <p className="office-muted">링크를 받은 직원은 브라우저로 열어 설치 파일과 연결 파일을 받고, 등록을 요청합니다. 요청은 아래 «승인 대기»에서 승인해야 쓸 수 있습니다. 링크는 72시간·연결 파일 3번까지 쓸 수 있습니다. 사무실 네트워크(또는 VPN) 안에서만 열립니다.</p>
      <div className="office-input-row"><button disabled={busy} onClick={async()=>{setBusy(true);setMessage('');try{const made=await api.manage('office.createInvite',{hours:72,maxUses:3});setInvite(made);try{await navigator.clipboard.writeText(made.url);setMessage('초대 링크를 만들고 복사했습니다. 메신저로 직원에게 보내세요.');}catch{setMessage('초대 링크를 만들었습니다. 아래 칸에서 복사하세요.');}}catch(error){setMessage((error as Error).message);}finally{setBusy(false);}}}>직원 초대 링크 만들기</button><button className="office-secondary" disabled={busy} onClick={()=>{if(window.confirm('지금까지 만든 초대 링크를 모두 쓸 수 없게 할까요? 이미 등록된 컴퓨터는 그대로입니다.'))void action('office.revokeInvites',{}).then(()=>setInvite(null));}}>초대 링크 모두 무효화</button></div>
      {invite && <label>초대 링크<input aria-label="초대 링크" readOnly value={invite.url} onFocus={e=>e.currentTarget.select()}/><small>{new Date(invite.expiresAt).toLocaleString('ko-KR')}까지 · 연결 파일 {invite.maxUses}번{invite.hasInstaller?'':' · 이 서버에는 설치 파일이 없어 직원이 설치 파일을 따로 받아야 합니다'}</small></label>}
      <h3>승인 대기</h3>
      {!overview?.devices?.some((device:any)=>device.status==='pending') && <p className="office-muted">승인 대기 중인 기기가 없습니다.</p>}
      {overview?.devices?.filter((device:any)=>device.status==='pending').map((device:any)=><div className="office-device-row" key={device.deviceId}><div><b>{device.requestedName}</b><small>{device.name} · {device.lastIp}</small></div><select aria-label={`${device.name} 승인 권한`} value={choices[device.deviceId]||'staff'} onChange={e=>setChoices({...choices,[device.deviceId]:e.target.value})}><option value="staff">새 직원 계정</option>{overview.users.filter((user:any)=>user.active).map((user:any)=><option value={'user:'+user.userId} key={user.userId}>{user.displayName}의 추가 PC · {roleName(user.role)}</option>)}</select><button disabled={busy} onClick={()=>{const choice=choices[device.deviceId]||'staff'; if(choice.startsWith('user:')&&!window.confirm('선택한 기존 계정의 권한을 이 컴퓨터에 부여합니다. 실제 소유자를 확인했나요?'))return;void action('office.approveDevice',{deviceId:device.deviceId,displayName:device.requestedName,...(choice.startsWith('user:')?{userId:choice.slice(5)}:{role:choice})});}}>승인</button><button className="office-secondary" disabled={busy} onClick={()=>void action('office.revokeDevice',{deviceId:device.deviceId})}>거절</button></div>)}
      <h3>등록된 컴퓨터</h3>
      {overview?.devices?.filter((device:any)=>device.status!=='pending').map((device:any)=><div className="office-device-row" key={device.deviceId}><div><b>{device.userName||device.requestedName} · {roleName(device.role)}</b><small>{device.name} · {device.lastSeenAt?new Date(device.lastSeenAt).toLocaleString('ko-KR'):'접속 기록 없음'} · {device.lastIp}</small></div><span>{device.status==='active'?'접속 허용':'차단됨'}</span>{device.status==='active'&&<button className="office-secondary" disabled={busy} onClick={()=>{if(window.confirm(`${device.name}의 서버 접속을 차단할까요? 업무자료는 삭제되지 않습니다.`))void action('office.revokeDevice',{deviceId:device.deviceId});}}>접속 차단</button>}</div>)}
      <h3>직원 계정</h3>
      {overview?.users?.filter((user:any)=>user.role!=='owner').map((user:any)=><div className="office-device-row" key={user.userId}><b>{user.displayName}</b><span>{user.active?roleName(user.role):'사용 중지'}</span>{!!user.active&&<><select aria-label={`${user.displayName} 계정 권한`} value={user.role} disabled={busy} onChange={e=>void action('saveUser',{userId:user.userId,displayName:user.displayName,role:e.target.value})}><option value="staff">직원</option></select><button className="office-secondary" disabled={busy} onClick={()=>{if(window.confirm(`${user.displayName} 계정과 연결된 모든 PC를 차단할까요?`))void action('removeUser',{userId:user.userId});}}>계정 중지</button></>}</div>)}
      <p className="office-muted">백업은 서버의 backups 폴더에 저장합니다. 복구 코드는 백업과 별도로 보관해야 합니다. 마케팅 수집 설정은 마케팅 화면에서 관리합니다. 기존 개인금고의 완전 자동 이관은 별도 검수가 필요합니다.</p>
    </section></div>}
  </div>;
}
