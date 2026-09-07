// 사건 양식의 정본은 packages/case-forms 다. 서버·데스크톱·시드 스크립트가 같은 양식을 써야
// 엑셀 삽입·추출과 화면이 어긋나지 않는다. 이 파일은 옛 경로를 쓰던 코드를 위한 통로다.
import forms from '@chiyu/case-forms';
export const buildDefaultForms = forms.buildDefaultForms;
