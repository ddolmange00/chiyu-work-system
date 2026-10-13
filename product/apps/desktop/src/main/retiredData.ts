// 걷어낸 기능이 남긴 파일을 치운다(2026-10).
//
// GA4 연결을 없애면서 서비스 계정 JSON(개인키 포함)을 암호화해 둔 `마케팅/ga4.json.enc` 가 사용자 폴더에 남는다.
// 쓰는 곳이 없는 비밀을 디스크에 두지 않는다 — 프로그램이 켜질 때마다 한 번 지운다(없으면 아무 일도 하지 않는다).
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';

/** 지운 파일의 이름. 시험과 로그가 같은 이름을 본다. */
export const RETIRED_GA4_CREDENTIAL_FILE = path.join('마케팅', 'ga4.json.enc');

/**
 * 저장돼 있던 GA4 서비스 계정 파일을 지운다. 지웠으면 true, 원래 없었으면 false.
 * 지우지 못해도 프로그램 시작을 막지 않는다(권한 문제로 실패하면 사유를 돌려주고 넘어간다).
 */
export async function removeRetiredGa4Credentials(userData: string): Promise<{ removed: boolean; error?: string }> {
  const target = path.join(path.resolve(userData), RETIRED_GA4_CREDENTIAL_FILE);
  try {
    // force 는 없는 파일을 오류로 보지 않게 한다. 있었는지는 먼저 확인해 「지웠다」를 정확히 말한다.
    const existed = await stat(target).then(() => true, () => false);
    if (!existed) return { removed: false };
    await rm(target, { force: true });
    return { removed: true };
  } catch (error) {
    return { removed: false, error: error instanceof Error ? error.message : String(error) };
  }
}
