export class ApiRequestError extends Error {
  constructor(message:string, public readonly code='INTERNAL_ERROR', public readonly requestId='local') { super(message); }
}

export async function requestApi<T>(operation:string,payload:Record<string,unknown> = {}):Promise<T> {
  if (!window.chiyu) {
    throw new ApiRequestError('치유 업무 시스템 Windows 앱에서 실행해 주세요. 이 로컬판은 별도 웹 서버를 사용하지 않습니다.','LOCAL_APP_REQUIRED');
  }
  try {
    const result=await window.chiyu.request(operation,payload) as T|{__chiyuError?:{message?:string;code?:string;requestId?:string}};
    const data=(result as {__chiyuError?:{message?:string;code?:string;requestId?:string}}).__chiyuError;
    if(data)throw new ApiRequestError(data.message??'요청을 처리하지 못했습니다.',data.code,data.requestId);
    return result as T;
  } catch (error) {
    if(error instanceof ApiRequestError)throw error;
    throw new ApiRequestError((error as Error).message);
  }
}
