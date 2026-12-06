// 中国移动「签到有礼」签到（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_sign.py 全新移植
// 链路（与原版一致）：
//   抓取：App 进签到页时发 POST /qwhdsso/appTokenLogin，请求体里的 token 即原生票据，
//         连同 jwtToken/provinceCode/cityCode 一起按号码存下（script-request-body 钩子）。
//         每次抓到都弹通知（即使票据值没变），以便确认抓取已命中。
//   换会话：GET /qwhdsso/login 取 sid -> POST appTokenLogin（优先缓存 JWT 续期，失效才用票据，
//         每次登录响应重签的 JWT 都回写缓存）-> GET 活动页地址落 QWHD_SESSION_TOKEN
//         -> markstatus 查状态 -> domark{date} 签到 -> taskAward 领累计/连签奖励。
//   JWT 按号码存（约 30 天），App 内切换登录不影响；票据只在 JWT 失效时兜底。
//   本文件只有签到，没有保活/会话兜底/拼图等其他逻辑。
// QX 抓取行（rewrite_local，只需这一条）：
//   ^https:\/\/wx\.10086\.cn\/qwhdsso\/appTokenLogin url script-request-body https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Checkin-QX2.js
// QX 任务行（task_local，每天 09:00）：
//   00 9 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Checkin-QX2.js, tag=移动签到, enabled=true

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const API_MARK = BASE + "/qwhdhub/api/mark";
const ACTIVITY_ID = "1021122301";
const CHANNEL_ID = "P00000109876";
const ACT_URL = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;

function log(m) { console.log("[中国移动签到] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function sleep(ms) { return new Promise(function (res) { try { setTimeout(res, ms); } catch (e) { res(); } }); }
function todayStr() { var d = new Date(); function p(n) { return (n < 10 ? "0" : "") + n; } return "" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()); }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }

// ---------- Cookie 罐（对应原版 requests.Session 的 cookie 行为） ----------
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
  var h = Object.assign({ "Content-Type": "application/json" }, headers || {});
  if (jar && jar.header()) h["Cookie"] = jar.header();
  return $task.fetch({ url: url, method: "POST", headers: h, body: (typeof body === "string" ? body : JSON.stringify(body || {})), timeout: HTTP_TIMEOUT }).then(function (resp) {
    if (jar) jar.absorb(resp.headers || {});
    return { status: resp.statusCode, headers: resp.headers || {}, body: resp.body };
  });
}

// ---------- BoxJS（订阅 CMCC.checkin，只读 phone1~phone4） ----------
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
  ["phone1", "phone2", "phone3", "phone4", "ck1", "ck2", "ck3", "ck4", "province", "city"].forEach(function (k) {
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

// ---------- JWT 缓存（按号码，移植自原版 .cmcc_jwt_cache_<尾号>.json） ----------
function loadJwt(phone) {
  var o = parseJsonSafe(getData("cmcc_jwt_" + tail(phone)) || "");
  if (!o || o.phone !== phone || !o.jwt) return null;
  if (Date.now() / 1000 - (o.saved_at || 0) > 30 * 86400) return null;
  return o;
}
function saveJwt(phone, jwt) {
  if (!jwt) return;
  var old = parseJsonSafe(getData("cmcc_jwt_" + tail(phone)) || "") || {};
  var first = (old.phone === phone && old.first_seen) ? old.first_seen : Date.now() / 1000;
  setData(JSON.stringify({ jwt: jwt, phone: phone, first_seen: first, saved_at: Date.now() / 1000 }), "cmcc_jwt_" + tail(phone));
}

// ---------- 换会话（移植自原版 exchange_session） ----------
async function exchangeSession(acc) {
  var jar = new Jar();
  var r1 = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(ACT_URL), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
  if (r1.status !== 200) throw new Error("登录页 HTTP " + r1.status + "，SSO 入口可能已变更");
  var m = /loginPath\s*=\s*'([^']+)'/.exec(r1.body || "");
  if (!m) throw new Error("登录页未返回 sid，SSO 入口可能已变更");
  var loginUrl = BASE + "/qwhdsso" + m[1];
  var baseBody = {
    provinceCode: acc.province, cityCode: acc.city,
    userCheckId: parseInt(acc.phone, 10).toString(16),
    carrierOperator: "002", appVersionCode: "12.5.2",
    took: 120 + Math.floor(Math.random() * 781)
  };
  var resp = null;
  var cached = loadJwt(acc.phone);
  if (cached) {
    var rj = await httpPost(loginUrl, Object.assign({}, baseBody, { jwtToken: cached.jwt, token: "" }), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
    var cj = parseJsonSafe(rj.body) || {};
    if (cj.code === "SUCCESS") { resp = cj; log(tail(acc.phone) + " JWT 续期成功"); }
    else log(tail(acc.phone) + " JWT 续期失败(" + (cj.msg || cj.code) + ")，回落 appTokenLogin 引导");
  }
  if (!resp) {
    if (!acc.ticket) throw new Error("无缓存 JWT 且未抓到票据（请在 App 打开一次签到页）");
    var rt = await httpPost(loginUrl, Object.assign({}, baseBody, { jwtToken: null, token: acc.ticket }), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
    var ct = parseJsonSafe(rt.body) || {};
    if (ct.code !== "SUCCESS") throw new Error("appTokenLogin 失败: " + (ct.code || "") + " " + (ct.msg || "") + " —— 通常是 app_token 过期，请重新抓包更新凭证");
    resp = ct;
  }
  var data = resp.data || {};
  if (data.jwt) saveJwt(acc.phone, data.jwt);
  if (!data.url) throw new Error("登录响应无活动页地址");
  if (String(data.url).indexOf("https://wx.10086.cn/") !== 0) throw new Error("登录响应活动页地址不在白名单");
  await httpGet(data.url, { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
  if (!jar.sessionToken()) throw new Error("未取得活动会话令牌，会话兑换失败");
  return { jar: jar, referer: data.url };
}

// ---------- 业务接口（移植自原版 api_headers / query_markstatus / do_mark / claim_task_awards） ----------
function apiHeaders(referer, jar) {
  return {
    "accept": "*/*",
    "origin": BASE,
    "referer": referer,
    "login-check": "1",
    "x-requested-with": "XMLHttpRequest",
    "User-Agent": USER_AGENT,
    "Accept-Language": "zh-CN,zh-Hans;q=0.9",
    "Cookie": jar.header()
  };
}
async function queryMarkstatus(jar, referer) {
  var r = await httpPost(API_MARK + "/mark31/markstatus", "{}", apiHeaders(referer, jar), null);
  var resp = parseJsonSafe(r.body) || {};
  if (resp.code !== "SUCCESS") {
    var e = new Error("markstatus 失败: " + (resp.code || "") + " " + (resp.msg || ""));
    e.isPermissionError = true;
    throw e;
  }
  return resp.data || {};
}
async function doMark(jar, referer, date) {
  var r = await httpPost(API_MARK + "/mark31/domark", JSON.stringify({ date: date }), apiHeaders(referer, jar), null);
  return parseJsonSafe(r.body) || {};
}
function parsePrize(markResult) {
  var prize = (markResult.data || {}).markPrize;
  if (!prize) return "";
  var parts = [prize.name || ""];
  if (prize.prizeValue) parts.push("" + prize.prizeValue + (prize.prizeCategory === "FLOW" ? "MB" : "元"));
  return parts.filter(function (x) { return x; }).join(" ");
}
async function claimAwards(jar, referer, statusData) {
  var names = {};
  var pools = [statusData.taskAwardChance || [], statusData.accumulateTaskInfo || [], statusData.myTaskInfo || []];
  pools.forEach(function (pool) {
    pool.forEach(function (t) {
      var tid = t && t.id;
      if (!tid || names[tid]) return;
      var name = ((t.prize || {}).name) || t.lotteryText || t.prizeAlertText || "";
      if (name) names[tid] = name;
    });
  });
  function label(task) {
    var tid = task.id || "?";
    var bits = [];
    if (task.taskType === "accumulate" && task.num) bits.push("累计" + task.num + "签");
    if (names[tid]) bits.push(names[tid]);
    return "任务" + tid + (bits.length ? "（" + bits.join("·") + "）" : "");
  }
  var results = [];
  var chances = statusData.taskAwardChance || [];
  for (var i = 0; i < chances.length; i++) {
    var task = chances[i];
    var tid = task && task.id;
    if (!tid) continue;
    var r = await httpPost(API_MARK + "/mark31/taskAward/" + tid, "{}", apiHeaders(referer, jar), null);
    var resp = parseJsonSafe(r.body) || {};
    var d = resp.data || {};
    if (d && typeof d === "object" && d.prizeName) {
      var unit = { "FLOW": "MB", "FEE": "元" }[d.prizeCategory] || "";
      var amount = d.prizeValue ? ("" + d.prizeValue + unit) : "";
      results.push(label(task) + " 领到: " + d.prizeName + (amount ? "（" + amount + "）" : ""));
    } else {
      results.push(label(task) + ": " + (resp.status || resp.code || "?") + " " + (resp.msg || ""));
    }
    await sleep(1000 + Math.random() * 1000);
  }
  return results;
}

// ---------- 签到主流程（移植自原版 run，claim 默认开启） ----------
async function runCheckin(acc) {
  var today = todayStr();
  var sess = null, statusData = null;
  for (var attempt = 1; attempt <= 2; attempt++) {
    try {
      sess = await exchangeSession(acc);
      statusData = await queryMarkstatus(sess.jar, sess.referer);
      break;
    } catch (e) {
      if (e.isPermissionError && attempt === 1) { log("会话异常(" + (e.message || e) + ")，重建后重试"); continue; }
      throw e;
    }
  }
  var userinfo = statusData.userinfo || {};
  var accTimes = userinfo.accumulateTimes != null ? userinfo.accumulateTimes : "?";
  var signedToday = (statusData.markstatus || []).some(function (d) { return d.date === today && d.status === "1"; });
  var lines = [];
  if (signedToday) {
    lines.push("今日已签到（累计 " + accTimes + " 天），无需操作");
  } else {
    var result = await doMark(sess.jar, sess.referer, today);
    var code = result.code, msg = result.msg || "", status = result.status || "";
    if (code === "SUCCESS" || msg.indexOf("已签") !== -1 || status === "HAVE_MARKED") {
      var prize = parsePrize(result);
      try {
        var newData = await queryMarkstatus(sess.jar, sess.referer);
        accTimes = ((newData.userinfo || {}).accumulateTimes != null) ? newData.userinfo.accumulateTimes : accTimes;
      } catch (e) {}
      if (status === "HAVE_MARKED") {
        lines.push("今日已签到过（服务端幂等），累计 " + accTimes + " 天");
      } else {
        lines.push("签到成功！累计 " + accTimes + " 天");
        if (prize) lines.push("获得奖品: " + prize);
        else if (status === "PRIZE_NO_CONFIG") lines.push("今日无单日奖品（累计/连签奖励见下方领奖结果）");
      }
    } else {
      throw new Error("签到失败: " + code + " / " + status + " / " + msg);
    }
  }
  try {
    var latest = await queryMarkstatus(sess.jar, sess.referer);
    var chances = latest.taskAwardChance || [];
    if (!chances.length) {
      log("[领奖] 当前无可领取的累计/连签奖励");
    } else {
      var claimed = await claimAwards(sess.jar, sess.referer, latest);
      claimed.forEach(function (l) { lines.push("[领奖] " + l); });
    }
  } catch (e) {
    lines.push("[领奖] 尝试失败: " + (e.message || e));
  }
  return lines;
}

// ---------- 入口：逐号执行，一条汇总通知 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 中国移动签到", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      var lines = await runCheckin(acc);
      sections.push("👤 " + tag + "\n" + lines.join("\n"));
      okCount++;
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ 签到失败: " + (e.message || e));
    }
  }
  notify(okCount === accounts.length ? "✅ 中国移动签到完成" : "中国移动签到结果（" + okCount + "/" + accounts.length + "）", "", sections.join("\n"));
  $done();
}

// ---------- 票据抓取（App 的 POST /qwhdsso/appTokenLogin 请求体） ----------
function captureTicket() {
  try {
    var body = ($request && $request.body) || "";
    var obj = parseJsonSafe(body);
    if (!obj) { log("appTokenLogin 抓取：请求体非 JSON"); $done({}); return; }
    var phone = obj.userCheckId ? String(parseInt(String(obj.userCheckId), 16)) : "";
    if (!/^1\d{10}$/.test(phone)) { log("appTokenLogin 抓取：号码解析异常 " + obj.userCheckId); $done({}); return; }
    var t = tail(phone);
    var hadToken = !!obj.token, hadJwt = !!obj.jwtToken;
    if (obj.token) setData(String(obj.token), "cmcc_ticket_" + t);
    if (obj.jwtToken) saveJwt(phone, String(obj.jwtToken));
    if (obj.provinceCode || obj.cityCode) {
      setData(JSON.stringify({ province: obj.provinceCode || "", city: obj.cityCode || "" }), "cmcc_geo_" + t);
    }
    log("票据已存 尾号 " + t + "（token " + (hadToken ? "有" : "无") + "，jwt " + (hadJwt ? "有" : "无") + "）");
    // 每次抓到都通知（即使票据值没变），以便确认抓取已命中
    notify("✅ " + phoneTag(phone) + " 票据已保存", "", "签到凭证已抓到（token " + (hadToken ? "有" : "无") + "，jwt " + (hadJwt ? "有" : "无") + "）；之后自动签到，失效时重新打开一次签到页即可。");
  } catch (e) { log("票据抓取异常: " + (e.message || e)); }
  $done({});
}

// ---------- 入口 ----------
if (typeof $request !== "undefined" && $request && String($request.url || "").indexOf("/qwhdsso/appTokenLogin") !== -1 && typeof $response === "undefined") {
  captureTicket();
} else {
  cronMain();
}
