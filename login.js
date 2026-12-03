// 한 번만 실행: 크롬 창이 뜨면 수노에 로그인하고, 로그인이 끝나면 창을 닫으세요.
// 로그인 상태는 ./profile 폴더에 저장되어 export-wav.js 가 그대로 씁니다.
const { chromium } = require('playwright');

(async () => {
  const context = await chromium.launchPersistentContext('./profile', {
    channel: 'chrome', // 실제 설치된 크롬 사용 (구글 로그인 차단 방지)
    headless: false,
    viewport: null,
    args: ['--start-maximized'],
  });
  const page = context.pages()[0] || (await context.newPage());
  await page.goto('https://suno.com');
  console.log('크롬 창에서 수노에 로그인한 뒤, 창을 닫으면 끝납니다.');
  await new Promise((resolve) => context.on('close', resolve));
  console.log('로그인 상태 저장 완료.');
})();
