// 브라우저에서 화면만 보기 위한 다리.
//
// 화면은 window.chiyu(Electron 통로)로만 자료를 받는다. 그래서 브라우저로 열면 안내문만
// 나온다. 이 파일은 실제 앱에서 미리 받아 둔 응답(scripts/capture-preview-data.mjs)을
// 그 자리에 끼워 넣어, 포장을 기다리지 않고 브라우저에서 같은 화면을 보게 한다.
//
// 미리보기 빌드에만 실린다(VITE_CHIYU_PREVIEW). 설치본에는 들어가지 않는다.
// 손으로 지어낸 값이 아니라 실제 금고가 낸 응답이라 화면이 받는 모양과 같다.
import snapshot from '../../preview/preview-data.json';

type Bag = Record<string, unknown>;
const responses = snapshot as Bag;
const direct = (responses.__direct ?? {}) as Bag;

const READ_ONLY = '미리보기 화면입니다. 여기서는 자료를 바꾸거나 저장하지 않습니다.';

/** 뜬 응답 중 같은 통로를 찾는다. 요청 값이 조금 달라도 같은 통로면 그것을 준다. */
function lookup(operation: string, payload: Bag): unknown {
  const exact = responses[JSON.stringify([operation, payload])];
  if (exact !== undefined) return exact;
  for (const [key, value] of Object.entries(responses)) {
    if (key === '__direct') continue;
    try { if ((JSON.parse(key) as [string])[0] === operation) return value; } catch { /* 무시 */ }
  }
  return undefined;
}

export function installPreviewBridge(): void {
  if (window.chiyu) return;                       // 진짜 앱 안이면 손대지 않는다

  // 통로가 하나라도 빠지면 그 화면이 터진다. 이름을 일일이 적는 대신 Proxy 로 전부 받는다.
  const bridge = new Proxy({} as Record<string, unknown>, {
    get(_target, property: string) {
      if (property === 'request') {
        return async (operation: string, payload: Bag = {}) => {
          const found = lookup(operation, payload);
          if (found !== undefined) return found;
          // 저장·삭제는 성공한 척하지 않는다. 미리보기임을 화면에 그대로 알린다.
          return { __chiyuError: { message: READ_ONLY, code: 'PREVIEW_READ_ONLY', requestId: 'preview' } };
        };
      }
      if (property in direct) return async () => direct[property];
      if (property === 'then') return undefined;   // Promise 로 오인되지 않게
      return async () => { throw new Error(READ_ONLY); };
    },
    has() { return true; }
  });

  window.chiyu = bridge as unknown as NonNullable<Window['chiyu']>;
  document.documentElement.dataset.chiyuPreview = 'on';
}
