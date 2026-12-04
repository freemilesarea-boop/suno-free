// 맥: 애플 개발자 인증서가 없으므로 ad-hoc 서명을 해둠.
// 서명이 아예 없으면 macOS 가 "손상된 앱"이라고 막아버리고,
// ad-hoc 서명이 있으면 [시스템 설정 › 개인정보 보호 및 보안 › 그래도 열기] 로 열 수 있음.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'darwin') return;
  const appPath = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--verbose=2', appPath], { stdio: 'inherit' });
};
