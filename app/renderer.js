const $ = (id) => document.getElementById(id);
const api = window.suno;
let running = false;

function setStatus({ state, text }) {
  $('statusText').textContent = text;
  const dot = $('dot');
  dot.className = '';
  if (['loading', 'reading', 'running'].includes(state)) dot.classList.add('busy');
  else if (state === 'ready') dot.classList.add('ready');
  else if (['error', 'nochrome', 'closed', 'login'].includes(state)) dot.classList.add('bad');

  running = state === 'running' || state === 'reading';
  $('btnStart').disabled = state !== 'ready' && state !== 'login';
  $('btnStart').classList.toggle('hidden', running);
  $('btnStop').classList.toggle('hidden', state !== 'running');
  $('btnFolder').disabled = running;
  $('btnForget').disabled = running;
  $('nochrome').style.display = state === 'nochrome' ? 'block' : 'none';
  $('reopen').classList.toggle('hidden', !['closed', 'error'].includes(state));
}

function addLog(line) {
  const el = $('log');
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  el.textContent += line + '\n';
  if (el.textContent.length > 60000) el.textContent = el.textContent.slice(-40000);
  if (atBottom || running) el.scrollTop = el.scrollHeight;
}

const rows = new Map();
function showSongs(songs) {
  $('songsBox').classList.remove('hidden');
  $('help').classList.add('hidden');
  $('resultBox').style.display = 'none';
  $('songsHead').textContent = `체크한 곡 ${songs.length}개`;
  const ul = $('songs');
  ul.textContent = '';
  rows.clear();
  for (const s of songs) {
    const li = document.createElement('li');
    li.className = 'skip';
    li.innerHTML = '<span class="st">·</span><span class="t"></span>';
    li.querySelector('.t').textContent = s.title;
    li.title = '이미 받은 곡이면 건너뜀';
    ul.appendChild(li);
    rows.set(s.id, li);
  }
}

function onProgress(p) {
  const li = rows.get(p.song.id);
  if (!li) return;
  const st = li.querySelector('.st');
  li.className = p.state;
  li.title = p.error || p.file || '';
  st.textContent = { start: '⏳', ok: '✔', fail: '✘' }[p.state] || '·';
  if (p.state === 'start') {
    $('songsHead').textContent = `받는 중 ${p.index + 1} / ${p.total}`;
    li.scrollIntoView({ block: 'nearest' });
  }
}

function onResult(r) {
  for (const li of rows.values()) if (li.className === 'skip') li.querySelector('.st').textContent = '↷';
  $('songsHead').textContent = r.stopped ? '멈춤' : '완료';
  let t = `성공 ${r.ok}곡 · 실패 ${r.fail}곡`;
  if (r.skipped) t += ` · 이미 받아서 건너뜀 ${r.skipped}곡`;
  if (r.fail) t += ' (다시 누르면 실패한 곡만 다시 시도)';
  $('resultText').textContent = t;
  $('resultBox').style.display = 'flex';
}

api.on('status', setStatus);
api.on('log', addLog);
api.on('songs', showSongs);
api.on('progress', onProgress);
api.on('result', onResult);
api.on('update', (u) => {
  $('newVer').textContent = 'v' + u.version;
  $('update').style.display = 'flex';
  $('btnUpdate').onclick = () => api.openUrl(u.url);
});

$('btnStart').onclick = () => api.start();
$('btnStop').onclick = () => api.stop();
$('btnFolder').onclick = async () => ($('outDir').textContent = await api.chooseFolder());
$('btnOpenFolder').onclick = $('btnOpenFolder2').onclick = () => api.openFolder();
$('btnLog').onclick = () => api.openLog();
$('btnForget').onclick = () => api.forgetDone();
$('btnChrome').onclick = () => api.openUrl('https://www.google.com/chrome/');
$('btnRetry').onclick = $('btnReopen').onclick = () => api.openSuno();

api.init().then((i) => {
  $('outDir').textContent = i.outDir;
  $('outDir').title = i.outDir;
  $('ver').textContent = 'v' + i.version;
  api.openSuno();
});
