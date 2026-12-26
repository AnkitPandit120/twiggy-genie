import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { handleApp, responseHeaders } from '../src/index.js';
import { memoryStore } from '../src/store.js';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 8787);
const store = memoryStore();
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${host}:${port}`);
    const asset = Object.hasOwn(assets, url.pathname) ? assets[url.pathname] : null;
    if (asset && ['GET', 'HEAD'].includes(incoming.method)) {
      const [file, contentType] = asset;
      const body = incoming.method === 'HEAD' ? undefined : await readFile(new URL(`../public/${file}`, import.meta.url));
      outgoing.writeHead(200, { ...responseHeaders, 'content-type': contentType });
      outgoing.end(body);
      return;
    }
    const hasBody = !['GET', 'HEAD'].includes(incoming.method);
    const request = new Request(url, {
      method: incoming.method,
      headers: incoming.headers,
      ...(hasBody ? { body: Readable.toWeb(incoming), duplex: 'half' } : {}),
    });
    const response = await handleApp(request, store);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
    else outgoing.end();
  } catch (error) {
    console.error('Local development server failed', error);
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
}).listen(port, host, () => console.log(`Twiggy Genie listening at http://${host}:${port}`));
