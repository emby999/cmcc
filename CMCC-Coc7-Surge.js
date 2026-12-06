// 中国移动「7日打卡分百万」自动打卡 + 天天夺宝（Quantumult X，独立脚本 v3（QX4 现换会话））
// 与签到有礼是两个活动：本脚本只做 coc web6 的 7 日打卡与同页「立即夺宝」抽奖，单独任务、单独通知。
// 夺宝链路取自活动页前端代码：分享任务（task/task）+1 次机会 -> templatePrize（夺宝活动号）抽奖，每日上限 2 次+分享 1 次。
// 身份复用签到脚本抓到的会话 Cookie（$prefs 里的 cmcc_sessions_v2）：
// 会话 -> getYDRZToken 现签 ext -> loginCheck（aurora 加密）换 User-Token -> 查打卡 -> templatePrize。
// 链路移植自 QLPublic 中国移动.py 的 coc7，加密已与参考实现逐字节核对。

const BASE = "https://wx.10086.cn";

const ACTIVITY_ID = "1021122301";

const CHANNEL_ID = "P00000109876";

const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";

const HTTP_TIMEOUT = 30;


// ================= Surge 兼容层：$prefs/$task/$notify → Surge 原生 API =================
const $prefs = {
  valueForKey: function (k) { try { return $persistentStore.read(k); } catch (e) { return null; } },
  setValueForKey: function (v, k) { try { return $persistentStore.write(v, k); } catch (e) { return false; } }
};
function $notify(t, s, b) { try { $notification.post(t, s || "", b || ""); } catch (e) {} }
const $task = {
  fetch: function (opts) {
    return new Promise(function (resolve, reject) {
      var o = { url: opts.url, headers: opts.headers || {} };
      if (opts.body != null) o.body = opts.body;
      if (opts.timeout) o.timeout = Math.max(5, Math.round(opts.timeout / 1000));
      var cb = function (error, response, data) {
        if (error) { reject(new Error(String(error))); return; }
        resolve({ statusCode: response ? response.status : 0, headers: response ? (response.headers || {}) : {}, body: data || "" });
      };
      if ((opts.method || "GET").toUpperCase() === "POST") $httpClient.post(o, cb); else $httpClient.get(o, cb);
    });
  }
};
// ================= 兼容层结束（以下为与 QX 版相同的业务逻辑） =================

function log(m) { console.log("[中国移动] " + m); }

function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }

function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }

function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }

function httpGet(url, headers) {
  return $task.fetch({ url: url, method: "GET", headers: headers || {}, timeout: HTTP_TIMEOUT }).then(function (resp) {
    return { status: resp.statusCode, headers: resp.headers || {}, body: resp.body };
  });
}

function httpPost(url, body, headers) {
  var h = Object.assign({ "Content-Type": "application/json;charset=UTF-8" }, headers || {});
  return $task.fetch({ url: url, method: "POST", headers: h, body: (typeof body === "string" ? body : JSON.stringify(body || {})), timeout: HTTP_TIMEOUT }).then(function (resp) {
    return { status: resp.statusCode, headers: resp.headers || {}, body: resp.body };
  });
}

function todayStr() {
  var d = new Date();
  var m = String(d.getMonth() + 1).padStart(2, "0");
  var day = String(d.getDate()).padStart(2, "0");
  return "" + d.getFullYear() + m + day;
}

function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }

function getSetCookie(headers) {
  if (!headers) return [];
  var v = headers["set-cookie"] || headers["Set-Cookie"] || headers["SET-COOKIE"] || "";
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v) return [v];
  return [];
}

function loadSessions() {
  try {
    var list = JSON.parse(getData("cmcc_sessions_v2") || "[]");
    if (Array.isArray(list)) return list.filter(function (s) { return s && s.name && s.value; });
  } catch (e) {}
  return [];
}

function extractNamedCookie(headers, want) {
  var cookies = getSetCookie(headers);
  for (var i = 0; i < cookies.length; i++) {
    var parts = String(cookies[i]).split(";");
    for (var j = 0; j < parts.length; j++) {
      var kv = parts[j].trim();
      var eq = kv.indexOf("=");
      if (eq > 0 && kv.slice(0, eq).trim() === want) return kv.slice(eq + 1).trim();
    }
  }
  var m = cookies.join(", ").match(new RegExp("(?:^|[,;\\s])" + want + "=([^;,\\s]+)"));
  return m ? m[1] : null;
}

async function runCoc7(session) {
  if (typeof BigInt === "undefined") return ["[7日打卡] 本机 JS 环境不支持 BigInt，跳过"];
  var extResp = await httpGet(BASE + "/qwhdhub/user/getYDRZToken?targetSourceId=056002", {
    "accept": "*/*",
    "origin": BASE,
    "referer": session.referer,
    "login-check": "1",
    "x-requested-with": "XMLHttpRequest",
    "user-agent": USER_AGENT,
    "cookie": session.sessionCookie.name + "=" + session.sessionCookie.value
  });
  var extObj = parseJsonSafe(extResp.body) || {};
  var ext = typeof extObj.data === "string" ? extObj.data : "";
  if (!ext) return ["[7日打卡] 拿不到 ext（" + (extObj.code || extResp.status || "?") + "），跳过"];
  var enc = cocEncrypt({ verifyType: 18, ext: ext });
  var loginHeaders = Object.assign({
    "accept": "application/json, text/plain, */*",
    "origin": COC_BASE,
    "referer": COC_BASE + "/coc/web6/dailyLoginEvent/index?pageId=2090341662452445184&channelId=P00000005743",
    "user-agent": USER_AGENT
  }, enc.headers);
  var loginResp = await httpPost(COC_BASE + "/coc/user/loginCheck", JSON.stringify(enc.body), loginHeaders);
  var tok = extractNamedCookie(loginResp.headers, "User-Token");
  if (!tok) return ["[7日打卡] User-Token 获取失败（HTTP " + loginResp.status + "）"];
  var h2 = {
    "accept": "application/json, text/plain, */*",
    "origin": COC_BASE,
    "referer": COC_BASE + "/coc/web6/dailyLoginEvent/index?pageId=2090341662452445184&channelId=P00000005743",
    "x-requested-with": "com.greenpoint.android.mc10086.activity",
    "user-agent": USER_AGENT,
    "cookie": "User-Token=" + tok
  };
  function dateListOf(respBody) {
    var o = parseJsonSafe(respBody) || {};
    var d = (o.data || {}).clockInDateList;
    return Array.isArray(d) ? d : [];
  }
  function containsToday(list) {
    var t1 = todayStr();
    var t2 = t1.slice(0, 4) + "-" + t1.slice(4, 6) + "-" + t1.slice(6, 8);
    return list.some(function (x) { var s = String(x); return s.indexOf(t1) >= 0 || s.indexOf(t2) >= 0; });
  }
  var q1 = await httpPost(COC_BASE + "/coc/activities/prize/consecutiveClockInQuery", COC7_ACTIVITY_BODY, h2);
  var info1 = (parseJsonSafe(q1.body) || {}).data || {};
  var days = dateListOf(q1.body);
  log("coc7 query: " + String(q1.body || "").slice(0, 300));
  var clockLines = [];
  var already = info1.todayClockIn === true || info1.todayClockIn === 1 || info1.todayClockIn === "1" || containsToday(days);
  if (already) {
    clockLines.push("[7日打卡] 今日已打卡（连签 " + (info1.consecutiveDays != null ? info1.consecutiveDays : days.length) + " 天）");
  } else {
    var pz = await httpPost(COC_BASE + "/coc/activities/prize/templatePrize", COC7_PRIZE_BODY, h2);
    var j2 = parseJsonSafe(pz.body) || {};
    log("coc7 prize: " + String(pz.body || "").slice(0, 300));
    if (String(j2.code) === "0") {
      var q2 = await httpPost(COC_BASE + "/coc/activities/prize/consecutiveClockInQuery", COC7_ACTIVITY_BODY, h2);
      var info2 = (parseJsonSafe(q2.body) || {}).data || {};
      var days2 = dateListOf(q2.body);
      clockLines.push("[7日打卡] 打卡成功（连签 " + (info2.consecutiveDays != null ? info2.consecutiveDays : days2.length) + " 天）");
    } else if (String(j2.code) === "1000006002") {
      clockLines.push("[7日打卡] 今日已打卡（服务端判重复打卡）");
    } else {
      clockLines.push("[7日打卡] 打卡失败: " + (j2.code || "?") + " " + (j2.msg || j2.message || ""));
    }
  }
  var tLines = await runTreasure(h2);
  return clockLines.concat(tLines);
}

// ---------------- 天天夺宝（同页抽奖，活动号/任务号取自活动页正式环境配置）
var TREASURE_ACTIVITY_BODY = '{"activityId":2125485811118845952}';
var TREASURE_TASK_BODY = '{"activityId":2125485811118845952,"taskId":2125493622409601024,"extParam":{"touchCode":"P00000001090"}}';
var TREASURE_PRIZE_BODY = '{"activityId":2125485811118845952,"touchCode":"P00000001090"}';
// [产品码, 奖品ID, 名称]（活动页奖品表）
var TREASURE_PRIZES = [
  ["130000011348", "2125498579342376960", "5元话费券"],
  ["130000011349", "2125500023245320192", "8.8元话费券"],
  ["130000011350", "2125500412184129536", "6.6元话费券"],
  ["130000011351", "2125500649058111488", "0.6元话费券"],
  ["130000011352", "2125500649058111488", "0.8元话费券"],
  ["130000011353", "2125500735773655040", "1.5元话费券"],
  ["130000011354", "2125500855579680768", "1GB流量券"],
  ["2610131533086708", "2125486356143644672", "小米取暖器"],
  ["2610131537596693", "2125486463267188736", "徕芬LF03吹风机"],
  ["2610131541596684", "2125486672440143872", "柏翠咖啡机"],
  ["2610131545366928", "2125486780325920768", "Apple Watch SE"],
  ["2610131547006478", "2125486933078548480", "AirPods Pro 3"],
  ["2610131549246636", "2125487197434351616", "影石Insta360 Go Ultra相机"],
  ["2610131551266312", "2125488582400253952", "马歇尔Acton3音响"],
  ["2610131552596897", "2125489200028368896", "大疆Osmo Pocket 4"],
  ["2610131557596162", "2125489390263861248", "MacBook Neo"],
  ["2610131556586083", "2125489519152746496", "华为Mate 90"],
  ["2610131559566702", "2125489638522892288", "华为Pura X View"],
  ["2610131602326598", "2125489775183527936", "尼康Z5 II相机"],
  ["2610131603596993", "2125490736866787328", "iPhone 18 Pro"],
  ["2611021445326404", "2125490341007081472", "音乐节门票"]
];
function treasurePrizeName(data) {
  if (!data || typeof data !== "object") return "";
  var direct = data.prizeName || data.name || data.title || data.awardName || "";
  if (direct) return String(direct);
  var s = "";
  try { s = JSON.stringify(data); } catch (e) {}
  for (var i = 0; i < TREASURE_PRIZES.length; i++) {
    if (s.indexOf(TREASURE_PRIZES[i][1]) !== -1 || s.indexOf(TREASURE_PRIZES[i][0]) !== -1) return TREASURE_PRIZES[i][2];
  }
  if (/谢谢|未中奖|再接再厉/.test(s)) return "未中奖";
  return "";
}
function drawNumOf(body) {
  var o = parseJsonSafe(body) || {};
  var d = o.data;
  if (typeof d === "number") return d;
  if (d && typeof d === "object") {
    var keys = ["drawNum", "num", "count", "remainNum", "surplusNum", "leftNum", "chanceNum", "dayNum"];
    for (var i = 0; i < keys.length; i++) if (typeof d[keys[i]] === "number") return d[keys[i]];
  }
  return null;
}
function sleep(ms) {
  return new Promise(function (res) { if (typeof setTimeout === "function") setTimeout(res, ms); else res(); });
}
async function runTreasure(h2) {
  var lines = [];
  try {
    var n0 = await httpPost(COC_BASE + "/coc/activities/prize/drawDayNum", TREASURE_ACTIVITY_BODY, h2);
    log("treasure drawDayNum(before): " + String(n0.body || "").slice(0, 300));
    var tk = await httpPost(COC_BASE + "/coc/activities/task/task", TREASURE_TASK_BODY, h2);
    var tkj = parseJsonSafe(tk.body) || {};
    log("treasure task: " + String(tk.body || "").slice(0, 300));
    var n1 = await httpPost(COC_BASE + "/coc/activities/prize/drawDayNum", TREASURE_ACTIVITY_BODY, h2);
    log("treasure drawDayNum(after task): " + String(n1.body || "").slice(0, 300));
    var remain = drawNumOf(n1.body);
    var wins = [];
    var attempts = 0;
    var lastErr = "";
    for (var i = 0; i < 3; i++) {
      if (remain !== null && remain <= 0) break;
      var dr = await httpPost(COC_BASE + "/coc/activities/prize/templatePrize", TREASURE_PRIZE_BODY, h2);
      var dj = parseJsonSafe(dr.body) || {};
      log("treasure draw " + (i + 1) + ": " + String(dr.body || "").slice(0, 300));
      if (String(dj.code) !== "0") { lastErr = (dj.code || "?") + " " + (dj.msg || dj.message || ""); break; }
      attempts++;
      var nm = treasurePrizeName(dj.data);
      wins.push(nm || "已抽奖（奖品见「我的奖品」）");
      if (remain !== null) remain--;
      await sleep(1200);
    }
    var shareNote = String(tkj.code) === "0" ? "分享任务已提交（+1次）" : "分享任务: " + (tkj.code || "?") + " " + (tkj.msg || tkj.message || "");
    if (attempts > 0) lines.push("[7日打卡] 夺宝 " + attempts + " 次: " + wins.join("、") + "（" + shareNote + "）");
    else lines.push("[7日打卡] 夺宝未抽成: " + (lastErr || "今日次数已用完") + "（" + shareNote + "）");
  } catch (e) {
    lines.push("[7日打卡] 夺宝异常: " + (e.message || e));
  }
  return lines;
}

var COC_BASE = "https://dev.coc.10086.cn";
var COC7_ACTIVITY_BODY = '{"activityId":2095709942208745472}';
var COC7_PRIZE_BODY = '{"activityId":2095709942208745472,"touchCode":"P00000001090"}';


function b64encode(bytes) {
  var tbl = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var out = "";
  for (var i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i], b1 = i + 1 < bytes.length ? bytes[i + 1] : 0, b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += tbl[b0 >> 2];
    out += tbl[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? tbl[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? tbl[b2 & 63] : "=";
  }
  return out;
}
function b64decode(str) {
  var tbl = {};
  var alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (var i = 0; i < alpha.length; i++) tbl[alpha[i]] = i;
  var bytes = [];
  var buf = 0, bits = 0;
  for (var j = 0; j < str.length; j++) {
    var c = str[j];
    if (c === "=") break;
    if (tbl[c] === undefined) continue;
    buf = (buf << 6) | tbl[c];
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((buf >> bits) & 0xff); }
  }
  return bytes;
}
function utf8Bytes(str) {
  var out = [];
  for (var i = 0; i < str.length; i++) {
    var code = str.charCodeAt(i);
    if (code < 0x80) out.push(code);
    else if (code < 0x800) { out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f)); }
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      var cp = 0x10000 + ((code - 0xd800) << 10) + (str.charCodeAt(++i) - 0xdc00);
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return out;
}

// ---------------- AES-128（仅加密，ECB）
var AES_SBOX = (function () {
  function mul(a, b) {
    var r = 0;
    while (b) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 0x80 ? 0x11b : 0); b >>= 1; }
    return r & 0xff;
  }
  function inv(a) {
    if (a === 0) return 0;
    for (var i = 1; i < 256; i++) if (mul(a, i) === 1) return i;
    return 0;
  }
  function rotl(x, n) { return ((x << n) | (x >> (8 - n))) & 0xff; }
  var s = [];
  for (var i = 0; i < 256; i++) {
    var v = inv(i);
    s.push((v ^ rotl(v, 1) ^ rotl(v, 2) ^ rotl(v, 3) ^ rotl(v, 4) ^ 0x63) & 0xff);
  }
  return s;
})();
function aesKeyExpand(keyBytes) {
  var rcon = [1, 2, 4, 8, 16, 32, 64, 128, 27, 54];
  var w = keyBytes.slice();
  for (var i = 4; i < 44; i++) {
    var t = w.slice((i - 1) * 4, i * 4);
    if (i % 4 === 0) {
      t = [AES_SBOX[t[1]] ^ rcon[i / 4 - 1], AES_SBOX[t[2]], AES_SBOX[t[3]], AES_SBOX[t[0]]];
    }
    for (var j = 0; j < 4; j++) w.push(w[(i - 4) * 4 + j] ^ t[j]);
  }
  return w;
}
function aesEncryptBlock(w, block) {
  function mul(a, b) {
    var r = 0;
    while (b) { if (b & 1) r ^= a; a = (a << 1) ^ (a & 0x80 ? 0x11b : 0); b >>= 1; }
    return r & 0xff;
  }
  var s = block.slice();
  function addRoundKey(round) { for (var i = 0; i < 16; i++) s[i] ^= w[round * 16 + i]; }
  addRoundKey(0);
  for (var round = 1; round <= 10; round++) {
    for (var i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
    var t = s.slice();
    // state 以列主序：s[col*4+row]；ShiftRows 按行移位
    for (var row = 0; row < 4; row++)
      for (var col = 0; col < 4; col++)
        s[col * 4 + row] = t[((col + row) % 4) * 4 + row];
    if (round < 10) {
      for (var c = 0; c < 4; c++) {
        var a0 = s[c * 4], a1 = s[c * 4 + 1], a2 = s[c * 4 + 2], a3 = s[c * 4 + 3];
        s[c * 4] = mul(a0, 2) ^ mul(a1, 3) ^ a2 ^ a3;
        s[c * 4 + 1] = a0 ^ mul(a1, 2) ^ mul(a2, 3) ^ a3;
        s[c * 4 + 2] = a0 ^ a1 ^ mul(a2, 2) ^ mul(a3, 3);
        s[c * 4 + 3] = mul(a0, 3) ^ a1 ^ a2 ^ mul(a3, 2);
      }
    }
    addRoundKey(round);
  }
  return s;
}
function aesEcbEncryptB64(keyStr, plainStr) {
  var keyBytes = utf8Bytes(keyStr);
  var data = utf8Bytes(plainStr);
  var pad = 16 - (data.length % 16);
  for (var i = 0; i < pad; i++) data.push(pad);
  var w = aesKeyExpand(keyBytes);
  var out = [];
  for (var off = 0; off < data.length; off += 16) {
    var enc = aesEncryptBlock(w, data.slice(off, off + 16));
    for (var j = 0; j < 16; j++) out.push(enc[j]);
  }
  return b64encode(out);
}

// ---------------- RSA PKCS#1 v1.5（公钥来自 QL 脚本的 COC_RSA_PUB_B64）
var COC_RSA_PUB_B64 =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0a66eNBd/ioaGnEM2AV+ctQX8VYt6dszzI8zOv26Kc1A7ex/" +
  "cu/txmbB6WrU5ARoTeS0gk3KS21e/xP1BR1FUqL/+YJ4v8gpFY21/2gWuEPVBoHEd34FMpDRuiQkpmrvuuRF+QJQIg5ASE" +
  "Bpwz4n15ltl7Fd4E+NLp/JRJxzNR55ZeVLLFaucWYe8FIvX5BKx8i+sJWZYDoxTbjrBTy2CZDZObT+PxhOBXsCkolsG8Ux" +
  "+tIAoU+UAVSQ0qT62z/sHPVPngHAqmLP/sF3IM6Mrub7BqhwJe3rvddqrw+Q2Jg8upZ/oUlZvXtQZCxJXtg0eJVdKTmnE6" +
  "hD+/M99ukEoQIDAQAB";
function derRead(buf, i) {
  var ln = buf[i + 1];
  var hdr = 2;
  if (ln & 0x80) {
    var n = ln & 0x7f;
    ln = 0;
    for (var k = 0; k < n; k++) ln = ln * 256 + buf[i + 2 + k];
    hdr = 2 + n;
  }
  return { start: i + hdr, end: i + hdr + ln, next: i + hdr + ln };
}
function rsaModulusExponent() {
  var der = b64decode(COC_RSA_PUB_B64);
  var r0 = derRead(der, 0);              // SEQUENCE
  var r1 = derRead(der, r0.start);       // SEQUENCE (alg id)
  var r2 = derRead(der, r1.next);        // BIT STRING
  var r3 = derRead(der, r2.start + 1);   // SEQUENCE (RSAPublicKey)，跳过 BIT STRING 的 0x00
  var r4 = derRead(der, r3.start);       // INTEGER n
  var r5 = derRead(der, r4.next);        // INTEGER e
  function toBigInt(bytes) {
    var v = 0n;
    for (var i = 0; i < bytes.length; i++) v = v * 256n + BigInt(bytes[i]);
    return v;
  }
  return {
    n: toBigInt(der.slice(r4.start, r4.end)),
    e: toBigInt(der.slice(r5.start, r5.end)),
    k: r4.end - r4.start - (der[r4.start] === 0 ? 1 : 0)
  };
}
function modexp(base, exp, mod) {
  var result = 1n;
  base = base % mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    exp >>= 1n;
    base = (base * base) % mod;
  }
  return result;
}
function rsaEncryptB64(msgStr, psOverride) {
  var ne = rsaModulusExponent();
  var k = 256;
  var msg = utf8Bytes(msgStr);
  var psLen = k - msg.length - 3;
  var block = [0, 2];
  for (var i = 0; i < psLen; i++) {
    var b = psOverride ? psOverride[i] : 0;
    while (!psOverride && b === 0) b = Math.floor(Math.random() * 256);
    block.push(b);
  }
  block.push(0);
  for (var j = 0; j < msg.length; j++) block.push(msg[j]);
  var m = 0n;
  for (var t = 0; t < block.length; t++) m = m * 256n + BigInt(block[t]);
  var c = modexp(m, ne.e, ne.n);
  var out = [];
  var hex = c.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  for (var p = 0; p < hex.length; p += 2) out.push(parseInt(hex.substr(p, 2), 16));
  while (out.length < k) out.unshift(0);
  return b64encode(out);
}

var COC_EN_VERSION = "1486234121417629696";
function cocEncrypt(obj) {
  var key = "";
  var hex = "0123456789abcdef";
  for (var i = 0; i < 16; i++) key += hex[Math.floor(Math.random() * 16)];
  var plain = JSON.stringify(obj);
  var body = { cocEnContent: aesEcbEncryptB64(key, plain) };
  var headers = {
    "Coc-En-Version": COC_EN_VERSION,
    "coc-aurora": rsaEncryptB64(key),
    "coc-aurora-v": "2"
  };
  return { body: body, headers: headers };
}




// ---- QX4 现换会话（票据/JWT）----
const SSO_LOGIN = BASE + "/qwhdsso/login";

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

function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }

function ticketPool() {
  try {
    var p = JSON.parse(getData("cmcc_tickets") || "[]");
    if (Array.isArray(p)) return p.map(function (t) { return t && t.cookie; }).filter(Boolean);
  } catch (e) {}
  return [];
}
function savedTicketFor(phone) { return getData("cmcc_ticket_" + String(phone).slice(-4)) || ""; }
function saveTicketFor(phone, ticket) { if (ticket) setData(ticket, "cmcc_ticket_" + String(phone).slice(-4)); }

function jwtKey(phone) { return "cmcc_jwt_" + String(phone).slice(-4); }

function loadJwt(phone) {
  try {
    var d = JSON.parse(getData(jwtKey(phone)) || "null");
    if (d && d.phone === phone && d.jwt && (Date.now() - (d.saved_at || 0) < 30 * 86400 * 1000)) return d.jwt;
  } catch (e) {}
  return null;
}

function saveJwt(phone, jwt) {
  if (!jwt) return;
  try {
    var old = JSON.parse(getData(jwtKey(phone)) || "{}");
    var first = (old.phone === phone && old.first_seen) ? old.first_seen : Date.now();
    setData(JSON.stringify({ jwt: jwt, phone: phone, first_seen: first, saved_at: Date.now() }), jwtKey(phone));
  } catch (e) {}
}

function getSetCookie(headers) {
  if (!headers) return [];
  var v = headers["set-cookie"] || headers["Set-Cookie"] || headers["SET-COOKIE"] || "";
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v) return [v];
  return [];
}

function extractSessionToken(headers) {
  var cookies = getSetCookie(headers);
  for (var i = 0; i < cookies.length; i++) {
    var parts = String(cookies[i]).split(";");
    for (var j = 0; j < parts.length; j++) {
      var kv = parts[j].trim();
      var eq = kv.indexOf("=");
      if (eq > 0) {
        var name = kv.slice(0, eq).trim();
        var val = kv.slice(eq + 1).trim();
        if (/SESSION_TOKEN$/i.test(name) && val) return { name: name, value: val };
      }
    }
  }
  var m = cookies.join(", ").match(/([A-Za-z0-9_]*SESSION_TOKEN)=([^;,\s]+)/i);
  if (m) return { name: m[1], value: m[2] };
  return null;
}

async function mintSession(acc) {
  var actUrl = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
  var loginResp = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(actUrl), { "User-Agent": USER_AGENT });
  var m = /loginPath\s*=\s*'([^']+)'/.exec(loginResp.body || "");
  if (!m) throw new Error("SSO 登录页未返回 sid");
  var postUrl = BASE + "/qwhdsso" + m[1];
  var jwt = loadJwt(acc.phone);
  var ticketSet = [];
  function addTicket(t) { if (t && ticketSet.indexOf(t) === -1) ticketSet.push(t); }
  addTicket(acc.ticket);
  addTicket(savedTicketFor(acc.phone));
  var attempts = [];
  if (jwt) ticketSet.forEach(function (t) { attempts.push([jwt, t]); });
  ticketSet.forEach(function (t) { attempts.push(["", t]); });
  if (jwt) attempts.push([jwt, ""]);
  if (!attempts.length) throw new Error("该号未绑定票据：用这个号登录 App，打开一次签到页完成绑定");
  var data = null, lastMsg = "";
  for (var a = 0; a < attempts.length; a++) {
    var body = {
      provinceCode: acc.province, cityCode: acc.city,
      userCheckId: parseInt(acc.phone, 10).toString(16),
      carrierOperator: "002", appVersionCode: "12.5.4",
      took: 120 + Math.floor(Math.random() * 780),
      jwtToken: attempts[a][0], token: attempts[a][1]
    };
    var r = await httpPost(postUrl, body, { "User-Agent": "leadeon/chinamobile/1.0" });
    log("sso post status=" + r.status + " body=" + String(r.body || "").slice(0, 200));
    var j = parseJsonSafe(r.body) || {};
    if (j.code === "SUCCESS" && j.data) { data = j.data; if (attempts[a][1]) saveTicketFor(acc.phone, attempts[a][1]); break; }
    lastMsg = (j.code || "?") + " " + (j.msg || j.message || "");
  }
  if (!data) throw new Error("appTokenLogin 失败: " + lastMsg);
  if (data.jwt) saveJwt(acc.phone, data.jwt);
  var ticket = savedTicketFor(acc.phone) || ticketSet[0] || "";
  var page = data.url || actUrl;
  var tok = null;
  var variants = [{ jwtToken: loadJwt(acc.phone) || "", token: "" }, { jwtToken: "", token: ticket }, { jwtToken: loadJwt(acc.phone) || "", token: ticket }];
  for (var v = 0; v < variants.length && !tok; v++) {
    if (!variants[v].jwtToken && !variants[v].token) continue;
    var vb = { provinceCode: acc.province, cityCode: acc.city, activityId: ACTIVITY_ID, appVersionCode: "12.5.4", userCheckId: "" };
    vb.jwtToken = variants[v].jwtToken; vb.token = variants[v].token;
    var vr = await httpPost(BASE + "/qwhdhub/user/appTokenLogin", vb, { "User-Agent": "leadeon/chinamobile/1.0", "Origin": BASE, "login-check": "1", "X-Requested-With": "com.greenpoint.android.mc10086.activity", "Referer": page });
    tok = extractSessionToken(vr.headers);
    log("user/appTokenLogin variant " + v + " status=" + vr.status + " tok=" + (tok ? tok.name : "none") + " body=" + String(vr.body || "").slice(0, 120));
  }
  if (!tok) {
    var pr = await httpGet(page, { "User-Agent": USER_AGENT, "Referer": BASE + "/" });
    tok = extractSessionToken(pr.headers);
    log("page GET tok=" + (tok ? tok.name : "none"));
  }
  if (!tok) throw new Error("未取得活动会话令牌");
  return { sessionCookie: tok, referer: page };
}

// ------------------------------------------------------------ 入口
function coc7Ok(lines) {
  if (!lines || !lines.length) return false;
  var joined = lines.join(" ");
  return joined.indexOf("拿不到 ext") === -1 && joined.indexOf("User-Token 获取失败") === -1;
}

async function main() {
  var arg = parseArgument();
  var sections = [];
  var allOk = true;
  var didWork = false;
  var sessions = loadSessions();
  var usedSessions = {};
  for (var i = 1; i <= 4; i++) {
    var phone = String(arg["phone" + i] || (i === 1 ? arg.phonenumber : "") || "").trim();
    if (!/^1\d{10}$/.test(phone)) continue;
    didWork = true;
    var rawCk = String(arg["ck" + i] || "").trim();
    var acc = {
      phone: phone,
      ticket: (rawCk.indexOf("ticketID") !== -1 || rawCk.indexOf("JSESSIONID") !== -1) ? rawCk : savedTicketFor(phone),
      province: String(arg.province || "731"), city: String(arg.city || "0731")
    };
    var lines = null, lastFail = "";
    // 先走本号票据/JWT 现换会话（与签到定版同一条路）
    if (loadJwt(phone) || acc.ticket) {
      try {
        var session = await mintSession(acc);
        var r = await runCoc7(session);
        if (coc7Ok(r)) lines = r; else lastFail = r.join(" ");
      } catch (e) { lastFail = (e.message || String(e)); }
    }
    // 换不动就用抓到的签到页会话逐个试（用过的会话不再重复用，按抓取顺序一一对应）
    if (!lines) {
      for (var s2 = 0; s2 < sessions.length && !lines; s2++) {
        if (usedSessions[s2]) continue;
        var sess = { sessionCookie: { name: sessions[s2].name, value: sessions[s2].value }, referer: BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID };
        try {
          var r2 = await runCoc7(sess);
          if (coc7Ok(r2)) { lines = r2; usedSessions[s2] = true; }
          else lastFail = r2.join(" ");
        } catch (e) { lastFail = (e.message || String(e)); }
      }
    }
    if (lines) {
      var tag = phoneTag(phone);
      lines.forEach(function (c) { sections.push("👤 " + tag + "\n" + c.replace("[7日打卡] ", "")); });
    } else {
      allOk = false;
      sections.push("👤 " + phoneTag(phone) + "\n❌ " + (lastFail || "无可用凭证：先用这个号登录 App 打开一次签到页"));
    }
  }
  if (!didWork) {
    notify("7日打卡 ❌ 未配置账号", "", "先在 BoxJS 填手机号，并逐号打开一次签到页抓会话。");
    $done(); return;
  }
  notify("7日打卡 " + (allOk ? "✅ 完成" : "❌ 有失败"), "", sections.join("\n\n"));
  $done();
}

if (typeof $request !== "undefined" && $request) { $done({}); } else { main(); }
