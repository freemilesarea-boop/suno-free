// 테스트용 가짜 수노 서버. node test/mock-server.js <port> <다운로드창 모양: rows|dropdown|buttons>
const http = require('http');
const fs = require('fs');
const path = require('path');
const port = +process.argv[2] || 8766;
const variant = process.argv[3] || 'rows';
const dir = path.join(__dirname, 'mock');
http
  .createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/' || p.startsWith('/create')) p = '/create.html';
    // 'multi-newtab' 처럼 -newtab 이 붙으면 스튜디오가 새 탭으로 열리는 수노를 흉내냄
    const base = variant.replace(/-newtab$/, '');
    if (p === '/new.html') p = `/new-${base}.html`;
    if (p === '/studio.html' && variant.endsWith('-newtab')) p = '/studio-newtab.html';
    // 진짜 수노 WAV 처럼 큰 파일(기본 40MB)을 천천히 보냄
    if (p === '/a.wav') {
      const size = +(process.env.MOCK_WAV_MB || 40) * 1048576;
      const h = Buffer.alloc(44);
      h.write('RIFF', 0); h.writeUInt32LE(size + 36, 4); h.write('WAVE', 8); h.write('fmt ', 12);
      h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(48000, 24);
      h.writeUInt32LE(192000, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(size, 40);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': size + 44, 'Content-Disposition': 'attachment; filename="Something I.wav"' });
      res.write(h);
      const chunk = Buffer.alloc(1048576);
      let sent = 0;
      const tick = () => {
        if (sent >= size) return res.end();
        sent += chunk.length;
        res.write(chunk) ? setTimeout(tick, 50) : res.once('drain', () => setTimeout(tick, 50));
      };
      return tick();
    }
    const f = path.join(dir, path.normalize(p));
    if (!f.startsWith(dir) || !fs.existsSync(f)) {
      res.writeHead(404);
      return res.end('not found');
    }
    const type = { '.html': 'text/html; charset=utf-8', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' }[path.extname(f)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(f).pipe(res);
  })
  .listen(port, () => console.log(`mock suno on ${port} (${variant})`));
