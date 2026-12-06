// "크롬이 바로 꺼졌습니다" 재현 테스트: 프로그램과 연결이 끊긴 크롬이 남아 있어도 다시 켜지는지
// node test/orphan.js
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const prof = path.join(os.tmpdir(), `sunowav-orphan-${Date.now()}`);
const child = path.join(__dirname, 'orphan-child.js');
const run = (mode) => {
  const r = cp.spawnSync(process.execPath, [child, mode, prof], { encoding: 'utf8', timeout: 120000 });
  const out = (r.stdout || '') + (r.stderr || '');
  console.log(`[${mode}] ${out.trim()}`);
  return /connected, title= ok/.test(out);
};
let ok = true;
console.log('1) 크롬을 켜고 프로그램만 끝냄 (연결 끊긴 크롬이 남음)');
ok = run('leave') && ok;
console.log('2) 다시 켜기 → 남아 있는 크롬에 다시 연결돼야 함');
ok = run('leave') && ok;
console.log('3) 포트 정보를 지워 연결할 수 없는 크롬 상황 → 정리하고 새로 켜져야 함');
fs.rmSync(path.join(prof, 'sunowav-debug-port'), { force: true });
fs.rmSync(path.join(prof, 'DevToolsActivePort'), { force: true });
ok = run('close') && ok;
console.log(ok ? 'ORPHAN_OK' : 'ORPHAN_FAIL');
process.exit(ok ? 0 : 1);
