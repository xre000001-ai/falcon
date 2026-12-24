/* Falcon — KatDrama source (on-device resolution for Nuvio)
 * Site: katdrama.org (Asian dramas & movies, multi-dub)
 * Chain: WP search → detail post → kdlinks.lol archive (per-EP hub) →
 *        hubcloud page → "Generate Direct Download Link" → gamerxyt page
 *        → direct signed R2 URL (preferred) / pixeldrain / gofile.
 * Single-episode links preferred over zips (user directive).
 * Pure JS — QuickJS-safe (fetch + regex). English throughout. */
module.exports = { getStreams: getStreamsInner, onSettings: onSettings };

var TMDB_API_KEYS = [].concat(
  (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) ? [String(globalThis.TMDB_API_KEY)] : [],
  ["1af06616dcbb28ff03088d87d63211f5", "439c478a771f35c05022f9feabcca01c"]
);
var TMDB_BASE = "https://api.themoviedb.org/3";

var KD_SITE = "https://katdrama.org";
var KD_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

var BUDGET_MS = 12000;
var TMDB_TTL = 24 * 3600 * 1000, SEARCH_TTL = 6 * 3600 * 1000, PAGE_TTL = 6 * 3600 * 1000, LINK_TTL = 2 * 3600 * 1000;
var ST_PREFIX = "__fc_kd1_";
var _tmdbCache = {}, _epCache = {}, _pageCache = {}, _linkCache = {};
var _settings = {};

function onSettings(s) { try { _settings = s || {}; } catch (eS) {} }
function stGet(k) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.getItem) { var v = localStorage.getItem(ST_PREFIX + k); if (v) { var o = JSON.parse(v); if (o && o.v && (!o.exp || Date.now() < o.exp)) return o.v; } } } catch (eS) {} return null; }
function stSet(k, v, ttl) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.setItem) { var s0 = JSON.stringify({ v: v, exp: Date.now() + ttl }); if (s0.length < 180000) localStorage.setItem(ST_PREFIX + k, s0); } } catch (eS) {} }
function cachePut(store, k, v) { store[k] = { ts: Date.now(), v: v }; }
function cacheGet(store, k, ttl) { var h = store[k]; if (h && Date.now() - h.ts < ttl) return h.v; return null; }
function log(m) { try { console.log("[Falcon][katdrama] " + m); } catch (eL) {} }
function withTimeout(p, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error("timeout " + ms + "ms")); }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}
function pad2(n) { return (n < 10 ? "0" : "") + n; }
function normT(t) { return String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim(); }
function htmlUnesc(s) { return String(s || "").replace(/&amp;/g, "&").replace(/&#038;/g, "&").replace(/&quot;/g, '"').replace(/&#8211;/g, "-").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#8220;|&#8221;/g, '"'); }

async function kdFetch(url, ms) {
  var r = await withTimeout(fetch(url, { headers: { "User-Agent": KD_UA, "Accept": "text/html,application/xhtml+xml" } }), ms || 7000);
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

// ── site: search → detail → kdlinks archive → hubcloud → direct ──
async function searchPosts(title) {
  var ck = "s|" + normT(title);
  var hit = cacheGet(_pageCache, ck, SEARCH_TTL);
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s && _s.length) { cachePut(_pageCache, ck, _s); return _s; }
  var html = await kdFetch(KD_SITE + "/?s=" + encodeURIComponent(title));
  var out = [];
  var seen = {};
  // result cards render twice (poster + title link); the title link carries the text
  var re = /<a[^>]+href="(https?:\/\/katdrama\.org\/([a-z0-9\-]+)\/)"[^>]*>([^<]{2,140})<\/a>/gi;
  var m;
  while ((m = re.exec(html)) && out.length < 10) {
    var slug = m[2], t = htmlUnesc(m[3]).replace(/\s+/g, " ").trim();
    if (/comments|feed|wp-json|xmlrpc/.test(slug)) continue;
    if (t && t.length > 1 && !seen[slug]) { seen[slug] = 1; out.push({ slug: slug, title: t }); }
  }
  if (out.length) { cachePut(_pageCache, ck, out); stSet(ck, out, SEARCH_TTL); }
  return out;
}

function matchPost(rows, title, season) {
  var want = normT(title);
  var exact = [];
  for (var i = 0; i < rows.length; i++) {
    var t = rows[i].title;
    // strip language/format markers before comparing
    var ct = normT(t.replace(/\[[^\]]*\]/g, " ").replace(/\([^)]*\)/g, " ").replace(/\s*[–-]\s*All\s*Episodes.*$/i, " ").replace(/dubbed|eng sub|dub|added|complete/g, " "));
    ct = ct.replace(/\s+/g, " ").trim();
    if (ct === want) exact.push(rows[i]);
  }
  var pool = exact.length ? exact : rows.slice(0, 2);
  if (season && season > 1) {
    var sRows = pool.filter(function (r) { return new RegExp("(season\\s*0*" + season + "|part\\s*0*" + season + ")").test(normT(r.title)); });
    if (sRows.length) pool = sRows;
  }
  var hi = pool.filter(function (r) { return /hindi/i.test(r.title); });
  return (hi.length ? hi : pool).slice(0, 2);
}

async function postArchives(slug) {
  var ck = "p|" + slug;
  var hit = cacheGet(_pageCache, ck, PAGE_TTL);
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s) { cachePut(_pageCache, ck, _s); return _s; }
  var html = await kdFetch(KD_SITE + "/" + slug + "/");
  var arcs = [];
  var re = /<a[^>]+href="(https?:\/\/kdlinks\.lol\/archives\/(\d+))"[^>]*>([^<]+)<\/a>/gi;
  var m;
  while ((m = re.exec(html))) arcs.push({ url: m[1], n: parseInt(m[2], 10), text: htmlUnesc(m[3]) });
  if (!arcs.length) { cachePut(_pageCache, ck, { arcs: [] }); return { arcs: [] }; }
  var out = { arcs: arcs };
  cachePut(_pageCache, ck, out); stSet(ck, out, PAGE_TTL);
  return out;
}

function pickArchive(arcs, isSeries) {
  // series: "<res> Single Episode" (single-EP links first — no zips); movie: "<res> Links"
  var pat = isSeries ? /single\s*episode/i : /links/i;
  var tier = arcs.filter(function (a) { return pat.test(a.text); });
  if (!tier.length) tier = arcs;
  for (var r = 2160; r >= 480; r = r === 2160 ? 1080 : (r === 1080 ? 720 : (r === 720 ? 480 : 0))) {
    var pat2 = r === 2160 ? /4K|2160/i : String(r);
    var hit = tier.filter(function (a) { return a.text.indexOf(String(pat2)) >= 0; })[0];
    if (hit) return hit;
  }
  return tier[0] || null;
}

function archiveTiers(arcs, isSeries) {
  var pat = isSeries ? /single\s*episode/i : /links/i;
  var tier = arcs.filter(function (a) { return pat.test(a.text); });
  if (!tier.length) tier = arcs;
  function rOf(t) { if (/4K|2160/i.test(t)) return 2160; var m = String(t).match(/(1080|720|480)/); return m ? parseInt(m[1], 10) : 0; }
  return tier.slice().sort(function (a, b) { return rOf(b.text) - rOf(a.text); });
}

async function archiveLink(arcUrl, wantE, isSeries) {
  var ck = "a|" + arcUrl + "|" + (isSeries ? wantE : "m");
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit !== null && typeof hit === "object") { if (hit === false) return null; return hit; }
  var _s = stGet(ck);
  if (_s !== null && typeof _s === "object") { cachePut(_linkCache, ck, _s); return _s === false ? null : _s; }
  var html = await kdFetch(arcUrl);
  var hub = null, pd = null, gf = null;
  // slice the wanted episode's section (series) or the whole page (movie)
  var sec = html;
  if (isSeries) {
    var marks = [], m;
    var re = /Ep(?:isode)?\s*0*(\d{1,3})/gi;
    while ((m = re.exec(html))) marks.push({ ep: parseInt(m[1], 10), at: m.index });
    if (marks.length) {
      var start = -1, end = html.length;
      for (var i = 0; i < marks.length; i++) {
        if (marks[i].ep === wantE) { start = marks[i].at; if (i + 1 < marks.length) end = marks[i + 1].at; break; }
      }
      if (start >= 0) sec = html.slice(start, end);
    }
  }
  var mh = sec.match(/https?:\/\/[^\s"'<>]*hubcloud[^\s"'<>]*\/drive\/[a-zA-Z0-9]+/i);
  if (mh) hub = mh[0];
  if (!hub) {
    var mp = sec.match(/https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+/i);
    if (mp) pd = mp[0];
  }
  var mg = sec.match(/https?:\/\/gofile\.io\/d\/[A-Za-z0-9]+/i);
  if (mg) gf = mg[0];
  // GDFlix family: their "DRIVEBOT" direct anchor (live on some instances)
  var mdb = sec.match(/https?:\/\/drivebot\.sbs\/download\?id=[^"'\s<>]+/i);
  var db = mdb ? mdb[0].replace(/&amp;/g, "&") : null;
  // GDFlix file pages carry per-file buttons (pixeldrain / MGT direct / fast cloud)
  var mgd = sec.match(/https?:\/\/[a-z0-9.-]*gdflix\.[a-z]+\/file\/[A-Za-z0-9]+/i);
  var gd = mgd ? mgd[0] : null;
  var res = hub ? { hub: hub } : (pd ? { pd: pd } : (gd ? { gd: gd } : (gf ? { gf: gf } : (db ? { db: db } : false))));
  if (hub && pd) res.pd = pd;
  if (gd && !res.gd) res.gd = gd;
  if (res) { cachePut(_linkCache, ck, res); stSet(ck, res, LINK_TTL); }
  else { cachePut(_linkCache, ck, false); stSet(ck, false, LINK_TTL); }
  return res === false ? null : res;
}

// GDFlix file page → pick a playable mirror (pixeldrain first, MGT worker direct second)
async function resolveGdflix(gdUrl) {
  var ck = "g|" + gdUrl;
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit === false) return null;
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s === false) { cachePut(_linkCache, ck, false); return null; }
  if (_s) { cachePut(_linkCache, ck, _s); return _s; }
  var out = false;
  try {
    var html = await kdFetch(gdUrl, 8000);
    var name = "";
    var mt = html.match(/<title>([^<]+)<\/title>/);
    if (mt) name = htmlUnesc(mt[1]).replace(/^\s*GDFlix\s*\|\s*/i, "").trim();
    var mpd = html.match(/https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+/i);
    if (mpd) {
      out = { url: mpd[0].replace(/pixeldrain\.[a-z]+\/u\//i, "pixeldrain.dev/api/file/"), kind: "gdflix-pd", name: name };
    } else {
      // MGT direct worker link (hex::hex path only) — probe once with Range; dead instances skipped
      var mmg = html.match(/https?:\/\/(?!validate\.)(?!multiup\.)[a-z0-9.-]+\.workers\.dev\/[a-f0-9]{16,}(?:::[a-f0-9]{8,})?/i);
      if (mmg) {
        var mgtUrl = htmlUnesc(mmg[0]);
        try {
          var r = await withTimeout(fetch(mgtUrl, { headers: { "User-Agent": KD_UA, "Range": "bytes=0-0", "Referer": gdUrl } }), 4500);
          if (r.status === 200 || r.status === 206) out = { url: mgtUrl, kind: "gdflix-mgt", name: name };
        } catch (eM) {}
      }
      if (!out) {
        // FAST CLOUD page → "Cloud Resume Download" anchor: instant, resume-capable, no login
        var mcf = html.match(/(?:href=")(\/?cflare\/\d+\/[A-Za-z0-9]+)"/i) || html.match(/href="(https?:\/\/[a-z0-9.-]*gdflix\.[a-z]+\/cflare\/\d+\/[A-Za-z0-9]+)"/i);
        if (mcf) {
          var cfUrl = mcf[1].charAt(0) === "/" ? gdUrl.replace(/(https?:\/\/[^\/]+).*/, "$1") + mcf[1] : mcf[1];
          try {
            var cfHtml = await kdFetch(cfUrl, 8000);
            var mc = cfHtml.match(/https?:\/\/cloud-dl\.[a-z0-9-]+\.workers\.dev\/[A-Za-z0-9%]+(?:::[A-Za-z0-9%]+)+\/[^"\'\s<>]+/i);
            if (mc) {
              var cUrl = htmlUnesc(mc[0]);
              var rc = await withTimeout(fetch(cUrl, { headers: { "User-Agent": KD_UA, "Range": "bytes=0-0" } }), 5000);
              if (rc.status === 200 || rc.status === 206) {
                var fn = decodeURIComponent((cUrl.split("?")[0].split("/").pop() || "").replace(/\.zip$/i, ""));
                if (!name) name = fn;
                out = { url: cUrl, kind: "gdflix-cloud", name: fn };
              }
            }
          } catch (eC) {}
        }
      }
    }
  } catch (eG) {}
  cachePut(_linkCache, ck, out); stSet(ck, out, LINK_TTL);
  return out === false ? null : out;
}

var LANG_MAP = [["HIN", "Hindi"], ["HINDI", "Hindi"], ["KOR", "Korean"], ["ENG", "English"], ["TAM", "Tamil"], ["TEL", "Telugu"], ["PUN", "Punjabi"], ["CHN", "Chinese"], ["MAND", "Chinese"], ["JPN", "Japanese"], ["THAI", "Thai"], ["TUR", "Turkish"], ["BAN", "Bangla"], ["BEN", "Bangla"], ["SPA", "Spanish"], ["FRE", "French"], ["RUS", "Russian"], ["POL", "Polish"]];
function langFromName(name) {
  var up = String(name || "").toUpperCase(), out = [];
  for (var i = 0; i < LANG_MAP.length; i++) if (up.indexOf(LANG_MAP[i][0]) >= 0 && out.indexOf(LANG_MAP[i][1]) < 0) out.push(LANG_MAP[i][1]);
  return out.join(" · ");
}
function resFromName(name) {
  var m = String(name || "").match(/\b(2160|1440|1080|720|480)\s*p?\b/i);
  return m ? parseInt(m[1], 10) : 0;
}

async function resolveHub(hubUrl) {
  var ck = "h|" + hubUrl;
  var hit = cacheGet(_linkCache, ck, LINK_TTL);
  if (hit === false) return null;
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s === false) { cachePut(_linkCache, ck, false); return null; }
  if (_s) { cachePut(_linkCache, ck, _s); return _s; }
  var html = await kdFetch(hubUrl);
  var name = "";
  var mt = html.match(/<title>([^<]+)<\/title>/);
  if (mt) name = htmlUnesc(mt[1]).trim();
  // direct variants already on the hubcloud page (some builds expose them)
  var mr2 = html.match(/https:\/\/[a-f0-9]{16,}\.r2\.cloudflarestorage\.com\/hub\/[^"'\s\\]+/);
  var mgx = html.match(/href="(https?:\/\/gamerxyt\.com\/hubcloud\.php\?[^"]+)"/);
  var mpd = html.match(/https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+/i);
  var out = null;
  if (mr2) out = { url: htmlUnesc(mr2[0]), kind: "r2", name: name };
  else if (mpd) out = { url: mpd[0].replace(/pixeldrain\.[a-z]+\/u\//i, "pixeldrain.dev/api/file/"), kind: "pd", name: name };
  else if (mgx) {
    var gx = await kdFetch(htmlUnesc(mgx[1]), 7000);
    var gr2 = gx.match(/https:\/\/[a-f0-9]{16,}\.r2\.cloudflarestorage\.com\/hub\/[^"'\s\\]+/);
    var gpd = gx.match(/https?:\/\/pixeldrain\.[a-z]+\/u\/[A-Za-z0-9]+/i);
    var ggf = gx.match(/https?:\/\/gofile\.io\/d\/[A-Za-z0-9]+/i);
    if (gr2) out = { url: htmlUnesc(gr2[0]), kind: "r2", name: name };
    else if (gpd) out = { url: gpd[0].replace(/pixeldrain\.[a-z]+\/u\//i, "pixeldrain.dev/api/file/"), kind: "pd", name: name };
    else if (ggf) out = { url: ggf[0], kind: "gf", name: name };
    else out = false;
  } else out = false;
  cachePut(_linkCache, ck, out); stSet(ck, out, LINK_TTL);
  return out === false ? null : out;
}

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
    if (!info) info = await withTimeout(getTMDB(tmdbId, mediaType), Math.min(6500, left()));
    if (!info || !info.title) { log("TMDB title missing"); return []; }
    log('TMDB "' + info.title + '" t=' + (Date.now() - t0) + "ms");

    var rows = await withTimeout(searchPosts(info.title), Math.min(8000, left()));
    if (!rows.length) { log("site search empty"); return []; }
    var posts = matchPost(rows, info.title, isSeries ? wantS : 0);
    if (!posts.length) { log("no post match"); return []; }
    log("posts " + posts.length + " t=" + (Date.now() - t0) + "ms");

    for (var p = 0; p < posts.length; p++) {
      var pa = await withTimeout(postArchives(posts[p].slug), Math.min(7000, left()));
      if (!pa.arcs || !pa.arcs.length) continue;
      // quality tiers: 4K → 1080 → 720 → 480; first tier yielding a playable direct wins
      var tiers = archiveTiers(pa.arcs, isSeries).slice(0, 3);
      for (var tryI = 0; tryI < tiers.length; tryI++) {
        if (!tiers[tryI]) continue;
        var lk = await withTimeout(archiveLink(tiers[tryI].url, wantE, isSeries), Math.min(7000, left()));
        log("tier [" + tiers[tryI].text + "] → " + (lk ? Object.keys(lk).join("+") : "none"));
        if (!lk) continue;
        var direct = null, name = "";
        if (lk.hub) { direct = await withTimeout(resolveHub(lk.hub), Math.min(8000, left())); name = direct && direct.name || ""; }
        if (!direct && lk.pd) direct = { url: lk.pd.replace(/pixeldrain\.[a-z]+\/u\//i, "pixeldrain.dev/api/file/"), kind: "pd", name: name };
        if (!direct && lk.gd) { direct = await withTimeout(resolveGdflix(lk.gd), Math.min(9000, left())); if (direct && direct.name) name = direct.name; }
        log("direct: " + (direct ? direct.kind + " name=" + String(direct.name || "").slice(0, 40) : "NULL"));
        if (!direct || !direct.url) continue;
        if (!name && direct.name) name = direct.name;

      var res = resFromName(direct.url) || resFromName(name) || (tiers[0] && parseInt(String(tiers[0].text.match(/(2160|1080|720|480)/)) || 0, 10)) || 1080;
      var lang = langFromName(name || direct.url) || (/hindi/i.test(posts[p].title) ? "Hindi Dub" : /english/i.test(posts[p].title) ? "English Dub" : /eng sub/i.test(posts[p].title) ? "Eng Sub" : "Original");

      var epT = null;
      if (isSeries && info.num) epT = await withTimeout(getEpisode(info.num, wantS, wantE).catch(function () { return null; }), 2000).catch(function () { return null; });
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
      var cards = [{
        name: "\u25eb " + resLbl + " \u25eb",
        title: titleStr,
        description: lang,
        quality: titleStr,
        url: direct.url,
        headers: {},
        provider: "katdrama",
        audio: 1,
        subs: /sub/i.test(lang) || /esub/i.test(name),
        type: isSeries ? "tv" : "movie",
        size: lang
      }];
      log("returning " + cards.length + " card (" + direct.kind + ") t=" + (Date.now() - t0) + "ms");
      cachePut(_linkCache, "cards|" + ck, cards); stSet("cards|" + ck, cards, LINK_TTL);
      return cards;
      }
    }
    log("no playable link in " + posts.length + " post(s)");
    return [];
  } catch (eTop) {
    log("error: " + (eTop && eTop.message) + " (" + (Date.now() - t0) + "ms)");
    return [];
  }
}
