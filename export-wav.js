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
const { chromium } = require('playwright');
const steps = require('./steps');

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
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const loadDone = () => (fs.existsSync(DONE_FILE) ? JSON.parse(fs.readFileSync(DONE_FILE, 'utf8')) : {});
const saveDone = (d) => fs.writeFileSync(DONE_FILE, JSON.stringify(d, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeName = (s) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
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

// Create 화면에서 체크된 곡들의 id/제목을 읽음.
// 1) 체크박스에서 위로 올라가다 처음 만나는 '곡이 들어있는 덩어리'에 곡이 딱 1개면 그 곡 (보통의 경우)
// 2) 여러 곡이 섞여 있으면(구조가 특이한 경우) 화면에서 같은 줄(세로 위치)에 있는 곡
async function readCheckedSongs(page) {
  const res = await page.evaluate((uuidSrc) => {
    const uuid = new RegExp(uuidSrc, 'i');
    const isChecked = (b) =>
      b.checked === true ||
      b.getAttribute('aria-checked') === 'true' ||
      b.getAttribute('data-state') === 'checked';
    const songLinks = (root) => [...root.querySelectorAll('a[href*="/song/"]')].filter((a) => uuid.test(a.href));
    const idOf = (a) => a.href.match(uuid)[0];
    // 숨겨진 input 대신 실제로 보이는 크기(8px 이상)의 감싼 요소 위치
    const shownRect = (el) => {
      for (let k = 0; el && k < 6; k++, el = el.parentElement) {
        const r = el.getBoundingClientRect();
        if (r.width >= 8 && r.height >= 8) return r;
      }
      return null;
    };
    const allLinks = songLinks(document)
      .map((a) => ({ a, id: idOf(a), r: a.getBoundingClientRect() }))
      .filter((l) => l.r.width > 0 && l.r.height > 0);

    const boxes = [...document.querySelectorAll('input[type=checkbox], [role=checkbox], [data-state=checked]')].filter(
      isChecked,
    );
    const out = [];
    const seen = new Set();
    const how = [];
    for (const box of boxes) {
      let id = null;
      // 1) 구조로 찾기
      let el = box;
      for (let k = 0; k < 15 && el && !id; k++) {
        el = el.parentElement;
        if (!el) break;
        const ids = [...new Set(songLinks(el).map(idOf))];
        if (ids.length === 1) id = ids[0];
        if (ids.length > 1) break; // 여러 곡 → 구조로는 판단 불가
      }
      if (id) how.push('구조');
      // 2) 위치로 찾기
      if (!id) {
        const br = shownRect(box);
        if (br) {
          const cy = br.top + br.height / 2;
          let best = null;
          for (const l of allLinks) {
            if (l.r.left < br.left) continue;
            const d = Math.abs(l.r.top + l.r.height / 2 - cy);
            if (!best || d < best.d) best = { id: l.id, d };
          }
          if (best && best.d <= 80) {
            id = best.id;
            how.push('위치');
          }
        }
      }
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const titled = allLinks.find((l) => l.id === id && l.a.textContent.trim());
      out.push({ id, title: (titled ? titled.a.textContent : '').trim() });
    }
    return { songs: out, boxes: boxes.length, how };
  }, UUID.source);
  console.log(`(체크박스 ${res.boxes}개 감지 → 곡 ${res.songs.length}개 / 찾은 방법: ${res.how.join(',') || '-'})`);
  return res.songs;
}

// 체크된 곡 체크박스를 전부 풂 (여러 곡이 체크돼 있으면 ⋯ 가 '여러 곡용 메뉴'로 바뀌기 때문)
async function uncheckAll(page) {
  for (let i = 0; i < 3; i++) {
    const n = await page.evaluate((uuidSrc) => {
      const uuid = new RegExp(uuidSrc, 'i');
      const isChecked = (b) =>
        b.checked === true ||
        b.getAttribute('aria-checked') === 'true' ||
        b.getAttribute('data-state') === 'checked';
      let clicked = 0;
      for (const box of document.querySelectorAll('input[type=checkbox], [role=checkbox], [data-state=checked]')) {
        if (!isChecked(box)) continue;
        // 곡 줄 안에 있는 체크박스만
        let el = box;
        let inSongRow = false;
        for (let k = 0; k < 12 && el && !inSongRow; k++) {
          el = el.parentElement;
          inSongRow = !!(el && [...el.querySelectorAll('a[href*="/song/"]')].some((a) => uuid.test(a.href)));
        }
        if (!inSongRow) continue;
        box.click();
        clicked++;
      }
      return clicked;
    }, UUID.source);
    if (!n) return;
    await sleep(500);
  }
}

function locate(page, step) {
  const visible = (l) => l.filter({ visible: true }).first(); // 숨은 같은 이름 요소는 무시
  if (step.selector) return visible(page.locator(step.selector));
  const opts = { name: step.name, exact: step.exact };
  if (step.role) return visible(page.getByRole(step.role, opts));
  if (step.text) return visible(page.getByText(step.text, { exact: step.exact }));
  return page
    .getByRole('button', opts)
    .or(page.getByRole('menuitem', opts))
    .or(page.getByText(step.name, { exact: step.exact }))
    .filter({ visible: true })
    .first();
}

// 수노 목록은 화면에 보이는 부분만 불러옴 → 곡이 아래로 밀려 있으면 스크롤하면서 찾음
// (스튜디오로 내보낸 곡이 맨 위에 계속 쌓여서 원래 곡은 점점 아래로 내려감)
async function scrollListUntil(page, link) {
  const found = () => link.count().then((n) => n > 0).catch(() => false);
  if (await link.waitFor({ state: 'attached', timeout: 5000 }).then(() => true).catch(() => false)) return true;
  // 곡 목록 링크가 하나라도 뜰 때까지 (페이지가 아직 그리는 중일 수 있음)
  await page.locator('a[href*="/song/"]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {});
  let stuck = 0;
  for (let i = 0; i < 80; i++) {
    const moved = await page
      .evaluate((toTop) => {
        // 곡 링크를 감싸고 있는 스크롤 영역 찾기
        const any = document.querySelector('a[href*="/song/"]');
        let el = any && any.parentElement;
        while (el && !(el.scrollHeight > el.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)))
          el = el.parentElement;
        el = el || document.scrollingElement;
        if (toTop) {
          el.scrollTop = 0;
          return true;
        }
        const before = el.scrollTop;
        el.scrollTop += Math.max(200, el.clientHeight * 0.8);
        return el.scrollTop !== before;
      }, i === 0)
      .catch(() => false);
    await sleep(500);
    if (await found()) {
      if (i > 0) console.log(`   · 목록을 내려서 찾음 (${i}번 스크롤)`);
      return true;
    }
    // 끝까지 내려왔으면 새 곡이 더 불러와질 시간을 조금 줌
    stuck = moved ? 0 : stuck + 1;
    if (stuck >= 3) return false;
    if (!moved) await sleep(1000);
  }
  return false;
}

// 곡의 ⋯ 메뉴 열기: Create 화면 목록에서 그 곡 줄의 ⋯ 를 누름.
// 목록에서 못 찾으면 곡 페이지로 가서 ⋯ 를 누름.
// ⋯ 버튼: aria-label 이 "More options..." 인 버튼, 또는 메뉴를 여는 버튼
const MENU_BTN = 'button[aria-label^="More options"], [role=button][aria-label^="More options"], button[aria-haspopup="menu"]';

async function openSongMenu(page, song) {
  const tag = song.id.slice(0, 8);
  if (!page.url().startsWith(CREATE_URL)) {
    // 페이지를 통째로 새로 불러오지 않고, 왼쪽 메뉴의 Create 를 눌러 바로 이동 (훨씬 빠름)
    const createPath = new URL(CREATE_URL).pathname;
    const nav = page.locator(`a[href="${createPath}"]`).filter({ visible: true }).first();
    const moved = await nav
      .click({ timeout: 3000 })
      .then(() => page.waitForURL((u) => u.pathname.startsWith(createPath), { timeout: 5000 }))
      .then(() => true)
      .catch(() => false);
    if (!moved) await page.goto(CREATE_URL, { waitUntil: 'domcontentloaded' });
  }
  await uncheckAll(page);
  const link = page.locator(`a[href*="${song.id}"]`).first();
  try {
    if (!(await scrollListUntil(page, link))) throw new Error('목록을 끝까지 내려도 없음');
    await uncheckAll(page); // 스크롤하면서 새로 그려진 줄에 체크가 남아 있을 수 있음
    await link.scrollIntoViewIfNeeded();
    await link.hover(); // ⋯ 버튼이 마우스를 올려야 생기는 경우 대비
    await sleep(200);
    const row = page
      .locator('div')
      .filter({ has: page.locator(`a[href*="${song.id}"]`) })
      .filter({ has: page.locator(MENU_BTN) })
      .last(); // 가장 안쪽 = 그 곡 한 줄
    await row.waitFor({ state: 'attached', timeout: 5000 });
    const btn = row.locator(MENU_BTN).last(); // 줄 맨 오른쪽 ⋯
    const btnName = (await btn.getAttribute('aria-label')) || (await btn.innerText().catch(() => '')) || '?';
    await btn.click();
    console.log(`   · 목록에서 ⋯ 열기 (누른 버튼: "${btnName.trim()}", 줄 안 메뉴버튼 ${await row.locator(MENU_BTN).count()}개)`);
    return;
  } catch (e) {
    const links = await page.locator(`a[href*="${song.id}"]`).count();
    const menus = await page.locator(MENU_BTN).count();
    fs.writeFileSync(path.join(DEBUG_DIR, `${tag}-create.html`), await page.content().catch(() => ''));
    await page.screenshot({ path: path.join(DEBUG_DIR, `${tag}-create.png`) }).catch(() => {});
    console.log(`   - 목록에서 못 찾음 (곡 링크 ${links}개, ⋯ ${menus}개, 주소 ${page.url()}) → 곡 페이지에서 시도`);
  }
  await page.goto(SONG_URL(song.id), { waitUntil: 'domcontentloaded' });
  const menu = page.locator('button[aria-label^="More options for"], ' + MENU_BTN).filter({ visible: true }).first();
  try {
    await menu.waitFor({ state: 'visible', timeout: 20000 });
  } catch (e) {
    fs.writeFileSync(path.join(DEBUG_DIR, `${tag}-song.html`), await page.content().catch(() => ''));
    throw new Error(`곡 페이지에서도 ⋯ 를 못 찾음 (주소 ${page.url()})`);
  }
  await menu.click();
  console.log('   · 곡 페이지에서 ⋯ 열기');
}

// 곡 하나 처리. 중간에 새 탭(popup)이 열리면 그 탭으로 옮겨가서 계속 진행.
async function processSong(startPage, song) {
  let page = startPage;
  const opened = [];
  let prevSkipped = false;
  let lastClick = null;
  try {
    await openSongMenu(page, song);
    await sleep(300);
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

      // waitFor + reopenSteps: 준비될 때까지 기다리되, 일정 시간 안 뜨면
      // 메뉴를 닫고(Esc) 바로 앞 단계들(⋯ → Download)을 다시 눌러봄 — 다운로드가 잠겨(🔒) 있을 때
      if (step.action === 'waitFor' && step.reopenSteps) {
        const until = Date.now() + (step.findTimeoutMs || 300000);
        const prevSteps = steps.slice(Math.max(0, i - step.reopenSteps), i);
        const t = locate(page, step);
        for (let round = 1; ; round++) {
          const slice = Date.now() + (step.reopenEveryMs || 8000);
          let ready = false;
          while (Date.now() < slice) {
            if ((await t.isVisible().catch(() => false)) && (await t.isEnabled().catch(() => false))) {
              ready = true;
              break;
            }
            await sleep(300);
          }
          if (ready) break;
          // 창은 떠 있는데 아직 준비 중이면 닫지 말고 계속 기다림
          const dialogOpen =
            (await t.isVisible().catch(() => false)) ||
            (await page.getByRole('dialog').filter({ visible: true }).count().catch(() => 0)) > 0;
          if (dialogOpen && Date.now() < until) {
            round--;
            continue;
          }
          if (Date.now() > until) throw new Error(`${label}: 다운로드 창이 끝내 안 열림`);
          console.log(`   ↻ 다운로드 창이 안 열림 (아직 잠김?) → 메뉴 닫고 다시 시도 (${round}번째)`);
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          await page.mouse.move(5, 5); // 하위 메뉴가 마우스에 걸려 열리지 않게
          await sleep(1500);
          for (const ps of prevSteps) {
            await locate(page, ps).click({ timeout: 10000 }).catch(() => {});
            await sleep(600);
          }
        }
        console.log(`   · ${label}`);
        await sleep(step.afterMs ?? 300);
        continue;
      }

      const target = locate(page, step);
      try {
        // retryPrev: 못 찾으면 바로 앞 클릭을 다시 눌러봄 (메뉴가 안 열렸을 때)
        for (let tryNo = 0; ; tryNo++) {
          try {
            await target.waitFor({ state: 'visible', timeout: step.findTimeoutMs || 15000 });
            break;
          } catch (err) {
            if (!step.retryPrev || tryNo >= (step.retryMax ?? 6) || !lastClick) throw err;
            console.log(`   ↻ ${label}: 안 보여서 앞 버튼(${lastClick.name || lastClick.text})을 다시 누름`);
            await locate(page, lastClick).click({ timeout: 10000 }).catch(() => {});
            await sleep(2000);
          }
        }
      } catch (e) {
        if (step.optional) {
          console.log(`   - ${label}: 없음, 건너뜀`);
          prevSkipped = true;
          continue;
        }
        throw new Error(`${label}: 버튼을 찾지 못했습니다`);
      }
      console.log(`   · ${label}`);

      if (step.action === 'waitFor') {
        const until = Date.now() + (step.findTimeoutMs || 15000);
        while (!(await target.isEnabled().catch(() => false))) {
          if (Date.now() > until) throw new Error(`${label}: 버튼이 끝내 눌릴 수 있는 상태가 안 됨`);
          await sleep(300);
        }
        await sleep(step.afterMs ?? 300);
      } else if (step.action === 'hover') {
        await target.hover();
        await sleep(step.afterMs ?? 800);
      } else if (step.action === 'click') {
        await target.click();
        lastClick = step;
        await sleep(step.afterMs ?? 400);
      } else if (step.action === 'popup') {
        const [popup] = await Promise.all([
          page.context().waitForEvent('page', { timeout: 30000 }),
          target.click(),
        ]);
        await popup.waitForLoadState('domcontentloaded');
        opened.push(popup);
        page = popup;
        await sleep(step.afterMs ?? 800);
      } else if (step.action === 'download') {
        // 눌렀는데 다운로드가 안 시작되면 다시 누름:
        //  - 수노가 "can't locate the asset" 오류를 띄우면 (WAV 가 아직 서버에 안 만들어짐) 5초 뒤 다시
        //  - 그냥 반응이 없으면 8초 뒤 다시
        const limit = step.timeoutMs || 300000;
        let download = null;
        const dl = page.waitForEvent('download', { timeout: limit });
        dl.then((d) => (download = d)).catch(() => {});
        await target.click();
        let lastClickAt = Date.now();
        const assetErr = page.getByText(/can.?t locate the asset/i).filter({ visible: true });
        const until = Date.now() + limit;
        while (!download) {
          await Promise.race([dl.catch(() => {}), sleep(500)]);
          if (download) break;
          if (Date.now() > until) throw new Error(`${label}: 다운로드가 시작되지 않음`);
          if ((await assetErr.count().catch(() => 0)) > 0) {
            console.log("   ↻ 수노: 아직 WAV 준비 안 됨 (can't locate the asset) → 5초 뒤 다시 누름");
            await sleep(5000);
          } else if (Date.now() - lastClickAt < (step.retryEveryMs || 8000)) {
            continue;
          } else {
            console.log('   ↻ 다운로드가 안 시작돼서 Download 를 다시 누름');
          }
          if (download) break;
          if (await target.isEnabled().catch(() => false)) {
            await target.click({ timeout: 5000 }).catch(() => {});
            lastClickAt = Date.now();
          }
        }
        const pageTitle = (await page.title()).replace(/\s*[|-]\s*Suno.*$/i, '');
        const title = safeName(song.title || pageTitle) || 'suno';
        const ext = path.extname(download.suggestedFilename()) || '.wav';
        if (ext.toLowerCase() !== '.wav') console.log(`   ⚠ 받은 파일 형식이 WAV 가 아님: ${download.suggestedFilename()}`);
        const file = path.join(OUT_DIR, `${title}_${song.id.slice(0, 8)}${ext}`);
        await download.saveAs(file);
        return file;
      }
    }
    throw new Error('마지막에 download 단계가 없습니다 (steps.js 확인)');
  } catch (e) {
    const shot = path.join(DEBUG_DIR, `${song.id.slice(0, 8)}.png`);
    await page.screenshot({ path: shot }).catch(() => {});
    e.message += `\n     화면 캡처: ${shot}`;
    throw e;
  } finally {
    for (const p of opened) await p.close().catch(() => {});
  }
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

// 지난번에 크롬이 비정상 종료됐다는 표시를 지움 → '복구' 팝업이 안 뜸
const T0 = Date.now();
const since = () => `[${((Date.now() - T0) / 1000).toFixed(1)}초]`; // 시작 후 경과 시간 (느린 곳 찾기용)
let CONTEXT = null; // 오류로 끝날 때도 크롬을 정상 종료하려고 보관
function markProfileCleanExit() {
  const pref = path.resolve('profile', 'Default', 'Preferences');
  try {
    const j = JSON.parse(fs.readFileSync(pref, 'utf8'));
    j.profile = { ...(j.profile || {}), exit_type: 'Normal', exited_cleanly: true };
    fs.writeFileSync(pref, JSON.stringify(j));
  } catch (e) {}
}

(async () => {
  fs.mkdirSync(DEBUG_DIR, { recursive: true });

  console.log(`${since()} 프로그램 시작`);
  markProfileCleanExit();
  // 폴더 고르는 동안 크롬도 같이 띄워서 수노를 미리 불러옴 (기다리는 시간 단축)
  const outDirP = chooseOutDir();
  const context = (CONTEXT = await chromium.launchPersistentContext('./profile', {
    channel: process.env.PW_CHANNEL ?? 'chrome', // 테스트용: PW_CHANNEL= 로 내장 크로미움
    headless: process.env.PW_HEADLESS === '1',
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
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
  console.log(`저장 폴더: ${OUT_DIR}`);

  let songs;
  if (FROM_FILE) {
    songs = readSongsFile();
  } else {
    await loadP;
    console.log(`${since()} 수노 페이지 열림 (목록 기다리는 중)`);
    // 수노 곡 목록이 실제로 뜰 때까지 기다림 (로딩 중에 [시작]을 누르는 일 방지)
    // 수노가 로딩(빙글빙글)에서 1분 넘게 멈춰 있을 때만 새로고침 (최대 2번) — 너무 자주 하면 다 뜨기 전에 끊김
    for (let attempt = 1; attempt <= 3; attempt++) {
      console.log(`${since()} ` + (attempt === 1 ? '수노 불러오는 중...' : `수노가 안 떠서 새로고침 (${attempt - 1}번째)`));
      const ok = await page
        .locator('a[href*="/song/"]')
        .first()
        .waitFor({ state: 'attached', timeout: 60000 })
        .then(() => true)
        .catch(() => false);
      if (ok) console.log(`${since()} 곡 목록 뜸`);
      if (ok || attempt === 3) break;
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    }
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
      songs = [];
      for (let t = 0; t < 10 && !songs.length; t++) {
        songs = await readCheckedSongs(page).catch(() => []); // 페이지가 바뀌는 중이면 잠깐 뒤 다시
        if (!songs.length) await sleep(500);
      }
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
    await uncheckAll(page); // 목록은 기억해뒀으니 체크는 풀고 한 곡씩 진행
    console.log('\n체크된 곡 (체크는 풀고 한 곡씩 진행):');
    songs.forEach((s, i) => console.log(`  ${i + 1}. ${s.title || s.id}`));
  }

  const done = loadDone();
  const todo = songs.filter((s) => !done[s.id]);
  console.log(`\n전체 ${songs.length}곡 / 이미 받음 ${songs.length - todo.length}곡 / 이번에 받을 곡 ${todo.length}곡`);

  if (APP) notify(`${todo.length}곡 다운로드 시작 (이미 받은 ${songs.length - todo.length}곡은 건너뜀)`);

  let ok = 0;
  let fail = 0;
  const failed = [];
  for (const [n, song] of todo.entries()) {
    console.log(`\n[${n + 1}/${todo.length}] ${song.title || song.id}`);
    try {
      const file = await processSong(page, song);
      done[song.id] = { title: song.title, file, at: new Date().toISOString() };
      saveDone(done);
      ok++;
      console.log(`   ✔ 저장: ${file}`);
    } catch (e) {
      fail++;
      failed.push(song.title || song.id);
      console.log(`   ✘ 실패: ${e.message}`);
    }
    if (n < todo.length - 1) await sleep(MIN_GAP_MS + Math.random() * (MAX_GAP_MS - MIN_GAP_MS));
  }

  console.log(`\n완료: 성공 ${ok} / 실패 ${fail}  → 파일 위치: ${OUT_DIR}`);
  await context.close();
  if (APP) {
    let msg = `완료!\n\n성공 ${ok}곡 / 실패 ${fail}곡\n저장 폴더: ${OUT_DIR}`;
    if (failed.length) msg += `\n\n실패한 곡 (다시 실행하면 이 곡들만 다시 시도):\n- ${failed.join('\n- ')}`;
    if ((await macDialog(msg, ['닫기', '폴더 열기'])) === '폴더 열기') execFileSync('open', [OUT_DIR]);
  }
})().catch(async (e) => {
  console.error(e);
  if (CONTEXT) await CONTEXT.close().catch(() => {});
  if (APP) await macDialog(`오류로 멈췄어요:\n${e.message}\n\n자세한 내용: logs/last-run.log`, ['확인'], { icon: 'stop' });
  process.exit(1);
});
