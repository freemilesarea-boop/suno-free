// 수노 WAV 다운로더 — 데스크톱 앱 (Electron)
// 창에서 버튼만 누르면 됨. 실제 클릭 자동화는 lib/engine.js (터미널 버전과 같은 코드)
const { app, BrowserWindow, ipcMain, dialog, shell, powerSaveBlocker } = require('electron');
const fs = require('fs');
const path = require('path');
const engine = require('../lib/engine');

const REPO = 'freemilesarea-boop/suno-free';
const USER = app.getPath('userData');
const SETTINGS_FILE = path.join(USER, 'settings.json');
const PROFILE_DIR = path.join(USER, 'chrome-profile'); // 수노 로그인 상태 저장
const DONE_FILE = path.join(USER, 'done.json');
const LOG_FILE = path.join(USER, 'last-run.log');

let win = null;
let context = null; // 크롬
let page = null;
let busy = false;
let stopRequested = false;
let opening = null;

// ── 설정 ──
function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch (e) {
    return {};
  }
}
function saveSettings(s) {
  engine.ensureDir(USER);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2));
}
const settings = loadSettings();
if (!settings.outDir) settings.outDir = path.join(app.getPath('music'), '수노 WAV');
// 자동 테스트(--e2e-test)에서는 저장 폴더를 지정
if (process.env.SUNOWAV_OUTDIR) settings.outDir = process.env.SUNOWAV_OUTDIR;

// ── 창으로 보내기 ──
const send = (ch, data) => win && !win.isDestroyed() && win.webContents.send(ch, data);
const status = (state, text) => send('status', { state, text });
let logStream = null;
function log(...a) {
  const line = a.join(' ');
  console.log(line);
  try {
    if (!logStream) logStream = fs.createWriteStream(LOG_FILE, { flags: 'w' });
    logStream.write(line + '\n');
  } catch (e) {}
  send('log', line);
}

engine.configure({ log, debugDir: path.join(USER, 'debug'), outDir: settings.outDir });

// ── 크롬 + 수노 열기 ──
async function openSuno() {
  if (opening) return opening;
  opening = (async () => {
    try {
      if (!context) {
        status('loading', '크롬 켜는 중...');
        try {
          context = await engine.launchBrowser(PROFILE_DIR);
        } catch (e) {
          context = null;
          if (/CHROME_NOT_FOUND/.test(e.message)) {
            status('nochrome', '크롬(Google Chrome)이 설치돼 있어야 해요.');
          } else {
            status('error', '크롬을 켜지 못했어요: ' + e.message.split('\n')[0]);
          }
          log(e.message);
          return;
        }
        context.on('close', () => {
          context = null;
          page = null;
          if (!quitting) status('closed', '크롬 창이 닫혔어요.');
        });
      }
      page = context.pages()[0] || (await context.newPage());
      status('loading', '수노 불러오는 중...');
      await page.goto(engine.cfg.createUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
      const ok = await engine.waitForSongList(page);
      if (!context) return;
      if (ok) status('ready', '크롬 창에서 받을 곡들을 체크한 뒤 [체크한 곡 받기]를 누르세요.');
      else {
        status('login', '크롬 창에서 수노에 로그인해 주세요. 로그인하고 Create 화면에 곡 목록이 보이면 자동으로 넘어가요.');
        // 로그인 끝나고 곡 목록이 뜰 때까지 계속 지켜봄 (새로고침 없이)
        while (context && !busy) {
          const tab = context.pages().find((p) => /suno\.com\/create|\/create/.test(p.url())) || page;
          const seen = await tab
            .locator('a[href*="/song/"]')
            .first()
            .waitFor({ state: 'attached', timeout: 3000 })
            .then(() => true)
            .catch(() => false);
          if (seen) {
            page = tab;
            if (!busy) status('ready', '크롬 창에서 받을 곡들을 체크한 뒤 [체크한 곡 받기]를 누르세요.');
            break;
          }
          await engine.sleep(1000);
        }
      }
    } finally {
      opening = null;
    }
  })();
  return opening;
}

async function startBatch() {
  if (busy) return;
  if (!context || !page || page.isClosed()) {
    await openSuno();
    if (!page) return;
  }
  busy = true;
  stopRequested = false;
  const blocker = powerSaveBlocker.start('prevent-app-suspension'); // 받는 동안 맥이 앱을 재우지 않게
  try {
    // 사용자가 다른 탭에서 체크했을 수도 있으니 수노 Create 탭을 찾음
    const tabs = context.pages().filter((p) => /\/create/.test(p.url()));
    if (tabs.length) page = tabs[tabs.length - 1];
    log(`수노 WAV 다운로더 v${app.getVersion()} (${process.platform === 'darwin' ? '맥' : process.platform === 'win32' ? '윈도우' : process.platform})`);
    const bad = engine.checkOutDir(settings.outDir);
    if (bad) {
      log('저장 폴더 문제: ' + bad);
      status('ready', bad);
      return;
    }
    status('reading', '체크한 곡 읽는 중...');
    const songs = await engine.readCheckedSongsRetry(page);
    if (!songs.length) {
      status('ready', '체크된 곡을 찾지 못했어요. 크롬의 Create 화면에서 곡 왼쪽 체크박스를 체크한 뒤 다시 눌러주세요.');
      return;
    }
    await engine.clearSelection(page); // 곡 목록은 기억해뒀으니 선택은 완전히 비우고 한 곡씩
    log(`체크된 곡 ${songs.length}개:`);
    songs.forEach((s, i) => log(`  ${i + 1}. ${s.title || s.id}`));
    engine.configure({ outDir: settings.outDir });
    send('songs', songs.map((s) => ({ id: s.id, title: s.title || s.id })));
    status('running', '받는 중... (크롬 창은 건드리지 마세요)');
    const r = await engine.runBatch(page, songs, {
      done: engine.doneStore(DONE_FILE),
      progress: (p) => send('progress', { ...p, song: { id: p.song.id, title: p.song.title } }),
      shouldStop: () => stopRequested,
    });
    send('result', { ...r, outDir: settings.outDir });
    status('ready', r.stopped ? '멈췄어요. 다시 체크하고 받을 수 있어요.' : '끝! 더 받을 곡이 있으면 다시 체크하고 누르세요.');
  } catch (e) {
    log('오류: ' + e.message);
    status(context ? 'ready' : 'closed', '오류로 멈췄어요: ' + e.message.split('\n')[0]);
  } finally {
    powerSaveBlocker.stop(blocker);
    busy = false;
  }
}

// 새 버전 확인 (GitHub Releases)
async function checkUpdate() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return;
    const j = await res.json();
    const latest = String(j.tag_name || '').replace(/^v/, '');
    const cmp = (a, b) => {
      const x = a.split('.').map(Number);
      const y = b.split('.').map(Number);
      for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
      return 0;
    };
    if (latest && cmp(latest, app.getVersion()) > 0) send('update', { version: latest, url: j.html_url });
  } catch (e) {}
}

// ── 창 ↔ 앱 ──
ipcMain.handle('init', () => ({ outDir: settings.outDir, version: app.getVersion(), platform: process.platform }));
ipcMain.handle('open-suno', () => openSuno());
ipcMain.handle('start', () => startBatch());
ipcMain.handle('stop', () => {
  stopRequested = true;
  status('running', '지금 받는 곡까지만 받고 멈춰요...');
});
ipcMain.handle('choose-folder', async () => {
  // 지금 폴더가 없거나 못 쓰는 곳이어도 고르는 창은 항상 열림
  let defaultPath = settings.outDir;
  try {
    if (!fs.statSync(defaultPath).isDirectory()) defaultPath = app.getPath('music');
  } catch (e) {
    defaultPath = app.getPath('music');
  }
  const r = await dialog.showOpenDialog(win, {
    title: 'WAV 파일을 저장할 폴더',
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (!r.canceled && r.filePaths[0]) {
    const bad = engine.checkOutDir(r.filePaths[0]);
    if (bad) {
      await dialog.showMessageBox(win, { type: 'warning', message: '이 폴더에는 저장할 수 없어요', detail: bad });
      return settings.outDir;
    }
    settings.outDir = r.filePaths[0];
    saveSettings(settings);
    engine.configure({ outDir: settings.outDir });
    log('저장 폴더 바뀜: ' + settings.outDir);
  }
  return settings.outDir;
});
ipcMain.handle('open-folder', () => {
  try {
    engine.ensureDir(settings.outDir);
  } catch (e) {
    log('폴더를 열 수 없어요: ' + e.message);
  }
  return shell.openPath(settings.outDir);
});
ipcMain.handle('open-log', () => shell.openPath(LOG_FILE));
ipcMain.handle('open-url', (e, url) => {
  if (/^https:\/\/(www\.google\.com\/chrome|github\.com\/)/.test(url)) shell.openExternal(url);
});
ipcMain.handle('forget-done', async () => {
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['취소', '기록 지우기'],
    defaultId: 1,
    cancelId: 0,
    message: '이미 받은 곡 기록을 지울까요?',
    detail: '지우면 예전에 받은 곡도 다시 받을 수 있어요. (받은 파일은 그대로)',
  });
  if (r.response === 1) fs.rmSync(DONE_FILE, { force: true });
  return r.response === 1;
});

// ── 앱 시작/종료 ──
let quitting = false;
function createWindow() {
  win = new BrowserWindow({
    width: 520,
    height: 700,
    minWidth: 420,
    minHeight: 520,
    title: '수노 WAV 다운로더',
    backgroundColor: '#111114',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('closed', () => (win = null));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    createWindow();
    // 빌드 확인용: 창이 뜨면 바로 종료 (GitHub 에서 자동 실행 테스트)
    if (process.argv.includes('--smoke-test')) {
      win.webContents.once('did-finish-load', () => {
        console.log('SMOKE_OK');
        setTimeout(() => app.exit(0), 500);
      });
      return;
    }
    // 자동 테스트: 가짜 수노(SUNO_CREATE_URL)에서 체크된 곡을 실제로 받아보고 결과 출력 후 종료
    if (process.argv.includes('--e2e-test')) {
      (async () => {
        let code = 1;
        try {
          await openSuno();
          if (!page) throw new Error('수노 화면을 못 엶');
          if (process.env.E2E_MINIMIZE) {
            // 크롬 창을 최소화해 둔 채로도 받아지는지 (윈도우가 가려진 크롬을 멈추는 문제 확인용)
            const cdp = await page.context().newCDPSession(page);
            const { windowId } = await cdp.send('Browser.getWindowForTarget');
            await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
            log('E2E: 크롬 창 최소화함');
          }
          await startBatch();
          const files = fs.existsSync(settings.outDir) ? fs.readdirSync(settings.outDir) : [];
          log('E2E 저장 폴더: ' + settings.outDir);
          for (const f of files) {
            const b = fs.readFileSync(path.join(settings.outDir, f));
            log(`E2E 파일: ${f} (${b.length} bytes, 머리 ${b.toString('latin1', 0, 4)}/${b.toString('latin1', 8, 12)})`);
          }
          const wavs = files.filter((f) => /\.wav$/.test(f) && fs.readFileSync(path.join(settings.outDir, f)).toString('latin1', 8, 12) === 'WAVE');
          const want = +(process.env.E2E_EXPECT || 2);
          code = wavs.length === want && wavs.length === files.length ? 0 : 1;
          log(code === 0 ? 'E2E_OK' : `E2E_FAIL (진짜 WAV ${wavs.length}개 / 기대 ${want}개 / 폴더 안 파일 ${files.length}개)`);
        } catch (e) {
          log('E2E_FAIL ' + e.stack);
        }
        if (context) await context.close().catch(() => {});
        quitting = true;
        app.exit(code);
      })();
      return;
    }
    checkUpdate();
  });
  app.on('activate', () => {
    if (!win) createWindow();
  });
  app.on('window-all-closed', () => app.quit()); // 맥에서도 창 닫으면 종료 (크롬도 같이 닫힘)
  app.on('before-quit', (e) => {
    if (quitting || !context) return;
    quitting = true;
    e.preventDefault();
    context
      .close()
      .catch(() => {})
      .finally(() => app.quit());
  });
}
