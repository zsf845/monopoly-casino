const http = require('http'), fs = require('fs'), path = require('path'), url = require('url');
const root = __dirname;
const MIME = {
  '.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8',
  '.css': 'text/css', '.png': 'image/png', '.json': 'application/json'
};

function handler(req, res) {
  const p = decodeURIComponent(url.parse(req.url).pathname);
  const f = path.join(root, p === '/' ? 'preview-board-skeleton.html' : p);
  if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('404 ' + p); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(f)] || 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store'
    });
    res.end(d);
  });
}

/* 多端口监听：入站若被防火墙按端口拦，可以挨个试。
   默认 8101 之外再开 8123 / 8080 / 3000 / 5000；用 PORTS=8101,9000 覆盖。 */
const PORTS = (process.env.PORTS || '8101,8123,8080,3000,5000')
  .split(',').map(s => +s.trim()).filter(Boolean);
const up = [];

for (const port of PORTS) {
  const srv = http.createServer(handler);
  srv.on('error', (e) => console.log('port ' + port + ' skipped: ' + e.code));
  srv.listen(port, '0.0.0.0', () => {
    up.push(port);
    console.log('listening ' + port + ' (0.0.0.0)');
  });
}

setTimeout(() => {
  console.log('serving ' + root + ' -> ' + up.join(', '));
}, 700);
