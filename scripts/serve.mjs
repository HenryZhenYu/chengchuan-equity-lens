import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve, sep, extname } from 'node:path';
import { readFile } from 'node:fs/promises';

const dist = fileURLToPath(new URL('../dist/',import.meta.url));
const port = Number(process.env.PORT || 4173);
const mime = {'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8'};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = resolve(dist, '.' + path);
    if (!file.startsWith(resolve(dist) + sep) || !Object.hasOwn(mime,extname(file))) {
      response.writeHead(404); response.end(); return;
    }
    if (!['GET','HEAD'].includes(request.method)) {
      response.writeHead(405, {Allow:'GET, HEAD'}); response.end(); return;
    }
    const data = await readFile(file);
    response.writeHead(200, {'Content-Type':mime[extname(file)],'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
    response.end(request.method==='HEAD' ? undefined : data);
  } catch (err) {
    response.writeHead(err.code==='ENOENT' ? 404 : 400); response.end();
  }
});
server.on('error', err => { console.error(err.message); process.exitCode=1; });
server.listen(port,'127.0.0.1',()=>console.log(`澄川选股研究台 http://127.0.0.1:${server.address().port}/`));
