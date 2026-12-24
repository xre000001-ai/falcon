/* Falcon — MovieBox source (on-device resolution for Nuvio)
 * Pipeline: TMDB title → .org web-front search → per-subject streams:
 *   1) WEB play  (site player's own signed multi-resolution MP4s, header-free)
 *   2) H5 play   (app gateway tran-audio MP4 — same file the app streams)
 * Every audio language is included (main subject + every dub subject).
 * Card format = the legacy pack format (name = ◫ 1080 ◫, two-line badge,
 * description = language). Sub-720p qualities are dropped (easy + fast).
 * Pure JS — QuickJS-safe (fetch + JSON only). English throughout. */
module.exports = { getStreams: getStreamsInner, warmup: warmup, onSettings: onSettings };

var TMDB_API_KEYS = ["1af06616dcbb28ff03088d87d63211f5", "439c478a771f35c05022f9feabcca01c"];
var TMDB_BASE = "https://api.themoviedb.org/3";

var WEB_SITE = "https://movieboxonline.org";
var H5_API = "https://h5-api.aoneroom.com";
var SPA_WEB = "https://fmoviesunblocked.net";
var H5_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
var WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
var APP_UA = "com.community.oneroom/50020042 (Linux; U; Android 13; en_US; Redmi; Build/TQ2A.230405.003; Cronet/135.0.7012.3)";

var MIN_RES = 720;                 // drop everything below 720p (fast + clean)
var _h5Token = null, _h5TokenTs = 0;
var _searchCache = {}, _streamCache = {}, _cardCache = {}, _tmdbCache = {};
var SEARCH_TTL = 6 * 3600 * 1000, STREAM_TTL = 60 * 60 * 1000, CARD_TTL = 60 * 60 * 1000, TMDB_TTL = 30 * 60 * 1000, TOKEN_TTL = 25 * 60 * 1000;
var BUDGET_MS = 9500;
var _settings = {};

function stGet(k) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.getItem) { var v = localStorage.getItem("__fc_mb_" + k); if (v) { var o = JSON.parse(v); if (o && o.v && (!o.exp || Date.now() < o.exp)) return o.v; } } } catch (eS) {} return null; }
function stSet(k, v, ttl) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.setItem) { var s0 = JSON.stringify({ v: v, exp: Date.now() + ttl }); if (s0.length < 150000) localStorage.setItem("__fc_mb_" + k, s0); } } catch (eS) {} }

function withTimeout(p, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error("timeout " + ms + "ms")); }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}
function cachePut(store, k, v) { store[k] = { ts: Date.now(), v: v }; }
function cacheGet(store, k, ttl) { var h = store[k]; if (h && Date.now() - h.ts < ttl) return h.v; return null; }
function log(m) { try { console.log("[Falcon][moviebox] " + m); } catch (eL) {} }
function onSettings(s) { try { _settings = s || {}; } catch (eS) {} }

function cleanTitle(t) {
  var s = String(t || "");
  s = s.replace(/\[(.*?)\]|\((.*?)\)/g, " ");
  s = s.replace(/\s+[Ss]\d{1,2}\s*-\s*[Ss]?\d{1,2}\s*$/, "");
  s = s.replace(/\s+[Ss]\d{1,2}\s*$/, "");
  s = s.replace(/\s+[Ss]eason\s*\d{1,2}\s*$/i, "");
  return s.replace(/\s+/g, " ").trim();
}
function pad2(n) { return (n < 10 ? "0" : "") + n; }
function prettyLang(raw) {
  var s = String(raw || "").replace(/\s*dub\b/i, "").replace(/\s*audio\b/i, "").trim();
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}
var LANG_WORDS = "hindi|english|bangla|bengali|tamil|telugu|punjabi|malayalam|marathi|kannada|chinese|mandarin|korean|japanese|spanish|french|german|turkish|arabic|portuguese|indonesian|thai|vietnamese";
var LANG_SUFFIX = new RegExp("\\s+(" + LANG_WORDS + ")\\s*(dub(bed|ed)?)?\\s*$", "i");
// language label of a search row: corner badge → bracket → trailing word → lanName
function rowLang(it) {
  var c = prettyLang(it.corner || it.lanName || it.langName || "");
  if (c) return c;
  var t = String(it.title || "");
  var br = t.match(/\[([^\]]+)\]|\(([^)]+)\)/);
  if (br) {
    var inner = br[1] || br[2] || "";
    if (new RegExp("^(" + LANG_WORDS + ")\\s*(dub(bed|ed)?)?$", "i").test(inner.trim())) return prettyLang(inner);
  }
  var sf = t.match(LANG_SUFFIX);
  if (sf) return prettyLang(sf[1]);
  return "";
}
function stripLangMark(t) {
  return String(t || "").replace(new RegExp("\\s*\\[([^\\]]+)\\]\\s*", "g"), " ").replace(LANG_SUFFIX, " ").replace(/\s+/g, " ").trim();
}

// ── TMDB title resolve ──
async function getTMDB(tmdbId, mediaType) {
  var ck = mediaType + "|" + tmdbId;
  var hit = cacheGet(_tmdbCache, ck, TMDB_TTL);
  if (hit) return hit;
  var _sT = stGet("tmdb:" + ck);
  if (_sT) { cachePut(_tmdbCache, ck, _sT); return _sT; }
  var endpoint = mediaType === "tv" ? "tv" : "movie";
  var num = String(tmdbId);
  if (!/^\d+$/.test(num)) {
    try {
      var fd = await withTimeout(fetch(TMDB_BASE + "/find/" + num + "?external_source=imdb_id&api_key=" + TMDB_API_KEYS[0]), 6000).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      var f0 = endpoint === "tv" ? ((fd && fd.tv_results || [])[0]) : ((fd && fd.movie_results || [])[0]);
      if (!f0) f0 = (((fd && fd.movie_results) || []).concat((fd && fd.tv_results) || []))[0];
      if (f0 && f0.id) num = String(f0.id);
    } catch (eN) {}
  }
  var data = null;
  for (var i = 0; i < TMDB_API_KEYS.length && !data; i++) {
    try {
      var r = await withTimeout(fetch(TMDB_BASE + "/" + endpoint + "/" + num + "?api_key=" + TMDB_API_KEYS[i]), 6000);
      if (!r.ok) continue;
      data = await r.json();
    } catch (eK) {}
  }
  var title = data ? (endpoint === "tv" ? data.name : data.title) : null;
  var rd = data ? (endpoint === "tv" ? data.first_air_date : data.release_date) : null;
  var out = { title: title || null, year: rd ? parseInt(String(rd).split("-")[0], 10) : null, num: num };
  if (title) { cachePut(_tmdbCache, ck, out); stSet("tmdb:" + ck, out, TMDB_TTL); }
  return out;
}

// ── .org web-front: JWT + search ──
async function frontJwt() {
  var ck = "jwt";
  var hit = cacheGet(_streamCache, ck, 5 * 3600 * 1000);
  if (hit) return hit;
  var _sJ = stGet(ck);
  if (_sJ) { cachePut(_streamCache, ck, _sJ); return _sJ; }
  var r = await withTimeout(fetch(WEB_SITE + "/wefeed-h5api-bff/subject/search-suggest", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": WEB_UA, "Origin": WEB_SITE, "Referer": WEB_SITE + "/" },
    body: JSON.stringify({ keyword: "a", perPage: 1 })
  }), 6000);
  var xu = "";
  try { xu = r.headers.get("x-user") || ""; } catch (eH) {}
  var tok = "";
  try { tok = (JSON.parse(xu) || {}).token || ""; } catch (eJ) {}
  if (!tok) throw new Error("front-jwt: none");
  cachePut(_streamCache, ck, tok);
  stSet(ck, tok, 5 * 3600 * 1000);
  return tok;
}

async function searchSubjects(title, stype) {
  var ck = "srch|" + stype + "|" + title.toLowerCase();
  var hit = cacheGet(_searchCache, ck, SEARCH_TTL);
  if (hit) return hit;
  var _sS = stGet(ck);
  if (_sS && _sS.length) { cachePut(_searchCache, ck, _sS); return _sS; }
  var jwt = await frontJwt();
  var r = await withTimeout(fetch(WEB_SITE + "/wefeed-h5api-bff/subject/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "User-Agent": WEB_UA, "Origin": WEB_SITE, "Referer": WEB_SITE + "/",
      "Authorization": "Bearer " + jwt, "X-Request-Lang": "en", "X-Source": "h5"
    },
    body: JSON.stringify({ keyword: title, page: 1, perPage: 20, subjectType: stype, tabId: "All" })
  }), 7000);
  var j = null;
  try { j = await r.json(); } catch (eP) {}
  var out = ((j && j.data && j.data.items) || []);
  if (out.length) { cachePut(_searchCache, ck, out); stSet(ck, out, SEARCH_TTL); }
  return out;
}

function matchSubjects(items, title, year, season) {
  var want = cleanTitle(title).toLowerCase();
  var wantSe = want + " s" + season;
  var art = /^(the|a|an)\s+/;
  var wantArt = want.replace(art, "");
  var exact = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var raw = String(it.title || "").trim();
    if (!raw || /review|trailer|teaser|recap|explained|full movie|cam\b/i.test(raw)) continue;
    if (!it.subjectId || !it.detailPath) continue;
    // language rows are separate subjects ("Money Heist [English] S1-S5",
    // "Dune Hindi Dub") — strip the language marker before comparing so
    // every audio variant of the same title is matched
    var st = cleanTitle(stripLangMark(raw)).toLowerCase();
    var stArt = st.replace(art, "");
    var ok = st === want || st === wantSe || st === wantArt || stArt === wantArt ||
             (season && (st === want + " s" + pad2(season) || st === want + " season " + season));
    if (ok) exact.push(it);
  }
  if (!exact.length) {
    for (var k = 0; k < items.length; k++) {
      if (cleanTitle(stripLangMark(String(items[k].title || ""))).toLowerCase() === want && items[k].subjectId) exact.push(items[k]);
    }
  }
  var pool = exact;
  if (pool.length && year) {
    var inYear = [];
    for (var y = 0; y < pool.length; y++) {
      var py = parseInt(String(pool[y].releaseDate || pool[y].year || "").slice(0, 4), 10) || 0;
      if (!py || Math.abs(py - year) <= 1) inYear.push(pool[y]);
    }
    if (inYear.length) pool = inYear;
    else if (pool.length === 1) { /* single exact match with odd upload year: trust it */ }
    else pool = pool.slice(0, 2);
  }
  return pool.slice(0, 3);
}

// ── H5 app gateway: token + dubs + tran-audio play ──
async function h5Token() {
  if (_h5Token && Date.now() - _h5TokenTs < TOKEN_TTL) return _h5Token;
  var _s = stGet("h5tok");
  if (_s) { _h5Token = _s; _h5TokenTs = Date.now(); return _s; }
  var r = await withTimeout(fetch(H5_API + "/wefeed-h5api-bff/app/get-latest-app-pkgs?app_name=moviebox", {
    headers: { "User-Agent": H5_UA }
  }), 6000);
  var xu = "";
  try { xu = r.headers.get("x-user") || ""; } catch (eH) {}
  var tok = "";
  try { tok = (JSON.parse(xu) || {}).token || ""; } catch (eJ) {}
  if (!tok) throw new Error("h5-token: none");
  _h5Token = tok; _h5TokenTs = Date.now();
  stSet("h5tok", tok, TOKEN_TTL);
  return tok;
}

function h5Headers(referer) {
  return {
    "Accept": "application/json",
    "User-Agent": H5_UA,
    "Authorization": "Bearer " + _h5Token,
    "X-Client-Info": '{"timezone":"Africa/Nairobi"}',
    "X-Forwarded-For": "103.241.224." + (1 + Math.floor(Math.random() * 254)),
    "Referer": referer || (SPA_WEB + "/"),
    "Origin": SPA_WEB
  };
}

// web play — the site player's own signed multi-resolution MP4s (header-free URLs)
async function webPlay(sid, dp, se, ep) {
  var ck = "wp|" + sid + "|" + se + "|" + ep;
  var hit = cacheGet(_streamCache, ck, STREAM_TTL);
  if (hit) return hit;
  var page = WEB_SITE + "/videoPlayPage/" + dp;
  var sep = se ? ("&se=" + encodeURIComponent(se) + "&ep=" + encodeURIComponent(ep)) : "";
  try {
    await withTimeout(fetch(page, { headers: { "User-Agent": WEB_UA, "Accept": "text/html" } }), 5000).catch(function () {});
    var r = await withTimeout(fetch(WEB_SITE + "/wefeed-h5api-bff/subject/play?subjectId=" + encodeURIComponent(sid) + sep + "&detailPath=" + encodeURIComponent(dp), {
      headers: {
        "Accept": "application/json", "User-Agent": WEB_UA, "Origin": WEB_SITE,
        "Referer": page, "X-Source": "", "X-Client-Info": '{"timezone":"Asia/Dhaka"}', "X-Request-Lang": "en"
      }
    }), 6000);
    var j = null;
    try { j = await r.json(); } catch (eP) {}
    var d = (j && j.data) || {};
    var out = [];
    var sts = d.streams || [];
    for (var i = 0; i < sts.length; i++) {
      var s = sts[i];
      var u = String(s.url || "");
      if (!u || u.indexOf("http") !== 0 || u.toLowerCase().indexOf(".mp4") < 0 || s.vipLocked) continue;
      var rr = parseInt(String(s.resolutions), 10) || 0;
      if (!rr) { var mm = String(s.resolutions || "").match(/\d{3,4}/); rr = mm ? parseInt(mm[0], 10) : 0; }
      out.push({ res: rr, url: u, size: parseInt(String(s.size || ""), 10) || 0, codec: String(s.codecName || ""), src: "web" });
    }
    out.sort(function (a, b) { return b.res - a.res; });
    if (out.length) { cachePut(_streamCache, ck, out); stSet(ck, out, STREAM_TTL); }
    return out;
  } catch (eW) { log("web-play err " + sid + ": " + eW.message); return []; }
}

// h5 play — the app gateway's own streaming MP4s (tran-audio family)
async function h5Play(sid, dp, se, ep) {
  var ck = "hp|" + sid + "|" + se + "|" + ep;
  var hit = cacheGet(_streamCache, ck, STREAM_TTL);
  if (hit) return hit;
  try {
    await h5Token();
    var kind = se ? "tv" : "movies";
    var ref = SPA_WEB + "/spa/videoPlayPage/" + kind + "/" + dp + "?id=" + sid + "&type=/" + (se ? "tv" : "movie") + "/detail";
    var sep = se ? ("&se=" + encodeURIComponent(se) + "&ep=" + encodeURIComponent(ep)) : "";
    var r = await withTimeout(fetch(H5_API + "/wefeed-h5api-bff/subject/play?subjectId=" + encodeURIComponent(sid) + "&detailPath=" + encodeURIComponent(dp) + sep, {
      headers: h5Headers(ref)
    }), 6000);
    var j = null;
    try { j = await r.json(); } catch (eP) {}
    var d = (j && j.data) || {};
    var out = [];
    var sts = d.streams || [];
    for (var i = 0; i < sts.length; i++) {
      var s = sts[i];
      var u = String(s.url || "");
      if (!u || u.indexOf("http") !== 0 || s.vipLocked) continue;
      var rr = parseInt(String(s.resolutions || s.resolution || ""), 10) || 0;
      out.push({ res: rr, url: u, size: parseInt(String(s.size || ""), 10) || 0, codec: String(s.codecName || s.codec || ""), src: "app" });
    }
    out.sort(function (a, b) { return b.res - a.res; });
    if (out.length) { cachePut(_streamCache, ck, out); stSet(ck, out, STREAM_TTL); }
    return out;
  } catch (eH) { log("h5-play err " + sid + ": " + eH.message); return []; }
}

function streamHeaders(src) {
  // CDN referer gate whitelists the platform's own web fronts
  return { "Referer": WEB_SITE + "/", "Origin": WEB_SITE, "User-Agent": src === "app" ? APP_UA : WEB_UA };
}

async function warmup() {
  var t0 = Date.now();
  var jobs = [h5Token().catch(function () { return null; }), frontJwt().catch(function () { return null; })];
  await Promise.race([Promise.all(jobs), new Promise(function (r) { setTimeout(r, 6000); })]);
  log("warm done t=" + (Date.now() - t0) + "ms");
}

async function getStreamsInner(tmdbId, mediaType, seasonNum, episodeNum) {
  var t0 = Date.now();
  var left = function () { return BUDGET_MS - (Date.now() - t0); };
  var wantS = parseInt(seasonNum, 10) || 1, wantE = parseInt(episodeNum, 10) || 1;
  var isSeries = mediaType === "tv";
  var seKey = isSeries ? wantS + "x" + wantE : "m";
  var ck = mediaType + "|" + tmdbId + "|" + seKey;
  try {
    var cached = cacheGet(_cardCache, ck, CARD_TTL);
    if (cached) { log("cache hit " + ck); return cached; }
    var _sC = stGet("cards:" + ck);
    if (_sC && _sC.length) { cachePut(_cardCache, ck, _sC); return _sC; }

    var info = await withTimeout(getTMDB(tmdbId, mediaType), Math.min(6500, left()));
    if (!info || !info.title) { log("TMDB title missing"); return []; }
    log('TMDB "' + info.title + '" (' + (info.year || "?") + ") t=" + (Date.now() - t0) + "ms");

    var stype = isSeries ? 2 : 1;
    var items = await withTimeout(searchSubjects(info.title, stype), Math.min(7000, left()));
    var mains = matchSubjects(items, info.title, info.year, isSeries ? wantS : null);
    if (!mains.length) { log('no match for "' + info.title + '"'); return []; }
    log("subjects " + mains.length + " t=" + (Date.now() - t0) + "ms");

    // subject list = every matched search row; language variants arrive as
    // separate rows ("Money Heist [English] S1-S5") — rowLang() labels them
    var targets = [];
    for (var m = 0; m < mains.length; m++) targets.push({ sid: String(mains[m].subjectId), dp: String(mains[m].detailPath || ""), lang: rowLang(mains[m]), main: true });
    log("targets " + targets.length + " (langs: " + targets.map(function (t) { return t.lang || "orig"; }).join(",") + ") t=" + (Date.now() - t0) + "ms");

    // parallel: web-play for every subject + h5-play for mains
    var jobs = targets.map(function (t) {
      var jp = t.main ? h5Play(t.sid, t.dp, isSeries ? wantS : 0, isSeries ? wantE : 0).catch(function () { return []; }) : Promise.resolve([]);
      return Promise.all([webPlay(t.sid, t.dp, isSeries ? wantS : 0, isSeries ? wantE : 0).catch(function () { return []; }), jp]).then(function (rr) {
        return { t: t, streams: rr[0].concat(rr[1]) };
      });
    });
    var got = await Promise.race([Promise.all(jobs), new Promise(function (r) { setTimeout(function () { r([]); }, Math.max(1200, left())); })]);
    if (!got.length) { // race timeout — take whatever resolved (jobs never reject)
      got = [];
      log("stream race timeout at t=" + (Date.now() - t0) + "ms");
    }

    // assemble cards — legacy pack format, one per unique file, highest resolution first
    var seenUrl = {}, cards = [];
    var rows = [];
    for (var g = 0; g < got.length; g++) {
      var tg = got[g].t, sts2 = got[g].streams;
      if (!sts2.length) continue;
      var best = {};   // per subject: dedupe by file, keep best resolution per file
      for (var q = 0; q < sts2.length; q++) {
        var s3 = sts2[q];
        if (s3.res && s3.res < MIN_RES) continue;   // sub-720p dropped
        var base = s3.url.split("?")[0];
        if (!best[base] || best[base].res < s3.res) best[base] = s3;
      }
      var list = Object.keys(best).map(function (k) { return best[k]; }).sort(function (a, b) { return b.res - a.res; }).slice(0, 2);
      for (var w = 0; w < list.length; w++) rows.push({ t: tg, s: list[w] });
    }
    rows.sort(function (a, b) { return b.s.res - a.s.res; });
    for (var rI = 0; rI < rows.length && cards.length < 10; rI++) {
      var row = rows[rI];
      var base2 = row.s.url.split("?")[0];
      if (seenUrl[base2]) continue;
      seenUrl[base2] = true;
      // card: name = the file's real resolution (4K/1080/720) — the
      // m3u8 providers keep their always-1080 badge, MovieBox shows truth
      var lang = row.t.lang || "Original";
      var resLbl = row.s.res >= 2000 ? "4K" : String(row.s.res || "HD");
      var lines = [];
      if (isSeries) {
        lines.push("\u29c9 " + String(info.title || "").slice(0, 56));
        lines.push("\u2b21 S" + pad2(wantS || 1) + "E" + pad2(wantE || 1));
      } else {
        lines.push("\u29c9 " + String(info.title || "").slice(0, 56) + (info.year ? " (" + info.year + ")" : ""));
        lines.push("\u2b21 Movie");
      }
      var titleStr = lines.join("\n");
      cards.push({
        name: "\u25eb " + resLbl + " \u25eb",
        title: titleStr,
        description: lang,
        quality: titleStr,
        url: row.s.url,
        headers: streamHeaders(row.s.src),
        provider: "moviebox",
        type: isSeries ? "tv" : "movie",
        size: row.s.size || 0
      });
    }
    log("returning " + cards.length + " card(s) t=" + (Date.now() - t0) + "ms");
    if (cards.length) { cachePut(_cardCache, ck, cards); stSet("cards:" + ck, cards, CARD_TTL); }
    return cards;
  } catch (eTop) {
    log("error: " + (eTop && eTop.message) + " (" + (Date.now() - t0) + "ms)");
    return [];
  }
}

try { setTimeout(function () { warmup(); }, 0); } catch (eWu) {}
