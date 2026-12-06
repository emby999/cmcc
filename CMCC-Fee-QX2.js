// 中国移动话费余额查询（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_fee.py 移植
// 用途：查询 BoxJS 里各号的话费余额（realBalanceFee）与实时话费（realFee），汇总成一条通知。
// 通道与原版一致（touch.10086.cn 充值页 H5）：手机号经 AES-128-CBC（key=iv="043AOQGK6ykklyZA"）
//   加密并双层 base64 后拼进 URL 路径与 payphoneno 头；响应 data.outParam 双层 base64 解码后 AES 解密得 JSON。
// 凭证来源（原版结论：该会话由 App 原生签发，纯 HTTP 无法自助建立，只能抓）：
//   在 App 打开一次「充值页」，下方抓取钩子会把 touch.10086.cn 请求 Cookie 里的 jsessionid-cmcc
//   存到 $prefs 键 cmcc_fee_session（带时间戳）。会话绑定抓取时登录的账号，任务时逐个号码试查，
//   查通哪个报哪个；接口报 500003 = 会话失效，重新在 App 打开一次充值页即可。
// QX 抓取行（rewrite_local，需把 touch.10086.cn 加入 MITM 主机名）：
//   ^https:\/\/touch\.10086\.cn\/ url script-request-header https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Fee-QX2.js
// QX 任务行（task_local）：
//   0 10 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Fee-QX2.js, tag=移动话费查询, enabled=true
// 号码/省份：BoxJS 订阅（CMCC.checkin）的 phone1~phone4；provcode 用各号抓到的 provinceCode，缺省 731（湖南）。

const FEE_BASE = "https://touch.10086.cn";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;

function log(m) { console.log("[移动话费] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }

// ---------- Cookie 罐（与签到版一致，备用） ----------
function Jar() { this.map = {}; }
Jar.prototype.absorb = function (headers) {
  try {
    var sc = headers && (headers["Set-Cookie"] || headers["set-cookie"] || headers["SET-COOKIE"]);
    if (!sc) return;
    var str = Array.isArray(sc) ? sc.join("\n") : String(sc);
    var parts = str.split(/\n|,(?=\s*[A-Za-z0-9_\-\.]+=)/);
    for (var i = 0; i < parts.length; i++) {
      var m = /^\s*([A-Za-z0-9_\-\.]+)=([^;]*)/.exec(parts[i]);
      if (m) this.map[m[1]] = m[2];
    }
  } catch (e) {}
};
Jar.prototype.header = function () {
  var ks = Object.keys(this.map);
  var self = this;
  return ks.map(function (k) { return k + "=" + self.map[k]; }).join("; ");
};
Jar.prototype.sessionToken = function () {
  for (var k in this.map) { if (/SESSION_TOKEN$/i.test(k)) return { name: k, value: this.map[k] }; }
  return null;
};

function httpGet(url, headers, jar) {
  var h = Object.assign({}, headers || {});
  if (jar && jar.header()) h["Cookie"] = jar.header();
  return $task.fetch({ url: url, method: "GET", headers: h, timeout: HTTP_TIMEOUT }).then(function (resp) {
    if (jar) jar.absorb(resp.headers || {});
    return { status: resp.statusCode, headers: resp.headers || {}, body: resp.body };
  });
}
function httpPost(url, body, headers, jar) {
  var h = Object.assign({ "Content-Type": "application/json;charset=UTF-8" }, headers || {});
  if (jar && jar.header()) h["Cookie"] = jar.header();
  return $task.fetch({ url: url, method: "POST", headers: h, body: (typeof body === "string" ? body : JSON.stringify(body || {})), timeout: HTTP_TIMEOUT }).then(function (resp) {
    if (jar) jar.absorb(resp.headers || {});
    return { status: resp.statusCode, headers: resp.headers || {}, body: resp.body };
  });
}

// ---------- BoxJS ----------
const BOXJS_APP_ID = "CMCC.checkin";
function boxStores() {
  var stores = [];
  var keys = ["@boxjs." + BOXJS_APP_ID, "@boxjs.rl_" + BOXJS_APP_ID];
  try {
    if (typeof $prefs.allKeys === "function") {
      $prefs.allKeys().forEach(function (k) { if (String(k).indexOf(BOXJS_APP_ID) !== -1 && keys.indexOf(k) === -1) keys.push(k); });
    }
  } catch (e) {}
  keys.forEach(function (k) {
    try {
      var raw = $prefs.valueForKey(k);
      if (raw) { var o = JSON.parse(raw); if (o && typeof o === "object") stores.push(o); }
    } catch (e) {}
  });
  return stores;
}
function boxGet(key) {
  var stores = boxStores();
  for (var s = 0; s < stores.length; s++) {
    var o = stores[s];
    if (o[key] != null && o[key] !== "") return o[key];
    var pools = [o.datas, o.data, o.settings];
    for (var i = 0; i < pools.length; i++) {
      if (pools[i] && pools[i][key] != null && pools[i][key] !== "") return pools[i][key];
    }
  }
  try { var v = $prefs.valueForKey(key); if (v != null && v !== "") return v; } catch (e) {}
  return "";
}
function parseArgument() {
  var obj = {};
  ["phone1","phone2","phone3","phone4","ck1","ck2","ck3","ck4","province","city"].forEach(function (k) {
    var v = boxGet(k);
    if (v != null && v !== "") obj[k] = typeof v === "string" ? v : String(v);
  });
  return obj;
}
function buildAccounts() {
  var arg = parseArgument();
  var accounts = [];
  for (var i = 1; i <= 4; i++) {
    var phone = String(arg["phone" + i] || "").trim();
    if (!/^1\d{10}$/.test(phone)) continue;
    var t = tail(phone);
    var geo = parseJsonSafe(getData("cmcc_geo_" + t) || "") || {};
    accounts.push({
      phone: phone,
      ticket: getData("cmcc_ticket_" + t) || String(arg["ck" + i] || ""),
      province: geo.province || String(arg.province || "731"),
      city: geo.city || String(arg.city || "0731")
    });
  }
  return accounts;
}

// ==== AES-BEGIN ====（纯 JS AES-128-CBC + base64/UTF-8 工具，QX 无 crypto 库故内嵌）
// ---------- GF(2^8) 与 S 盒（按生成元 3 的幂表生成逆元 + 仿射变换） ----------
function _xtime(a) { a <<= 1; if (a & 0x100) a ^= 0x11b; return a & 0xff; }
function _gmul(a, b) { var p = 0; while (b) { if (b & 1) p ^= a; a = _xtime(a); b >>= 1; } return p; }
var _SBOX = [], _IBOX = [];
(function () {
  var expT = new Array(512), logT = new Array(256), e = 1, i, v, s;
  for (i = 0; i < 255; i++) { expT[i] = e; logT[e] = i; e = _xtime(e) ^ e; }
  for (i = 255; i < 512; i++) expT[i] = expT[i - 255];
  for (i = 0; i < 256; i++) {
    v = i === 0 ? 0 : expT[255 - logT[i]];
    s = (v ^ ((v << 1 | v >> 7) & 0xff) ^ ((v << 2 | v >> 6) & 0xff) ^ ((v << 3 | v >> 5) & 0xff) ^ ((v << 4 | v >> 4) & 0xff) ^ 0x63) & 0xff;
    _SBOX[i] = s; _IBOX[s] = i;
  }
})();
var _RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];
function _expandKey(key) {
  var w = key.slice(0), i, j, t;
  for (i = 4; i < 44; i++) {
    t = [w[4 * (i - 1)], w[4 * (i - 1) + 1], w[4 * (i - 1) + 2], w[4 * (i - 1) + 3]];
    if (i % 4 === 0) t = [_SBOX[t[1]] ^ _RCON[i / 4 - 1], _SBOX[t[2]], _SBOX[t[3]], _SBOX[t[0]]];
    for (j = 0; j < 4; j++) w[4 * i + j] = w[4 * (i - 4) + j] ^ t[j];
  }
  return w;
}
function _addRK(s, w, round) { for (var i = 0; i < 16; i++) s[i] ^= w[round * 16 + i]; }
function _sub(s, box) { for (var i = 0; i < 16; i++) s[i] = box[s[i]]; }
function _shift(s, inv) {
  var t = s.slice(0), r, c, src;
  for (r = 1; r < 4; r++) {
    for (c = 0; c < 4; c++) {
      src = inv ? (c - r + 4) % 4 : (c + r) % 4;
      s[r + 4 * c] = t[r + 4 * src];
    }
  }
}
function _mix(s) {
  for (var c = 0; c < 4; c++) {
    var i = 4 * c, a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
    s[i] = _gmul(a0, 2) ^ _gmul(a1, 3) ^ a2 ^ a3;
    s[i + 1] = a0 ^ _gmul(a1, 2) ^ _gmul(a2, 3) ^ a3;
    s[i + 2] = a0 ^ a1 ^ _gmul(a2, 2) ^ _gmul(a3, 3);
    s[i + 3] = _gmul(a0, 3) ^ a1 ^ a2 ^ _gmul(a3, 2);
  }
}
function _invMix(s) {
  for (var c = 0; c < 4; c++) {
    var i = 4 * c, a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
    s[i] = _gmul(a0, 14) ^ _gmul(a1, 11) ^ _gmul(a2, 13) ^ _gmul(a3, 9);
    s[i + 1] = _gmul(a0, 9) ^ _gmul(a1, 14) ^ _gmul(a2, 11) ^ _gmul(a3, 13);
    s[i + 2] = _gmul(a0, 13) ^ _gmul(a1, 9) ^ _gmul(a2, 14) ^ _gmul(a3, 11);
    s[i + 3] = _gmul(a0, 11) ^ _gmul(a1, 13) ^ _gmul(a2, 9) ^ _gmul(a3, 14);
  }
}
function _encBlock(w, input) {
  var s = input.slice(0), r;
  _addRK(s, w, 0);
  for (r = 1; r < 10; r++) { _sub(s, _SBOX); _shift(s, false); _mix(s); _addRK(s, w, r); }
  _sub(s, _SBOX); _shift(s, false); _addRK(s, w, 10);
  return s;
}
function _decBlock(w, input) {
  var s = input.slice(0), r;
  _addRK(s, w, 10);
  for (r = 9; r >= 1; r--) { _sub(s, _IBOX); _shift(s, true); _addRK(s, w, r); _invMix(s); }
  _sub(s, _IBOX); _shift(s, true); _addRK(s, w, 0);
  return s;
}
function aesCbcEncrypt(keyBytes, dataBytes) { // dataBytes 须已 PKCS7 填充；iv = key（本通道规则）
  var w = _expandKey(keyBytes), out = [], prev = keyBytes.slice(0), i, j, blk;
  for (i = 0; i < dataBytes.length; i += 16) {
    blk = [];
    for (j = 0; j < 16; j++) blk[j] = dataBytes[i + j] ^ prev[j];
    blk = _encBlock(w, blk);
    for (j = 0; j < 16; j++) out.push(blk[j]);
    prev = blk;
  }
  return out;
}
function aesCbcDecrypt(keyBytes, dataBytes) { // iv = key（本通道规则）
  var w = _expandKey(keyBytes), out = [], prev = keyBytes.slice(0), i, j, blk, dec;
  for (i = 0; i < dataBytes.length; i += 16) {
    blk = dataBytes.slice(i, i + 16);
    dec = _decBlock(w, blk);
    for (j = 0; j < 16; j++) out.push(dec[j] ^ prev[j]);
    prev = blk;
  }
  return out;
}
// ---------- base64 / UTF-8 ----------
var _B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64Encode(bytes) {
  var out = "", i, b0, b1, b2;
  for (i = 0; i < bytes.length; i += 3) {
    b0 = bytes[i]; b1 = i + 1 < bytes.length ? bytes[i + 1] : 0; b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += _B64[b0 >> 2];
    out += _B64[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? _B64[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? _B64[b2 & 63] : "=";
  }
  return out;
}
function b64Decode(str) {
  var s = String(str).replace(/[^A-Za-z0-9+/=]/g, ""), out = [], i, n, a, b, c, d;
  for (i = 0; i < s.length; i += 4) {
    a = _B64.indexOf(s.charAt(i));
    b = _B64.indexOf(s.charAt(i + 1));
    c = (i + 2 >= s.length || s.charAt(i + 2) === "=") ? -1 : _B64.indexOf(s.charAt(i + 2));
    d = (i + 3 >= s.length || s.charAt(i + 3) === "=") ? -1 : _B64.indexOf(s.charAt(i + 3));
    n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    out.push((n >> 16) & 0xff);
    if (c >= 0) out.push((n >> 8) & 0xff);
    if (d >= 0) out.push(n & 0xff);
  }
  return out;
}
function utf8Encode(str) {
  var out = [], i, c, c2, cp;
  for (i = 0; i < str.length; i++) {
    c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      c2 = str.charCodeAt(++i);
      cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}
function utf8Decode(bytes) {
  var out = "", i = 0, b, cp;
  while (i < bytes.length) {
    b = bytes[i];
    if (b < 0x80) { out += String.fromCharCode(b); i += 1; }
    else if (b >= 0xc2 && b < 0xe0) { cp = ((b & 31) << 6) | (bytes[i + 1] & 63); out += String.fromCharCode(cp); i += 2; }
    else if (b >= 0xe0 && b < 0xf0) { cp = ((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63); out += String.fromCharCode(cp); i += 3; }
    else if (b >= 0xf0 && b < 0xf5) { cp = ((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63); cp -= 0x10000; out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); i += 4; }
    else { out += "�"; i += 1; }
  }
  return out;
}
function strToBytes(str) { var out = []; for (var i = 0; i < str.length; i++) out.push(str.charCodeAt(i) & 0xff); return out; }
function bytesToStr(bytes) { var out = ""; for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]); return out; }
// ---------- 与页面 encryptByAES / decryptByAES 等价的高层封装 ----------
var FEE_KEY = strToBytes("043AOQGK6ykklyZA");
function aesEnc(text) { // AES-128-CBC + PKCS7 -> base64 -> base64
  var data = utf8Encode(text), pad = 16 - (data.length % 16), i;
  for (i = 0; i < pad; i++) data.push(pad);
  var b1 = b64Encode(aesCbcEncrypt(FEE_KEY, data));
  return b64Encode(strToBytes(b1));
}
function aesDec(nestedB64) { // 双层 base64 -> AES 解密 -> JSON
  var ct = b64Decode(bytesToStr(b64Decode(nestedB64)));
  var pt = aesCbcDecrypt(FEE_KEY, ct);
  var pad = pt[pt.length - 1];
  if (pad >= 1 && pad <= 16) pt = pt.slice(0, pt.length - pad);
  return JSON.parse(utf8Decode(pt));
}
// ==== AES-END ====

// ---------- 话费会话抓取（touch.10086.cn 请求头里的 jsessionid-cmcc） ----------
function captureFeeSession() {
  try {
    var h = ($request && $request.headers) || {};
    var cookie = h["Cookie"] || h["cookie"] || h["COOKIE"] || "";
    var m = /(?:^|;\s*)jsessionid-cmcc=([^;]+)/.exec(String(cookie));
    if (m) {
      var val = m[1].trim();
      var old = parseJsonSafe(getData("cmcc_fee_session") || "") || {};
      setData(JSON.stringify({ value: val, at: Date.now() }), "cmcc_fee_session");
      if (old.value !== val) {
        log("话费会话 jsessionid-cmcc 已保存");
        notify("✅ 话费查询会话已保存", "", "jsessionid-cmcc 已抓到，可运行话费查询任务；失效后重新在 App 打开一次充值页即可。");
      }
    }
  } catch (e) { log("话费会话抓取异常: " + (e.message || e)); }
  $done({});
}
function loadFeeSession() {
  var raw = getData("cmcc_fee_session");
  if (!raw) return "";
  var o = parseJsonSafe(raw);
  if (o && o.value) return String(o.value);
  return String(raw);
}

// ---------- 话费查询（移植自原版 query_fee） ----------
function t16() { // 页面 time 参数：年月日不补零 + 时分秒补零 + 毫秒 3 位
  var d = new Date();
  function p(n) { return (n < 10 ? "0" : "") + n; }
  var ms = d.getMilliseconds();
  return "" + d.getFullYear() + (d.getMonth() + 1) + d.getDate() + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + (ms < 10 ? "00" : ms < 100 ? "0" : "") + ms;
}
async function queryFee(acc, sessionValue) {
  var token = aesEnc(acc.phone);
  var url = FEE_BASE + "/i/v1/fee/real/" + token + "?time=" + t16() + "&channel=11";
  var headers = {
    "user-agent": USER_AGENT,
    "payphoneno": token + acc.phone.substr(5, 2), // token + 手机号第 6-7 位
    "provcode": acc.province,
    "referer": FEE_BASE + "/i/reapp/v2.0/pages/recharge/recharge.html",
    "accept": "*/*",
    "Cookie": "jsessionid-cmcc=" + sessionValue
  };
  var r = await httpGet(url, headers, null);
  var body = parseJsonSafe(r.body);
  if (!body) throw new Error("接口响应非 JSON（HTTP " + r.status + "）");
  if (body.retCode !== "000000") {
    if (body.retCode === "500003") throw new Error("会话失效，请在 App 打开一次充值页");
    throw new Error("接口返回 " + body.retCode + ": " + (body.retMsg || ""));
  }
  return aesDec(body.data.outParam);
}

// ---------- 任务主流程：逐个号试查，汇总一条通知 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 移动话费查询", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sessionValue = loadFeeSession();
  if (!sessionValue) {
    notify("⚠️ 移动话费查询", "", "还没抓到话费会话（jsessionid-cmcc）：请在 App 打开一次充值页后重试。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      var fee = await queryFee(acc, sessionValue);
      sections.push("👤 " + tag + "\n话费余额: " + (fee.realBalanceFee != null ? fee.realBalanceFee : "?") + " 元\n实时话费: " + (fee.realFee != null ? fee.realFee : "?") + " 元");
      okCount++;
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ 查询失败: " + (e.message || e));
    }
  }
  notify(okCount === accounts.length ? "💰 移动话费余额" : "移动话费查询结果（" + okCount + "/" + accounts.length + "）", "", sections.join("\n"));
  $done();
}

// ---------- 入口 ----------
if (typeof $request !== "undefined" && $request) {
  captureFeeSession();
} else {
  cronMain();
}
