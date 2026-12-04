// 한 번만 실행: 크롬 창이 뜨면 수노에 로그인하고, 로그인이 끝나면 창을 닫으세요.
// 로그인 상태는 ./profile 폴더에 저장되어 export-wav.js 가 그대로 씁니다.
const path = require('path');
const { launchBrowser } = require('./lib/engine');

(async () => {
  const context = await launchBrowser(path.resolve('profile'));
  const page = context.pages()[0] || (await context.newPage());
  await page.goto('https://suno.com');
  console.log('크롬 창에서 수노에 로그인한 뒤, 창을 닫으면 끝납니다. (맥: Cmd+Q)');
  // 맥에서는 창만 닫아도 크롬이 안 꺼지므로, 탭이 닫히는 것도 끝으로 봄
  await new Promise((resolve) => {
    context.on('close', resolve);
    page.on('close', resolve);
  });
  await context.close().catch(() => {});
  console.log('로그인 상태 저장 완료.');
  process.exit(0);
})();
