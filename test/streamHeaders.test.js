const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const { proxyPathFor, hlsProxyHandler } = require('../server/hlsProxy');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

test("the headers DPTVServer names reach the playlist and its key", async (t) => {
  const agents = {};
  const origin = http.createServer((req, res) => {
    agents[req.url] = req.headers['user-agent'];
    if (req.url === '/live') {
      res.writeHead(302, { Location: '/list.m3u8', 'X-Stream-Headers': JSON.stringify({ 'User-Agent': 'feed-agent' }) });
      return res.end();
    }
    if (req.url === '/list.m3u8') return res.end('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n#EXTINF:4,\na.ts\n');
    res.end('bytes');
  });
  const app = express();
  app.get('/api/hls/:tokenExt', hlsProxyHandler);
  const proxy = http.createServer(app);
  const originPort = await listen(origin);
  const proxyPort = await listen(proxy);
  t.after(() => { origin.close(); proxy.close(); });

  const base = `http://127.0.0.1:${proxyPort}`;
  const playlist = await (await fetch(base + proxyPathFor(`http://127.0.0.1:${originPort}/live`, 'm3u8'))).text();
  await (await fetch(base + playlist.match(/URI="([^"]+)"/)[1])).text();

  assert.equal(agents['/list.m3u8'], 'feed-agent');
  assert.equal(agents['/k.key'], 'feed-agent');
});
