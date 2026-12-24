// Falcon — static Nuvio pack + on-device providers + config page (+ minimal Stremio shell)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, 'public');
const JS_HEADERS = { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store, max-age=0', 'cdn-cache-control': 'no-store', 'access-control-allow-origin': '*' };
const JS_HEADERS_VERSIONED = { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' };
const TMDB_KEY = '439c478a771f35c05022f9feabcca01c';
// process safety: no async failure from an unstable source should ever kill the server (install/stream always available)
process.on('uncaughtException', (e) => { try { console.log('[falcon] uncaughtException:', (e && e.message || e).toString().slice(0, 100)); } catch (eL) {} });
process.on('unhandledRejection', (e) => { try { console.log('[falcon] unhandledRejection:', String(e && (e.message || e)).slice(0, 100)); } catch (eL) {} });
const VERSION = '1.0.0';
const ALL_SOURCES = ['netflix', 'hotstar', 'prime', 'moviebox', 'katdrama', 'movies4u'];

const providers = {};
for (const id of ALL_SOURCES) {
  try { providers[id] = require(path.join(PUBLIC, id + '.js')); } catch (e) {}
}

function packManifest(sources) {
  let pack;
  try { pack = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.json'), 'utf8')); }
  catch (e) { pack = { name: 'Falcon', version: VERSION, description: '', author: 'Falcon', scrapers: [] }; }
  if (sources && sources.length && sources.length < ALL_SOURCES.length) {
    pack = Object.assign({}, pack, { scrapers: pack.scrapers.filter(s => sources.includes(s.id)) });
  }
  // scraper version always equals the addon version + versioned filename — busts both the Nuvio refresh and Cloudflare cache
  const vtag = VERSION.replace(/\./g, '');
  pack = Object.assign({}, pack, {
    version: VERSION,
    scrapers: (pack.scrapers || []).map(sc => Object.assign({}, sc, {
      version: VERSION,
      filename: 'providers/' + sc.id + '-' + vtag + '.js'
    }))
  });
  return pack;
}

function stremioManifest() {
  return {
    id: 'community.falcon',
    version: VERSION,
    name: 'Falcon',
    description: 'Multi-source movies & series — multi-audio, subtitles, on-device resolution.',
    types: ['movie', 'series'],
    resources: ['stream'],
    catalogs: [],
    idPrefixes: ['tt'],
    logo: 'https://' + '3404d3c5dc63-falcon.baby-beamup.club' + '/logo-falcon.png',
    background: 'https://' + '3404d3c5dc63-falcon.baby-beamup.club' + '/logo-falcon.png',
    contactEmail: 'falcon@example.com',
    behaviorHints: { configurable: true, configurationRequired: false }
  };
}

const _ttCache = new Map();
async function ttToTmdb(kind, tt) {
  const ck = kind + '|' + tt;
  const hit = _ttCache.get(ck);
  if (hit && (hit.v || Date.now() - hit.ts < 10 * 60 * 1000)) return hit.v;
  let v = null;
  try {
    const r = await fetch('https://api.themoviedb.org/3/find/' + tt + '?external_source=imdb_id&api_key=' + TMDB_KEY, { signal: AbortSignal.timeout(7000) });
    if (r.ok) {
      const j = await r.json();
      const first = kind === 'series' ? (j.tv_results || [])[0] : (j.movie_results || [])[0];
      const any = (j.movie_results || []).concat(j.tv_results || [])[0];
      const pick = first || any;
      if (pick && pick.id) v = String(pick.id);
    }
  } catch (e) {}
  if (_ttCache.size > 800) _ttCache.clear();
  _ttCache.set(ck, { ts: Date.now(), v });
  return v;
}

const _memo = new Map(); // 60s addon memo: Stremio double-calls + instant repeats
async function resolveStreams(kind, id, s, e, sources) {
  const mk = kind + '|' + id + '|' + (s || '') + ':' + (e || '');
  const mh = _memo.get(mk);
  if (mh && Date.now() - mh.ts < 300000) { console.log('[falcon] memo hit ' + mk); return mh.v; }
  const t0 = Date.now();
  const isTv = kind === 'series';
  let tmdbId = id;
  if (/^tt\d+$/.test(id)) tmdbId = (await ttToTmdb(kind, id)) || id;
  const order = (sources && sources.length ? sources : ALL_SOURCES).filter(x => providers[x]);
  const collected = order.map(() => null);
  const done = order.map((pid, idx) => new Promise(res => setTimeout(res, idx * 50)).then(() => (async () => {
    const pt0 = Date.now();
    try {
      const prov = providers[pid];
      if (!prov || !prov.getStreams) return;
      const streams = await prov.getStreams(tmdbId, isTv ? 'tv' : 'movie', isTv ? (s || 1) : undefined, isTv ? (e || 1) : undefined, /^tt\d+$/.test(id) ? id : undefined);
      collected[idx] = (streams || []).map(st => ({
        name: st.name || 'Falcon',
        title: st.title || '',
        description: st.description || undefined,
        quality: st.quality || '',
        url: st.url,
        headers: st.headers || {},
        audio: st.audio,
        subs: st.subs,
        subtitles: st.subtitles || undefined,
        behaviorHints: { notWebReady: true, proxyHeaders: { request: st.headers || {} } }
      }));
      console.log('[falcon] ' + pid + ' ' + tmdbId + ': ' + collected[idx].length + ' in ' + (Date.now() - pt0) + 'ms');
    } catch (err) { console.log('[falcon] ' + pid + ' error: ' + err.message); }
  })()).then(() => idx));
  // nobody waits: answer as soon as the first provider delivers
  let winner = false;
  await new Promise(resolve => {
    let pending = done.length;
    if (!pending) return resolve();
    done.forEach(dp => dp.then(idx => {
      pending--;
      if (!winner && collected[idx] && collected[idx].length) { winner = true; resolve(); }
      else if (pending === 0) resolve();
    }).catch(() => { if (--pending === 0) resolve(); }));
  });
  if (winner) {
    // 500ms grace: providers finishing inside this window join the same answer
    await Promise.race([Promise.all(done), new Promise(r => setTimeout(r, 300))]);
  }
  const out = [];
  for (const c of collected) if (c) for (const st of c) out.push(st);
  console.log('[falcon] TOTAL ' + kind + '/' + id + (isTv ? ':' + s + ':' + e : '') + ' = ' + out.length + ' stream(s) in ' + (Date.now() - t0) + 'ms');
  if (_memo.size > 300) _memo.clear();
  if (out.length) _memo.set(mk, { ts: Date.now(), v: out }); // empty results are not memoized — every call gets a fresh chance
  return out;
}

function readPublic(name) {
  try { return fs.readFileSync(path.join(PUBLIC, name)); } catch (e) { return null; }
}
function send(res, code, body, headers) {
  const h = Object.assign({ 'access-control-allow-origin': '*' }, headers || {});
  if (!h['cache-control']) h['cache-control'] = 'no-store';
  res.writeHead(code, h);
  res.end(body);
}
function sendJson(res, code, obj) { send(res, code, JSON.stringify(obj), { 'content-type': 'application/json' }); }
function sendFile(res, name, headers) {
  const b = readPublic(name);
  if (b == null) return sendJson(res, 404, { error: 'not found' });
  send(res, 200, b, headers);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  let m;
  try {
    if (p === '/' || p === '/config' || p === '/configure') return sendFile(res, 'config.html', { 'content-type': 'text/html; charset=utf-8' });
    if (p === '/logo-falcon.png') return sendFile(res, 'logo-falcon.png', { 'content-type': 'image/png', 'cache-control': 'public, max-age=604800' });
    if (p === '/health') return sendJson(res, 200, { ok: true, pack: 'falcon' });
    if (p === '/manifest.json') return sendJson(res, 200, stremioManifest());
    if ((m = p.match(/^\/stream\/(movie|series)\/([^/.]+)\.json$/))) {
      const kind = m[1];
      const raw = decodeURIComponent(m[2]);
      const parts = kind === 'series' ? raw.split(':') : [raw];
      const id = parts[0];
      const s = kind === 'series' ? (parts[1] || '1') : undefined;
      const e = kind === 'series' ? (parts[2] || '1') : undefined;
      const streams = await resolveStreams(kind, id, s, e);
      return sendJson(res, 200, { streams, message: streams.length ? undefined : 'No stream for this video right now.' });
    }
    if (p === '/plugin/manifest.json' || /^\/plugin\/v\d+\/manifest\.json$/.test(p)) {
      const srcParam = (u.searchParams.get('sources') || '').split(',').map(x => x.trim().toLowerCase()).filter(x => ALL_SOURCES.includes(x));
      send(res, 200, JSON.stringify(packManifest(srcParam)), { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); // instant updates — never cached
    }
    if ((m = p.match(/^\/plugin\/(?:v\d+\/)?(?:providers\/)?([a-z0-9_-]+)\.js$/))) {
      let name = m[1];
      const versioned = /-[0-9]+$/.test(name);
      if (!readPublic(name + '.js')) name = name.replace(/-[0-9]+$/, ''); // legacy versioned URL → bare name
      // versioned URL = immutable → long cache (instant plugin loads); bare name → no-store
      return sendFile(res, name + '.js', versioned ? JS_HEADERS_VERSIONED : JS_HEADERS);
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    return sendJson(res, 500, { error: String(err && (err.message || err)).slice(0, 120) });
  }
});

const PORT = Number(process.env.PORT || 7000);
server.listen(PORT, '0.0.0.0', () => {
  console.log('[falcon] on :' + PORT);
  for (const id of ALL_SOURCES) {
    try { if (providers[id] && providers[id].warmup) providers[id].warmup(); } catch (e) {}
  }
  setInterval(() => {
    for (const id of ALL_SOURCES) {
      try { if (providers[id] && providers[id].warmup) providers[id].warmup(); } catch (e) {}
    }
  }, 20 * 60 * 1000).unref();
});
