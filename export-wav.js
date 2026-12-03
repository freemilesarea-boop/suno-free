// songs.txt 에 적힌 곡들을 하나씩 열어서
// 스튜디오 → 익스포트 → 싱글트랙 → WAV 다운로드 를 자동으로 클릭합니다.
// 이미 받은 곡은 done.json 에 기록되어 다음 실행 때 건너뜁니다.
//
//   npm run export          일반 실행
//   npm run debug           단계마다 멈춰서 화면 확인 (Playwright Inspector)

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const steps = require('./steps');

const DEBUG = process.argv.includes('--debug');
const OUT_DIR = path.resolve('downloads');
const DEBUG_DIR = path.resolve('debug');
const DONE_FILE = path.resolve('done.json');
const MIN_GAP_MS = 8000; // 곡 사이 최소 간격 (계정 보호용)
const MAX_GAP_MS = 20000;

function readSongs() {
  if (!fs.existsSync('songs.txt')) {
    console.error('songs.txt 가 없습니다. 한 줄에 곡 주소 하나씩 적어주세요. (예: https://suno.com/song/xxxx)');
    process.exit(1);
  }
  return fs
    .readFileSync('songs.txt', 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const id = (l.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [l])[0];
      const url = l.startsWith('http') ? l : `https://suno.com/song/${id}`;
      return { id, url };
    });
}

const loadDone = () => (fs.existsSync(DONE_FILE) ? JSON.parse(fs.readFileSync(DONE_FILE, 'utf8')) : {});
const saveDone = (d) => fs.writeFileSync(DONE_FILE, JSON.stringify(d, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeName = (s) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);

function locate(page, step) {
  const visible = (l) => l.filter({ visible: true }).first(); // 숨은 같은 이름 요소는 무시
  if (step.selector) return visible(page.locator(step.selector));
  const opts = { name: step.name, exact: step.exact };
  if (step.role) return visible(page.getByRole(step.role, opts));
  if (step.text) return visible(page.getByText(step.text, { exact: step.exact }));
  // 역할을 모르면 버튼 → 메뉴항목 → 아무 글자 순으로 찾음
  return page
    .getByRole('button', opts)
    .or(page.getByRole('menuitem', opts))
    .or(page.getByRole('tab', opts))
    .or(page.getByText(step.name, { exact: step.exact }))
    .filter({ visible: true })
    .first();
}

// 곡 하나 처리. 중간에 새 탭(popup)이 열리면 그 탭으로 옮겨가서 계속 진행.
async function runSteps(startPage, song) {
  let page = startPage;
  const opened = [];
  let prevSkipped = false;
  try {
    for (const [i, step] of steps.entries()) {
      const what = step.name || step.text || step.selector || step.ms || '';
      const label = `단계 ${i + 1}/${steps.length} (${step.action} ${what})`;
      if (DEBUG) await page.pause();

      if (step.action === 'wait') {
        await sleep(step.ms);
        continue;
      }
      if (step.ifPrevious && prevSkipped) {
        console.log(`   - ${label}: 앞 단계를 건너뛰어서 같이 건너뜀`);
        continue;
      }
      prevSkipped = false;

      const target = locate(page, step);
      try {
        await target.waitFor({ state: 'visible', timeout: step.findTimeoutMs || 15000 });
      } catch (e) {
        if (step.optional) {
          console.log(`   - ${label}: 없음, 건너뜀`);
          prevSkipped = true;
          continue;
        }
        throw new Error(`${label}: 버튼을 찾지 못했습니다`);
      }
      console.log(`   · ${label}`);

      if (step.action === 'click') {
        await target.click();
        await sleep(step.afterMs ?? 1000);
      } else if (step.action === 'popup') {
        const [popup] = await Promise.all([
          page.context().waitForEvent('page', { timeout: 30000 }),
          target.click(),
        ]);
        await popup.waitForLoadState('domcontentloaded');
        opened.push(popup);
        page = popup;
        await sleep(step.afterMs ?? 3000);
      } else if (step.action === 'download') {
        const [download] = await Promise.all([
          page.waitForEvent('download', { timeout: step.timeoutMs || 300000 }),
          target.click(),
        ]);
        const title = safeName((await page.title()).replace(/\s*[|-]\s*Suno.*$/i, '')) || 'suno';
        const ext = path.extname(download.suggestedFilename()) || '.wav';
        const file = path.join(OUT_DIR, `${title}_${song.id.slice(0, 8)}${ext}`);
        await download.saveAs(file);
        return file;
      }
    }
    throw new Error('마지막에 download 단계가 없습니다 (steps.js 확인)');
  } catch (e) {
    // 실패 화면은 실제로 멈춘 탭 기준으로 캡처
    const shot = path.join(DEBUG_DIR, `${song.id.slice(0, 8)}.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    e.message += `\n     화면 캡처: ${shot}`;
    throw e;
  } finally {
    for (const p of opened) await p.close().catch(() => {});
  }
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(DEBUG_DIR, { recursive: true });
  const songs = readSongs();
  const done = loadDone();
  const todo = songs.filter((s) => !done[s.id]);
  console.log(`전체 ${songs.length}곡 / 이미 받음 ${songs.length - todo.length}곡 / 이번에 받을 곡 ${todo.length}곡`);

  const context = await chromium.launchPersistentContext('./profile', {
    channel: process.env.PW_CHANNEL ?? 'chrome', // 테스트용: PW_CHANNEL= 로 내장 크로미움
    headless: process.env.PW_HEADLESS === '1',
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
  });
  const page = context.pages()[0] || (await context.newPage());

  let ok = 0;
  let fail = 0;
  for (const [n, song] of todo.entries()) {
    console.log(`\n[${n + 1}/${todo.length}] ${song.url}`);
    try {
      await page.goto(song.url, { waitUntil: 'domcontentloaded' });
      await sleep(3000);
      const file = await runSteps(page, song);
      done[song.id] = { file, at: new Date().toISOString() };
      saveDone(done);
      ok++;
      console.log(`   ✔ 저장: ${file}`);
    } catch (e) {
      fail++;
      console.log(`   ✘ 실패: ${e.message}`);
    }
    if (n < todo.length - 1) await sleep(MIN_GAP_MS + Math.random() * (MAX_GAP_MS - MIN_GAP_MS));
  }

  console.log(`\n완료: 성공 ${ok} / 실패 ${fail}  → 파일 위치: ${OUT_DIR}`);
  await context.close();
})();
