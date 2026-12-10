// 곡 하나당 실행할 클릭 순서 — 실제 수노 화면에서 녹화한 내용 기준 (2026-12)
//
// 흐름: 곡 페이지 ⋯ → Open in Studio → Single-track → Export menu → Full Song
//       → (내보낸 곡이 새로 생김) Go to Song (새 탭) → ⋯ → Download → WAV → Download
//
// action 종류:
//   hover    : 마우스만 올림 (하위 메뉴 ▸ 열기)
//   click    : 클릭.  role + name, 또는 text, 또는 selector 로 찾음
//   popup    : 클릭하면 새 탭이 열림 → 그 탭으로 옮겨서 다음 단계 진행
//   download : 클릭하면 파일이 내려옴 → downloads/ 에 저장
//   waitFor  : 그 버튼이 보이고 눌릴 수 있을 때까지 기다리기만 함
//   wait     : ms 만큼 대기
//   selectWav: 다운로드 창의 형식을 WAV 로 바꿈 (download 단계도 받기 전에 한 번 더 확인)
// exact: true  = 글자가 정확히 같을 때만
// optional: true = 없으면 건너뜀
// retryPrev: true = 못 찾으면 바로 앞 클릭을 다시 눌러봄 (최대 6번)
// ifPrevious: true = 바로 앞 단계를 건너뛰었으면 이것도 건너뜀
// findTimeoutMs = 버튼이 나타날 때까지 기다리는 최대 시간 (기본 15초)

module.exports = [
  // 1) (곡의 ⋯ 메뉴는 export-wav.js 가 먼저 열어둠) → 스튜디오
  { action: 'hover', name: 'Edit', exact: true, findTimeoutMs: 30000 }, // Edit ▸ 하위 메뉴 열기
  { action: 'click', text: /Open in Studio/i, findTimeoutMs: 30000, afterMs: 1000 }, // 'Open in Studio' 옆에 다른 글자가 붙어 있어도 찾음

  // 2) 스튜디오: 싱글트랙 → 익스포트 → 전체 곡
  { action: 'click', role: 'button', name: /^Single-track/, findTimeoutMs: 60000, afterMs: 1500, untilGone: true },
  { action: 'click', role: 'button', name: 'Export menu', exact: true, findTimeoutMs: 60000, afterMs: 800 },
  // 메뉴가 안 열렸으면 Export menu 를 최대 3번 다시 누름
  { action: 'click', role: 'button', name: 'Full Song', exact: true, findTimeoutMs: 4000, retryPrev: true },

  // 3) 내보내기가 끝나면 뜨는 "Go to Song" → 새 탭으로 열림 (렌더링 최대 5분 대기)
  { action: 'popup', role: 'link', name: 'Go to Song', exact: true, findTimeoutMs: 5 * 60 * 1000 },

  // 4) 내보낸 곡 페이지: ⋯ → Download → 형식 WAV 선택 → Download
  { action: 'click', selector: 'button[aria-label^="More options for"], button[aria-label^="More options"]', findTimeoutMs: 30000 },
  // 곡 페이지가 느리게 뜨면 ⋯ 를 눌러도 메뉴가 안 열림 (화면만 먼저 그려지고 버튼이 아직 작동 안 함)
  // → 8초 안에 Download 가 안 보이면 ⋯ 를 다시 누름 (최대 8번)
  { action: 'click', text: 'Download', exact: true, findTimeoutMs: 8000, retryPrev: true, retryMax: 8 },
  // 다운로드 창이 파일을 준비하는 동안 기다림 (Download 버튼이 눌릴 수 있게 될 때까지, 최대 5분)
  // 새로 내보낸 곡은 잠깐 Download 가 잠겨(🔒) 있음 → 8초 안에 창이 안 뜨면 ⋯ → Download 를 다시 누름
  { action: 'waitFor', role: 'button', name: 'Download', exact: true, findTimeoutMs: 5 * 60 * 1000, reopenSteps: 2, reopenEveryMs: 8000 },
  // 형식을 WAV 로 (드롭다운·버튼 묶음 등 모양이 달라도 찾아서 바꾸고, 바뀐 걸 확인)
  { action: 'selectWav' },
  { action: 'download', role: 'button', name: 'Download', exact: true, timeoutMs: 5 * 60 * 1000 },
];
