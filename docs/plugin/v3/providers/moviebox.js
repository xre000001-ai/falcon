/* Falcon — MovieBox source (on-device resolution for Nuvio)
 * Pipeline: TMDB title → web-front search (movieboxonline.org/.net BFF, no HMAC)
 *           → H5 file gateway (h5-api.aoneroom.com, Bearer + geo spoof)
 *           → subject/download (signed progressive MP4s) + subject/play fallback.
 * Pure JS — QuickJS-safe (fetch + JSON only). English throughout. */
module.exports = { getStreams: getStreamsInner, warmup: warmup, onSettings: onSettings };

var TMDB_API_KEYS = ["1af06616dcbb28ff03088d87d63211f5", "439c478a771f35c05022f9feabcca01c"];
var TMDB_BASE = "https://api.themoviedb.org/3";

var WEB_SITES = ["https://movieboxonline.org"];
var H5_API = "https://h5-api.aoneroom.com";
var H5_WEB = "https://fmoviesunblocked.net";
var H5_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
var WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

var _h5Token = null, _h5TokenTs = 0;
var _searchCache = {}, _resCache = {}, _tmdbCache = {};
var SEARCH_TTL = 6 * 3600 * 1000, RES_TTL = 60 * 60 * 1000, TMDB_TTL = 30 * 60 * 1000, TOKEN_TTL = 25 * 60 * 1000;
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
function fmtSize(n) {
  var b = Number(n) || 0;
  if (!b) return "";
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + "GB";
  if (b >= 1048576) return Math.round(b / 1048576) + "MB";
  return Math.round(b / 1024) + "KB";
}

// ── TMDB title resolve (tt → numeric handled upstream; here tmdb id or tt passthrough) ──
async function getTMDB(tmdbId, mediaType) {
  var ck = mediaType + "|" + tmdbId;
  var hit = cacheGet(_tmdbCache, ck, TMDB_TTL);
  if (hit) return hit;
  var endpoint = mediaType === "tv" ? "tv" : "movie";
  var num = String(tmdbId);
  if (!/^\d+$/.test(num)) {
    try {
      var fd = await withTimeout(fetch(TMDB_BASE + "/find/" + num + "?external_source=imdb_id&api_key=" + TMDB_API_KEYS[0]), 7000).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      var f0 = endpoint === "tv" ? ((fd && fd.tv_results || [])[0]) : ((fd && fd.movie_results || [])[0]);
      if (!f0) f0 = (((fd && fd.movie_results) || []).concat((fd && fd.tv_results) || []))[0];
      if (f0 && f0.id) num = String(f0.id);
    } catch (eN) {}
  }
  var data = null;
  for (var i = 0; i < TMDB_API_KEYS.length && !data; i++) {
    try {
      var r = await withTimeout(fetch(TMDB_BASE + "/" + endpoint + "/" + num + "?api_key=" + TMDB_API_KEYS[i]), 7000);
      if (!r.ok) continue;
      data = await r.json();
    } catch (eK) {}
  }
  var title = data ? (endpoint === "tv" ? data.name : data.title) : null;
  var rd = data ? (endpoint === "tv" ? data.first_air_date : data.release_date) : null;
  var out = { title: title || null, year: rd ? parseInt(String(rd).split("-")[0], 10) : null, num: num };
  if (title) cachePut(_tmdbCache, ck, out);
  return out;
}

// ── web-front BFF: JWT + search (subjectIds are shared across fronts and the H5 gateway) ──
async function frontJwt(site) {
  var ck = "jwt|" + site;
  var hit = cacheGet(_resCache, ck, 5 * 3600 * 1000);
  if (hit) return hit;
  var _s = stGet(ck);
  if (_s) { cachePut(_resCache, ck, _s); return _s; }
  var r = await withTimeout(fetch(site + "/wefeed-h5api-bff/subject/search-suggest", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": WEB_UA, "Origin": site, "Referer": site + "/" },
    body: JSON.stringify({ keyword: "a", perPage: 1 })
  }), 8000);
  var xu = "";
  try { xu = r.headers.get("x-user") || ""; } catch (eH) {}
  var tok = "";
  try { tok = (JSON.parse(xu) || {}).token || ""; } catch (eJ) {}
  if (!tok) throw new Error("front-jwt: none (" + site + ")");
  cachePut(_resCache, ck, tok);
  stSet(ck, tok, 5 * 3600 * 1000);
  return tok;
}

async function frontSearch(site, title, stype) {
  var jwt = await frontJwt(site);
  var r = await withTimeout(fetch(site + "/wefeed-h5api-bff/subject/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "User-Agent": WEB_UA, "Origin": site, "Referer": site + "/",
      "Authorization": "Bearer " + jwt, "X-Request-Lang": "en", "X-Source": "h5"
    },
    body: JSON.stringify({ keyword: title, page: 1, perPage: 20, subjectType: stype, tabId: "All" })
  }), 9000);
  var j = null;
  try { j = await r.json(); } catch (eP) {}
  return ((j && j.data && j.data.items) || []);
}

async function searchSubjects(title, stype) {
  var ck = "srch|" + stype + "|" + title.toLowerCase();
  var hit = cacheGet(_searchCache, ck, SEARCH_TTL);
  if (hit) return hit;
  var _sS = stGet(ck);
  if (_sS && _sS.length) { cachePut(_searchCache, ck, _sS); return _sS; }
  var out = [];
  for (var i = 0; i < WEB_SITES.length && !out.length; i++) {
    try { out = await frontSearch(WEB_SITES[i], title, stype); } catch (eW) {}
  }
  if (out.length) { cachePut(_searchCache, ck, out); stSet(ck, out, SEARCH_TTL); }
  return out;
}

function matchSubjects(items, title, year, stype, season) {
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
    var st = cleanTitle(raw).toLowerCase();
    var stArt = st.replace(art, "");
    var ok = st === want || st === wantSe || st === wantArt || stArt === wantArt ||
             (season && st === want + " s" + pad2(season));
    if (ok) exact.push(it);
  }
  if (!exact.length) {
    for (var k = 0; k < items.length; k++) {
      var it2 = items[k];
      var st2 = cleanTitle(String(it2.title || "")).toLowerCase();
      if (st2 === want && it2.subjectId) exact.push(it2);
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
  return pool.slice(0, 4);
}

// ── H5 file gateway ──
async function h5Token() {
  if (_h5Token && Date.now() - _h5TokenTs < TOKEN_TTL) return _h5Token;
  var _s = stGet("h5tok");
  if (_s) { _h5Token = _s; _h5TokenTs = Date.now(); return _s; }
  var r = await withTimeout(fetch(H5_API + "/wefeed-h5api-bff/app/get-latest-app-pkgs?app_name=moviebox", {
    headers: { "User-Agent": H5_UA }
  }), 8000);
  var xu = "";
  try { xu = r.headers.get("x-user") || ""; } catch (eH) {}
  var tok = "";
  try { tok = (JSON.parse(xu) || {}).token || ""; } catch (eJ) {}
  if (!tok) throw new Error("h5-token: none");
  _h5Token = tok; _h5TokenTs = Date.now();
  stSet("h5tok", tok, TOKEN_TTL);
  return tok;
}

function h5Headers(refererSpa) {
  var xf = "103.241.224." + (1 + Math.floor(Math.random() * 254));
  return {
    "Accept": "application/json",
    "User-Agent": H5_UA,
    "Authorization": "Bearer " + _h5Token,
    "X-Client-Info": '{"timezone":"Africa/Nairobi"}',
    "X-Forwarded-For": xf,
    "Referer": refererSpa || (H5_WEB + "/"),
    "Origin": H5_WEB
  };
}

async function h5Files(sid, dp, isSeries, se, ep) {
  var ck = "res|" + sid + "|" + (isSeries ? se + "x" + ep : "m");
  var hit = cacheGet(_resCache, ck, RES_TTL);
  if (hit) return hit;
  var _sR = stGet(ck);
  if (_sR && _sR.length) { cachePut(_resCache, ck, _sR); return _sR; }
  await h5Token();
  var kind = isSeries ? "tv" : "movies";
  var ref = H5_WEB + "/spa/videoPlayPage/" + kind + "/" + dp + "?id=" + sid + "&type=/" + (isSeries ? "tv" : "movie") + "/detail";
  var sep = isSeries ? ("&se=" + encodeURIComponent(se) + "&ep=" + encodeURIComponent(ep)) : "";
  var H = h5Headers(ref);
  var best = {};   // filename → {res, url, size, codec}
  // 1) downloads (signed progressive MP4s)
  try {
    var rd = await withTimeout(fetch(H5_API + "/wefeed-h5api-bff/subject/download?subjectId=" + encodeURIComponent(sid) + "&detailPath=" + encodeURIComponent(dp) + sep, { headers: H }), 9000);
    var jd = null;
    try { jd = await rd.json(); } catch (eP1) {}
    var dls = (jd && jd.data && jd.data.downloads) || [];
    for (var i = 0; i < dls.length; i++) {
      var u = String(dls[i].url || "");
      if (!u || u.indexOf("http") !== 0) continue;
      var rr = parseInt(String(dls[i].resolution || dls[i].resolutions || ""), 10) || 0;
      var fn = u.split("?")[0].split("/").pop();
      if (!best[fn] || rr > best[fn].res) best[fn] = { res: rr, url: u, size: parseInt(String(dls[i].size || ""), 10) || 0, codec: String(dls[i].codecName || dls[i].codec || "") };
    }
  } catch (eD) { log("download-err: " + eD.message); }
  // 2) play fallback (1080p progressive the web player itself streams)
  if (!Object.keys(best).length) {
    try {
      var rp = await withTimeout(fetch(H5_API + "/wefeed-h5api-bff/subject/play?subjectId=" + encodeURIComponent(sid) + "&detailPath=" + encodeURIComponent(dp) + sep, { headers: H }), 9000);
      var jp = null;
      try { jp = await rp.json(); } catch (eP2) {}
      var sts = (jp && jp.data && jp.data.streams) || [];
      for (var k = 0; k < sts.length; k++) {
        var u2 = String(sts[k].url || "");
        if (!u2 || u2.indexOf("http") !== 0 || sts[k].vipLocked) continue;
        var rr2 = parseInt(String(sts[k].resolutions || sts[k].resolution || ""), 10) || 0;
        var fn2 = u2.split("?")[0].split("/").pop();
        if (!best[fn2] || rr2 > best[fn2].res) best[fn2] = { res: rr2, url: u2, size: parseInt(String(sts[k].size || ""), 10) || 0, codec: String(sts[k].codecName || sts[k].codec || "") };
      }
    } catch (ePl) { log("play-err: " + ePl.message); }
  }
  var out = [];
  for (var f in best) if (best[f].url) out.push(best[f]);
  out.sort(function (a, b) { return b.res - a.res; });
  if (out.length) { cachePut(_resCache, ck, out); stSet(ck, out, RES_TTL); }
  return out;
}

// ── dubs (multi-audio subjects, same title other languages) ──
async function h5Dubs(sid) {
  try {
    await h5Token();
    var r = await withTimeout(fetch(H5_API + "/wefeed-h5api-bff/subject/get?subjectId=" + encodeURIComponent(sid) + "&update=0&status=0", {
      headers: h5Headers()
    }), 8000);
    var j = null;
    try { j = await r.json(); } catch (eP) {}
    return ((j && j.data && j.data.dubs) || []).filter(function (x) { return x && x.subjectId; });
  } catch (eDb) { return []; }
}

function prettyLang(raw) {
  var s = String(raw || "").replace(/\s*dub\b/i, "").replace(/\s*Audio\b/i, "").trim();
  if (!s) return "Original";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

async function warmup() {
  var t0 = Date.now();
  try { await withTimeout(h5Token(), 6000); } catch (eW) {}
  try {
    var j = await frontJwt(WEB_SITES[0]);
    log("warm OK t=" + (Date.now() - t0) + "ms (jwt " + (j ? "ok" : "none") + ")");
  } catch (eW2) { log("warm-soft-fail: " + eW2.message); }
}

async function getStreamsInner(tmdbId, mediaType, seasonNum, episodeNum) {
  var t0 = Date.now();
  var wantS = parseInt(seasonNum, 10) || 1, wantE = parseInt(episodeNum, 10) || 1;
  var isSeries = mediaType === "tv";
  var ck = mediaType + "|" + tmdbId + "|" + wantS + "|" + wantE;
  try {
    var cached = cacheGet(_resCache, "str|" + ck, RES_TTL);
    if (cached) { log("cache hit " + ck); return cached; }
    var info = await getTMDB(tmdbId, mediaType);
    if (!info.title) { log("TMDB title missing"); return []; }
    log('TMDB "' + info.title + '" (' + (info.year || "?") + ") t=" + (Date.now() - t0) + "ms");
    var stype = isSeries ? 2 : 1;
    var items = await searchSubjects(info.title, stype);
    var matches = matchSubjects(items, info.title, info.year, stype, isSeries ? wantS : null);
    if (!matches.length) { log('no match for "' + info.title + '"'); return []; }
    log("candidates " + matches.length + " t=" + (Date.now() - t0) + "ms");

    var cards = [];
    for (var m = 0; m < matches.length && cards.length < 8; m++) {
      var it = matches[m];
      var sid = String(it.subjectId), dp = String(it.detailPath || "");
      if (!sid || !dp) continue;
      var label = prettyLang(it.lanName || it.langName || (it.corner || "").replace(/\[|\]/g, ""));
      var pairs = [{ sid: sid, label: label }];
      if (m === 0) {
        try {
          var dubs = await h5Dubs(sid);
          for (var d = 0; d < dubs.length && pairs.length < 5; d++) {
            var dsid = String(dubs[d].subjectId);
            if (dsid === sid) continue;
            var seen = false;
            for (var p = 0; p < pairs.length; p++) if (pairs[p].sid === dsid) seen = true;
            if (!seen) pairs.push({ sid: dsid, label: prettyLang(dubs[d].lanName || dubs[d].langName || ""), dp: String(dubs[d].detailPath || "") });
          }
        } catch (eDu) {}
      }
      for (var q = 0; q < pairs.length; q++) {
        var P = pairs[q];
        var dpUse = P.dp || dp;
        try {
          var files = await h5Files(P.sid, dpUse, isSeries, wantS, wantE);
          for (var f = 0; f < files.length && cards.length < 8; f++) {
            var fl = files[f];
            var qz = fl.res ? (fl.res >= 2000 ? "4K" : fl.res + "p") : "";
            var badge = "◫ " + (fl.res >= 1000 ? "1080" : (fl.res || "")) + " ◫";
            var line2 = isSeries ? "⬡ S" + pad2(wantS) + "E" + pad2(wantE) : "⬡ Movie";
            var card = {
              name: badge,
              title: "⧉ " + cleanTitle(it.title || info.title).slice(0, 56) + (P.label !== "Original" ? " [" + P.label + "]" : "") + "\n" + line2,
              description: [qz, fl.size ? fmtSize(fl.size) : "", fl.codec ? fl.codec.toUpperCase() : "", P.label !== "Original" ? P.label + " audio" : ""].filter(Boolean).join(" · "),
              quality: qz || "HD",
              url: fl.url,
              headers: {},
              provider: "moviebox",
              type: isSeries ? "tv" : "movie",
              size: fl.size || 0
            };
            cards.push(card);
          }
        } catch (eF) { log("files-err " + P.sid + ": " + eF.message); }
        if (cards.length) break;   // first candidate with files is enough (dubs merged above)
      }
    }
    log("returning " + cards.length + " card(s) t=" + (Date.now() - t0) + "ms");
    if (cards.length) { cachePut(_resCache, "str|" + ck, cards); stSet("str|" + ck, cards, RES_TTL); }
    return cards;
  } catch (eTop) {
    log("error: " + (eTop && eTop.message) + " (" + (Date.now() - t0) + "ms)");
    return [];
  }
}

try { setTimeout(function () { warmup(); }, 0); } catch (eWu) {}
