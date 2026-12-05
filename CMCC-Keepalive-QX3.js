// 中国移动 App「签到有礼」自动签到（Quantumult X 版 v3，变量走 BoxJS）
// v3（2026-12-05）：新增「7日打卡分百万」（coc web6）自动打卡，与签到有礼同会话一起跑；加密为纯 JS 实现，已与开源参考逐字节核对。
// v2（2026-12-05 实测修正）：当前 App 版本进签到页不再发 appTokenLogin，改为直接抓 mark 接口请求头里的
// QWHD_SESSION_TOKEN 会话 Cookie 签到（路线 A）；原手机号 + ck 的 SSO 链保留为路线 B 兜底。
// 两种运行方式共用本文件：
// 1) 抓取（rewrite_local，script-request-body）：打开 App 签到页时拦截 appTokenLogin 请求体，
//    按手机号把 ck + provinceCode/cityCode 存到 $prefs，存完立即放行。抓完可在 QX 里关掉这条重写。
// 2) 签到（task_local 定时/手动）：从 BoxJS 读 phone1~phone4（最多 4 个号）逐个签到 + 领奖励，结果通知。
//    ck 优先用 BoxJS 里手填的 ckN，没有就用抓取存下的。
// 保活版是同文件改 SCRIPT_MODE 的另一份（CMCC-Keepalive-QX.js），每小时跑一次重置 ck 的约 2 小时过期计时。
// 接口链路（2026-11 实测）：SSO login 取 sid -> appTokenLogin（ck 或缓存 jwt）-> 活动页 QWHD_SESSION_TOKEN
// -> markstatus -> domark -> taskAward。本脚本只与 wx.10086.cn 通信，凭证只存本机（QX $prefs / BoxJS）。

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const API_MARK = BASE + "/qwhdhub/api/mark";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const ACTIVITY_ID = "1021122301";
const CHANNEL_ID = "P00000109876";
const HTTP_TIMEOUT = 30;
const SCRIPT_MODE = "keepalive";

function log(m) { console.log("[中国移动] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }

const BOXJS_APP_ID = "CMCC.checkin";
function boxRaw() {
  try {
    var raw = $prefs.valueForKey("@boxjs." + BOXJS_APP_ID);
    if (raw) { var o = JSON.parse(raw); if (o && typeof o === "object") return o; }
  } catch (e) {}
  return null;
}
function boxGet(key) {
  var o = boxRaw();
  if (o) {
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

// ------------------------------------------------------------ 抓取模式
function captureSessionCookie() {
  try {
    var headers = ($request && $request.headers) || {};
    var cookie = headers["Cookie"] || headers["cookie"] || headers["COOKIE"] || "";
    if (!cookie) { log("mark 请求无 Cookie 头"); return; }
    var pairs = String(cookie).split(";");
    var found = null;
    for (var i = 0; i < pairs.length; i++) {
      var kv = pairs[i].trim();
      var eq = kv.indexOf("=");
      if (eq > 0) {
        var name = kv.slice(0, eq).trim();
        var val = kv.slice(eq + 1).trim();
        if (/SESSION_TOKEN$/i.test(name) && val) { found = { name: name, value: val }; break; }
      }
    }
    if (!found) { log("mark 请求 Cookie 里没有 SESSION_TOKEN"); return; }
    var list = loadSessions();
    var idx = -1;
    for (var j = 0; j < list.length; j++) { if (list[j].value === found.value) { idx = j; break; } }
    if (idx >= 0) {
      list[idx].saved_at = Date.now();
      saveSessions(list);
      log("会话已在册（第 " + (idx + 1) + " 个），刷新时间");
    } else {
      list.push({ name: found.name, value: found.value, saved_at: Date.now() });
      while (list.length > 4) list.shift();
      saveSessions(list);
      notify("✅ 移动签到会话已保存", "第 " + list.length + " 个账号", "签到页的登录会话已抓到。换号登录后再打开一次签到页，可继续存下一个（最多 4 个）。");
      log("新会话已保存，当前共 " + list.length + " 个");
    }
  } catch (e) { log("会话抓取异常: " + (e.message || e)); }
  $done({});
}

function captureMain() {
  var url = "";
  try { url = String(($request && $request.url) || ""); } catch (e) {}
  if (url.indexOf("/qwhdhub/api/mark/") >= 0) { captureSessionCookie(); return; }
  try {
    var body = "";
    try { if (typeof $request !== "undefined" && $request.body) body = $request.body; } catch (e) {}
    if (!body) { notify("⚠️ 中国移动抓取已触发", "", "但没读到请求体（body 为空）。把这条通知截图发我。"); $done({}); return; }
    var obj = null;
    try { obj = JSON.parse(body); } catch (e) {}
    if (!obj || !obj.token || !obj.userCheckId) { notify("⚠️ 中国移动抓取已触发", "", "请求体字段不对：" + (obj ? Object.keys(obj).join(",") : "不是 JSON，长度 " + body.length) + "。把这条通知截图发我。"); $done({}); return; }
    var phone = "";
    try { phone = String(parseInt(String(obj.userCheckId), 16)); } catch (e) {}
    if (!/^1\d{10}$/.test(phone)) { notify("⚠️ 中国移动抓取已触发", "", "userCheckId 解析出的号码不对：" + phone + "。把这条通知截图发我。"); $done({}); return; }
    var rec = {
      ck: obj.token,
      province: obj.provinceCode != null ? String(obj.provinceCode) : "",
      city: obj.cityCode != null ? String(obj.cityCode) : "",
      saved_at: Date.now()
    };
    var key = "cmcc_acc_" + phone;
    var text = JSON.stringify(rec);
    if (getData(key) !== text) {
      setData(text, key);
      notify("✅ 中国移动 ck 已更新", "👤 手机尾号 " + phone.slice(-4), "已保存。记得把这个手机号填到 BoxJS「移动签到」的 phone 里；4 个号都抓完后，可在 QX 里关掉抓取重写。");
      log("ck 已更新（尾号 " + phone.slice(-4) + "）");
    } else {
      log("ck 未变化（尾号 " + phone.slice(-4) + "）");
    }
  } catch (e) {
    log("抓取异常: " + (e.message || e));
  }
  $done({});
}

// ------------------------------------------------------------ 网络与会话
function httpGet(url, headers) {
  return $task.fetch({ url: url, method: "GET", headers: headers || {}, timeout: HTTP_TIMEOUT }).then(function (resp) {
    return { status: resp.statusCode, headers: resp.headers || {}, body: resp.body };
  });
}
function httpPost(url, body, headers) {
  var h = Object.assign({ "Content-Type": "application/json;charset=UTF-8" }, headers || {});
  return $task.fetch({ url: url, method: "POST", headers: h, body: body, timeout: HTTP_TIMEOUT }).then(function (resp) {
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

function loadSessions() {
  try {
    var list = JSON.parse(getData("cmcc_sessions_v2") || "[]");
    if (Array.isArray(list)) return list.filter(function (s) { return s && s.name && s.value; });
  } catch (e) {}
  return [];
}
function saveSessions(list) { setData(JSON.stringify(list || []), "cmcc_sessions_v2"); }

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

async function exchangeSession(acc) {
  var actUrl = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
  var loginResp = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(actUrl), { "user-agent": USER_AGENT, "accept-language": "zh-CN,zh-Hans;q=0.9" });
  if (loginResp.status < 200 || loginResp.status >= 400) throw new Error("登录页请求失败（HTTP " + loginResp.status + "），SSO 入口可能已变更");
  var m = String(loginResp.body || "").match(/loginPath\s*=\s*'([^']+)'/);
  if (!m) throw new Error("登录页未返回 sid，SSO 入口可能已变更");
  var loginPath = m[1];
  var loginUrl = loginPath.indexOf("/qwhdsso") === 0 ? BASE + loginPath : BASE + "/qwhdsso" + loginPath;
  var baseBody = {
    provinceCode: acc.province,
    cityCode: acc.city,
    userCheckId: parseInt(acc.phone, 10).toString(16),
    carrierOperator: "002",
    appVersionCode: "12.5.2",
    took: 120 + Math.floor(Math.random() * 781)
  };
  var resp = null;
  var jwt = loadJwt(acc.phone);
  if (jwt) {
    try {
      var r = await httpPost(loginUrl, JSON.stringify(Object.assign({}, baseBody, { jwtToken: jwt, token: acc.ck })), {});
      var cand = parseJsonSafe(r.body) || {};
      if (cand.code === "SUCCESS") { resp = cand; log("[" + phoneTag(acc.phone) + "] jwt 续期成功"); }
      else log("[" + phoneTag(acc.phone) + "] jwt 续期失败(" + (cand.msg || cand.code) + ")，回落 ck 引导");
    } catch (e) { log("[" + phoneTag(acc.phone) + "] jwt 续期异常(" + e.message + ")，回落 ck 引导"); }
  }
  if (!resp) {
    var r2 = await httpPost(loginUrl, JSON.stringify(Object.assign({}, baseBody, { jwtToken: null, token: acc.ck })), {});
    resp = parseJsonSafe(r2.body) || {};
    if (resp.code !== "SUCCESS") throw new Error("appTokenLogin 失败: " + (resp.code || "?") + " " + (resp.msg || "") + " —— 通常是 ck 过期，请重新抓取或更新参数");
  }
  var data = resp.data || {};
  if (data.jwt) saveJwt(acc.phone, data.jwt);
  if (!data.url) throw new Error("appTokenLogin 未返回活动页 URL");
  if (data.url.indexOf("https://wx.10086.cn") !== 0) throw new Error("活动页 URL 不在 wx.10086.cn 域内，已拒绝");
  var pageResp = await httpGet(data.url, { "user-agent": USER_AGENT, "accept-language": "zh-CN,zh-Hans;q=0.9" });
  if (pageResp.status < 200 || pageResp.status >= 400) throw new Error("活动页请求失败（HTTP " + pageResp.status + "）");
  var sc = extractSessionToken(pageResp.headers);
  if (!sc) throw new Error("活动页未下发会话 Cookie");
  log("[" + phoneTag(acc.phone) + "] 活动会话建立成功");
  return { sessionCookie: sc, referer: actUrl };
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

async function runCheckin(acc) {
  var session = null;
  for (var attempt = 1; attempt <= 2; attempt++) {
    try {
      session = await exchangeSession(acc);
      break;
    } catch (e) {
      if (attempt === 2) throw e;
      log("[" + phoneTag(acc.phone) + "] 会话异常(" + e.message + ")，重建后重试");
    }
  }
  return runWithSession(session);
}


// ------------------------------------------------------------ 7 日打卡（coc web6）
// 链路（移植自 QLPublic 中国移动.py 的 coc7，已核对）：
// 会话 Cookie -> GET /qwhdhub/user/getYDRZToken?targetSourceId=056002 现签 ext
// -> POST dev.coc.10086.cn/coc/user/loginCheck（aurora 加密）换 User-Token
// -> consecutiveClockInQuery 查已打卡日期 -> templatePrize 打卡。
var COC_BASE = "https://dev.coc.10086.cn";
var COC7_ACTIVITY_BODY = '{"activityId":2095709942208745472}';
var COC7_PRIZE_BODY = '{"activityId":2095709942208745472,"touchCode":"P00000001090"}';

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
    "referer": COC_BASE + "/coc/web6/dailyLoginEvent/",
    "user-agent": USER_AGENT
  }, enc.headers);
  var loginResp = await httpPost(COC_BASE + "/coc/user/loginCheck", JSON.stringify(enc.body), loginHeaders);
  var tok = extractNamedCookie(loginResp.headers, "User-Token");
  if (!tok) return ["[7日打卡] User-Token 获取失败（HTTP " + loginResp.status + "）"];
  var h2 = {
    "accept": "application/json, text/plain, */*",
    "origin": COC_BASE,
    "referer": COC_BASE + "/coc/web6/dailyLoginEvent/",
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
  var days = dateListOf(q1.body);
  if (containsToday(days)) return ["[7日打卡] 今日已打卡（本轮已打 " + days.length + " 天）"];
  var pz = await httpPost(COC_BASE + "/coc/activities/prize/templatePrize", COC7_PRIZE_BODY, h2);
  var j2 = parseJsonSafe(pz.body) || {};
  if (String(j2.code) === "0") {
    var q2 = await httpPost(COC_BASE + "/coc/activities/prize/consecutiveClockInQuery", COC7_ACTIVITY_BODY, h2);
    var days2 = dateListOf(q2.body);
    return ["[7日打卡] 打卡成功（本轮已打 " + days2.length + " 天）"];
  }
  return ["[7日打卡] 打卡失败: " + (j2.code || "?") + " " + (j2.msg || "")];
}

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


// ------------------------------------------------------------ 定时模式
async function cronMain() {
  var arg = parseArgument();
  var mode = SCRIPT_MODE;
  var sections = [];
  var allOk = true;
  var didWork = false;

  // 路线 A：抓到的签到页会话 Cookie（当前 App 版本的主路线）
  var sessions = loadSessions();
  for (var s = 0; s < sessions.length; s++) {
    var sess = sessions[s];
    var label = "账号 " + (s + 1);
    var session = {
      sessionCookie: { name: sess.name, value: sess.value },
      referer: BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID
    };
    try {
      if (mode === "keepalive") {
        await queryMarkstatus(session);
        log("[" + label + "] 会话保活成功");
        sections.push("👤 " + label + "\n保活成功");
      } else {
        var r1 = await runWithSession(session);
        if (!r1.ok) allOk = false;
        try {
          var c7 = await runCoc7(session);
          c7.forEach(function (c) { r1.lines.push(c); });
        } catch (e7) { r1.lines.push("[7日打卡] 异常: " + (e7.message || e7)); }
        sections.push("👤 " + label + "\n" + r1.lines.join("\n"));
      }
      didWork = true;
    } catch (e) {
      allOk = false;
      didWork = true;
      var hint1 = "\n会话多半已过期：打开 App 进一次签到有礼页，会自动重新抓取。";
      sections.push("👤 " + label + "\n❌ " + (mode === "keepalive" ? "保活失败" : "签到失败") + ": " + (e.message || e) + hint1);
      log("[" + label + "] 失败: " + (e.message || e));
    }
  }

  // 路线 B：BoxJS 手机号 + ck（旧 SSO 链兜底）
  var accounts = [];
  var missing = [];
  for (var i = 1; i <= 4; i++) {
    var phone = String(arg["phone" + i] || (i === 1 ? arg.phonenumber : "") || "").trim();
    if (!phone) continue;
    if (!/^1\d{10}$/.test(phone)) { missing.push("👤 " + phone + "\n手机号格式不对"); continue; }
    var rec = null;
    try { rec = JSON.parse(getData("cmcc_acc_" + phone) || "null"); } catch (e) {}
    var ck = String(arg["ck" + i] || "").trim() || (rec && rec.ck) || "";
    var province = (rec && rec.province) || String(arg.province || "731");
    var city = (rec && rec.city) || String(arg.city || "0731");
    if (!ck) {
      if (mode === "checkin" && !sessions.length) missing.push("👤 " + phoneTag(phone) + "\n还没抓到 ck：保持抓取重写开启，打开 App 签到页一次；或把 ck 手动填到 BoxJS 的 ck" + i);
      continue;
    }
    accounts.push({ ck: ck, phone: phone, province: String(province), city: String(city) });
  }
  if (missing.length) { allOk = false; sections = sections.concat(missing); }
  for (var j = 0; j < accounts.length; j++) {
    var acc = accounts[j];
    var tag = phoneTag(acc.phone);
    try {
      if (mode === "keepalive") {
        await exchangeSession(acc);
        log("[" + tag + "] 保活成功");
        sections.push("👤 " + tag + "\n保活成功");
      } else {
        var res = await runCheckin(acc);
        if (!res.ok) allOk = false;
        sections.push("👤 " + tag + "\n" + res.lines.join("\n"));
      }
      didWork = true;
    } catch (e) {
      allOk = false;
      didWork = true;
      var hint = /appTokenLogin 失败/.test(String(e.message || "")) ? "\nck 已失效：打开 App 签到页重新抓，或更新 BoxJS 里的 ck" : "";
      sections.push("👤 " + tag + "\n❌ " + (mode === "keepalive" ? "保活失败" : "签到失败") + ": " + (e.message || e) + hint);
      log("[" + tag + "] 失败: " + (e.message || e));
    }
  }

  if (!didWork && !sections.length) {
    if (mode === "checkin") notify("中国移动 ❌ 未配置账号", "", "先打开中国移动 App 进一次「签到有礼」页，脚本会自动抓取登录会话；或到 BoxJS「移动签到」填手机号 + ck。");
    else log("无会话无账号，保活跳过");
    $done();
    return;
  }
  if (mode === "checkin") {
    notify("中国移动 " + (allOk ? "✅ 签到完成" : "❌ 签到失败"), "", sections.join("\n\n"));
  } else if (!allOk) {
    notify("中国移动 ❌ 保活失败", "", sections.join("\n\n") + "\n\n多半是会话/ck 已失效或 App 已退出登录，请打开 App 签到页重新抓取。");
  }
  $done();
}

// ------------------------------------------------------------ 入口
if (typeof $request !== "undefined" && $request) {
  captureMain();
} else {
  cronMain();
}
