// 윈도우 폴더 문제 확인: node test/win-folder.js
const fs = require('fs');
const path = require('path');
const engine = require('../lib/engine');
let fail = 0;
const tryRaw = (label, fn) => {
  try {
    fn();
    console.log(`[원래 방식] ${label}: 성공`);
  } catch (e) {
    console.log(`[원래 방식] ${label}: ${e.code} ${e.message}`);
  }
};
const root = path.parse(process.cwd()).root; // C:\ 또는 D:\
const kor = path.join(root, '루베르 컨텐츠 스튜디오 테스트');
fs.rmSync(kor, { recursive: true, force: true });
tryRaw(`mkdir recursive "${root}"`, () => fs.mkdirSync(root, { recursive: true }));
tryRaw(`mkdir recursive "${kor}" (없을 때)`, () => fs.mkdirSync(kor, { recursive: true }));
tryRaw(`mkdir recursive "${kor}" (있을 때)`, () => fs.mkdirSync(kor, { recursive: true }));
for (const d of [root, kor, path.join(kor, '하위 폴더'), path.join(require('os').homedir(), 'Music', '수노 WAV 테스트')]) {
  try {
    const r = engine.checkOutDir(d);
    console.log(`[고친 방식] checkOutDir("${d}") → ${r === null ? '쓸 수 있음' : r}`);
  } catch (e) {
    fail++;
    console.log(`[고친 방식] checkOutDir("${d}") 예외! ${e.message}`);
  }
  try {
    engine.ensureDir(d);
  } catch (e) {
    fail++;
    console.log(`[고친 방식] ensureDir("${d}") 예외! ${e.message}`);
  }
}
console.log(fail ? `FOLDER_FAIL ${fail}` : 'FOLDER_OK');
process.exit(fail ? 1 : 0);
