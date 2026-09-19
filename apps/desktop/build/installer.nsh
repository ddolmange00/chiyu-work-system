; 판례 아카이브(약 4GB)를 푸는 동안 설치 화면이 멈춘 것처럼 보여, 무엇을 하는 중인지 알린다.
!macro customInit
  SetDetailsPrint both
  DetailPrint "치유 업무 시스템 설치를 시작합니다."
!macroend

!macro customInstall
  SetDetailsPrint both
  DetailPrint "판례 아카이브 데이터베이스를 이 컴퓨터에 설치하는 중입니다. 약 4GB이며 몇 분 걸릴 수 있습니다."
  DetailPrint "설치가 끝나면 인터넷 연결 없이도 아카이브를 검색할 수 있습니다."
!macroend

!macro customUnInstall
  SetDetailsPrint both
  DetailPrint "판례 아카이브 데이터베이스를 제거하는 중입니다."
!macroend
