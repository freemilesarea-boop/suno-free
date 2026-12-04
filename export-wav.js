// 수노 WAV 자동 다운로드 (스튜디오 경로)
//
//   npm start               크롬이 Create 화면으로 열림 → 받을 곡 체크 → 터미널에서 Enter
//   npm start -- --file     songs.txt 에 적힌 곡 주소로 진행
//   npm run debug           단계마다 멈춰서 화면 확인 (Playwright Inspector)
//
// 곡마다: ⋯ → Open in Studio → Single-track → Export menu → Full Song
//        → Go to Song(새 탭) → ⋯ → Download → WAV → Download
// 이미 받은 곡은 done.json 에 기록되어 다음 실행 때 건너뜁니다.

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFile, execFileSync } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const engine = require('./lib/engine');
const { UUID, sleep, readCheckedSongsRetry, uncheckAll, runBatch } = engine;

const DEBUG = process.argv.includes('--debug');
const APP = process.argv.includes('--app'); // 앱(더블클릭)으로 실행: 터미널 대신 맥 알림창으로 안내
const FROM_FILE = process.argv.includes('--file');
const CREATE_URL = process.env.SUNO_CREATE_URL || 'https://suno.com/create';
const SONG_URL = (id) => `${process.env.SUNO_SONG_BASE || 'https://suno.com/song/'}${id}`;
let OUT_DIR = path.resolve('downloads'); // 실행할 때 폴더 선택 창에서 바뀜
const LAST_DIR_FILE = path.resolve('last-folder.txt');
const DEBUG_DIR = path.resolve('debug');
const DONE_FILE = path.resolve('done.json');
const MIN_GAP_MS = Number(process.env.MIN_GAP_MS ?? 1000); // 곡 사이 간격 (1~3초)
const MAX_GAP_MS = Number(process.env.MAX_GAP_MS ?? 3000);
const waitEnter = (msg) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(msg, () => {
      rl.close();
      resolve();
    });
  });

// ── 맥 알림창 (앱 모드용) ─────────────────────────────
// 주의: 반드시 비동기로 — 동기(execFileSync)로 띄우면 창이 떠 있는 동안 프로그램 전체가 멈춰서
// 크롬이 수노 페이지를 끝까지 못 불러옴
const osa = async (script) => (await execFileAsync('osascript', ['-e', script], { encoding: 'utf8' })).stdout.trim();
const q = (t) => JSON.stringify(String(t));
// 버튼을 누르면 그 버튼 이름, 취소하면 null
async function macDialog(text, buttons = ['확인'], { cancel, icon = 'note' } = {}) {
  const btns = '{' + buttons.map(q).join(', ') + '}';
  const def = q(buttons[buttons.length - 1]);
  const cancelPart = cancel ? ` cancel button ${q(cancel)}` : '';
  try {
    const out = await osa(
      `display dialog ${q(text)} with title "수노 WAV 다운로더" buttons ${btns} default button ${def}${cancelPart} with icon ${icon}`,
    );
    return out.replace(/^button returned:/, '');
  } catch (e) {
    return null;
  }
}
function notify(text) {
  if (process.platform !== 'darwin') return;
  osa(`display notification ${q(text)} with title "수노 WAV 다운로더"`).catch(() => {});
}

function readSongsFile() {
  if (!fs.existsSync('songs.txt')) {
    console.error('songs.txt 가 없습니다. 한 줄에 곡 주소 하나씩 적어주세요.');
    process.exit(1);
  }
  return fs
    .readFileSync('songs.txt', 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => ({ id: (l.match(UUID) || [l])[0], title: '' }));
}

// 저장할 폴더 고르기: --out <폴더> 가 있으면 그걸 쓰고, 맥이면 폴더 선택 창을 띄움.
// 창에서 취소하면 지난번 폴더(없으면 ~/suno-free/downloads) 사용.
async function chooseOutDir() {
  const outArg = process.argv.indexOf('--out');
  if (outArg !== -1 && process.argv[outArg + 1]) return path.resolve(process.argv[outArg + 1]);
  let last = fs.existsSync(LAST_DIR_FILE) ? fs.readFileSync(LAST_DIR_FILE, 'utf8').trim() : '';
  if (!last || !fs.existsSync(last)) last = OUT_DIR;
  if (process.platform !== 'darwin' || process.env.PW_HEADLESS === '1') return last;
  fs.mkdirSync(last, { recursive: true });
  const script = `POSIX path of (choose folder with prompt "WAV 파일을 저장할 폴더를 고르세요" default location (POSIX file ${JSON.stringify(last)}))`;
  try {
    const picked = await osa(script);
    if (picked) return picked.replace(/\/$/, '');
  } catch (e) {
    console.log('폴더 선택을 취소해서 지난번 폴더를 씁니다.');
  }
  return last;
}

const T0 = Date.now();
const since = () => `[${((Date.now() - T0) / 1000).toFixed(1)}초]`; // 시작 후 경과 시간 (느린 곳 찾기용)
let CONTEXT = null; // 오류로 끝날 때도 크롬을 정상 종료하려고 보관

(async () => {
  engine.configure({ createUrl: CREATE_URL, songUrl: SONG_URL, debugDir: DEBUG_DIR, debug: DEBUG });
  fs.mkdirSync(DEBUG_DIR, { recursive: true });

  console.log(`${since()} 프로그램 시작`);
  // 폴더 고르는 동안 크롬도 같이 띄워서 수노를 미리 불러옴 (기다리는 시간 단축)
  const outDirP = chooseOutDir();
  const context = (CONTEXT = await engine.launchBrowser(path.resolve('profile'), {
    headless: process.env.PW_HEADLESS === '1',
  }));
  console.log(`${since()} 크롬 켜짐`);
  // 프로그램이 중간에 꺼져도 크롬을 정상 종료 (다음 실행 때 '복구' 창 안 뜨게)
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(sig, () => context.close().finally(() => process.exit(1)));
  }
  const page = context.pages()[0] || (await context.newPage());
  const loadP = FROM_FILE ? Promise.resolve() : page.goto(CREATE_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});

  OUT_DIR = await outDirP;
  console.log(`${since()} 폴더 선택 끝`);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(LAST_DIR_FILE, OUT_DIR);
  engine.configure({ outDir: OUT_DIR });
  console.log(`저장 폴더: ${OUT_DIR}`);

  let songs;
  if (FROM_FILE) {
    songs = readSongsFile();
  } else {
    await loadP;
    console.log(`${since()} 수노 불러오는 중...`);
    if (await engine.waitForSongList(page)) console.log(`${since()} 곡 목록 뜸`);
    console.log('\n크롬 창에서 받을 곡들을 체크하세요.');
    for (;;) {
      if (APP) {
        const r = await macDialog(
          '크롬 창에서 받을 곡들을 체크한 뒤 [시작]을 누르세요.\n\n(로그인이 안 돼 있으면 먼저 크롬에서 수노에 로그인하세요)',
          ['취소', '시작'],
          { cancel: '취소' },
        );
        if (r !== '시작') {
          await context.close();
          return;
        }
      } else {
        await waitEnter('다 체크했으면 이 터미널을 클릭하고 Enter 를 누르세요 ▶ ');
      }
      songs = await readCheckedSongsRetry(page);
      if (songs.length) break;
      const html = await page.content().catch(() => '');
      if (html) fs.writeFileSync(path.join(DEBUG_DIR, 'create-page.html'), html);
      console.log('체크된 곡을 찾지 못했습니다.');
      if (!APP) {
        console.log('debug/create-page.html 을 Claude 에게 보내주세요.');
        await context.close();
        return;
      }
      await macDialog('체크된 곡을 찾지 못했어요.\nCreate 화면에서 곡 왼쪽 체크박스를 체크한 뒤 다시 [시작]을 눌러주세요.', ['확인'], {
        icon: 'caution',
      });
    }
    await engine.clearSelection(page); // 목록은 기억해뒀으니 선택은 완전히 비우고 한 곡씩 진행
    console.log('\n체크된 곡 (체크는 풀고 한 곡씩 진행):');
    songs.forEach((s, i) => console.log(`  ${i + 1}. ${s.title || s.id}`));
  }

  if (APP) notify(`${songs.length}곡 다운로드 시작 (이미 받은 곡은 건너뜀)`);
  const r = await runBatch(page, songs, { done: engine.doneStore(DONE_FILE), minGapMs: MIN_GAP_MS, maxGapMs: MAX_GAP_MS });

  await context.close();
  if (APP) {
    let msg = `완료!\n\n성공 ${r.ok}곡 / 실패 ${r.fail}곡\n저장 폴더: ${OUT_DIR}`;
    if (r.failed.length) msg += `\n\n실패한 곡 (다시 실행하면 이 곡들만 다시 시도):\n- ${r.failed.join('\n- ')}`;
    if ((await macDialog(msg, ['닫기', '폴더 열기'])) === '폴더 열기') execFileSync('open', [OUT_DIR]);
  }
})().catch(async (e) => {
  console.error(e);
  if (CONTEXT) await CONTEXT.close().catch(() => {});
  if (APP) await macDialog(`오류로 멈췄어요:\n${e.message}\n\n자세한 내용: logs/last-run.log`, ['확인'], { icon: 'stop' });
  process.exit(1);
});
