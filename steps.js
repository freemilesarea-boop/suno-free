// 곡 하나당 실행할 클릭 순서.
// 실제 수노 화면의 버튼 이름과 다르면 여기만 고치면 됩니다.
// (정확한 이름은 `npm run record` 로 직접 클릭을 녹화하면 나옵니다. README 참고)
//
// action 종류:
//   click    : 버튼/메뉴 클릭.  role(선택) + name(글자, 정규식 가능) 으로 찾음
//              또는 selector 에 CSS/Playwright 선택자를 직접 넣어도 됨
//   wait     : ms 만큼 대기
//   download : 이 클릭이 파일 다운로드를 일으킴 → 받아서 저장 (WAV 렌더링 대기 포함)
//
// optional: true 인 단계는 못 찾아도 건너뜀 (예: 가끔만 뜨는 확인 창)

module.exports = [
  // 1) 곡 페이지에서 스튜디오로 열기
  { action: 'click', role: 'button', name: /더 보기|More|More options|⋯/i, optional: true },
  { action: 'click', name: /스튜디오에서 열기|스튜디오|Open in Studio|Studio/i },
  { action: 'wait', ms: 4000 }, // 스튜디오 로딩

  // 2) 익스포트 → 싱글트랙 → WAV
  { action: 'click', name: /내보내기|익스포트|Export/i },
  { action: 'click', name: /싱글 ?트랙|Single ?Track/i },
  { action: 'click', name: /^WAV$|WAV/i, optional: true },

  // 3) 다운로드 (렌더링이 끝나고 파일이 내려올 때까지 기다림)
  { action: 'download', name: /다운로드|Download/i, timeoutMs: 5 * 60 * 1000 },
];
