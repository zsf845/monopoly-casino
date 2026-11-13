const http=require('http'),fs=require('fs'),path=require('path'),url=require('url');
const root=__dirname;
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css','.png':'image/png','.json':'application/json'};
http.createServer((req,res)=>{
  const p=decodeURIComponent(url.parse(req.url).pathname);
  const f=path.join(root,p==='/'?'preview-3d-board.html':p);
  if(!f.startsWith(root)){res.writeHead(403);return res.end();}
  fs.readFile(f,(e,d)=>{
    if(e){res.writeHead(404);return res.end('404 '+p);}
    res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream','Access-Control-Allow-Origin':'*'});
    res.end(d);
  });
}).listen(8101,'0.0.0.0',()=>console.log('serving',root,'on 8101 (0.0.0.0，手机可用局域网 IP 访问)'));
