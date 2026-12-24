/* Falcon — MovieBox source (on-device resolution for Nuvio)
 * Pipeline: TMDB title → .org web-front search → per-subject streams:
 *   1) WEB play  (site player's own signed multi-resolution MP4s, header-free)
 *   2) H5 play   (app gateway tran-audio MP4 — same file the app streams)
 * Every audio language is included (main subject + every dub subject).
 * Card format = the legacy pack format (name = ◫ 1080 ◫, two-line badge,
 * description = language). Sub-720p qualities are dropped (easy + fast).
 * Pure JS — QuickJS-safe (fetch + JSON only). English throughout. */
module.exports = { getStreams: getStreamsInner, warmup: warmup, onSettings: onSettings };

var TMDB_API_KEYS = [].concat(
  (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) ? [String(globalThis.TMDB_API_KEY)] : [],
  ["1af06616dcbb28ff03088d87d63211f5", "439c478a771f35c05022f9feabcca01c"]
);
var TMDB_BASE = "https://api.themoviedb.org/3";

var WEB_SITE = "https://movieboxonline.org";
var H5_API = "https://h5-api.aoneroom.com";
var SPA_WEB = "https://fmoviesunblocked.net";
var H5_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
var WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
var APP_UA = "com.community.oneroom/50020042 (Linux; U; Android 13; en_US; Redmi; Build/TQ2A.230405.003; Cronet/135.0.7012.3)";

var MIN_RES = 720;                 // sub-720p never shown (fast + clean)
var MB_LANG = "all";               // config-page audio language: "all" | hi | en | ta | te | bn
var _h5Token = null, _h5TokenTs = 0;
var _searchCache = {}, _streamCache = {}, _cardCache = {}, _tmdbCache = {}, _epCache = {};
var SEARCH_TTL = 6 * 3600 * 1000, STREAM_TTL = 60 * 60 * 1000, CARD_TTL = 60 * 60 * 1000, TMDB_TTL = 24 * 3600 * 1000, TOKEN_TTL = 25 * 60 * 1000;
var BUDGET_MS = 9500;
var _settings = {};

var ST_PREFIX = "__fc_mb10_";
function stGet(k) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.getItem) { var v = localStorage.getItem(ST_PREFIX + k); if (v) { var o = JSON.parse(v); if (o && o.v && (!o.exp || Date.now() < o.exp)) return o.v; } } } catch (eS) {} return null; }
function stSet(k, v, ttl) { try { if (typeof localStorage !== "undefined" && localStorage && localStorage.setItem) { var s0 = JSON.stringify({ v: v, exp: Date.now() + ttl }); if (s0.length < 150000) localStorage.setItem(ST_PREFIX + k, s0); } } catch (eS) {} }
try { if (typeof localStorage !== "undefined" && localStorage) { var _rm = [], _n = localStorage.length, _i, _k; for (_i = 0; _i < _n; _i++) { _k = localStorage.key(_i); if (_k && _k.indexOf("__fc_mb_") === 0 && _k.indexOf(ST_PREFIX) !== 0) _rm.push(_k); } for (_i = 0; _i < _rm.length; _i++) localStorage.removeItem(_rm[_i]); } } catch (eSw) {}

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
  var pth = String(it.detailPath || it.shareURL || it.shareUrl || "");
  var pm = pth.match(new RegExp("(" + LANG_WORDS + ")", "i"));
  if (pm) return prettyLang(pm[1]);
  return "";
}
function stripLangMark(t) {
  return String(t || "").replace(new RegExp("\\s*\\[([^\\]]+)\\]\\s*", "g"), " ").replace(LANG_SUFFIX, " ").replace(/\s+/g, " ").trim();
}

// ── pure-JS MD5 + HMAC-MD5 (QuickJS sandbox has no crypto APIs) ──
function utf8Bytes(s) {
  var out = [], i, c;
  for (i = 0; i < s.length; i++) {
    c = s.charCodeAt(i);
    if (c < 128) out.push(c);
    else if (c < 2048) { out.push(192 | (c >> 6), 128 | (c & 63)); }
    else if (c >= 55296 && c < 57344 && i + 1 < s.length) {
      var c2 = s.charCodeAt(++i);
      c = 65536 + ((c & 1023) << 10) + (c2 & 1023);
      out.push(240 | (c >> 18), 128 | ((c >> 12) & 63), 128 | ((c >> 6) & 63), 128 | (c & 63));
    } else out.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
  }
  return out;
}
function binlFromBytes(bytes) {
  var out = [], i;
  for (i = 0; i < bytes.length * 8; i += 8) out[i >> 5] |= (bytes[i >> 3] & 0xff) << (i % 32);
  return out;
}
function binl2hex(x) {
  var o = "", i, k, u;
  for (i = 0; i < x.length * 4; i++) {
    u = (x[i >> 2] >>> ((i % 4) * 8)) & 0xff;
    o += (u < 16 ? "0" : "") + u.toString(16);
  }
  return o;
}
/* MD5 core — blueimp/JavaScript-MD5 (MIT), binlMD5 verbatim */
function binlMD5(x, len) {
  x[len >> 5] |= 0x80 << len % 32;
  x[(((len + 64) >>> 9) << 4) + 14] = len;
  var i, olda, oldb, oldc, oldd;
  var a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
  function safeAdd(x2, y) { var lsw = (x2 & 0xffff) + (y & 0xffff); var msw = (x2 >> 16) + (y >> 16) + (lsw >> 16); return (msw << 16) | (lsw & 0xffff); }
  function rot(num, cnt) { return (num << cnt) | (num >>> (32 - cnt)); }
  function cmn(q, a2, b2, x2, s, t) { return safeAdd(rot(safeAdd(safeAdd(a2, q), safeAdd(x2, t)), s), b2); }
  function ff(a2, b2, c, d2, x2, s, t) { return cmn((b2 & c) | (~b2 & d2), a2, b2, x2, s, t); }
  function gg(a2, b2, c, d2, x2, s, t) { return cmn((b2 & d2) | (c & ~d2), a2, b2, x2, s, t); }
  function hh(a2, b2, c, d2, x2, s, t) { return cmn(b2 ^ c ^ d2, a2, b2, x2, s, t); }
  function ii(a2, b2, c, d2, x2, s, t) { return cmn(c ^ (b2 | ~d2), a2, b2, x2, s, t); }
  for (i = 0; i < x.length; i += 16) {
    olda = a; oldb = b; oldc = c; oldd = d;
    a = ff(a, b, c, d, x[i], 7, -680876936); d = ff(d, a, b, c, x[i + 1], 12, -389564586); c = ff(c, d, a, b, x[i + 2], 17, 606105819); b = ff(b, c, d, a, x[i + 3], 22, -1044525330);
    a = ff(a, b, c, d, x[i + 4], 7, -176418897); d = ff(d, a, b, c, x[i + 5], 12, 1200080426); c = ff(c, d, a, b, x[i + 6], 17, -1473231341); b = ff(b, c, d, a, x[i + 7], 22, -45705983);
    a = ff(a, b, c, d, x[i + 8], 7, 1770035416); d = ff(d, a, b, c, x[i + 9], 12, -1958414417); c = ff(c, d, a, b, x[i + 10], 17, -42063); b = ff(b, c, d, a, x[i + 11], 22, -1990404162);
    a = ff(a, b, c, d, x[i + 12], 7, 1804603682); d = ff(d, a, b, c, x[i + 13], 12, -40341101); c = ff(c, d, a, b, x[i + 14], 17, -1502002290); b = ff(b, c, d, a, x[i + 15], 22, 1236535329);
    a = gg(a, b, c, d, x[i + 1], 5, -165796510); d = gg(d, a, b, c, x[i + 6], 9, -1069501632); c = gg(c, d, a, b, x[i + 11], 14, 643717713); b = gg(b, c, d, a, x[i], 20, -373897302);
    a = gg(a, b, c, d, x[i + 5], 5, -701558691); d = gg(d, a, b, c, x[i + 10], 9, 38016083); c = gg(c, d, a, b, x[i + 15], 14, -660478335); b = gg(b, c, d, a, x[i + 4], 20, -405537848);
    a = gg(a, b, c, d, x[i + 9], 5, 568446438); d = gg(d, a, b, c, x[i + 14], 9, -1019803690); c = gg(c, d, a, b, x[i + 3], 14, -187363961); b = gg(b, c, d, a, x[i + 8], 20, 1163531501);
    a = gg(a, b, c, d, x[i + 13], 5, -1444681467); d = gg(d, a, b, c, x[i + 2], 9, -51403784); c = gg(c, d, a, b, x[i + 7], 14, 1735328473); b = gg(b, c, d, a, x[i + 12], 20, -1926607734);
    a = hh(a, b, c, d, x[i + 5], 4, -378558); d = hh(d, a, b, c, x[i + 8], 11, -2022574463); c = hh(c, d, a, b, x[i + 11], 16, 1839030562); b = hh(b, c, d, a, x[i + 14], 23, -35309556);
    a = hh(a, b, c, d, x[i + 1], 4, -1530992060); d = hh(d, a, b, c, x[i + 4], 11, 1272893353); c = hh(c, d, a, b, x[i + 7], 16, -155497632); b = hh(b, c, d, a, x[i + 10], 23, -1094730640);
    a = hh(a, b, c, d, x[i + 13], 4, 681279174); d = hh(d, a, b, c, x[i], 11, -358537222); c = hh(c, d, a, b, x[i + 3], 16, -722521979); b = hh(b, c, d, a, x[i + 6], 23, 76029189);
    a = hh(a, b, c, d, x[i + 9], 4, -640364487); d = hh(d, a, b, c, x[i + 12], 11, -421815835); c = hh(c, d, a, b, x[i + 15], 16, 530742520); b = hh(b, c, d, a, x[i + 2], 23, -995338651);
    a = ii(a, b, c, d, x[i], 6, -198630844); d = ii(d, a, b, c, x[i + 7], 10, 1126891415); c = ii(c, d, a, b, x[i + 14], 15, -1416354905); b = ii(b, c, d, a, x[i + 5], 21, -57434055);
    a = ii(a, b, c, d, x[i + 12], 6, 1700485571); d = ii(d, a, b, c, x[i + 3], 10, -1894986606); c = ii(c, d, a, b, x[i + 10], 15, -1051523); b = ii(b, c, d, a, x[i + 1], 21, -2054922799);
    a = ii(a, b, c, d, x[i + 8], 6, 1873313359); d = ii(d, a, b, c, x[i + 15], 10, -30611744); c = ii(c, d, a, b, x[i + 6], 15, -1560198380); b = ii(b, c, d, a, x[i + 13], 21, 1309151649);
    a = ii(a, b, c, d, x[i + 4], 6, -145523070); d = ii(d, a, b, c, x[i + 11], 10, -1120210379); c = ii(c, d, a, b, x[i + 2], 15, 718787259); b = ii(b, c, d, a, x[i + 9], 21, -343485551);
    a = safeAdd(a, olda); b = safeAdd(b, oldb); c = safeAdd(c, oldc); d = safeAdd(d, oldd);
  }
  return [a, b, c, d];
}
function md5(bytes) {
  return binl2hex(binlMD5(binlFromBytes(bytes), bytes.length * 8));
}
function b64urlDecode(s) {
  var A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  s = s.replace(/=+$/, "");
  var out = [], bits = 0, acc = 0, i, c;
  for (i = 0; i < s.length; i++) {
    c = A.indexOf(s.charAt(i));
    if (c < 0) c = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(s.charAt(i));
    if (c < 0) continue;
    acc = (acc << 6) | c; bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); }
  }
  return out;
}
var MB_SECRET_BYTES = b64urlDecode("76iRl07s0xSN9jqmEWAt79EBJZulIQIsV64FZr2O");
function hmacMd5(msg) {
  var key = MB_SECRET_BYTES, block = 64, i;
  if (key.length > block) key = utf8Bytes(md5(key).split("").map(function (c) { return String.fromCharCode(parseInt(c, 16)); }).join(""));
  var k = key.slice(0);
  while (k.length < block) k.push(0);
  var inner = [], outer = [];
  for (i = 0; i < block; i++) { inner.push(k[i] ^ 54); outer.push(k[i] ^ 92); }
  var m = utf8Bytes(msg);
  var innerBytes = inner.concat(m);
  var ih = md5(innerBytes);
  var ihBytes = [];
  for (i = 0; i < ih.length; i += 2) ihBytes.push(parseInt(ih.substr(i, 2), 16));
  return md5(outer.concat(ihBytes));
}
// ── mobile app-API (signed, full catalog; fires only when the web front lacks the title) ──
var MB_HOSTS = ["api6.aoneroom.com", "api5.aoneroom.com", "api4.aoneroom.com", "api3.aoneroom.com", "api.inmoviebox.com"];
var _mbToken = null, _mbTokenTs = 0, _mbHost = null;
function mbSortedQuery(q) { return Object.keys(q).sort().map(function (k) { return k + "=" + q[k]; }).join("&"); }
function mbSign(method, path, query, bodyStr, ts) {
  var cu = path + (query ? "?" + mbSortedQuery(query) : "");
  var canon = [method.toUpperCase(), "application/json", "application/json", bodyStr ? String(bodyStr.length) : "", String(ts), bodyStr ? md5(utf8Bytes(bodyStr)) : "", cu].join("\n");
  return ts + "|2|" + hmacMd5(canon);
}
function mbHeaders(method, path, query, bodyStr, token) {
  var ts = Date.now();
  var h = {
    "User-Agent": APP_UA,
    "Accept": "application/json",
    "Content-Type": "application/json",
    "X-Client-Token": ts + "," + md5(utf8Bytes(String(ts).split("").reverse().join(""))),
    "x-tr-signature": mbSign(method, path, query, bodyStr, ts),
    "X-Client-Info": JSON.stringify({ package_name: "com.community.oneroom", version_name: "3.0.03.0529.03", version_code: 50020042, os: "android", os_version: "13", install_ch: "ps", device_id: String(Date.now()) + Math.floor(Math.random() * 1e6), install_store: "ps", gaid: "5" + Math.random().toString().slice(2, 12) + "-" + Math.random().toString().slice(2, 14), brand: "Redmi", model: "23078RKD5C", system_language: "en", net: "NETWORK_WIFI", region: "US", timezone: "Asia/Kolkata", sp_code: "40401" }),
    "X-Client-Status": "0",
    "X-M-Version": "11.7.0",
    "X-Forwarded-For": "103.241.224." + (1 + Math.floor(Math.random() * 254))
  };
  if (token) h["Authorization"] = "Bearer " + token;
  return h;
}
var _mbTokFail = 0;
async function mbToken() {
  if (_mbToken && Date.now() - _mbTokenTs < TOKEN_TTL) return _mbToken;
  if (Date.now() < _mbTokFail) throw new Error("mobile-auth: cooling");   // flag-negative cache — no repeated 8s stalls
  var _s = stGet("mbtok");
  if (_s) { _mbToken = _s; _mbTokenTs = Date.now(); return _s; }
  var q = { page: "1", tabId: "0", version: "" };
  var hosts = _mbHost ? [_mbHost] : MB_HOSTS.slice(0, 2);
  for (var i = 0; i < hosts.length; i++) {
    try {
      var host = hosts[i];
      var r = await withTimeout(fetch("https://" + host + "/wefeed-mobile-bff/tab-operating?page=" + encodeURIComponent(q.page) + "&tabId=" + encodeURIComponent(q.tabId) + "&version=", {
        headers: mbHeaders("GET", "/wefeed-mobile-bff/tab-operating", q, null, null)
      }), 3500);
      if (r.status !== 200) continue;
      var xu = "";
      try { xu = r.headers.get("x-user") || ""; } catch (eH) {}
      var tok = "";
      try { tok = (JSON.parse(xu) || {}).token || ""; } catch (eJ) {}
      if (tok) {
        _mbToken = tok; _mbTokenTs = Date.now(); _mbHost = host;
        stSet("mbtok", tok, TOKEN_TTL);
        return tok;
      }
    } catch (eB) {}
  }
  _mbTokFail = Date.now() + 10 * 60 * 1000;
  throw new Error("mobile-auth: none");
}
async function mobileDubs(sid) {
  try {
    var tok = await mbToken();
    var path = "/wefeed-mobile-bff/subject-api/get";
    var q = { status: "0", subjectId: String(sid), update: "0" };
    var host = _mbHost || MB_HOSTS[0];
    try {
      var r = await withTimeout(fetch("https://" + host + path + "?subjectId=" + encodeURIComponent(sid) + "&update=0&status=0", {
        headers: mbHeaders("GET", path, q, null, tok)
      }), 4000);
      if (r.status !== 200) return [];
      var j = null;
      try { j = await r.json(); } catch (eP) {}
      return (((j && j.data) || {}).dubs || []).filter(function (x) { return x && x.subjectId; });
    } catch (eH) {}
  } catch (eT) {}
  return [];
}
async function mobileSearch(title, stype) {
  var tok;
  try { tok = await mbToken(); } catch (eT) { return []; }
  var bodyStr = JSON.stringify({ keyword: title, page: 1, perPage: 20, subjectType: stype, tabId: "All" });
  var path = "/wefeed-mobile-bff/subject-api/search/v2";
  var host = _mbHost || MB_HOSTS[0];
  try {
    var r = await withTimeout(fetch("https://" + host + path, {
      method: "POST",
      headers: mbHeaders("POST", path, null, bodyStr, tok),
      body: bodyStr
    }), 4500);
    if (r.status !== 200) return [];
    var j = null;
    try { j = await r.json(); } catch (eP) {}
    var res = (j && j.results) || [];
    return ((res[0] && res[0].subjects) || []);
  } catch (eS) {}
  return [];
}

// ── TMDB title resolve ──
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
  // race the fallback keys in parallel — a slow/dead key can never stall the resolve
  function tryKeyM(ki) {
    return withTimeout(fetch(TMDB_BASE + "/" + endpoint + "/" + num + "?api_key=" + TMDB_API_KEYS[ki]), 5000).then(function (r) {
      if (!r.ok) throw new Error("http " + r.status);
      return r.json();
    }).then(function (d0) {
      if (!(d0 && (endpoint === "tv" ? d0.name : d0.title))) throw new Error("no title");
      return d0;
    });
  }
  var data = null;
  if (TMDB_API_KEYS.length > 1) {
    try { data = await Promise.any([tryKeyM(0), tryKeyM(1)]); } catch (eAny) { data = null; }
  } else {
    try { data = await tryKeyM(0); } catch (eOne) { data = null; }
  }
  var title = data ? (endpoint === "tv" ? data.name : data.title) : null;
  var rd = data ? (endpoint === "tv" ? data.first_air_date : data.release_date) : null;
  var out = { title: title || null, year: rd ? parseInt(String(rd).split("-")[0], 10) : null, num: num };
  if (title) { cachePut(_tmdbCache, ck, out); stSet("tmdb:" + ck, out, TMDB_TTL); }
  return out;
}

// episode title from TMDB (the m3u8 providers put it on the card)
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
  try {
    name = TMDB_API_KEYS.length > 1 ? await Promise.any([tryE(0), tryE(1)]).catch(function () { return null; }) : await tryE(0).catch(function () { return null; });
  } catch (eE) {}
  if (name) { cachePut(_epCache, ck, name); stSet("ep:" + ck, name, TMDB_TTL); }
  return name;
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
    // measured: the play endpoint answers with the exact Referer alone —
    // no page pre-fetch, no auth (saves a serial round-trip per subject)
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

function streamHeaders() {
  // CDN gate whitelists the platform's own fronts and expects the app client
  return { "Referer": WEB_SITE + "/", "Origin": WEB_SITE, "User-Agent": APP_UA };
}

async function warmup() {
  var t0 = Date.now();
  var jobs = [h5Token().catch(function () { return null; }), frontJwt().catch(function () { return null; }), mbToken().catch(function () { return null; })];
  await Promise.race([Promise.all(jobs), new Promise(function (r) { setTimeout(r, 6000); })]);
  log("warm done t=" + (Date.now() - t0) + "ms");
}

async function getStreamsInner(tmdbId, mediaType, seasonNum, episodeNum, extraTitle) {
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

    var info = (typeof extraTitle === "string" && extraTitle.trim()) ? { title: extraTitle.trim(), year: null, num: String(tmdbId) } : null;
    if (!info) info = await withTimeout(getTMDB(tmdbId, mediaType), Math.min(6500, left()));
    if (!info || !info.title) { log("TMDB title missing"); return []; }
    log('TMDB "' + info.title + '" (' + (info.year || "?") + ") t=" + (Date.now() - t0) + "ms");

    var stype = isSeries ? 2 : 1;
    var items = await withTimeout(searchSubjects(info.title, stype), Math.min(7000, left()));
    var mains = matchSubjects(items, info.title, info.year, isSeries ? wantS : null);
    if (!mains.length) {
      // the web front's catalog is thin for some titles — the app's own
      // signed search carries the full platform catalog (residential IPs)
      try {
        var mitems = await withTimeout(mobileSearch(info.title, stype), Math.min(7000, left()));
        mains = matchSubjects(mitems, info.title, info.year, isSeries ? wantS : null);
        if (mains.length) log("mobile-search matched " + mains.length + " t=" + (Date.now() - t0) + "ms");
      } catch (eM) { log("mobile-search err: " + (eM && eM.message)); }
    }
    if (!mains.length) { log('no match for "' + info.title + '"'); return []; }
    log("subjects " + mains.length + " t=" + (Date.now() - t0) + "ms");

    // subject list = every matched search row; language variants arrive as
    // separate rows ("Money Heist [English] S1-S5") — rowLang() labels them
    var targets = [];
    for (var m = 0; m < mains.length; m++) targets.push({ sid: String(mains[m].subjectId), dp: String(mains[m].detailPath || ""), lang: rowLang(mains[m]), main: true });

    // everything fires at once: play wave for the mains now, the app-API
    // dub list rides in parallel and its subjects join the same wave
    var collected = [], pending = 0, dubDone = false;
    function fire(t, useH5) {
      pending++;
      var wp = webPlay(t.sid, t.dp, isSeries ? wantS : 0, isSeries ? wantE : 0).catch(function () { return []; });
      var hp = useH5 ? h5Play(t.sid, t.dp, isSeries ? wantS : 0, isSeries ? wantE : 0).catch(function () { return []; }) : Promise.resolve([]);
      Promise.all([wp, hp]).then(function (rr) {
        collected.push({ t: t, streams: rr[0].concat(rr[1]) });
      }).catch(function () {}).then(function () { pending--; });
    }
    for (var m2 = 0; m2 < targets.length; m2++) fire(targets[m2], true);
    var epP = isSeries ? getEpisode(info.num, wantS, wantE).catch(function () { return null; }) : Promise.resolve(null);
    var dubsP = withTimeout(mobileDubs(targets[0].sid), Math.min(6500, left())).then(function (dubs) {
      for (var d = 0; d < dubs.length; d++) {
        var dsid = String(dubs[d].subjectId);
        var seenD = false;
        for (var v = 0; v < targets.length; v++) if (targets[v].sid === dsid) seenD = true;
        if (!seenD && targets.length < 9) {
          var langD = rowLang(dubs[d]) || prettyLang(dubs[d].lanName || dubs[d].langName || dubs[d].language || dubs[d].lan || dubs[d].displayName || dubs[d].name || dubs[d].title || "");
          targets.push({ sid: dsid, dp: String(dubs[d].detailPath || targets[0].dp || ""), lang: langD, main: false });
          fire(targets[targets.length - 1], false);
        }
      }
      log("dubs " + dubs.length + " (langs: " + dubs.map(function (x) { return prettyLang(x.lanName || x.langName || x.language || x.lan || x.displayName || x.name || x.title || "") || (String(x.detailPath || "").match(new RegExp("(" + LANG_WORDS + ")", "i")) || [])[1] || "?"; }).join(",") + ") t=" + (Date.now() - t0) + "ms");
      dubDone = true;
    }).catch(function () { dubDone = true; });

    // give the dub list a bounded window (never the whole budget) — late
    // dub subjects still join the wave and the hard cap answers fast
    await Promise.race([dubsP, new Promise(function (r) { setTimeout(r, Math.min(2500, Math.max(600, left()))); })]);
    var deadline = Date.now() + Math.min(Math.max(1200, left()), 3000);
    while (pending > 0 && Date.now() < deadline) {
      await new Promise(function (r) { setTimeout(r, 90); });
    }
    log("targets " + targets.length + " t=" + (Date.now() - t0) + "ms");
    var got = collected;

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
      var allF = Object.keys(best).map(function (k) { return best[k]; }).sort(function (a, b) { return b.res - a.res; });
      // policy: only 4K/1080 cards; 720p is a fallback for subjects with no 1080p+ file
      var hiF = allF.filter(function (x) { return x.res >= 1080; });
      var list = (hiF.length ? hiF : allF.filter(function (x) { return x.res >= MIN_RES; })).slice(0, 2);
      for (var w = 0; w < list.length; w++) rows.push({ t: tg, s: list[w] });
    }
    // config-page audio language preference — keep the picked language when present
    if (MB_LANG && MB_LANG !== "all") {
      var picked = rows.filter(function (x) { return (x.t.lang || "").toLowerCase() === MB_LANG; });
      if (picked.length) rows = picked;
    }
    rows.sort(function (a, b) { return b.s.res - a.s.res; });
    var epT = null;
    if (isSeries) epT = await Promise.race([epP, new Promise(function (r) { setTimeout(function () { r(null); }, 2000); })]);
    for (var rI = 0; rI < rows.length && cards.length < 10; rI++) {
      var row = rows[rI];
      var base2 = row.s.url.split("?")[0];
      if (seenUrl[base2]) continue;
      seenUrl[base2] = true;
      // card: same TMDB-fed layout as the m3u8 providers; name badge = the
      // file's real resolution (4K/1080/720); description = audio language
      var lang = row.t.lang || "Original";
      var resLbl = row.s.res >= 2000 ? "4K" : String(row.s.res || "HD");
      var lines = [];
      if (isSeries) {
        lines.push("\u29c9 " + String(info.title || "").slice(0, 56));
        var epShow = epT && !/^(Episode|Ep)\s*\d+$/i.test(epT) ? " \u00b7 " + String(epT).slice(0, 34) : "";
        lines.push("\u2b21 S" + pad2(wantS || 1) + "E" + pad2(wantE || 1) + epShow);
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
        headers: streamHeaders(),
        provider: "moviebox",
        audio: 1,
        subs: false,
        type: isSeries ? "tv" : "movie",
        size: lang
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
