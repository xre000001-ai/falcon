/* Falcon — Movies4u source (on-device resolution for Nuvio)
 * Sites: movies4u.fan (WordPress, primary) — movie & series posts.
 * Chain: WP search → post page → mdrive.sbs/mdisk pages →
 *        hubcloud.mov/drive → gamerxyt → signed R2 (preferred) /
 *        pixeldrain / gofile. GDFlix file pages in the chain are also
 *        harvested (PixelDrain + MGT direct + FastCloud resume links).
 * Google-Drive family links (fastdl.beer embeds, vgmlinks) are excluded
 * on purpose: IP-locked, no Range, not seekable on device.
 * All quality tiers and all mirrors resolve in parallel; every playable
 * link becomes its own card. Pure JS — QuickJS-safe (fetch + regex). */
module.exports = { getStreams: getStreamsInner, onSettings: onSettings };

var TMDB_API_KEYS = [].concat(
  (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) ? [String(globalThis.TMDB_API_KEY)] : [],
  ["1af06616dcbb28ff03088d87d63211f5", "439c478a771f35c05022f9feabcca01c"]
);
var TMDB_BASE = "https://api.themoviedb.org/3";

var M4U_SITE = "https://movies4u.fan";
var M4U_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

var BUDGET_MS = 13000;
var TMDB_TTL = 24 * 3600 * 1000, SEARCH_TTL = 4 * 3600 * 1000, PAGE_TTL = 4 * 3600 * 1000, LINK_TTL = 90 * 60 * 1000;
var ST_PREFIX = "__fc_m41_";
var _tmdbCache = {}, _epCache = {}, _pageCache = {}, _linkCache = {};
var _settings = {};

function onSettings(s) { try { _settings = s || {}; } catch (eS) {} }
function stGet(k) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.getItem) { var v = localStorage.getItem(ST_PREFIX + k); if (v) { var o = JSON.parse(v); if (o && o.v && (!o.exp || Date.now() < o.exp)) return o.v; } } } catch (eS) {} return null; }
function stSet(k, v, ttl) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.setItem) { var s0 = JSON.stringify({ v: v, exp: Date.now() + ttl }); if (s0.length < 180000) localStorage.setItem(ST_PREFIX + k, s0); } } catch (eS) {} }
function cachePut(store, k, v) { store[k] = { ts: Date.now(), v: v }; }
function cacheGet(store, k, ttl) { var h = store[k]; if (h && Date.now() - h.ts < ttl) return h.v; return null; }
function log(m) { try { console.log("[Falcon][movies4u] " + m); } catch (eL) {} }
function withTimeout(p, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error("timeout " + ms + "ms")); }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}
function pad2(n) { return (n < 10 ? "0" : "") + n; }
function normT(t) { return String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim(); }
function htmlUnesc(s) { return String(s || "").replace(/&amp;/g, "&").replace(/&#038;/g, "&").replace(/&quot;/g, '"').replace(/&#8211;/g, "-").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#8220;|&#8221;/g, '"'); }

async function m4Fetch(url, ms) {
  var r = await withTimeout(fetch(url, { headers: { "User-Agent": M4U_UA, "Accept": "text/html,application/xhtml+xml", "Referer": M4U_SITE + "/" } }), ms || 8000);
  if (!r.ok) throw new Error("http " + r.status);
  return r.text();
}

// ── TMDB (app key first, raced fallbacks) ──
async function getTMDB(tmdbId, mediaType) {
  var ck = mediaType + "|" + tmdbId;
  var hit = cacheGet(_tmdbCache, ck, TMDB_TTL);
  if (hit) return hit;
  var _sT = stGet("tmdb:" + ck);
  if (_sT) { cachePut(_tmdbCache, ck, _sT); return _sT; }
  var endpoint = mediaType === "tv" ? "tv" : "movie";
  var num = String(tmdbId).replace(/^\s*(tmdb|imdb)\s*:\s*/i, "").trim();
  if (!/^\d+$/.test(num)) {
    try {
      var fd = await withTimeout(fetch(TMDB_BASE + "/find/" + num + "?external_source=imdb_id&api_key=" + TMDB_API_KEYS[0]), 6000).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      var f0 = endpoint === "tv" ? ((fd && fd.tv_results || [])[0]) : ((fd && fd.movie_results || [])[0]);
      if (!f0) f0 = (((fd && fd.movie_results) || []).concat((fd && fd.tv_results) || []))[0];
      if (f0 && f0.id) num = String(f0.id);
    } catch (eN) {}
  }
  function tryKey(ki) {
    return withTimeout(fetch(TMDB_BASE + "/" + endpoint + "/" + num + "?api_key=" + TMDB_API_KEYS[ki]), 5000).then(function (r) {
      if (!r.ok) throw new Error("http " + r.status);
      return r.json();
    }).then(function (d0) {
      if (!(d0 && (endpoint === "tv" ? d0.name : d0.title))) throw new Error("no title");
      return d0;
    });
  }
  var data = null;
  if (TMDB_API_KEYS.length > 1) { try { data = await Promise.any([tryKey(0), tryKey(1)]); } catch (eAny) { data = null; } }
  else { try { data = await tryKey(0); } catch (eOne) { data = null; } }
  var title = data ? (endpoint === "tv" ? data.name : data.title) : null;
  var rd = data ? (endpoint === "tv" ? data.first_air_date : data.release_date) : null;
  var out = { title: title || null, year: rd ? parseInt(String(rd).split("-")[0], 10) : null, num: num };
  if (title) { cachePut(_tmdbCache, ck, out); stSet("tmdb:" + ck, out, TMDB_TTL); }
  return out;
}
async function getEpisode(num, s, e) {
  if (!num || !/^[0-9]+$/.test(String(num))) return null;
  var ck = num + "|" + s + "|" + e;
  var hit = cacheGet(_epCache, ck, TMDB_TTL);
  if (hit) return hit;
  var _sE = stGet("ep:" + ck);
  if (_sE) { cachePut(_epCache, ck, _sE); return _sE; }
  function tryE(ki) {
    return withTimeout(fetch(TMDB_BASE + "/tv/" + num + "/season/" + s + "/episode/" + e + "?api_key=" + TMDB_API_KEYS[ki]), 5000).then(function (r) {
      if (!r.ok) throw new Error("http " + r.status);
      return r.json();
    }).then(function (d0) {
      if (!d0 || !d0.name) throw new Error("no name");
      return String(d0.name);
    });
  }
  var name = null;
  try { name = TMDB_API_KEYS.length > 1 ? await Promise.any([tryE(0), tryE(1)]).catch(function () { return null; }) : await tryE(0).catch(function () { return null; }); } catch (eE) {}
  if (name) { cachePut(_epCache, ck, name); stSet("ep:" + ck, name, TMDB_TTL); }
  return name;
}

// ── site: search → post match ──
var M4U_SLUG_JUNK = /^(movies?4u|download|index|about|contact|dmca|how|to|request|category|tag|page)$/;

async function searchPosts(title) {
  var ck = "s|" + normT(title);
  var hit = cacheGet(_pageCache, ck, SEARCH_TTL);
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s && _s.length) { cachePut(_pageCache, ck, _s); return _s; }
  var html = await m4Fetch(M4U_SITE + "/?s=" + encodeURIComponent(title));
  var out = [];
  var seen = {};
  var re = /<a[^>]+href="(https?:\/\/movies4u\.fan\/([a-z0-9\-]+)\/)"/gi;
  var m;
  while ((m = re.exec(html)) && out.length < 12) {
    var slug = m[2];
    if (!slug || M4U_SLUG_JUNK.test(slug) || /^(category|tag|author|page)/.test(slug)) continue;
    if (!/\d/.test(slug)) continue;   // real post slugs carry id/year/quality tokens
    if (!seen[slug]) { seen[slug] = 1; out.push({ slug: slug, title: slugTitle(slug) }); }
  }
  if (out.length) { cachePut(_pageCache, ck, out); stSet(ck, out, SEARCH_TTL); }
  return out;
}
function slugTitle(slug) {
  return htmlUnesc(String(slug || "").replace(/-/g, " ").replace(/\s+/g, " ").trim());
}

// slug-token matching: strip quality/lang/format noise, then require most title tokens present
var SLUG_NOISE = /^(480p|720p|1080p|2160p|4k|web|dl|webdl|webrip|hdrip|hdtc|hdts|predvd|dvdscr|hdcam|hq|ts|cam|v2|v3|proper|clean|uncut|hindi|english|tamil|telugu|malayalam|marathi|bengali|korean|chinese|japanese|turkish|spanish|dual|audio|multi|org|esub|esub|subs|x264|x265|hevc|aac|dd5|ddp5|1|2\.0|5\.1|movies4u|movie4u|season|s01|s02|s03|s04|e01|e02|e03|e04|e05|e06|e07|e08|e09|e10|added|complete|full|movie|series|episode|ep|episodes|part|batch|all|hd|hdr|10bit|dsnp|netflix|amazon|original|iphone|480|720|1080|2160)$/;
function slugTokens(slug) {
  var t = normT(String(slug || "").replace(/-\d{4}(-|$)/g, " "));
  return t.split(" ").filter(function (x) { return x && !SLUG_NOISE.test(x); });
}
function matchPost(rows, title, season) {
  var _w = normT(title).split(" ").filter(Boolean);
  var want = _w.filter(function (x, i) { return _w.indexOf(x) === i; });   // dedupe ("12 12 12" → ["12"])
  var scored = [];
  for (var i = 0; i < rows.length; i++) {
    var toks = slugTokens(rows[i].slug);
    var hitc = 0;
    for (var j = 0; j < want.length; j++) if (toks.indexOf(want[j]) >= 0) hitc++;
    scored.push({ r: rows[i], score: want.length ? hitc / want.length : 0 });
  }
  var pool = scored.filter(function (x) { return x.score >= 0.6; }).sort(function (a, b) { return b.score - a.score; }).map(function (x) { return x.r; });
  if (!pool.length) pool = scored.sort(function (a, b) { return b.score - a.score; }).slice(0, 2).map(function (x) { return x.r; });
  if (season && season > 1) {
    var sRows = pool.filter(function (r) { return new RegExp("(season[\\-\\s]*0*" + season + "|s0*" + season + "\\b)").test(normT(r.slug)); });
    if (sRows.length) pool = sRows;
  }
  return pool.slice(0, 3);
}

// ── post page → mdrive pages (with heading context) + direct mirrors ──
async function postDisks(slug) {
  var ck = "p|" + slug;
  var hit = cacheGet(_pageCache, ck, PAGE_TTL);
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s) { cachePut(_pageCache, ck, _s); return _s; }
  var html = await m4Fetch(M4U_SITE + "/" + slug + "/");
  var heads = [];
  var hm = /<h([2-6])[^>]*>([\s\S]*?)<\/h\1>/gi, hh;
  while ((hh = hm.exec(html))) heads.push({ i: hh.index, t: htmlUnesc(hh[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() });
  function ctxAt(pos) {
    var t = "";
    for (var i = 0; i < heads.length; i++) { if (heads[i].i < pos) t = heads[i].t; else break; }
    return t;
  }
  var disks = [], direct = [];
  var am = /<a[^>]+href="(https?:\/\/mdrive\.[a-z]+\/mdisk\/(\d+))"?[^>]*>([\s\S]*?)<\/a>/gi, ma;
  while ((ma = am.exec(html))) {
    disks.push({ url: ma[1].replace(/&amp;/g, "&"), ctx: ctxAt(ma.index), label: htmlUnesc(ma[3].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() });
  }
  var dm = /<a[^>]+href="(https?:\/\/(?:[a-z0-9.\-]*gdflix\.[a-z]+\/file\/[A-Za-z0-9]+|hubcloud\.[a-z]+\/drive\/[A-Za-z0-9]+|pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+))"/gi, da;
  while ((da = dm.exec(html))) direct.push(da[1].replace(/&amp;/g, "&"));
  var out = { disks: disks, direct: direct };
  if (disks.length || direct.length) { cachePut(_pageCache, ck, out); stSet(ck, out, PAGE_TTL); }
  return out;
}

// ── mdrive mdisk page → all mirror links ──
async function diskMirrors(diskUrl) {
  var ck = "d|" + diskUrl;
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s) { cachePut(_linkCache, ck, _s); return _s; }
  var hubs = [], gds = [], pds = [], pageName = "";
  try {
    var html = await m4Fetch(diskUrl, 8000);
    var mt = html.match(/<title>([^<]+)<\/title>/);
    if (mt) pageName = htmlUnesc(mt[1]).replace(/\s*[–-]\s*NEX\s*DRIVE\s*$/i, "").trim();
    var heads = [];
    var hm = /<h([2-6])[^>]*>([\s\S]*?)<\/h\1>/gi, hh;
    while ((hh = hm.exec(html))) heads.push({ i: hh.index, t: htmlUnesc(hh[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() });
    function ctxAt(pos) {
      var t = "";
      for (var i = 0; i < heads.length; i++) { if (heads[i].i < pos) t = heads[i].t; else break; }
      return t;
    }
    function grab(re, bag) {
      var mm;
      while ((mm = re.exec(html))) bag.push({ u: mm[1], ctx: ctxAt(mm.index) });
    }
    grab(/<a[^>]+href="(https?:\/\/hubcloud\.[a-z]+\/drive\/[A-Za-z0-9]+)"/gi, hubs);
    grab(/<a[^>]+href="(https?:\/\/[a-z0-9.\-]*gdflix\.[a-z]+\/file\/[A-Za-z0-9]+)"/gi, gds);
    grab(/<a[^>]+href="(https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+)"/gi, pds);
  } catch (eD) {}
  var out = { hubs: hubs, gds: gds, pds: pds, name: pageName };
  cachePut(_linkCache, ck, out); stSet(ck, out, LINK_TTL);
  return out;
}

// ── hubcloud page → gamerxyt → direct R2 / pixeldrain / gofile ──
async function resolveHub(hubUrl) {
  var ck = "h|" + hubUrl;
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit === false) return null;
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s === false) { cachePut(_linkCache, ck, false); return null; }
  if (_s) { cachePut(_linkCache, ck, _s); return _s; }
  var html = await m4Fetch(hubUrl, 8000);
  var name = "";
  var mt = html.match(/<title>([^<]+)<\/title>/);
  if (mt) name = htmlUnesc(mt[1]).trim();
  var hx = String(html).replace(/\\u0026/gi, "&");
  var mr2 = hx.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.r2\.cloudflarestorage\.com\/[^"'\s\\]+/);
  var mgx = html.match(/href="(https?:\/\/gamerxyt\.com\/hubcloud\.php\?[^"]+)"/);
  var mpd = html.match(/https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+/i);
  var out = null;
  if (mr2 && (await r2Alive(htmlUnesc(mr2[0])))) out = { url: htmlUnesc(mr2[0]), kind: "r2", name: name };
  if (!out && mpd) out = await pdDirect(mpd[0], name);
  if (!out && mgx) {
    var gx = await m4Fetch(htmlUnesc(mgx[1]).replace(/&amp;/g, "&"), 7000);
    var gxd = String(gx).replace(/\\u0026/gi, "&");
    var gr2 = gxd.match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.r2\.cloudflarestorage\.com\/[^"'\s\\]+/);
    var gpd = gxd.match(/https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+/i);
    var ggf = gxd.match(/https?:\/\/gofile\.io\/d\/[A-Za-z0-9]+/i);
    if (!out && gr2 && (await r2Alive(htmlUnesc(gr2[0])))) out = { url: htmlUnesc(gr2[0]), kind: "r2", name: name };
    if (!out && gpd) out = await pdDirect(gpd[0], name);
    if (!out && ggf) out = await gfDirect(htmlUnesc(ggf[0]));
    if (!out) out = false;
  } else if (!out) out = false;
  log("hub " + hubUrl.slice(-20) + " → " + (out && out.kind ? out.kind : (out === false ? "dead" : "null")));
  cachePut(_linkCache, ck, out); stSet(ck, out, LINK_TTL);
  return out === false ? null : out;
}

// ── GDFlix file page → all playable mirrors (pixeldrain, MGT, fast-cloud) ──
async function resolveGdflixAll(gdUrl) {
  var ck = "g|" + gdUrl;
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit === false) return [];
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s === false) { cachePut(_linkCache, ck, false); return []; }
  if (_s) { cachePut(_linkCache, ck, _s); return _s; }
  var found = [];
  try {
    var html = await m4Fetch(gdUrl, 8000);
    var name = "";
    var mt = html.match(/<title>([^<]+)<\/title>/);
    if (mt) name = htmlUnesc(mt[1]).replace(/^\s*GDFlix\s*\|\s*/i, "").trim();
    var mpd = html.match(/https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+/i);
    if (mpd) found.push(pdDirect(mpd[0], name).then(function (d) { return d ? { url: d.url, kind: "gdflix-pd", name: name } : null; }).catch(function () { return null; }));
    var mmg = html.match(/https?:\/\/(?!validate\.)(?!multiup\.)[a-z0-9.-]+\.workers\.dev\/[a-f0-9]{16,}(?:::[a-f0-9]{8,})?/i);
    if (mmg) {
      var mgtUrl = htmlUnesc(mmg[0]);
      found.push((function (u) {
        return withTimeout(fetch(u, { headers: { "User-Agent": M4U_UA, "Range": "bytes=0-0", "Referer": gdUrl } }), 4500).then(function (r) {
          return (r.status === 200 || r.status === 206) ? { url: u, kind: "gdflix-mgt", name: name } : null;
        }).catch(function () { return null; });
      })(mgtUrl));
    }
    var mcf = html.match(/(?:href=")(\/?cflare\/\d+\/[A-Za-z0-9]+)"/i) || html.match(/href="(https?:\/\/[a-z0-9.-]*gdflix\.[a-z]+\/cflare\/\d+\/[A-Za-z0-9]+)"/i);
    if (mcf) {
      found.push((function (cfRaw) {
        var cfUrl = cfRaw.charAt(0) === "/" ? gdUrl.replace(/(https?:\/\/[^\/]+).*/, "$1") + cfRaw : cfRaw;
        return m4Fetch(cfUrl, 8000).then(function (cfHtml) {
          var mc = cfHtml.match(/https?:\/\/cloud-dl\.[a-z0-9-]+\.workers\.dev\/[A-Za-z0-9%]+(?:::[A-Za-z0-9%]+)+\/[^"'\s<>]+/i);
          if (!mc) return null;
          var cUrl = htmlUnesc(mc[0]);
          var raw = (cUrl.split("?")[0].split("/").pop() || "").replace(/\.zip$/i, "");
          var fn = raw;
          try { fn = decodeURIComponent(raw); } catch (eD) {}
          return { url: cUrl, kind: "gdflix-cloud", name: fn };
        }).catch(function () { return null; });
      })(mcf[1]));
    }
    var pr = await Promise.all(found);
    found = [];
    for (var pi = 0; pi < pr.length; pi++) if (pr[pi]) found.push(pr[pi]);
  } catch (eG) {}
  var outv = found.length ? found : false;
  cachePut(_linkCache, ck, outv); stSet(ck, outv, LINK_TTL);
  return found;
}

// ── filename helpers ──
// pixeldrain mirror guard: mirrored file must match the page's file
async function pdCheck(pdUrl, pageName) {
  var ck = "pn|" + pdUrl;
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit !== null) return hit === "1";
  var nm = "";
  try {
    var j = await withTimeout(fetch(pdUrl.replace(/\/$/, "").replace(/\/u\//, "/api/file/") + "/info", { headers: { "User-Agent": M4U_UA } }), 2500).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    nm = (j && j.name) || "";
  } catch (eP) {}
  var ok = true;
  if (nm && pageName) {
    var e1 = epFromName(nm), e2 = epFromName(pageName);
    if (e1 != null && e2 != null) ok = String(e1) === String(e2);   // both EP-tagged → must match
    // otherwise accept (movie files, naming styles differ)
  }
  cachePut(_linkCache, ck, ok ? "1" : "0"); stSet(ck, ok ? "1" : "0", LINK_TTL);
  return ok;
}
async function r2Alive(r2Url) {
  var ck = "rp|" + r2Url.split("?")[0];
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit !== null) return hit === "1";
  var ok = false;
  try {
    var r = await withTimeout(fetch(r2Url, { headers: { "User-Agent": M4U_UA, "Range": "bytes=0-0" }, redirect: "manual" }), 3500);
    ok = r.status === 206 || r.status === 200;
  } catch (eR) {}
  cachePut(_linkCache, ck, ok ? "1" : "0"); stSet(ck, ok ? "1" : "0", LINK_TTL);
  return ok;
}
async function pdDirect(pdUrl, pageName) {
  if (!(await pdCheck(pdUrl, pageName))) return null;
  return { url: pdUrl.replace(/pixeldrain\.[a-z]+\/u\//i, "pixeldrain.dev/api/file/"), kind: "pd", name: pageName || "" };
}
var _gfTok = { t: "", at: 0 };
async function gfDirect(gfUrl) {
  try {
    if (!_gfTok.t || Date.now() - _gfTok.at > 600000) {
      var a = await withTimeout(fetch("https://api.gofile.io/accounts", { method: "POST" }), 3000).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      _gfTok.t = (a && a.data && a.data.token) || ""; _gfTok.at = Date.now();
    }
    if (!_gfTok.t) return null;
    var id = (String(gfUrl).match(/gofile\.io\/d\/([A-Za-z0-9]+)/) || [])[1];
    if (!id) return null;
    var c = await withTimeout(fetch("https://api.gofile.io/contents/" + id, { headers: { Authorization: "Bearer " + _gfTok.t } }), 3500).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    var ch = (c && c.data && c.data.children) || {};
    for (var k in ch) if (ch[k] && ch[k].link) return { url: ch[k].link, kind: "gf", name: ch[k].name || "" };
  } catch (eG) {}
  return null;
}

var LANG_MAP = [["MULTI", "Multi Audio"], ["HIN", "Hindi"], ["HINDI", "Hindi"], ["KOR", "Korean"], ["ENG", "English"], ["TAM", "Tamil"], ["TEL", "Telugu"], ["PUN", "Punjabi"], ["CHN", "Chinese"], ["MAND", "Chinese"], ["JPN", "Japanese"], ["THAI", "Thai"], ["TUR", "Turkish"], ["BAN", "Bangla"], ["BEN", "Bangla"], ["SPA", "Spanish"], ["FRE", "French"], ["RUS", "Russian"], ["MAR", "Marathi"], ["GUJ", "Gujarati"]];
function langFromName(name) {
  var up = String(name || "").toUpperCase(), out = [];
  for (var i = 0; i < LANG_MAP.length; i++) if (up.indexOf(LANG_MAP[i][0]) >= 0 && out.indexOf(LANG_MAP[i][1]) < 0) out.push(LANG_MAP[i][1]);
  if (!out.length && /hindi/i.test(name)) out.push("Hindi");
  if (!out.length && /english/i.test(name)) out.push("English");
  return out.slice(0, 3).join(" · ");
}
function resFromName(name) {
  var m = String(name || "").match(/\b(2160|1440|1080|720|480|360)\s*p?\b/i);
  return m ? parseInt(m[1], 10) : 0;
}
function epFromName(name) {
  var up = String(name || "").toUpperCase();
  var m = up.match(/\bS\d{1,2}\s*E\s*(\d{1,3})\b/) || up.match(/\bEP?\.?\s*0*(\d{1,3})\b/);
  if (m) return parseInt(m[1], 10);
  var rng = up.match(/\bEP?\s*0*(\d{1,3})\s*(?:TO|–|-|AND)\s*0*(\d{1,3})\b/);
  if (rng) return [parseInt(rng[1], 10), parseInt(rng[2], 10)];
  return null;
}

// ── main ──
async function getStreamsInner(tmdbId, mediaType, seasonNum, episodeNum, extraTitle) {
  var t0 = Date.now();
  var left = function () { return BUDGET_MS - (Date.now() - t0); };
  var wantS = parseInt(seasonNum, 10) || 1, wantE = parseInt(episodeNum, 10) || 1;
  var isSeries = mediaType === "tv";
  var ck = mediaType + "|" + tmdbId + "|" + (isSeries ? wantS + "x" + wantE : "m");
  try {
    var cached = cacheGet(_linkCache, "cards|" + ck, LINK_TTL);
    if (cached) { log("cache hit " + ck); return cached; }
    var _sC = stGet("cards|" + ck);
    if (_sC && _sC.length) { cachePut(_linkCache, "cards|" + ck, _sC); return _sC; }

    var info = (typeof extraTitle === "string" && extraTitle.trim()) ? { title: extraTitle.trim(), year: null, num: String(tmdbId).replace(/^\s*(tmdb|imdb)\s*:\s*/i, "").trim() } : null;
    if (!info) {
      info = await withTimeout(getTMDB(tmdbId, mediaType), Math.min(6000, left()));
      if (!info || !info.title) { log("no TMDB title"); return []; }
    }
    log("TMDB \"" + info.title + "\" t=" + (Date.now() - t0) + "ms");

    var rows = await withTimeout(searchPosts(info.title), Math.min(8000, left()));
    if (!rows.length) { log("site search empty"); return []; }
    var posts = matchPost(rows, info.title, isSeries ? wantS : 0);
    if (!posts.length) { log("no post match"); return []; }
    log("posts " + posts.length + " t=" + (Date.now() - t0) + "ms");

    // all posts → all mdisk pages in parallel
    var pageSets = await Promise.all(posts.map(function (p) {
      return withTimeout(postDisks(p.slug), Math.min(7000, left())).catch(function () { return { disks: [], direct: [] }; });
    }));
    var disks = [], directs = [];
    pageSets.forEach(function (ps) {
      (ps.disks || []).forEach(function (d) { if (disks.length < 8) disks.push(d); });
      (ps.direct || []).forEach(function (u) { directs.push(u); });
    });
    log("disks " + disks.length + " direct " + directs.length + " t=" + (Date.now() - t0) + "ms");

    // resolve everything at once
    var jobs = [];
    disks.forEach(function (d) {
      jobs.push(withTimeout(diskMirrors(d.url), Math.min(8000, left())).then(function (mm) {
        mm.__ctx = d.ctx;
        return mm;
      }).catch(function () { return null; }));
    });
    directs.forEach(function (u) {
      if (/hubcloud/i.test(u)) jobs.push(withTimeout(resolveHub(u), Math.min(9000, left())).then(function (d0) { return d0 ? { __one: [d0] } : null; }).catch(function () { return null; }));
      else if (/gdflix/i.test(u)) jobs.push(withTimeout(resolveGdflixAll(u), Math.min(9000, left())).then(function (arr) { return { __one: arr }; }).catch(function () { return null; }));
      else if (/pixeldrain/i.test(u)) jobs.push(Promise.resolve({ __one: [{ url: u.replace(/pixeldrain\.[a-z]+\/u\//i, "pixeldrain.dev/api/file/"), kind: "pd", name: "" }] }));
    });

    var mirrorJobs = [];
    var hubLinks = [], gdLinks = [];
    var pageData = await Promise.all(jobs);
    pageData.forEach(function (mm) {
      if (!mm) return;
      if (mm.__one) { mirrorJobs = mirrorJobs.concat(mm.__one); return; }
      (mm.hubs || []).forEach(function (h) { if (h && h.u) hubLinks.push(h); });
      (mm.gds || []).forEach(function (g) { if (g && g.u) gdLinks.push(g); });
      (mm.pds || []).forEach(function (p) { if (p && p.u) mirrorJobs.push({ url: p.u.replace(/pixeldrain\.[a-z]+\/u\//i, "pixeldrain.dev/api/file/"), kind: "pd", name: mm.name || "", ctx: p.ctx || "" }); });
    });
    var seenH = {}, seenG = {};
    hubLinks.forEach(function (h) {
      if (!seenH[h.u]) { seenH[h.u] = 1; mirrorJobs.push(withTimeout(resolveHub(h.u), Math.min(9000, left())).then(function (d0) { return d0 ? { __c: [Object.assign({}, d0, { ctx: h.ctx || "" })] } : null; }).catch(function () { return null; })); }
    });
    gdLinks.forEach(function (g) {
      if (!seenG[g.u]) { seenG[g.u] = 1; mirrorJobs.push(withTimeout(resolveGdflixAll(g.u), Math.min(9000, left())).then(function (a) { return { __arr: (a || []).map(function (x) { return Object.assign({}, x, { ctx: g.ctx || "" }); }) }; }).catch(function () { return null; })); }
    });

    var resolved = await Promise.all(mirrorJobs.map(function (j) { return Promise.resolve(j).catch(function () { return null; }); }));
    var streams = [];
    for (var ri = 0; ri < resolved.length; ri++) {
      var rv = resolved[ri];
      if (!rv) continue;
      if (rv.__arr) { for (var ai = 0; ai < rv.__arr.length; ai++) if (rv.__arr[ai]) streams.push(rv.__arr[ai]); }
      else if (rv.__c) { for (var ci2 = 0; ci2 < rv.__c.length; ci2++) streams.push(rv.__c[ci2]); }
      else if (rv && rv.url) streams.push(rv);
    }
    log("harvest " + streams.length + " stream(s) t=" + (Date.now() - t0) + "ms");
    if (!streams.length) { log("no playable link"); return []; }

    // episode filter via filename tokens (series)
    if (isSeries) {
      var epMatch = function (st) {
        var ep = epFromName(st.name) || epFromName(st.ctx) || epFromName(String(st.url).split("?")[1]);
        if (ep == null) return true;
        if (Array.isArray(ep)) return wantE >= ep[0] && wantE <= ep[1];
        return ep === wantE;
      };
      var epd = streams.filter(epMatch);
      if (epd.length) streams = epd;
      else { log("no stream for E" + wantE + " (site hosts other episodes) — honest empty"); streams = []; }
    }

    // dedupe + sort: resolution desc, playable hosts first
    var kindRank = { r2: 0, pd: 0, "gdflix-pd": 0, gf: 1, "gdflix-mgt": 1, "gdflix-cloud": 2 };
    var seenU = {};
    streams = streams.filter(function (s0) {
      if (!s0 || !s0.url) return false;
      var key = s0.url.split("?")[0];
      if (seenU[key]) return false;
      seenU[key] = 1;
      return true;
    });
    streams.sort(function (a, b) {
      var ra = resFromName(a.url) || resFromName(a.name) || 720;
      var rb = resFromName(b.url) || resFromName(b.name) || 720;
      if (rb !== ra) return rb - ra;
      return (kindRank[a.kind] || 9) - (kindRank[b.kind] || 9);
    });

    var epT = null;
    if (isSeries && info.num) epT = await withTimeout(getEpisode(info.num, wantS, wantE).catch(function () { return null; }), 2000).catch(function () { return null; });

    var cards = [];
    for (var ci = 0; ci < streams.length && cards.length < 10; ci++) {
      var d = streams[ci];
      var nm = d.name || "";
      var res = resFromName(d.url) || resFromName(nm) || 720;
      if (res < 480) continue;
      var lang = langFromName(nm || d.url) || (/hindi/i.test(posts[0].slug) ? "Hindi" : "Multi Audio");
      var host = /pd/i.test(d.kind) ? "PixelDrain" : /mgt/i.test(d.kind) ? "MGT" : /cloud/i.test(d.kind) ? "FastCloud\u00b7Zip\u00b7DL" : /r2/i.test(d.kind) ? "Direct" : /gf/i.test(d.kind) ? "GoFile" : "Mirror";
      var lines = [];
      if (isSeries) {
        lines.push("\u29c9 " + String(info.title).slice(0, 56));
        var epShow = epT && !/^(Episode|Ep)\s*\d+$/i.test(epT) ? " \u00b7 " + String(epT).slice(0, 34) : "";
        lines.push("\u2b21 S" + pad2(wantS) + "E" + pad2(wantE) + epShow);
      } else {
        lines.push("\u29c9 " + String(info.title).slice(0, 56) + (info.year ? " (" + info.year + ")" : ""));
        lines.push("\u2b21 Movie");
      }
      var titleStr = lines.join("\n");
      var resLbl = res >= 2000 ? "4K" : String(res);
      cards.push({
        name: "\u25eb " + resLbl + " \u25eb",
        title: titleStr,
        description: lang + " \u00b7 " + host,
        quality: titleStr,
        url: d.url,
        headers: {},
        provider: "movies4u",
        audio: 1,
        subs: /esub|subs/i.test(nm),
        type: isSeries ? "tv" : "movie",
        size: lang + " \u00b7 " + host
      });
    }
    if (cards.length) { cachePut(_linkCache, "cards|" + ck, cards); stSet("cards|" + ck, cards, LINK_TTL); }
    else log("no card after filters");
    return cards;
  } catch (eTop) {
    log("error: " + (eTop && eTop.message) + " (" + (Date.now() - t0) + "ms)");
    return [];
  }
}
function onSettings(s) { try { _settings = s || {}; } catch (eS) {} }
