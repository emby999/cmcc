// 中国移动 App「签到有礼」自动签到（Quantumult X 版 v3，BoxJS + 抓取自动填充）
// v3（2026-12-07 重写）：只走签到页会话路线——
//   抓取：打开 App 签到页时拦截 markstatus 响应，从请求头取 QWHD_SESSION_TOKEN，
//         从响应体识别手机号，自动填入 BoxJS phone1~4 的空位，会话按号码存下。
//         手机号和会话都不用手填，4 个分身各打开一次签到页就齐了。
//   签到：定时/手动任务按 BoxJS phone1~phone4 逐个跑 markstatus -> domark -> taskAward。
//   会话只有 30 分钟：过期后重新打开 App 签到页再抓一次。
//   已删：JWT 缓存/续期、票据池、appTokenLogin 换会话、保活——服务端 2026-10-22 起
//   不再支持 JWT 免票据续期，App 打开签到页也不调 appTokenLogin，那条路已死。
//   本脚本只与 wx.10086.cn 通信，凭证只存本机（QX $prefs / BoxJS）。

const BASE = "https://wx.10086.cn";
const API_MARK = BASE + "/qwhdhub/api/mark";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const ACTIVITY_ID = "1021122301";
const CHANNEL_ID = "P00000109876";
const HTTP_TIMEOUT = 30;
const SESSION_TTL_MS = 30 * 60 * 1000; // 签到页会话约 30 分钟有效

function log(m) { console.log("[中国移动] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }

const BOXJS_APP_ID = "CMCC.checkin";
function boxStoreKeys() {
  var keys = ["@boxjs." + BOXJS_APP_ID, "@boxjs.rl_" + BOXJS_APP_ID];
  try {
    if (typeof $prefs.allKeys === "function") {
      $prefs.allKeys().forEach(function (k) { if (String(k).indexOf(BOXJS_APP_ID) !== -1 && keys.indexOf(k) === -1) keys.push(k); });
    }
  } catch (e) {}
  return keys;
}
function boxStores() {
  var stores = [];
  boxStoreKeys().forEach(function (k) {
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
  ["phone1", "phone2", "phone3", "phone4"].forEach(function (k) {
    var v = boxGet(k);
    if (v != null && v !== "") obj[k] = typeof v === "string" ? v : String(v);
  });
  return obj;
}

// 把手机号自动填入 BoxJS 第一个空位（phone1~phone4），已在位则返回原位号，
// 4 个位都满了返回 0。写入时顶层与已有的 datas/data/settings 嵌套层都写一份。
function boxSetPhone(phone) {
  var keys = boxStoreKeys();
  var targetKey = null, targetObj = null;
  for (var i = 0; i < keys.length; i++) {
    try {
      var raw = $prefs.valueForKey(keys[i]);
      if (raw) { var o = JSON.parse(raw); if (o && typeof o === "object") { targetKey = keys[i]; targetObj = o; break; } }
    } catch (e) {}
  }
  if (!targetObj) { targetKey = keys[0]; targetObj = {}; }
  function readPhones(o) {
    var list = [];
    for (var n = 1; n <= 4; n++) {
      var v = o["phone" + n];
      if (v == null || v === "") {
        var pools = [o.datas, o.data, o.settings];
        for (var p = 0; p < pools.length; p++) { if (pools[p] && pools[p]["phone" + n]) { v = pools[p]["phone" + n]; break; } }
      }
      list.push(v ? String(v).trim() : "");
    }
    return list;
  }
  var phones = readPhones(targetObj);
  for (var s = 0; s < 4; s++) { if (phones[s] === phone) return s + 1; }
  for (var t = 0; t < 4; t++) {
    if (!phones[t]) {
      targetObj["phone" + (t + 1)] = phone;
      var pools = [targetObj.datas, targetObj.data, targetObj.settings];
      for (var p = 0; p < pools.length; p++) { if (pools[p] && typeof pools[p] === "object") pools[p]["phone" + (t + 1)] = phone; }
      setData(JSON.stringify(targetObj), targetKey);
      return t + 1;
    }
  }
  return 0;
}

// ------------------------------------------------------------ 抓取模式
// script-response-body on markstatus：请求头里的 Cookie 带 QWHD_SESSION_TOKEN，
// 响应体里带当前登录号（明文或打码），两者一对上就按号码存会话。
function captureSessionByPhone() {
  try {
    var headers = ($request && $request.headers) || {};
    var cookie = headers["Cookie"] || headers["cookie"] || headers["COOKIE"] || "";
    var token = null;
    if (cookie) {
      var pairs = String(cookie).split(";");
      for (var i = 0; i < pairs.length; i++) {
        var kv = pairs[i].trim();
        var eq = kv.indexOf("=");
        if (eq > 0) {
          var name = kv.slice(0, eq).trim();
          var val = kv.slice(eq + 1).trim();
          if (/SESSION_TOKEN$/i.test(name) && val) { token = { name: name, value: val }; break; }
        }
      }
    }
    if (!token) { log("markstatus 请求无 SESSION_TOKEN"); $done({}); return; }

    var body = "";
    try { body = String(($response && $response.body) || ""); } catch (e) {}
    var arg = parseArgument();
    var known = [];
    for (var n = 1; n <= 4; n++) {
      var p = String(arg["phone" + n] || "").trim();
      if (/^1\d{10}$/.test(p)) known.push(p);
    }
    var phone = "";
    for (var a = 0; a < known.length && !phone; a++) { if (body.indexOf(known[a]) !== -1) phone = known[a]; }
    if (!phone) {
      var ms = body.match(/1\d{2}\*+\d{4}/g) || [];
      for (var b = 0; b < ms.length && !phone; b++) {
        var head = ms[b].slice(0, 3), tail = ms[b].slice(-4);
        for (var c = 0; c < known.length; c++) {
          if (known[c].slice(0, 3) === head && known[c].slice(-4) === tail) { phone = known[c]; break; }
        }
      }
    }
    if (!phone) {
      var full = body.match(/(?:^|[^0-9])1\d{10}(?:[^0-9]|$)/g) || [];
      if (full.length) {
        var m2 = full[0].match(/1\d{10}/);
        if (m2) phone = m2[0];
      }
    }
    if (!phone) { log("markstatus 响应里没识别到号码"); $done({}); return; }

    var slot = boxSetPhone(phone);
    var key = "cmcc_session_" + phone.slice(-4);
    var old = null;
    try { old = JSON.parse(getData(key) || "null"); } catch (e) {}
    var changed = !old || old.value !== token.value;
    setData(JSON.stringify({ name: token.name, value: token.value, phone: phone, saved_at: Date.now() }), key);
    var sub = "手机尾号 " + phone.slice(-4);
    if (slot > 0 && changed) sub += " · 已自动填入 phone" + slot;
    else if (slot > 0) sub += " · phone" + slot;
    if (changed) {
      notify("✅ 移动签到会话已保存", sub, "30 分钟内跑签到任务有效。换下一个分身打开签到页，可继续存下一个号。");
      log("会话已保存（尾号 " + phone.slice(-4) + "，phone" + slot + "）");
    } else {
      log("会话未变化（尾号 " + phone.slice(-4) + "），刷新时间");
    }
  } catch (e) { log("会话抓取异常: " + (e.message || e)); }
  $done({});
}

// ------------------------------------------------------------ 网络与签到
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
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function fmtTime(ts) {
  var d = new Date(ts);
  var hh = String(d.getHours()).padStart(2, "0");
  var mm = String(d.getMinutes()).padStart(2, "0");
  return hh + ":" + mm;
}

function loadSession(phone) {
  try {
    var d = JSON.parse(getData("cmcc_session_" + String(phone).slice(-4)) || "null");
    if (d && d.name && d.value && d.saved_at) return d;
  } catch (e) {}
  return null;
}

function apiHeaders(referer, sc) {
  var h = {
    "accept": "*/*",
    "content-type": "application/json;charset=UTF-8",
    "origin": BASE,
    "referer": referer,
    "login-check": "1",
    "x-requested-with": "XMLHttpRequest",
    "user-agent": USER_AGENT,
    "accept-language": "zh-CN,zh-Hans;q=0.9"
  };
  if (sc) h["cookie"] = sc.name + "=" + sc.value;
  return h;
}

function refererUrl() {
  return BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
}

async function queryMarkstatus(session) {
  var r = await httpPost(API_MARK + "/mark31/markstatus", "{}", apiHeaders(session.referer, session.sessionCookie));
  var resp = parseJsonSafe(r.body) || {};
  if (resp.code !== "SUCCESS") throw new Error("markstatus 失败: " + (resp.code || "?") + " " + (resp.msg || ""));
  return resp.data || {};
}
async function doMark(session, date) {
  var r = await httpPost(API_MARK + "/mark31/domark", JSON.stringify({ date: date }), apiHeaders(session.referer, session.sessionCookie));
  return parseJsonSafe(r.body) || {};
}
function parsePrize(mr) {
  var prize = ((mr.data || {}).markPrize) || null;
  if (!prize) return "";
  var parts = [prize.name || ""];
  if (prize.prizeValue) parts.push(prize.prizeValue + (prize.prizeCategory === "FLOW" ? "MB" : "元"));
  return parts.filter(Boolean).join(" ");
}
async function claimTaskAwards(session, statusData) {
  var results = [];
  var names = {};
  [statusData.taskAwardChance || [], statusData.accumulateTaskInfo || [], statusData.myTaskInfo || []].forEach(function (pool) {
    (pool || []).forEach(function (t) {
      var tid = t && t.id;
      if (!tid || names[tid]) return;
      var nm = ((t.prize || {}).name) || t.lotteryText || t.prizeAlertText || "";
      if (nm) names[tid] = nm;
    });
  });
  var chances = statusData.taskAwardChance || [];
  for (var i = 0; i < chances.length; i++) {
    var task = chances[i];
    var tid = task && task.id;
    if (!tid) continue;
    var label = "任务" + tid;
    var bits = [];
    if (task.taskType === "accumulate" && task.num) bits.push("累计" + task.num + "签");
    if (names[tid]) bits.push(names[tid]);
    if (bits.length) label += "（" + bits.join("·") + "）";
    try {
      var r = await httpPost(API_MARK + "/mark31/taskAward/" + tid, "{}", apiHeaders(session.referer, session.sessionCookie));
      var resp = parseJsonSafe(r.body) || {};
      var d = resp.data || {};
      if (d && typeof d === "object" && d.prizeName) {
        var unit = { FLOW: "MB", FEE: "元" }[d.prizeCategory] || "";
        results.push(label + " 领到: " + d.prizeName + (d.prizeValue ? "（" + d.prizeValue + unit + "）" : ""));
      } else {
        results.push(label + ": " + (resp.status || resp.code || "?") + " " + (resp.msg || ""));
      }
    } catch (e) { results.push(label + " 领取失败: " + e.message); }
    await sleep(1000 + Math.random() * 1000);
  }
  return results;
}

async function runWithSession(session) {
  var lines = [];
  var today = todayStr();
  var statusData = await queryMarkstatus(session);
  var userinfo = statusData.userinfo || {};
  var accDays = userinfo.accumulateTimes != null ? userinfo.accumulateTimes : "?";
  var signedToday = (statusData.markstatus || []).some(function (d) { return d.date === today && d.status === "1"; });
  var ok = true;
  if (signedToday) {
    lines.push("今日已签到（累计 " + accDays + " 天）");
  } else {
    var result = await doMark(session, today);
    var code = result.code, msg = result.msg || "", status = result.status || "";
    log("domark: code=" + code + " status=" + status + " msg=" + msg);
    if (code === "SUCCESS" || msg.indexOf("已签") >= 0 || status === "HAVE_MARKED") {
      var prize = parsePrize(result);
      try {
        var nd = await queryMarkstatus(session);
        accDays = ((nd.userinfo || {}).accumulateTimes != null) ? nd.userinfo.accumulateTimes : accDays;
        statusData = nd;
      } catch (e) {}
      if (status === "HAVE_MARKED") {
        lines.push("今日已签到过（服务端幂等），累计 " + accDays + " 天");
      } else {
        lines.push("签到成功！累计 " + accDays + " 天");
        if (prize) lines.push("获得奖品: " + prize);
        else if (status === "PRIZE_NO_CONFIG") lines.push("今日无单日奖品");
      }
    } else {
      lines.push("签到失败: " + code + " / " + status + " / " + msg);
      ok = false;
    }
  }
  if (statusData) {
    try {
      var latest = signedToday ? statusData : await queryMarkstatus(session);
      var chances = latest.taskAwardChance || [];
      if (chances.length) {
        var claims = await claimTaskAwards(session, latest);
        claims.forEach(function (c) { lines.push("[领奖] " + c); });
      }
    } catch (e) { lines.push("[领奖] 尝试失败: " + e.message); }
  }
  return { ok: ok, lines: lines };
}

// ------------------------------------------------------------ 定时模式
async function cronMain() {
  var arg = parseArgument();
  var sections = [];
  var allOk = true;
  var didWork = false;

  var phones = [];
  for (var i = 1; i <= 4; i++) {
    var phone = String(arg["phone" + i] || "").trim();
    if (!phone) continue;
    if (!/^1\d{10}$/.test(phone)) { sections.push("👤 " + phone + "\n手机号格式不对"); allOk = false; continue; }
    phones.push(phone);
  }
  if (!phones.length) {
    notify("中国移动 ❌ 未配置账号", "", "打开各分身的移动 App 签到页一次，会话和手机号会自动存下，再跑签到。");
    $done(); return;
  }

  for (var j = 0; j < phones.length; j++) {
    var phone = phones[j];
    var tag = phoneTag(phone);
    var sess = loadSession(phone);
    if (!sess) {
      allOk = false; didWork = true;
      sections.push("👤 " + tag + "\n❌ 没抓到会话：打开这个号的 App 签到页一次");
      continue;
    }
    if (Date.now() - sess.saved_at > SESSION_TTL_MS) {
      allOk = false; didWork = true;
      sections.push("👤 " + tag + "\n❌ 会话已过期（抓于 " + fmtTime(sess.saved_at) + "）：重新打开 App 签到页");
      continue;
    }
    try {
      var res = await runWithSession({ sessionCookie: { name: sess.name, value: sess.value }, referer: refererUrl() });
      if (!res.ok) allOk = false;
      sections.push("👤 " + tag + "\n" + res.lines.join("\n"));
      didWork = true;
    } catch (e) {
      allOk = false; didWork = true;
      sections.push("👤 " + tag + "\n❌ 签到失败: " + (e.message || e));
      log("[" + tag + "] 失败: " + (e.message || e));
    }
  }

  if (!didWork && !sections.length) { $done(); return; }
  notify("中国移动签到 " + (allOk ? "✅ 完成" : "❌ 有失败"), "", sections.join("\n\n"));
  $done();
}

// ------------------------------------------------------------ 入口
if (typeof $response !== "undefined" && $response && typeof $request !== "undefined" && $request) {
  captureSessionByPhone();
} else if (typeof $request !== "undefined" && $request) {
  $done({});
} else {
  cronMain();
}
