// 수노 WAV 다운로더 — 핵심 동작 (터미널 버전 export-wav.js 와 앱 버전 app/main.js 가 같이 씀)
//
// 곡마다: ⋯ → Edit ▸ Open in Studio → Single-track → Export menu → Full Song
//        → Go to Song(새 탭) → ⋯ → Download → WAV → Download

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const steps = require('./steps');

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeName = (s) => s.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);

// 바꿀 수 있는 설정 (configure 로 덮어씀)
const cfg = {
  createUrl: process.env.SUNO_CREATE_URL || 'https://suno.com/create',
  songUrl: (id) => `${process.env.SUNO_SONG_BASE || 'https://suno.com/song/'}${id}`,
  outDir: path.resolve('downloads'),
  debugDir: path.resolve('debug'),
  debug: false,
  log: (...a) => console.log(...a),
};
function configure(o) {
  Object.assign(cfg, o);
}

// Create 화면에서 체크된 곡들의 id/제목을 읽음.
// 1) 체크박스에서 위로 올라가다 처음 만나는 '곡이 들어있는 덩어리'에 곡이 딱 1개면 그 곡 (보통의 경우)
// 2) 여러 곡이 섞여 있으면(구조가 특이한 경우) 화면에서 같은 줄(세로 위치)에 있는 곡
async function readCheckedSongs(page, { quiet = false } = {}) {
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
  if (!quiet) cfg.log(`(체크박스 ${res.boxes}개 감지 → 곡 ${res.songs.length}개 / 찾은 방법: ${res.how.join(',') || '-'})`);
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
      if (i > 0) cfg.log(`   · 목록을 내려서 찾음 (${i}번 스크롤)`);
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

// 열린 ⋯ 메뉴가 '곡 하나용'인지, 여러 곡이 선택돼서 뜬 '일괄 메뉴'인지 확인
// 곡 하나용: Remix / Edit / Publish ... , 일괄: Add to playlist / Add to queue / Move to workspace / Move to trash
async function menuKind(page, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const kind = await page
      .evaluate(() => {
        const vis = (el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
        };
        const items = [...document.querySelectorAll('[role=menuitem], [role=menu] *, [data-radix-popper-content-wrapper] *')]
          .filter(vis)
          .map((el) => (el.innerText || '').trim())
          .filter(Boolean);
        const has = (re) => items.some((t) => re.test(t));
        if (has(/^(Edit|Remix)\b/)) return 'single';
        if (has(/Move to trash|Move to workspace|Add to playlist/)) return 'bulk';
        return null;
      })
      .catch(() => null);
    if (kind) return kind;
    await sleep(150);
  }
  return 'unknown';
}

// 수노에 남아 있는 곡 선택을 완전히 비움.
// 화면 밖(스크롤로 안 보이는) 줄에 선택이 남아 있으면 체크를 풀어도 ⋯ 가 일괄 메뉴로 뜸 →
// 페이지를 새로 불러오면 선택이 초기화됨. 그래도 남아 있으면 목록 전체를 내려가며 체크 해제.
async function clearSelection(page, { deep = false } = {}) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await waitForSongList(page);
  await sleep(500);
  await uncheckAll(page);
  if (!deep) return;
  await scrollList(page, 'top');
  for (let i = 0; i < 80; i++) {
    await uncheckAll(page);
    if (!(await scrollList(page, 'down'))) break;
    await sleep(400);
  }
  await uncheckAll(page);
  await scrollList(page, 'top');
}

// 곡 목록 스크롤 ('top' 또는 'down'). 움직였으면 true
function scrollList(page, dir) {
  return page
    .evaluate((dir) => {
      const any = document.querySelector('a[href*="/song/"]');
      let el = any && any.parentElement;
      while (el && !(el.scrollHeight > el.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)))
        el = el.parentElement;
      el = el || document.scrollingElement;
      const before = el.scrollTop;
      if (dir === 'top') el.scrollTop = 0;
      else el.scrollTop += Math.max(200, el.clientHeight * 0.8);
      return el.scrollTop !== before;
    }, dir)
    .catch(() => false);
}

// 다운로드 창의 파일 형식을 WAV 로 맞춤. WAV 로 된 걸 확인하면 true.
// 수노는 화면(맥/윈도우, 버전)에 따라 형식 칸이 "M4A ▾" 드롭다운이기도 하고,
// M4A | MP3 | WAV 버튼 묶음이기도 하고, 기본값도 M4A·MP3 로 다름.
// 형식 줄 목록(M4A / MP3 / WAV ...)을 찾아 각 줄의 위치·상태를 읽음
async function readFormatRows(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity !== 0;
    };
    // 글자가 정확히 M4A / MP3 / WAV 인 가장 안쪽 요소들
    const leaves = { M4A: [], MP3: [], WAV: [] };
    for (const el of document.querySelectorAll('body *')) {
      if (!vis(el)) continue;
      const txt = (el.innerText || '').trim().toUpperCase();
      if (!leaves[txt]) continue;
      if ([...el.children].some((c) => (c.innerText || '').trim().toUpperCase() === txt)) continue;
      leaves[txt].push(el);
    }
    // WAV 와 MP3 를 함께 품은 가장 작은 덩어리 = 형식 목록
    let best = null;
    for (const w of leaves.WAV) {
      for (let c = w.parentElement; c && c !== document.body; c = c.parentElement) {
        const m = leaves.MP3.find((x) => c.contains(x));
        if (!m) continue;
        const size = c.getElementsByTagName('*').length;
        if (!best || size < best.size) best = { c, w, size };
        break;
      }
    }
    if (!best) return null;
    const box = best.c;
    const rowOf = (leaf) => {
      let r = leaf;
      while (r.parentElement && r.parentElement !== box) r = r.parentElement;
      return r;
    };
    const describe = (el) => {
      const a = [];
      for (const at of el.attributes) if (!/^(style|data-sw-fmt)$/.test(at.name)) a.push(`${at.name}="${String(at.value).slice(0, 60)}"`);
      return `<${el.tagName.toLowerCase()} ${a.join(' ')}>`;
    };
    const bgOf = (el) => {
      for (let e = el; e && e !== box.parentElement; e = e.parentElement) {
        const bg = getComputedStyle(e).backgroundColor;
        const m = bg.match(/[\d.]+/g);
        if (m && (m[3] === undefined || +m[3] > 0.05)) return bg;
      }
      return 'none';
    };
    const stateOf = (el) => {
      const all = [el, ...el.querySelectorAll('*')];
      for (const e of all)
        for (const at of ['aria-pressed', 'aria-checked', 'aria-selected', 'aria-current', 'data-state', 'data-selected', 'data-active'])
          if (e.hasAttribute(at)) {
            const v = e.getAttribute(at);
            if (/^(true|on|checked|active|selected|page)$/.test(v)) return 'on';
          }
      const inp = el.querySelector('input[type=radio], input[type=checkbox]');
      if (inp) return inp.checked ? 'on' : 'off';
      return '';
    };
    document.querySelectorAll('[data-sw-fmt]').forEach((e) => e.removeAttribute('data-sw-fmt'));
    const rows = [];
    for (const label of ['M4A', 'MP3', 'WAV']) {
      const leaf = leaves[label].find((x) => box.contains(x));
      if (!leaf) continue;
      const row = rowOf(leaf);
      row.setAttribute('data-sw-fmt', label);
      leaf.setAttribute('data-sw-fmt', label + '-text');
      const r = leaf.getBoundingClientRect();
      rows.push({
        label,
        state: stateOf(row),
        cls: String(row.className && row.className.baseVal !== undefined ? row.className.baseVal : row.className || ''),
        bg: bgOf(leaf),
        x: r.x + r.width / 2,
        y: r.y + r.height / 2,
        html: describe(row),
        busy: !!row.querySelector('svg[class*="spin"], [class*="spin"], [role=progressbar], [aria-busy=true]'),
      });
    }
    // 목록 안 모든 줄(MP4, Stems 포함)의 배경색: 가장 흔한 색 = 꺼진 줄 색 (어두운/밝은 테마 상관없이)
    const allBgs = [...box.children].filter(vis).map((c) => bgOf(c.querySelector('*') || c));
    const btns = [...document.querySelectorAll('button')].filter(vis).map((b) => (b.innerText || '').trim()).filter((t) => /download|prepar/i.test(t));
    return { rows, box: describe(box), buttons: btns, allBgs };
  });
}

// 줄 색으로 켜진(골라진) 형식들: 어두운 줄보다 확실히 밝은 줄 = 켜짐
function onFormats(rows, allBgs = []) {
  const rgb = (bg) => (String(bg).match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  const dist = (a, b) => {
    const x = rgb(a);
    const y = rgb(b);
    if (x.length < 3 || y.length < 3) return 999;
    return Math.abs(x[0] - y[0]) + Math.abs(x[1] - y[1]) + Math.abs(x[2] - y[2]);
  };
  const marked = rows.filter((r) => r.state === 'on');
  if (marked.length) return marked.map((r) => r.label);
  // 꺼진 줄 색 = 목록 전체(M4A/MP3/WAV/MP4/Stems)에서 가장 흔한 색
  const pool = allBgs.length >= 4 ? allBgs : rows.map((r) => r.bg);
  let off = null;
  let best = 0;
  for (const c of pool) {
    const n = pool.filter((o) => dist(o, c) < 30).length;
    if (n > best) {
      best = n;
      off = c;
    }
  }
  if (!off || best < 2) return null;
  const on = rows.filter((r) => dist(r.bg, off) >= 30).map((r) => r.label);
  if (on.length === rows.length) return null; // 전부 켜짐으로 보이면 판단 불가
  return on;
}

async function ensureWav(page) {
  let logged = false;
  const clicks = {}; // 같은 줄을 연달아 누르면 켜졌다 꺼졌다 하므로 횟수 제한
  const clickRow = async (info, label) => {
    const r = info.rows.find((x) => x.label === label);
    clicks[label] = (clicks[label] || 0) + 1;
    await page.mouse.move(r.x, r.y).catch(() => {});
    await sleep(150);
    await page.mouse.click(r.x, r.y).catch((e) => cfg.log(`   ⚠ ${label} 누르기 실패: ${e.message.split('\n')[0]}`));
    await page.mouse.move(2, 2).catch(() => {});
    await sleep(1500); // 수노가 반영할 시간
  };
  for (let t = 0; t < 8; t++) {
    // (1) 형식이 줄(버튼)로 나열된 창: M4A / MP3 / WAV / MP4 video asset / Stems & MIDI
    //     수노는 여러 형식을 동시에 켤 수 있음(켜진 줄 = 밝은 색). WAV 만 켜진 상태로 만듦
    await page.mouse.move(2, 2).catch(() => {});
    await sleep(300);
    const info = await readFormatRows(page).catch(() => null);
    if (info && info.rows.some((r) => r.label === 'WAV')) {
      const on = onFormats(info.rows, info.allBgs);
      const desc = on ? (on.length ? on.join('+') : '없음') : '모름';
      if (!logged && (t >= 3 || !on)) {
        logged = true;
        cfg.log(`   · [형식 목록 구조] ${info.box}`);
        for (const r of info.rows) cfg.log(`     - ${r.label}: 상태=${r.state || '-'} 배경=${r.bg} ${r.busy ? '(준비 중)' : ''} ${r.html}`);
        cfg.log(`     - 버튼: ${info.buttons.join(' / ') || '-'}`);
        cfg.log(`     - 줄 색: ${(info.allBgs || []).join(' | ')}`);
        await page.screenshot({ path: path.join(cfg.debugDir, `format-${Date.now()}.png`) }).catch(() => {});
      }
      if (on && on.length === 1 && on[0] === 'WAV') {
        if (t > 0) cfg.log('   · 형식: WAV 만 켜짐 확인');
        return true;
      }
      if (!on) {
        // 색으로 판단이 안 되는 화면: WAV 를 한 번만 누르고 받은 파일로 확인
        if (!clicks.WAV) await clickRow(info, 'WAV');
        return true;
      }
      if (!on.includes('WAV')) {
        if ((clicks.WAV || 0) >= 3) return false;
        cfg.log(`   · 형식: ${desc} 켜짐 → WAV 를 켬`);
        await clickRow(info, 'WAV');
        continue;
      }
      // WAV 는 켜졌는데 다른 형식도 켜져 있음 → 다른 형식을 하나씩 끔
      const other = on.find((l) => l !== 'WAV' && (clicks[l] || 0) < 2);
      if (!other) return true; // 끌 수 없으면 그대로 (받을 때 WAV 파일을 골라서 저장)
      cfg.log(`   · 형식: ${desc} 켜짐 → ${other} 를 끔`);
      await clickRow(info, other);
      continue;
    }

    // (2) 드롭다운 한 칸 ("MP3 ▾") 또는 기본 <select>
    const dialog = page.locator('[role=dialog]').filter({ visible: true }).last();
    const scope = (await dialog.count().catch(() => 0)) ? dialog : page.locator('body');
    const sel = scope.locator('select').filter({ visible: true });
    for (let i = 0; i < (await sel.count().catch(() => 0)); i++) {
      const opts = await sel.nth(i).locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent })));
      const w = opts.find((o) => /^\s*WAV\b/i.test(o.t || '') || /^wav$/i.test(o.v));
      if (w) {
        await sel.nth(i).selectOption(w.v);
        return true;
      }
    }
    const trig = scope
      .locator('button, [role=button], [role=combobox]')
      .filter({ hasText: /^\s*(WAV|MP3|M4A|FLAC)\b/i, visible: true });
    const texts = (await trig.allInnerTexts().catch(() => [])).map((x) => x.trim());
    if (texts.length === 1) {
      if (/^WAV\b/i.test(texts[0])) return true;
      cfg.log(`   · 형식 "${texts[0]}" → WAV 로 바꿈`);
      await trig.first().click();
      await sleep(500);
      const opt = page
        .locator('[role=option], [role=menuitem], [role=menuitemradio], [role=radio], button, li')
        .filter({ hasText: /^\s*WAV\s*$/i, visible: true })
        .last();
      if (await opt.count().catch(() => 0)) await opt.click().catch(() => {});
      else await page.getByText(/^\s*WAV\s*$/i).filter({ visible: true }).last().click().catch(() => {});
      await sleep(500);
      continue;
    }
    await sleep(700);
  }
  return false;
}

// 저장된 파일이 진짜 WAV 인지 (확장자 말고 내용으로: RIFF....WAVE)
function isWavFile(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(12);
    fs.readSync(fd, b, 0, 12, 0);
    fs.closeSync(fd);
    return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE';
  } catch (e) {
    return false;
  }
}

// 폴더 만들기: 이미 있으면 건드리지 않음.
// (윈도우 Node 는 C:\ 같은 드라이브 맨 위를 recursive 로 만들려 하면 EPERM 을 냄)
function ensureDir(dir) {
  try {
    if (fs.statSync(dir).isDirectory()) return;
  } catch (e) {}
  fs.mkdirSync(dir, { recursive: true });
}

// 저장 폴더가 쓸 수 있는 곳인지 확인. 괜찮으면 null, 문제가 있으면 사람이 읽을 설명
function checkOutDir(dir) {
  if (!dir) return '저장 폴더가 정해지지 않았어요. [바꾸기]로 폴더를 골라주세요.';
  try {
    ensureDir(dir);
  } catch (e) {
    return `저장 폴더를 만들 수 없어요 (${e.code || e.message}): ${dir}\n[바꾸기]로 '음악'이나 '문서' 안의 폴더를 골라주세요.`;
  }
  const probe = path.join(dir, `.sunowav-check-${process.pid}.tmp`);
  try {
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
  } catch (e) {
    const root = path.parse(path.resolve(dir)).root === path.resolve(dir);
    return (
      `저장 폴더에 파일을 쓸 권한이 없어요 (${e.code || e.message}): ${dir}\n` +
      (root ? 'C:\\ 같은 드라이브 맨 위에는 저장할 수 없어요. ' : '') +
      "[바꾸기]로 '음악'이나 '문서' 안의 폴더를 골라주세요. " +
      "(윈도우 보안의 '랜섬웨어 방지 > 제어된 폴더 액세스'가 켜져 있으면 이 프로그램을 허용해야 할 수 있어요)"
    );
  }
  return null;
}

const MENU_BTN = 'button[aria-label^="More options"], [role=button][aria-label^="More options"], button[aria-haspopup="menu"]';

async function openSongMenu(page, song) {
  const tag = song.id.slice(0, 8);
  if (!page.url().startsWith(cfg.createUrl)) {
    // 페이지를 통째로 새로 불러오지 않고, 왼쪽 메뉴의 Create 를 눌러 바로 이동 (훨씬 빠름)
    const createPath = new URL(cfg.createUrl).pathname;
    const nav = page.locator(`a[href="${createPath}"]`).filter({ visible: true }).first();
    const moved = await nav
      .click({ timeout: 3000 })
      .then(() => page.waitForURL((u) => u.pathname.startsWith(createPath), { timeout: 5000 }))
      .then(() => true)
      .catch(() => false);
    if (!moved) await page.goto(cfg.createUrl, { waitUntil: 'domcontentloaded' });
  }
  await uncheckAll(page);
  const link = page.locator(`a[href*="${song.id}"]`).first();
  for (let attempt = 0; attempt < 3; attempt++)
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
    const kind = await menuKind(page);
    if (kind === 'bulk') {
      // 다른 곡이 아직 선택돼 있어서 일괄 메뉴가 뜸 → 선택 비우고 다시
      cfg.log(`   ↻ 여러 곡 선택용 메뉴가 떠서 선택을 비우고 다시 엶 (${attempt + 1}번째)`);
      await page.keyboard.press('Escape').catch(() => {});
      await clearSelection(page, { deep: attempt >= 1 });
      continue;
    }
    cfg.log(`   · 목록에서 ⋯ 열기 (누른 버튼: "${btnName.trim()}", 줄 안 메뉴버튼 ${await row.locator(MENU_BTN).count()}개)`);
    return;
  } catch (e) {
    const links = await page.locator(`a[href*="${song.id}"]`).count();
    const menus = await page.locator(MENU_BTN).count();
    fs.writeFileSync(path.join(cfg.debugDir, `${tag}-create.html`), await page.content().catch(() => ''));
    await page.screenshot({ path: path.join(cfg.debugDir, `${tag}-create.png`) }).catch(() => {});
    cfg.log(`   - 목록에서 못 찾음 (곡 링크 ${links}개, ⋯ ${menus}개, 주소 ${page.url()}) → 곡 페이지에서 시도`);
    break;
  }
  await page.goto(cfg.songUrl(song.id), { waitUntil: 'domcontentloaded' });
  const menu = page.locator('button[aria-label^="More options for"], ' + MENU_BTN).filter({ visible: true }).first();
  try {
    await menu.waitFor({ state: 'visible', timeout: 20000 });
  } catch (e) {
    fs.writeFileSync(path.join(cfg.debugDir, `${tag}-song.html`), await page.content().catch(() => ''));
    throw new Error(`곡 페이지에서도 ⋯ 를 못 찾음 (주소 ${page.url()})`);
  }
  await menu.click();
  cfg.log('   · 곡 페이지에서 ⋯ 열기');
}

// 곡 하나 처리. 중간에 새 탭(popup)이 열리면 그 탭으로 옮겨가서 계속 진행.
async function processSong(startPage, song) {
  let page = startPage;
  const opened = [];
  const before = new Set(startPage.context().pages()); // 이 곡 시작 전부터 열려 있던 탭 (다른 곡 탭과 헷갈리지 않게)
  let prevSkipped = false;
  let lastClick = null;
  // 느린 PC·인터넷에서도 기다리도록 넉넉하게
  const slow = (p) => {
    p.setDefaultTimeout(60000);
    p.setDefaultNavigationTimeout(120000);
  };
  slow(page);
  await page.bringToFront().catch(() => {});
  try {
    await openSongMenu(page, song);
    await sleep(300);
    for (const [i, step] of steps.entries()) {
      const what = step.name || step.text || step.selector || step.ms || '';
      const label = `단계 ${i + 1}/${steps.length} (${step.action} ${what})`;
      if (cfg.debug) await page.pause();

      if (step.action === 'wait') {
        await sleep(step.ms);
        continue;
      }
      if (step.ifPrevious && prevSkipped) {
        cfg.log(`   - ${label}: 앞 단계를 건너뛰어서 같이 건너뜀`);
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
          cfg.log(`   ↻ 다운로드 창이 안 열림 (아직 잠김?) → 메뉴 닫고 다시 시도 (${round}번째)`);
          await page.keyboard.press('Escape');
          await page.keyboard.press('Escape');
          await page.mouse.move(5, 5); // 하위 메뉴가 마우스에 걸려 열리지 않게
          await sleep(1500);
          for (const ps of prevSteps) {
            await locate(page, ps).click({ timeout: 10000 }).catch(() => {});
            await sleep(600);
          }
        }
        cfg.log(`   · ${label}`);
        await sleep(step.afterMs ?? 300);
        continue;
      }

      if (step.action === 'selectWav') {
        if (await ensureWav(page)) cfg.log(`   · ${label}: 형식 WAV 확인`);
        else cfg.log(`   ⚠ ${label}: WAV 로 바뀐 걸 확인 못 함 — 받은 뒤 파일로 확인함`);
        continue;
      }

      let target = locate(page, step);
      // 지금 탭에서 찾고, 없으면 다른 탭도 봄 (스튜디오가 새 탭으로 열리는 경우가 있음)
      const findAnywhere = async (timeout) => {
        const until = Date.now() + timeout;
        for (;;) {
          const pages = [page, ...page.context().pages().filter((p) => p !== page && !p.isClosed() && !before.has(p))];
          for (const p of pages) {
            const loc = locate(p, step);
            if (await loc.isVisible().catch(() => false)) return { p, loc };
          }
          if (Date.now() > until) return null;
          await sleep(500);
        }
      };
      try {
        // retryPrev: 못 찾으면 바로 앞 클릭을 다시 눌러봄 (메뉴가 안 열렸을 때)
        for (let tryNo = 0; ; tryNo++) {
          const hit = await findAnywhere(step.findTimeoutMs || 15000);
          if (hit) {
            if (hit.p !== page) {
              cfg.log(`   · ${label}: 다른 탭에서 찾음 → 그 탭으로 (${hit.p.url()})`);
              page = hit.p;
              if (page !== startPage) opened.push(page);
              await page.bringToFront().catch(() => {});
            }
            target = hit.loc;
            break;
          }
          if (!step.retryPrev || tryNo >= (step.retryMax ?? 6) || !lastClick) throw new Error('not found');
          cfg.log(`   ↻ ${label}: 안 보여서 앞 버튼(${lastClick.name || lastClick.text || '⋯'})을 다시 누름`);
          await locate(page, lastClick).click({ timeout: 10000 }).catch(() => {});
          await sleep(2000);
        }
      } catch (e) {
        if (step.optional) {
          cfg.log(`   - ${label}: 없음, 건너뜀`);
          prevSkipped = true;
          continue;
        }
        // 원인 찾기용: 지금 화면에 보이는 버튼들과 열린 탭 주소를 기록
        try {
          const tabs = page.context().pages().map((p) => p.url());
          cfg.log(`   · [진단] 지금 탭: ${page.url()} / 열린 탭 ${tabs.length}개: ${tabs.join(' , ')}`);
          const btns = await page.evaluate(() =>
            [...document.querySelectorAll('button, [role=button], [role=menuitem], a')]
              .filter((b) => {
                const r = b.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              })
              .map((b) => (b.getAttribute('aria-label') || b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40))
              .filter(Boolean)
              .slice(0, 60),
          );
          cfg.log(`   · [진단] 보이는 버튼: ${btns.join(' | ')}`);
        } catch (err) {}
        throw new Error(`${label}: 버튼을 찾지 못했습니다`);
      }
      cfg.log(`   · ${label}`);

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
        if (step.untilGone) {
          // 누른 뒤 그 버튼(창)이 사라져야 다음으로 넘어간 것. 안 사라지면 진짜 마우스로 다시 누름
          // (수노 'Open in Studio' 창이 막 뜨는 중이면 첫 클릭이 먹지 않는 경우가 있음)
          for (let k = 1; ; k++) {
            const gone = await target
              .waitFor({ state: 'hidden', timeout: 8000 })
              .then(() => true)
              .catch(() => false);
            if (gone) break;
            if (k > 3) throw new Error(`${label}: 눌러도 창이 넘어가지 않음`);
            const box = await target.boundingBox().catch(() => null);
            cfg.log(`   ↻ ${label}: 눌렀는데 그대로라 다시 누름 (${k}번째)`);
            if (box) {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              await sleep(200);
              await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            } else {
              await target.click({ force: true }).catch(() => {});
            }
          }
        }
        lastClick = step;
        await sleep(step.afterMs ?? 400);
      } else if (step.action === 'popup') {
        const [popup] = await Promise.all([
          page.context().waitForEvent('page', { timeout: 120000 }),
          target.click({ noWaitAfter: true }),
        ]);
        slow(popup);
        await popup.bringToFront().catch(() => {});
        await popup.waitForLoadState('domcontentloaded', { timeout: 120000 }).catch(() => {});
        opened.push(popup);
        page = popup;
        await sleep(step.afterMs ?? 800);
      } else if (step.action === 'download') {
        // 눌렀는데 다운로드가 안 시작되면 다시 누름:
        //  - 수노가 "can't locate the asset" 오류를 띄우면 (WAV 가 아직 서버에 안 만들어짐) 5초 뒤 다시
        //  - 그냥 반응이 없으면 8초 뒤 다시
        // 받은 파일이 WAV 가 아니면(MP3/M4A) 지우고 형식을 WAV 로 다시 고른 뒤 다시 받음 (최대 3번)
        const limit = step.timeoutMs || 300000;
        const pageTitle = (await page.title()).replace(/\s*[|-]\s*Suno.*$/i, '');
        const title = safeName(song.title || pageTitle) || 'suno';
        const file = path.join(cfg.outDir, `${title}_${song.id.slice(0, 8)}.wav`);
        for (let fmtTry = 1; ; fmtTry++) {
          await ensureWav(page);
          // WAV 를 고르면 수노가 다시 파일을 준비함 (아래 버튼이 Preparing... → Download)
          await sleep(1500);
          const readyUntil = Date.now() + limit;
          while (!(await target.isVisible().catch(() => false)) || !(await target.isEnabled().catch(() => false))) {
            if (Date.now() > readyUntil) throw new Error(`${label}: WAV 파일 준비가 안 끝남`);
            await sleep(1000);
          }
          // 여러 형식이 켜져 있으면 수노가 파일을 여러 개 연달아 내려줄 수 있음 → 모두 모아서 WAV 를 고름
          const got = [];
          const onDl = (d) => got.push(d);
          page.on('download', onDl);
          let download = null;
          try {
            await target.click();
            let lastClickAt = Date.now();
            const assetErr = page.getByText(/can.?t locate the asset/i).filter({ visible: true });
            const until = Date.now() + limit;
            while (!got.length) {
              await sleep(500);
              if (got.length) break;
              if (Date.now() > until) throw new Error(`${label}: 다운로드가 시작되지 않음`);
              if ((await assetErr.count().catch(() => 0)) > 0) {
                cfg.log("   ↻ 수노: 아직 WAV 준비 안 됨 (can't locate the asset) → 5초 뒤 다시 누름");
                await sleep(5000);
              } else if (Date.now() - lastClickAt < (step.retryEveryMs || 8000)) {
                continue;
              } else {
                cfg.log('   ↻ 다운로드가 안 시작돼서 Download 를 다시 누름');
              }
              if (got.length) break;
              if (await target.isEnabled().catch(() => false)) {
                await target.click({ timeout: 5000 }).catch(() => {});
                lastClickAt = Date.now();
              }
            }
            const isWavName = (d) => /\.wav$/i.test(d.suggestedFilename());
            if (!got.some(isWavName)) {
              // 첫 파일이 WAV 가 아니면 WAV 가 뒤이어 오는지 잠깐 더 기다림
              const extra = Date.now() + 20000;
              while (Date.now() < extra && !got.some(isWavName)) await sleep(500);
            }
            download = got.find(isWavName) || got[0];
            for (const d of got) if (d !== download) d.cancel().catch(() => {});
          } finally {
            page.off('download', onDl);
          }
          const tmp = file + '.part';
          cfg.log(`   ⬇ 다운로드 시작 (${download.suggestedFilename()}) — 다 받을 때까지 기다리는 중...`);
          await download.saveAs(tmp);
          if (isWavFile(tmp)) {
            fs.renameSync(tmp, file);
            cfg.log(`   · 폴더에 저장 완료 (${(fs.statSync(file).size / 1048576).toFixed(1)}MB)`);
            return file;
          }
          const gotExt = path.extname(download.suggestedFilename()) || '알 수 없음';
          fs.rmSync(tmp, { force: true });
          if (fmtTry >= 3) throw new Error(`${label}: WAV 로 받지 못함 (받은 형식: ${gotExt}) — 형식 선택 칸을 못 바꿈`);
          cfg.log(`   ↻ WAV 가 아닌 파일이 받아짐 (${gotExt}) → 지우고 형식을 WAV 로 다시 골라서 받음 (${fmtTry}번째)`);
          await sleep(1000);
        }
      }
    }
    throw new Error('마지막에 download 단계가 없습니다 (steps.js 확인)');
  } catch (e) {
    const shot = path.join(cfg.debugDir, `${song.id.slice(0, 8)}.png`);
    await page.screenshot({ path: shot }).catch(() => {});
    e.message += `\n     화면 캡처: ${shot}`;
    throw e;
  } finally {
    for (const p of opened) await p.close().catch(() => {});
  }
}


// 설치된 크롬 찾기
function findChrome() {
  if (process.env.PW_EXECUTABLE_PATH) return process.env.PW_EXECUTABLE_PATH; // 테스트용
  const home = require('os').homedir();
  const c =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        ]
      : process.platform === 'win32'
        ? [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
            .filter(Boolean)
            .map((d) => path.join(d, 'Google/Chrome/Application/chrome.exe'))
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
  return c.find((p) => fs.existsSync(p)) || null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = require('net').createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

// 크롬 켜기. profileDir 에 로그인 상태가 저장됨.
// 자동화 모드(Playwright launch)로 켜면 구글이 "안전하지 않은 브라우저"라며 로그인을 막아서,
// 평범한 크롬처럼 직접 켠 다음 원격 디버깅 포트로 연결만 함.
// 이 프로필로 이미 떠 있는 크롬의 디버깅 주소 (크롬이 프로필 폴더에 DevToolsActivePort 를 남김)
async function existingDebugUrl(profileDir) {
  try {
    // 프로그램이 크롬을 켤 때 남겨둔 포트 (없으면 크롬이 남기는 DevToolsActivePort)
    let txt = '';
    for (const f of ['sunowav-debug-port', 'DevToolsActivePort']) {
      try {
        txt = fs.readFileSync(path.join(profileDir, f), 'utf8');
        break;
      } catch (e) {}
    }
    const port = parseInt(txt.split('\n')[0], 10);
    if (!port) return null;
    const url = `http://127.0.0.1:${port}`;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 1500);
    const r = await fetch(url + '/json/version', { signal: ac.signal }).finally(() => clearTimeout(t));
    return r.ok ? url : null;
  } catch (e) {
    return null;
  }
}

// 이 프로필을 쓰는 크롬 프로세스 번호들 (프로그램과 연결이 끊긴 채 남아 있는 크롬 정리용)
function chromePidsForProfile(profileDir) {
  const cp = require('child_process');
  const needle = `--user-data-dir=${profileDir}`;
  try {
    if (process.platform === 'win32') {
      const out = cp.execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      return out
        .split(/\r?\n/)
        .filter((l) => l.includes(needle))
        .map((l) => parseInt(l, 10))
        .filter(Boolean);
    }
    const out = cp.execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 15000 });
    return out
      .split('\n')
      .filter((l) => l.includes(needle))
      .map((l) => parseInt(l.trim(), 10))
      .filter((pid) => pid && pid !== process.pid);
  } catch (e) {
    return [];
  }
}

async function killProfileChrome(profileDir) {
  const pids = chromePidsForProfile(profileDir);
  for (const pid of pids) {
    try {
      process.kill(pid);
    } catch (e) {}
  }
  for (let i = 0; i < 50 && chromePidsForProfile(profileDir).length; i++) await sleep(200);
  for (const pid of chromePidsForProfile(profileDir)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch (e) {}
  }
  await sleep(500);
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort', 'sunowav-debug-port']) {
    try {
      fs.rmSync(path.join(profileDir, f), { force: true });
    } catch (e) {}
  }
  return pids.length;
}

async function attachChrome(url, proc) {
  const browser = await chromium.connectOverCDP(url);
  const context = browser.contexts()[0];
  let exited = false;
  let closed = false;
  const onGone = () => {
    exited = true;
    if (closed) return;
    closed = true;
    context.emit('close', context);
  };
  browser.on('disconnected', onGone);
  if (proc) proc.on('exit', onGone);
  // context.close() → 크롬을 정상 종료 (다음에 '복구' 창 안 뜨게)
  context.close = async () => {
    if (exited) return;
    try {
      const cdp = await browser.newBrowserCDPSession();
      await cdp.send('Browser.close');
    } catch (e) {}
    for (let i = 0; i < 50 && !exited; i++) await sleep(100);
    if (!exited && proc) {
      try {
        proc.kill();
      } catch (e) {}
    }
  };
  return context;
}

async function launchBrowser(profileDir, { headless = process.env.PW_HEADLESS === '1' } = {}) {
  const exe = findChrome();
  if (!exe) throw new Error('CHROME_NOT_FOUND: Google Chrome 이 설치돼 있지 않습니다');
  ensureDir(profileDir);

  // 1) 예전에 이 프로그램이 켠 크롬이 아직 떠 있으면 새로 켜지 않고 그 크롬에 다시 연결
  const prev = await existingDebugUrl(profileDir);
  if (prev) {
    cfg.log('이미 열려 있는 크롬에 다시 연결');
    return attachChrome(prev, null);
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    markProfileCleanExit(profileDir);
    const port = await freePort();
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      // 크롬 다운로드 목록에 뜨는 임시 파일(이름이 이상한 파일)을 눌러 헷갈리지 않게 목록 창을 끔.
      // 진짜 파일은 프로그램이 저장 폴더에 "제목_xxxxxxxx.wav" 로 옮겨 놓음
      // 크롬 창이 다른 창(이 프로그램 창 등)에 가려지거나 뒤로 가도 화면 그리기·타이머를 멈추지 않게.
      // (윈도우는 가려진 크롬 창을 '안 보임'으로 보고 멈춰서 메뉴가 안 뜨고 버튼을 못 찾음)
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-features=DownloadBubble,DownloadBubbleV2,CalculateNativeWinOcclusion,Translate,TranslateUI',
      '--window-size=1440,900',
    ];
    if (headless) args.push('--headless=new');
    if (process.env.CHROME_EXTRA_ARGS) args.push(...process.env.CHROME_EXTRA_ARGS.split(' ')); // 테스트용
    args.push('about:blank');
    const proc = require('child_process').spawn(exe, args, { stdio: 'ignore' });
    let exited = false;
    proc.on('exit', () => (exited = true));

    // 디버깅 포트가 열릴 때까지 대기 (최대 30초)
    const url = `http://127.0.0.1:${port}`;
    let ok = false;
    for (let i = 0; i < 150 && !exited; i++) {
      try {
        const r = await fetch(url + '/json/version');
        if (r.ok) {
          ok = true;
          break;
        }
      } catch (e) {}
      await sleep(200);
    }
    if (ok) {
      try {
        fs.writeFileSync(path.join(profileDir, 'sunowav-debug-port'), String(port));
      } catch (e) {}
      return attachChrome(url, proc);
    }
    try {
      proc.kill();
    } catch (e) {}
    if (!exited) throw new Error('크롬에 연결하지 못했습니다');

    // 2) 크롬이 바로 꺼짐 = 같은 프로필의 크롬이 이미 떠 있어서 그쪽에 창만 넘기고 끝난 것
    //    (프로그램과 연결이 끊긴 크롬. 빈 about:blank 탭만 계속 늘어남)
    await sleep(1000);
    const again = await existingDebugUrl(profileDir);
    if (again) {
      cfg.log('이미 열려 있는 크롬에 다시 연결');
      return attachChrome(again, null);
    }
    if (attempt === 1) {
      const n = await killProfileChrome(profileDir);
      cfg.log(`연결이 끊긴 채 남아 있던 크롬을 닫고 다시 켬 (${n}개)`);
    }
  }
  throw new Error('크롬이 바로 꺼졌습니다. 크롬 창을 모두 닫고(맥: 크롬에서 ⌘Q) [수노 다시 열기]를 눌러주세요.');
}

// 지난번에 크롬이 비정상 종료됐다는 표시를 지움 → '복구' 팝업이 안 뜸
function markProfileCleanExit(profileDir) {
  const pref = path.join(profileDir, 'Default', 'Preferences');
  try {
    const j = JSON.parse(fs.readFileSync(pref, 'utf8'));
    j.profile = { ...(j.profile || {}), exit_type: 'Normal', exited_cleanly: true };
    fs.writeFileSync(pref, JSON.stringify(j));
  } catch (e) {}
}

// 수노 곡 목록이 뜰 때까지 기다림. 1분 넘게 멈춰 있을 때만 새로고침 (최대 2번)
async function waitForSongList(page) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) cfg.log(`수노가 안 떠서 새로고침 (${attempt - 1}번째)`);
    const ok = await page
      .locator('a[href*="/song/"]')
      .first()
      .waitFor({ state: 'attached', timeout: 60000 })
      .then(() => true)
      .catch(() => false);
    if (ok) return true;
    // 로그인 중이거나 다른 화면이면 새로고침하면 안 됨 → 화면이 거의 비어 있을 때(로딩에서 멈춤)만
    const stuck = await page
      .evaluate(() => /suno\.com|localhost/.test(location.host) && document.body.innerText.trim().length < 300 && !document.querySelector('input'))
      .catch(() => false);
    if (!stuck) return false;
    if (attempt < 3) await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  }
  return false;
}

// 체크된 곡 읽기 (페이지가 바뀌는 중이면 몇 번 다시)
// 수노 화면에 "12 selected" 처럼 선택 개수가 보이면 그 숫자 (없으면 null)
async function selectedCountShown(page) {
  return page
    .evaluate(() => {
      const re = /^\s*(\d+)\s*(songs?\s*)?(selected|선택)/i;
      for (const el of document.querySelectorAll('body *')) {
        if (el.children.length > 2) continue;
        const t = (el.innerText || '').trim();
        if (t.length > 40) continue;
        const m = t.match(re);
        if (m && el.getBoundingClientRect().width > 0) return Number(m[1]);
      }
      return null;
    })
    .catch(() => null);
}

// 체크한 곡 전부 읽기.
// 수노 목록은 화면에 보이는 줄만 그려서(가상 스크롤), 위·아래로 벗어난 체크는 화면에 없음 →
// 목록 맨 위부터 끝까지 내려가면서 보이는 체크를 모두 모음.
async function readAllCheckedSongs(page) {
  const expected = await selectedCountShown(page);
  const found = new Map();
  const add = (list) => list.forEach((s) => !found.has(s.id) && found.set(s.id, s));
  add(await readCheckedSongs(page, { quiet: true }).catch(() => [])); // 지금 화면 먼저
  await scrollList(page, 'top');
  await sleep(400);
  let stuck = 0;
  for (let i = 0; i < 300; i++) {
    add(await readCheckedSongs(page, { quiet: true }).catch(() => []));
    if (expected && found.size >= expected) break;
    const moved = await scrollList(page, 'down');
    if (!moved) {
      // 맨 아래 → 더 불러와질 시간을 잠깐 줌
      if (++stuck >= 3) break;
      await sleep(1000);
    } else {
      stuck = 0;
      await sleep(350);
    }
  }
  await scrollList(page, 'top');
  // 목록 위→아래 순서대로
  const songs = [...found.values()];
  cfg.log(
    `체크한 곡 ${songs.length}개 찾음 (목록 끝까지 확인` +
      (expected ? `, 수노 표시 ${expected}개` : '') +
      ')' +
      (expected && songs.length < expected ? ' ⚠ 수노 표시보다 적음' : ''),
  );
  return songs;
}

async function readCheckedSongsRetry(page) {
  for (let t = 0; t < 5; t++) {
    const songs = await readAllCheckedSongs(page).catch(() => []);
    if (songs.length) return songs;
    await sleep(500);
  }
  return [];
}

// 받은 기록 (이미 받은 곡은 건너뜀)
function doneStore(file) {
  const load = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      return {};
    }
  };
  const data = load();
  return {
    // 예전 버전이 WAV 대신 MP3/M4A 로 받아 기록한 곡은 '안 받음'으로 봐서 다시 받음
    has: (id) => !!data[id] && !/\.(mp3|m4a)$/i.test(data[id].file || ''),
    add: (id, info) => {
      data[id] = { ...info, at: new Date().toISOString() };
      ensureDir(path.dirname(file));
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    },
  };
}

// 곡 목록을 하나씩 처리. progress({index,total,song,state:'start'|'ok'|'fail',file,error})
async function runBatch(page, songs, { done, minGapMs = 1000, maxGapMs = 3000, progress = () => {}, shouldStop = () => false } = {}) {
  const bad = checkOutDir(cfg.outDir);
  if (bad) throw new Error(bad);
  ensureDir(cfg.debugDir);
  const todo = songs.filter((s) => !done.has(s.id));
  const result = { total: songs.length, skipped: songs.length - todo.length, ok: 0, fail: 0, failed: [], stopped: false };
  cfg.log(`\n전체 ${songs.length}곡 / 이미 받음 ${result.skipped}곡 / 이번에 받을 곡 ${todo.length}곡`);
  for (const [n, song] of todo.entries()) {
    if (shouldStop()) {
      result.stopped = true;
      break;
    }
    const base = { index: n, total: todo.length, song };
    cfg.log(`\n[${n + 1}/${todo.length}] ${song.title || song.id}`);
    progress({ ...base, state: 'start' });
    try {
      const file = await processSong(page, song);
      done.add(song.id, { title: song.title, file });
      result.ok++;
      cfg.log(`   ✔ 저장: ${file}`);
      progress({ ...base, state: 'ok', file });
    } catch (e) {
      result.fail++;
      result.failed.push(song.title || song.id);
      cfg.log(`   ✘ 실패: ${e.message}`);
      progress({ ...base, state: 'fail', error: e.message });
    }
    if (n < todo.length - 1) await sleep(minGapMs + Math.random() * (maxGapMs - minGapMs));
  }
  // 실패한 곡은 한 번 더 시도 (일시적으로 느렸던 경우)
  const again = todo.filter((s) => result.failed.includes(s.title || s.id));
  if (again.length && !result.stopped && !shouldStop()) {
    cfg.log(`\n실패한 ${again.length}곡 다시 시도`);
    for (const [n, song] of again.entries()) {
      if (shouldStop()) {
        result.stopped = true;
        break;
      }
      const base = { index: todo.indexOf(song), total: todo.length, song };
      cfg.log(`\n[다시 ${n + 1}/${again.length}] ${song.title || song.id}`);
      progress({ ...base, state: 'start' });
      try {
        const file = await processSong(page, song);
        done.add(song.id, { title: song.title, file });
        result.ok++;
        result.fail--;
        result.failed.splice(result.failed.indexOf(song.title || song.id), 1);
        cfg.log(`   ✔ 저장: ${file}`);
        progress({ ...base, state: 'ok', file });
      } catch (e) {
        cfg.log(`   ✘ 또 실패: ${e.message.split('\n')[0]}`);
        progress({ ...base, state: 'fail', error: e.message });
      }
    }
  }
  cfg.log(`\n완료: 성공 ${result.ok} / 실패 ${result.fail}  → 파일 위치: ${cfg.outDir}`);
  return result;
}

module.exports = {
  runBatch,
  readAllCheckedSongs,
  clearSelection,
  UUID,
  sleep,
  configure,
  cfg,
  launchBrowser,
  waitForSongList,
  readCheckedSongs,
  readCheckedSongsRetry,
  uncheckAll,
  processSong,
  doneStore,
  ensureDir,
  checkOutDir,
};
