/*Falcon collision-safe IIFE — Nuvio shared-context guard*/
(function(){
// Falcon — Netflix source (on-device resolution for Nuvio)
module.exports = { getStreams: getStreamsInner, warmup: warmup, onSettings: onSettings };

var TMDB_API_KEYS = [].concat(
  (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) ? [String(globalThis.TMDB_API_KEY)] : [],
  ["1af06616dcbb28ff03088d87d63211f5", "439c478a771f35c05022f9feabcca01c"]
);
var _tmdbKeyIdx = 0;
function tmdbKeyFailed() { _tmdbKeyIdx = (_tmdbKeyIdx + 1) % TMDB_API_KEYS.length; }
var TMDB_BASE = "https://api.themoviedb.org/3";
var NF_BASE = "https://net89.cc";   // v3.7.47: net52 moved to net89 (verify + API, same family)
var OTT = "nf";
var MOBILE_PREFIX = "/mobile";
var DISPLAY = "Netflix";
var VERIFY_HOSTS = ["https://net89.cc", "https://net52.cc", "https://net12.cc", "https://net32.cc"];   // v3.7.47: net52 moved to net89; all live candidates + redirect-follow

var UA_MOBILE = "Mozilla/5.0 (Linux; Android 13; Pixel 5 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/144.0.7559.132 Safari/537.36 /OS.Gatu v3.0";
var UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";
var UA_NEWTv = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0 /OS.GatuNewTV v1.0";

// discovery domain list (probe -> check -> token_hash = api base)
var DISCOVERY_DOMAINS = [
  "aHR0cHM6Ly9tb2JpbGVkZXRlY3QuYXBw",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LmNj",
  "aHR0cHM6Ly9tb2JpbGVkZXRlY3RzLmNvbQ==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LmFydA==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LmNsaWNr",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0Lmluaw==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LmxpdmU=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LnBybw==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LnNob3A=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LnNpdGU=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LnNwYWNl",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LnN0b3Jl",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0LnZpcA==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0Lndpa2k=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0Lnh5eg==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy5hcnQ=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy5jYw==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy5pbmZv",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy5pbms=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy5saXZl",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy5wcm8=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy5zdG9yZQ==",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy50b3A=",
  "aHR0cHM6Ly9tb2JpZGV0ZWN0cy54eXo="
];
var FALLBACK_API_BASES = ["https://tv.imgcdn.kim", "https://mobiledetect.app", "https://mobidetect.cc"];

// module-level caches (plugin lifetime)
var _tHash = null, _tHashTs = 0;
var _apiBase = null, _apiBaseTs = 0;
var _userToken = null, _userTokenTs = 0;
var T_HASH_TTL = 15 * 3600 * 1000;
var API_BASE_TTL = 24 * 3600 * 1000;
var TOKEN_TTL = 3600 * 1000;
// R294 cross-lifetime cache: survives Nuvio's per-click fresh VM (localStorage-guarded)
function stGet(k) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.getItem) { var v = localStorage.getItem("__fc_" + k); if (v) { var o = JSON.parse(v); if (o && o.v && (!o.exp || Date.now() < o.exp)) return o.v; } } } catch (eS) {} return null; }
function stSet(k, v, ttl) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.setItem) { var s0 = JSON.stringify({ v: v, exp: Date.now() + ttl }); if (s0.length < 150000) localStorage.setItem("__fc_" + k, s0); } } catch (eS) {} }
var RES_TTL = 60 * 60 * 1000; // pack speed: 1h
var SEARCH_TTL = 6 * 60 * 60 * 1000; // pack speed: 6h (search = stable index)
var _searchCache = {};
var TMDB_TTL = 30 * 60 * 1000;
var _resCache = {}, _deadCache = {}, _tmdbCache = {};

function withTimeout(p, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error("timeout " + ms + "ms")); }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

async function warmup() {
  var t0 = Date.now();
  try {
    await Promise.all([bypass(), (async function () { // R294: cold chain in parallel
      try { await withTimeout(getUserToken(FALLBACK_API_BASES[0]), 2500); return; } catch (e0) {}
      try { var wb = await resolveApiBase(); await getUserToken(wb); } catch (e1) {}
    })()]);
    log("warm OK t=" + (Date.now() - t0) + "ms");
  } catch (e) { log("warm failed: " + e.message); }
}

function log(m) { try { console.log("[Falcon] " + m); } catch (e) {} }

function cachePut(store, key, val) {
  try {
    var ks = Object.keys(store);
    if (ks.length > 400) { for (var i = 0; i < 150; i++) delete store[ks[i]]; }
  } catch (e) {}
  store[key] = val;
}

function getSettings() {
  try {
    var G = typeof globalThis !== "undefined" ? globalThis : (typeof global !== "undefined" ? global : null);
    return (G && G.SCRAPER_SETTINGS) || {};
  } catch (e) { return {}; }
}

function onSettings() {
  return Promise.resolve([
    { type: "header", label: "Falcon Advanced" },
    { type: "toggle", key: "fastMode", label: "Fast Mode (skip stream check)", description: "Skips live stream validation for maximum speed. Dead links possible.", defaultValue: true },
    { type: "toggle", key: "forceHd", label: "Force HD", description: "Requests HD variants from the source when available.", defaultValue: true }
  ]);
}

function b64decode(s) {
  try {
    if (typeof atob === "function") return atob(s);
    var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
    var str = String(s).replace(/=+$/, "");
    var out = "";
    for (var bc = 0, bs, buffer, idx = 0; (buffer = str.charAt(idx++)); ) {
      buffer = chars.indexOf(buffer);
      if (buffer === -1) continue;
      bs = bc % 4 ? bs * 64 + buffer : buffer;
      if (bc++ % 4) out += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6)));
    }
    return out;
  } catch (e) { return ""; }
}

function uuid() {
  var h = "0123456789abcdef", s = "";
  for (var i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s.slice(0, 8) + "-" + s.slice(8, 12) + "-" + s.slice(12, 16) + "-" + s.slice(16, 20) + "-" + s.slice(20);
}

function extractSetCookie(res) {
  var patterns = ["set-cookie", "Set-Cookie"];
  for (var i = 0; i < patterns.length; i++) {
    try {
      var v = res.headers.get(patterns[i]);
      if (v) {
        var m = String(v).match(/t_hash_t=([^;\r\n]+)/);
        if (m) return m[1];
      }
    } catch (e) {}
  }
  try {
    var raw = res.headers.raw ? res.headers.raw() : null;
    if (raw && raw["set-cookie"]) {
      var arr = raw["set-cookie"];
      for (var j = 0; j < arr.length; j++) {
        var m2 = String(arr[j]).match(/t_hash_t=([^;\r\n]+)/);
        if (m2) return m2[1];
      }
    }
  } catch (e2) {}
  try {
    var map = res.headers.map;
    if (map && map["set-cookie"]) {
      var arr2 = map["set-cookie"];
      for (var k = 0; k < arr2.length; k++) {
        var m3 = String(arr2[k]).match(/t_hash_t=([^;\r\n]+)/);
        if (m3) return m3[1];
      }
    }
  } catch (e3) {}
  return null;
}

async function bypass() {
  if (_tHash && Date.now() - _tHashTs < T_HASH_TTL) return _tHash;
  try {
    if (global.__FALCON_VHASH && Date.now() - global.__FALCON_VTS < T_HASH_TTL) {
      _tHash = global.__FALCON_VHASH; _tHashTs = global.__FALCON_VTS;
      return _tHash;
    }
  } catch (eShared) {}
  var _sT = stGet("thash");
  if (_sT) { _tHash = _sT; _tHashTs = Date.now(); return _sT; }
  // v3.7.47 adaptive-verify: remembered host → candidate list → 301-Location-follow (survives host rotation)
  var body = "g-recaptcha-response=" + uuid();
  var vHeaders = function (h) { return {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "max-age=0",
    "Connection": "keep-alive",
    "Content-Type": "application/x-www-form-urlencoded",
    "Origin": h,
    "Referer": h + "/verify2",
    "sec-ch-ua": "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"",
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": "\"Windows\"",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "same-origin",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
    "User-Agent": UA_DESKTOP
  }; };
  var order = [];
  var saved = stGet("vhost");
  if (saved) order.push(saved);
  for (var _vh = 0; _vh < VERIFY_HOSTS.length; _vh++) if (VERIFY_HOSTS[_vh] !== saved) order.push(VERIFY_HOSTS[_vh]);
  var cookie = null;
  for (var _vi = 0; _vi < order.length && !cookie; _vi++) {
    var h0 = order[_vi], cur0 = h0 + "/verify.php";
    for (var hop = 0; hop < 3 && !cookie; hop++) {
      var res0 = null;
      try { res0 = await withTimeout(fetch(cur0, { method: "POST", redirect: "manual", headers: vHeaders(h0), body: body }), 4500); } catch (eV) { break; }
      cookie = extractSetCookie(res0);
      if (cookie) { try { stSet("vhost", h0, 7 * 24 * 3600 * 1000); } catch (eVH) {} break; }
      var loc0 = "";
      try { loc0 = String((res0 && res0.headers && res0.headers.get("location")) || ""); } catch (eL0) {}
      if (loc0 && /^https?:\/\//.test(loc0)) { try { h0 = new URL(loc0).origin; cur0 = h0 + "/verify.php"; } catch (eU0) { break; } }
      else break;
    }
  }
  if (!cookie) throw new Error("verify failed: no t_hash_t cookie (all hosts)");
  _tHash = cookie; _tHashTs = Date.now();
  stSet("thash", cookie, 12 * 3600 * 1000);
  try { global.__FALCON_VHASH = cookie; global.__FALCON_VTS = _tHashTs; } catch (eStore) {}
  log("t_hash_t OK (len " + cookie.length + ")");
  return cookie;
}

function nfBase() { try { return stGet("vhost") || NF_BASE; } catch (eN) { return NF_BASE; } }   // verified host = API host (stSet vhost)
async function nfGet(path, tHash) {
  var nb = nfBase();
  var url = nb + path + (path.indexOf("?") >= 0 ? "&" : "?") + "t=" + Math.floor(Date.now() / 1000);
  var res = await withTimeout(fetch(url, {
    headers: {
      "User-Agent": UA_MOBILE,
      "Accept": "application/json, text/plain, */*",
      "X-Requested-With": "XMLHttpRequest",
      "Referer": nb + "/tv/home",
      "Cookie": "t_hash_t=" + tHash + "; ott=" + OTT + (getSettings().forceHd === false ? "" : "; hd=on")
    }
  }), 3000);
  var txt = await res.text();
  try { return JSON.parse(txt); } catch (e) { throw new Error("bad json from " + path + ": " + txt.slice(0, 80)); }
}

async function resolveApiBase() {
  if (_apiBase && Date.now() - _apiBaseTs < API_BASE_TTL) return _apiBase;
  var _sB = stGet("abase");
  if (_sB) { _apiBase = _sB; _apiBaseTs = Date.now(); return _sB; }
  var candidates = FALLBACK_API_BASES.slice();
  for (var i = 0; i < DISCOVERY_DOMAINS.length; i++) {
    var d = b64decode(DISCOVERY_DOMAINS[i]);
    if (d) candidates.push(d.replace(/\/+$/, ""));
  }
  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error("timeout")); }, ms); })]);
  }
  async function probe(base) {
    var res = await withTimeout(fetch(base + "/checknewtv.php", {
      headers: {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache",
        "Expires": "0",
        "X-Requested-With": "NetmirrorNewTV v1.0",
        "User-Agent": UA_NEWTv,
        "Accept": "application/json, text/plain, */*"
      }
    }), 3000);
    if (res.status !== 200) throw new Error("status " + res.status);
    var js = await res.json();
    var decoded = js && js.token_hash ? b64decode(js.token_hash) : "";
    if (decoded && decoded.indexOf("http") === 0) return decoded.replace(/\/+$/, "");
    throw new Error("no token_hash");
  }
  var pool = candidates.slice(0, 5); // R294: race all candidates at once — fastest on the user's network wins
  var winner = await new Promise(function (resolve) {
    var pending = pool.length, done = false;
    pool.forEach(function (c) {
      withTimeout(probe(c), 3000).then(function (b) { if (!done && b) { done = true; resolve(b); } }).catch(function () { pending--; if (pending === 0 && !done) resolve(null); });
    });
  });
  if (winner) { _apiBase = winner; _apiBaseTs = Date.now(); stSet("abase", winner, 20 * 3600 * 1000); log("apiBase(race)=" + winner); return winner; }
  for (var j = 4; j < candidates.length && j < 6; j++) { // pack speed: serial probing capped at 2
    try { var b2 = await probe(candidates[j]); _apiBase = b2; _apiBaseTs = Date.now(); log("apiBase=" + b2); return b2; } catch (e2) {}
  }
  throw new Error("api base unresolved");
}

async function getUserToken(apiBase) {
  if (_userToken && Date.now() - _userTokenTs < TOKEN_TTL) return _userToken;
  var _sU = stGet("utok");
  if (_sU) { _userToken = _sU; _userTokenTs = Date.now(); return _sU; }
  var res = await withTimeout(fetch(apiBase + "/newtv/otp.php", {
    headers: {
      "accept": "application/json, text/plain, */*",
      "cache-control": "no-cache, no-store, must-revalidate",
      "Connection": "Keep-Alive",
      "expires": "0",
      "otp": "111111",
      "pragma": "no-cache",
      "user-agent": UA_NEWTv
    }
  }), 3500);
  var js = await res.json();
  var tok = js && js.usertoken;
  if (!tok) throw new Error("otp.php: no usertoken");
  _userToken = tok; _userTokenTs = Date.now();
  stSet("utok", tok, 50 * 60 * 1000);
  return tok;
}



async function validateStream(link) {
  var out = { ok: false, quality: "1080p", langs: [], subs: false, subTracks: [] };
  try {
    var r = await withTimeout(fetch(link, { headers: { "Referer": NF_BASE, "User-Agent": UA_DESKTOP } }), 1200).catch(function (eTo) { return { __to: true }; });
    if (r.__to) { out.ok = true; out.deviceOnly = true; return out; } // slow CDN may still play on-device — never drop the card
    var t = await r.text();
    if (t.indexOf("#EXTM3U") !== 0) return out;
    var maxH = 0, m;
    var re = /RESOLUTION=(\d+)x(\d+)/g;
    while ((m = re.exec(t))) { var hh = parseInt(m[2], 10); if (hh > maxH) maxH = hh; }
    out.quality = maxH >= 1000 ? "1080p" : maxH >= 700 ? "720p" : maxH >= 450 ? "480p" : (maxH ? maxH + "p" : "1080p");
    var langs = [];
    var lre = /#EXT-X-MEDIA:TYPE=AUDIO[^\n]*NAME="([^"]+)"/g;
    while ((m = lre.exec(t))) {
      var nm = m[1].replace(/^\[\d+\]\s*/, "").replace(/^\d+\.\s*/, "").trim();
      if (nm && langs.indexOf(nm) < 0) langs.push(nm);
    }
    out.langs = langs;
    out.subs = t.indexOf("TYPE=SUBTITLES") >= 0;
    out.subTracks = [];
    var sre = /#EXT-X-MEDIA:TYPE=SUBTITLES[^\n]*/g, sm;
    while ((sm = sre.exec(t))) {
      var u = (sm[0].match(/URI="([^"]+)"/) || [])[1];
      if (!u) continue;
      if (u.indexOf("http") !== 0) {
        var sp2 = link.split("/"); sp2.pop();
        u = sp2.join("/") + "/" + u.replace(/^\//, "");
      }
      var ln = (sm[0].match(/LANGUAGE="([^"]+)"/) || [])[1] || "en";
      var nm2 = (sm[0].match(/NAME="([^"]+)"/) || [])[1] || ln;
      var dup = false;
      for (var di = 0; di < out.subTracks.length; di++) if (out.subTracks[di].url === u) dup = true;
      if (!dup) out.subTracks.push({ url: u, language: ln.toLowerCase(), name: nm2 });
    }
    // master-valid is enough: skip variant precheck (speed + device truth — server-IP blocks still play on-device)
    out.ok = true;
    return out;
  } catch (e) { return out; }
}

function pad2(n) { return ("0" + n).slice(-2); }

function buildCard(cand, pj, check, isTv, wantS, wantE, year) {
  // final card layout (user sample): name=⧉ title ⏎ ⬡ Movie|SxxEyy · ep — badge=◫ q ◫ — desc=language info
  var qt = String(check.quality || "").replace("p", "");
  var badge = "\u25eb 1080 \u25eb"; // user directive: resolution in name always 1080 (no live check)
  var lSum = "";
  if (check.langs.length > 1) {
    var fl = check.langs.indexOf("English") >= 0 ? "English" : check.langs[0];
    lSum = "MULTI (" + fl + " \u00b7 +" + (check.langs.length - 1) + ")";
  } else if (check.langs.length === 1) lSum = check.langs[0];
  if (check.subs) lSum = lSum ? lSum + " \u00b7 sub" : "sub";
  var lines = [];
  if (isTv) {
    var epT = String(pj.ep_title || "");
    if (!epT || epT === "MOVIE" || /^E\d+\s*\u2022\s*S\d+$/.test(epT)) epT = "";
    lines.push("\u29c9 " + String(cand.t || "").slice(0, 56));
    lines.push("\u2b21 S" + pad2(wantS || 1) + "E" + pad2(wantE || 1) + (epT ? " \u00b7 " + epT.slice(0, 34) : ""));
  } else {
    lines.push("\u29c9 " + String(cand.t || "").slice(0, 56) + (year ? " (" + year + ")" : ""));
    lines.push("\u2b21 Movie");
  }
  var title = lines.join("\n");
  var card = {
    name: badge || title, // name = ◫ 1080 ◫ (user sample: Name ↔ ◫ 1080 ◫)
    title: title,
    description: lSum, // language info (MULTI (English · +N) · sub)
    url: pj.video_link,
    quality: title, // badge = two lines (⧉ title ⏎ ⬡ Movie|SxxEyy · ep)
    headers: {
      "Referer": pj.referer || NF_BASE,
      "User-Agent": UA_DESKTOP
    },
    audio: check.langs.length,
    subs: check.subs
  };
  if (check.subTracks && check.subTracks.length) card.subtitles = check.subTracks.slice(0, 12);
  return card;
}

function rankResults(rows, title, year) {
  // source data: search.php returns 10 {id,t} — no year! So punctuation-neutral matching + year-gate only when a year exists
  var normN = function (x) { return String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim(); };
  var nt = normN(title);
  var infoYear = parseInt(year, 10) || 0;
  var scored = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var rt = normN(r.t);
    if (!rt) continue;
    var score = 0;
    var rowY = r.y ? parseInt(r.y, 10) : 0;
    if (rt === nt) {
      score = 100;
      if (rowY && infoYear && rowY === infoYear) score += 30;
    } else {
      if (rowY && infoYear && Math.abs(rowY - infoYear) > 1) continue;
      var tw = nt.split(" "), rws = rt.split(" "), hit = 0; // strict word match (blocks the 'seven' inside 'seventh son' trap)
      for (var w = 0; w < tw.length; w++) if (tw[w] && rws.indexOf(tw[w]) >= 0) hit++;
      var ratio = hit / tw.length;
      var extra = Math.max(0, rt.split(" ").length - tw.length); // extra words = probably different content (arc/special)
      if (rt.indexOf(nt) === 0 || nt.indexOf(rt) === 0) score = 80 - 12 * extra;
      else if (ratio >= 0.75) score = ratio * 70 - 20 * extra;
      else continue;
      if (extra > 2) continue;
    }
    if (score >= 60 && r.id) scored.push({ row: r, score: score });
  }

  scored.sort(function (a, b) { return b.score - a.score; });
  var seen = {}, out = [];
  for (var j = 0; j < scored.length; j++) {
    if (!seen[scored[j].row.id]) { seen[scored[j].row.id] = 1; out.push(scored[j].row); }
  }
  return out;
}


async function collectEpisodes(tHash, showId, seasonIds) {
  var eps = [];
  var seen = {};
  function push(list) {
    if (!list || !list.length) return;
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e && e.id && !seen[e.id]) { seen[e.id] = 1; eps.push(e); }
    }
  }
  var pages = [1, 2];
  var ids = seasonIds.slice(0, 12);
  for (var s = 0; s < ids.length; s++) {
    for (var p = 0; p < pages.length; p++) {
      try {
        var js = await nfGet(MOBILE_PREFIX + "/episodes.php?s=" + ids[s] + "&series=" + showId + "&page=" + pages[p], tHash);
        push(js && js.episodes);
        if (!js || !js.episodes || !js.episodes.length) break;
      } catch (e) { break; }
    }
  }
  return eps;
}

async function getTMDB(tmdbId, mediaType) {
  var ck = mediaType + "|" + tmdbId;
  var hit = _tmdbCache[ck];
  if (hit && Date.now() - hit.ts < TMDB_TTL) return hit.v;
  var endpoint = mediaType === "tv" ? "tv" : "movie";
  var num = String(tmdbId).replace(/^\s*(tmdb|imdb)\s*:\s*/i, "");
  // tt-id → numeric resolve (find, cached once) — fallback order: TMDB now before cinemeta
  if (!/^\d+$/.test(num)) {
    var ckN = "num|" + num;
    var hitN = _tmdbCache[ckN];
    if (hitN && Date.now() - hitN.ts < TMDB_TTL) num = hitN.v;
    else {
      try {
        var furl2 = TMDB_BASE + "/find/" + num + "?external_source=imdb_id&api_key=";
        var fd2 = await Promise.any([
          withTimeout(fetch(furl2 + TMDB_API_KEYS[0]), 7000).then(function (r) { return r.ok ? r.json() : Promise.reject(0); }),
          withTimeout(fetch(furl2 + TMDB_API_KEYS[1]), 7000).then(function (r) { return r.ok ? r.json() : Promise.reject(0); })
        ]).catch(function () { return null; });
        var f02 = endpoint === "tv" ? ((fd2 && fd2.tv_results || [])[0]) : ((fd2 && fd2.movie_results || [])[0]);
        if (!f02) f02 = (((fd2 && fd2.movie_results) || []).concat((fd2 && fd2.tv_results) || []))[0];
        if (f02 && f02.id) { num = String(f02.id); cachePut(_tmdbCache, ckN, { ts: Date.now(), v: num }); }
      } catch (eN) {}
    }
  }
  var url = TMDB_BASE + "/" + endpoint + "/" + num + "?api_key=";
  function tryKey(ki) {
    return withTimeout(fetch(url + TMDB_API_KEYS[ki]), 7000).then(function (r) {
      if (!r.ok) { if (r.status === 401) tmdbKeyFailed(); throw new Error("http " + r.status); }
      return r.json();
    }).then(function (data) {
      var t0v = mediaType === "tv" ? data.name : data.title;
      if (!t0v) throw new Error("no title");
      return data;
    });
  }
  var data = null;
  try {
    data = await Promise.any([tryKey(_tmdbKeyIdx), tryKey((_tmdbKeyIdx + 1) % TMDB_API_KEYS.length)]);
  } catch (eBoth) {
    data = null;
  }
  var title = data ? (mediaType === "tv" ? data.name : data.title) : null;
  var releaseDate = data ? (mediaType === "tv" ? data.first_air_date : data.release_date) : null;
  var out = { title: title, year: releaseDate ? parseInt(releaseDate.split("-")[0], 10) : null, alt: [], raw: data };
  if (title) cachePut(_tmdbCache, ck, { ts: Date.now(), v: out });
  return out;
}

async function getAltTitles(tmdbId, mediaType, title) {
  var ck = mediaType + "|" + tmdbId + "|alt";
  var hit = _tmdbCache[ck];
  if (hit && Date.now() - hit.ts < TMDB_TTL) return hit.v;
  var endpoint = mediaType === "tv" ? "tv" : "movie";
  var num = /^\d+$/.test(String(tmdbId)) ? String(tmdbId) : null;
  // AKA feature: tt-id → resolve the numeric id via TMDB-find first (before: raw tt 404'd → always empty!)
  if (!num && /^tt\d+$/.test(String(tmdbId))) {
    try {
      var furl = TMDB_BASE + "/find/" + tmdbId + "?external_source=imdb_id&api_key=";
      var fd = await Promise.any([
        withTimeout(fetch(furl + TMDB_API_KEYS[0]), 7000).then(function (r) { return r.ok ? r.json() : Promise.reject(0); }),
        withTimeout(fetch(furl + TMDB_API_KEYS[1]), 7000).then(function (r) { return r.ok ? r.json() : Promise.reject(0); })
      ]).catch(function () { return null; });
      var f0 = mediaType === "tv" ? ((fd && fd.tv_results || [])[0]) : ((fd && fd.movie_results || [])[0]);
      if (!f0) f0 = ((fd && fd.movie_results || []).concat((fd && fd.tv_results) || []))[0];
      if (f0 && f0.id) num = String(f0.id);
    } catch (eF) {}
  }
  var alt = [];
  if (num) {
    try {
      var u2 = TMDB_BASE + "/" + endpoint + "/" + num + "/alternative_titles?api_key=";
      var d2 = await Promise.any([
        withTimeout(fetch(u2 + TMDB_API_KEYS[0]), 7000).then(function (r) { return r.ok ? r.json() : Promise.reject(0); }),
        withTimeout(fetch(u2 + TMDB_API_KEYS[1]), 7000).then(function (r) { return r.ok ? r.json() : Promise.reject(0); })
      ]).catch(function () { return null; });
      var rows2 = (d2 && (d2.results || d2.titles)) || [];
      // AKA pick: US/GB first → Latin script (site index is Latin), skip exact-name dupes
      var cand2 = [];
      for (var i = 0; i < rows2.length; i++) {
        var t2 = rows2[i].title || rows2[i].name || "";
        if (!t2 || t2 === title) continue;
        if (!/^[A-Za-z0-9][A-Za-z0-9 :'&\-\.,!\?]*$/.test(t2)) continue;
        cand2.push({ t: t2, cc: rows2[i].iso_3166_1 || "" });
      }
      // word-overlap priority (AKAs sharing words with the original title work in search), then US/GB
      var tw2 = title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      var ov = function (t) { var w = t.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); var h = 0; for (var q = 0; q < w.length; q++) if (tw2.indexOf(w[q]) >= 0) h++; return h; };
      cand2.sort(function (a, b) { var d = ov(b.t) - ov(a.t); if (d) return d; var p = function (c) { return c === "US" ? 0 : c === "GB" ? 1 : 2; }; return p(a.cc) - p(b.cc); });
      for (var j = 0; j < cand2.length && alt.length < 2; j++) alt.push(cand2[j].t);
    } catch (e) {}
  }
  cachePut(_tmdbCache, ck, { ts: Date.now(), v: alt });
  return alt;
}

async function resolveCandidate(tHash, apiBase, token, cand, wantS, wantE, mediaType, infoYear) {
  try {
    var post = await nfGet(MOBILE_PREFIX + "/post.php?id=" + cand.id, tHash);
    if (!post || post.status !== "y") return { cand: cand, error: "post denied" };
    // year-guard: site year >1 away from meta year = wrong movie (strict rule)
    var py = parseInt(String(post.year || ""), 10);
    if (infoYear && py && Math.abs(py - infoYear) > 1 && mediaType !== "tv") return { cand: cand, error: "year mismatch (" + py + " vs " + infoYear + ")" };   // v3.7.47: relaxed for TV (site reports the latest season's year)
    var validEps = (post.episodes || []).filter(function (e) { return e && e.id; });
    var isSeries;
    if (post.type === "t") isSeries = true;
    else if (post.type === "m") isSeries = false;
    else isSeries = validEps.length > 0;
    if ((mediaType === "tv") !== isSeries) return { cand: cand, error: "kind mismatch (" + (isSeries ? "tv" : "movie") + ")" };
    var playId = null;
    if (!isSeries) {
      playId = cand.id;
    } else {
      var eps = validEps.slice();
      var targetSeasonId = null;
      if (post.season && post.season.length) {
        for (var si = 0; si < post.season.length; si++) {
          var sn = post.season[si];
          if (!sn || !sn.id) continue;
          if (parseInt(sn.s, 10) === wantS) { targetSeasonId = sn.id; break; }
        }
      }
      if (!targetSeasonId && post.nextPageSeason) targetSeasonId = post.nextPageSeason;
      if (targetSeasonId) {
        var more = await collectEpisodes(tHash, cand.id, [targetSeasonId]);
        var seen2 = {};
        for (var mi = 0; mi < more.length; mi++) {
          if (!seen2[more[mi].id]) { seen2[more[mi].id] = 1; eps.push(more[mi]); }
        }
      }
      for (var ei = 0; ei < eps.length; ei++) {
        var e = eps[ei];
        var sn2 = parseInt(String(e.s || "").replace(/[^0-9]/g, ""), 10);
        var en2 = parseInt(String(e.ep || "").replace(/[^0-9]/g, ""), 10);
        if (sn2 === wantS && en2 === wantE) { playId = e.id; break; }
      }
      if (!playId) return { cand: cand, error: "S" + wantS + "E" + wantE + " not found" };
    }
    var pres = await withTimeout(fetch(apiBase + "/newtv/player.php?id=" + playId, {
      headers: {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache",
        "Expires": "0",
        "X-Requested-With": "NetmirrorNewTV v1.0",
        "User-Agent": UA_NEWTv,
        "Accept": "application/json, text/plain, */*",
        "Ott": OTT,
        "Usertoken": token
      }
    }), 3000);
    var pj = await pres.json();
    if (!pj || !pj.video_link) return { cand: cand, error: "no video_link" };
    // source data: post.lang = full audio list — goes on the card when probe langs are missing
    var postLangs = [];
    try { (post.lang || []).forEach(function (x) { if (x && x.l) postLangs.push(String(x.l)); }); } catch (eL) {}
    return { cand: cand, playId: playId, videoLink: pj.video_link, pj: pj, isSeries: isSeries, postLangs: postLangs };
  } catch (eC) { return { cand: cand, error: eC.message }; }
}

function getTMDBRetry(tmdbId, mediaType) {   // v3.7.47: one retry after 350ms (guards TMDB flake)
  return new Promise(function (r8) { setTimeout(r8, 350); }).then(function () { return getTMDB(tmdbId, mediaType); }).catch(function () { return null; });
}
async function getMeta(tmdbId, mediaType) {
  var ckM = mediaType + "|" + tmdbId;
  var hitM = _tmdbCache[ckM];
  if (hitM && Date.now() - hitM.ts < TMDB_TTL) return hitM.v;
  var _sM = stGet("meta:" + ckM); // R297 cross-lifetime meta — zero TMDB round-trip even after a new EP or expiry
  if (_sM) { _tmdbCache[ckM] = { ts: Date.now(), v: _sM }; return _sM; }
  var isTt = /^tt\d+$/.test(String(tmdbId));
  var jobs = [];
  jobs.push(isTt ? fetch("https://v3-cinemeta.strem.io/meta/" + (mediaType === "tv" ? "series" : "movie") + "/" + tmdbId + ".json").then(function (r) { return r.json(); }).catch(function () { return null; }) : Promise.resolve(null));
  jobs.push(getTMDB(tmdbId, mediaType).catch(function () { return getTMDBRetry(tmdbId, mediaType); }));   // ★ v3.7.47 TMDB-flake-retry
  jobs.push(isTt ? fetch("https://v2.sg.media-imdb.com/suggestion/t/" + encodeURIComponent(String(tmdbId)) + ".json").then(function (r) { return r.json(); }).catch(function () { return null; }) : Promise.resolve(null));
  // speed (R112 bench): Promise.all used to block on cinemeta (max 8.6s!) — now suggestion (~150ms) leads
  var pr9 = await Promise.all([jobs[2], jobs[1]]).catch(function () { return [null, null]; });
  var sg = pr9[0], tm = pr9[1], cin = null;
  // 1) IMDb suggestion (exact x.id match) — IMDb's own data; the truth when cinemeta is wrong/empty
  try {
    var sd = ((sg && sg.d) || []).filter(function (x) { return x && x.l && String(x.id) === String(tmdbId) && /feature|TV series/i.test(x.q || ""); });
    if (sd.length) {
      var nmI = sd[0].l, yrI = parseInt(sd[0].y, 10) || null;
      var outI = { title: nmI, year: yrI, alt: [], raw: sd[0] };
      cachePut(_tmdbCache, ckM, { ts: Date.now(), v: outI }); stSet("meta:" + ckM, outI, 12 * 3600 * 1000);
      log("meta(imdb-suggestion): \"" + nmI + "\"");
      return outI;
    }
  } catch (eI) {}
  // 2) cinemeta
  // 2) TMDB (bench R112: avg 111ms / max 140ms — cinemeta avg 849ms / max 8.6s)
  try { tm = await jobs[1]; } catch (eT9) { tm = null; }
  if (tm && tm.title) {
    var yrT = tm.year || null;
    var outT = { title: tm.title, year: yrT, alt: [], raw: tm };
    cachePut(_tmdbCache, ckM, { ts: Date.now(), v: outT }); stSet("meta:" + ckM, outT, 12 * 3600 * 1000);
    log("meta(TMDB): \"" + tm.title + "\"");
    return outT;
  }
  // 3) Cinemeta (last resort — 3.5s cap)
  try { cin = await Promise.race([jobs[0], new Promise(function (r9) { setTimeout(function () { r9(null); }, 3500); })]).catch(function () { return null; }); } catch (eC9) { cin = null; }
  if (cin && cin.meta) {
    var mm = cin.meta;
    var nmM = mm.name || mm.originalName;
    if (nmM) {
      var yrM = parseInt(String(mm.releaseInfo || "").slice(0, 4), 10) || null;
      var outM = { title: nmM, year: yrM, alt: [], raw: mm };
      cachePut(_tmdbCache, ckM, { ts: Date.now(), v: outM }); stSet("meta:" + ckM, outM, 12 * 3600 * 1000);
      log("meta(IMDb/Cinemeta): \"" + nmM + "\"");
      return outM;
    }
  }
  throw new Error("TMDB title missing");
}

async function getStreamsInner(tmdbId, mediaType, seasonNum, episodeNum) {
  var t0 = Date.now();
  var wantS = parseInt(seasonNum, 10) || 1, wantE = parseInt(episodeNum, 10) || 1;
  var ck = mediaType + "|" + tmdbId + "|" + wantS + "|" + wantE;
  try {
    var cached = _resCache[ck];
    if (cached && Date.now() - cached.ts < RES_TTL) {
      log("cache hit " + ck);
      return cached.streams;
    }
    var _sC = stGet("res:" + ck);
    if (_sC && _sC.length) { _resCache[ck] = { ts: Date.now(), streams: _sC }; log("cache hit(st) " + ck); return _sC; }
    var infoP = getMeta(tmdbId, mediaType);
    var authP = (async function () {
      try {
        var tk0 = await withTimeout(getUserToken(FALLBACK_API_BASES[0]), 2500);
        return { b: FALLBACK_API_BASES[0], tk: tk0 };
      } catch (e0) {
        var b = await resolveApiBase();
        var tk = await getUserToken(b);
        return { b: b, tk: tk };
      }
    })().catch(function () { return null; });
    var hashP = bypass();
    var info = await infoP;
    if (!info.title) throw new Error("TMDB title missing");
    log("TMDB \"" + info.title + "\" (" + (info.year || "?") + ") t=" + (Date.now() - t0) + "ms");

    var tHash = await hashP;
    var attempts = [info.title];
    var stripped = info.title.split(/[:\-\u2013(]/)[0].trim();
    if (stripped && stripped !== info.title) attempts.push(stripped);
    {   // v3.7.47 word-trim: when full-title search is empty, retry shorter prefixes in order (search-index quirk)
      var _words = info.title.split(/\s+/);
      for (var _wi = _words.length - 1; _wi >= 1; _wi--) {
        var _wq = _words.slice(0, _wi).join(" ");
        if (_wq && _wq.length >= 4 && attempts.indexOf(_wq) === -1) attempts.push(_wq);
      }
    }

    function searchRanked(q, th) {
      var ck = q.toLowerCase();
      var hit = _searchCache[ck];
      if (hit && Date.now() - hit.ts < SEARCH_TTL) return Promise.resolve(hit.v);
      var _sS = stGet("srch:" + ck);
      if (_sS && _sS.length) { _searchCache[ck] = { ts: Date.now(), v: _sS }; return Promise.resolve(_sS); }
      return nfGet(MOBILE_PREFIX + "/search.php?s=" + encodeURIComponent(q), th).then(function (search) {
        var rows = (search && search.searchResult) || [];
        if (rows.length) return rankResults(rows, q, info.year);
        // search-node flake: empty answer → one retry after 800ms (proven R124/R131)
        return new Promise(function (res2) { setTimeout(res2, 400); }).then(function () {
          return nfGet(MOBILE_PREFIX + "/search.php?s=" + encodeURIComponent(q), th).then(function (s2) {
            var rows2 = (s2 && s2.searchResult) || [];
            return rows2.length ? rankResults(rows2, q, info.year) : [];
          });
        });
      }).then(function (v) {
        if (v && v.length) cachePut(_searchCache, ck, { ts: Date.now(), v: v });
        if (v && v.length) stSet("srch:" + ck, v, SEARCH_TTL);
        return v || [];
      }).catch(function () { return []; });
    }

    var candidates = [];
    // parallel but priority-picked: full title first, trimmed title only as fallback
    var waves = await Promise.all(attempts.map(function (q) { return searchRanked(q, tHash); }));
    for (var wi = 0; wi < waves.length; wi++) if (waves[wi] && waves[wi].length) { candidates = waves[wi]; break; }

    if (!candidates.length) {
      var alts = [];
      try { alts = (await getAltTitles(tmdbId, mediaType, info.title)).slice(0, 2); } catch (eA) {}
      _tHash = null; _tHashTs = 0;
      tHash = await bypass();
      var wave2 = await Promise.all(alts.concat([attempts[0]]).map(function (q) { return searchRanked(q, tHash); }));
      for (var w2 = 0; w2 < wave2.length; w2++) if (wave2[w2].length) { candidates = wave2[w2]; break; }
    }
    if (!candidates.length) { log("no match (" + (Date.now() - t0) + "ms)"); return []; }
    log("candidates " + candidates.length + " t=" + (Date.now() - t0) + "ms");

    var auth = await authP;
    if (!auth) throw new Error("auth unresolved");
    var apiBase = auth.b, token = auth.tk;
    log("auth ready t=" + (Date.now() - t0) + "ms");

    var deadIds = _deadCache[ck] || (_deadCache[ck] = {});
    var top = candidates.filter(function (c) { return !deadIds[c.id] || Date.now() - deadIds[c.id] > RES_TTL; }).slice(0, 5);
    if (!top.length) top = candidates.slice(0, 3);

    var rArr = await Promise.all(top.map(function (c) {
      return resolveCandidate(tHash, apiBase, token, c, wantS, wantE, mediaType, info && info.year || null);
    }));
    var resolved = rArr.filter(function (R) { return R && R.videoLink; });
    if (!resolved.length && rArr.length) {   // v3.7.47 diag: log why the resolve failed
      try {
        var _errs = rArr.map(function (R2) { return R2 && R2.error ? (R2.cand && R2.cand.t ? R2.cand.t + '=' + R2.error : R2.error) : (R2 && R2.videoLink ? 'ok' : 'throw'); }).slice(0, 5).join(' | ');
        log('resolve-fail: ' + _errs);
      } catch (eD) {}
    }
    if (resolved.length) log("links resolved t=" + (Date.now() - t0) + "ms (" + resolved.length + ")");

    // all streams: verify every candidate in parallel, keep as many live as the budget allows
    var fastMode = true; // user directive (3.7.40): no dead/live checks at all — regardless of setting
    function fakeCheck() { return Promise.resolve({ ok: true, quality: "1080p", langs: [], subs: false, subTracks: [] }); }
    function withBudget(p, ms) { return Promise.race([p, new Promise(function (res2) { setTimeout(function () { res2(null); }, ms); })]); }
    var checks = resolved.map(function (R) {
      var p = fastMode ? fakeCheck() : validateStream(R.videoLink).catch(function () { return { ok: false }; });
      return { R: R, p: p };
    });
    function budgetTimeout(c, ms) {
      return new Promise(function (res2) { setTimeout(function () { res2({ R: c.R, check: null }); }, ms); });
    }
    var BUDGET = fastMode ? 0 : 2200;
    var tV = Date.now();
    var done = await Promise.all(checks.map(function (c) { return withBudget(c.p, BUDGET).then(function (v) { return { R: c.R, check: v }; }); }));
    if (!fastMode && !done.some(function (d) { return d.check && d.check.ok; })) {
      // none finished within budget → one short extra wait
      done = await Promise.all(checks.map(function (c) {
        return Promise.race([c.p.then(function (v) { return { R: c.R, check: v }; }), budgetTimeout(c, 1200)]);
      }));
    }
    var cards = [];
    done.forEach(function (d) {
      if (!d.check) return;                       // budget spent, not dead — skip carefully
      if (!d.check.ok) { deadIds[d.R.cand.id] = Date.now(); return; }
      log("stream OK " + d.R.cand.t + " [" + d.check.quality + "]");
      if (!d.check.langs.length && d.R.postLangs && d.R.postLangs.length) d.check.langs = d.R.postLangs.slice(0, 8);
      cards.push(buildCard(d.R.cand, d.R.pj, d.check, d.R.isSeries, wantS, wantE, info.year));
    });
    if (cards.length) {
      var qRank = { "1080p": 3, "720p": 2, "480p": 1 };
      cards.sort(function (a, b) { return (qRank[b.quality] || 0) - (qRank[a.quality] || 0); });
      cachePut(_resCache, ck, { ts: Date.now(), streams: cards });
      stSet("res:" + ck, cards, 6 * 3600 * 1000); // storage 6h (memory 1h) — even after VM death, 6h of repeats cost zero round-trips
      log("returning " + cards.length + " card(s) t=" + (Date.now() - t0) + "ms");
      return cards;
    }
    log("all candidates exhausted (" + (Date.now() - t0) + "ms)");
    return [];
  } catch (error) {
    log("error: " + error.message + " (" + (Date.now() - t0) + "ms)");
    return [];
  }
}
// aggressive warmup: resolve auth the moment Nuvio loads the pack (ready before the first click)
try { setTimeout(function () { warmup(); }, 0); } catch (eWu) {}
})();
