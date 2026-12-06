// 中国移动「签到有礼」签到（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 移植重写
// 链路与原项目一致（其 README/代码为据）：
//   抓取：App 自己进签到页时会发 POST /qwhdsso/appTokenLogin，请求体里的 token 就是原生票据，
//         连同 provinceCode/cityCode/userCheckId 一起按号码存下（script-request-body 钩子）。
//   换会话：GET /qwhdsso/login 取 sid（必须带上这一步的会话 Cookie，sid 与之绑定）
//         -> POST appTokenLogin（优先缓存 JWT 续期，失效才用票据）-> 回写新 JWT
//         -> GET 活动页地址落 QWHD_SESSION_TOKEN -> markstatus -> domark{date} -> 领累计/连签奖励。
//   JWT 按号码存（约 30 天），App 内切换登录不影响；票据只在 JWT 失效时兜底重换。
//   换会话失败时再兜底用抓到的签到页会话（约 30 分钟）。
// 保活版为同文件 SCRIPT_MODE=keepalive：每天跑一次只做换会话续 JWT，不签到。

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const API_MARK = BASE + "/qwhdhub/api/mark";
const ACTIVITY_ID = "1021122301";
const CHANNEL_ID = "P00000109876"; // 原项目默认值（分享二维码里的 channel 是分享渠道，不用于 SSO）
const ACT_URL = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;
const SCRIPT_MODE = "keepalive";

function log(m) { console.log("[中国移动] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function todayStr() { var d = new Date(); function p(n) { return (n < 10 ? "0" : "") + n; } return "" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()); }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }

// ---------- Cookie 罐（移植自原项目 requests.Session 的行为） ----------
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

// ---------- JWT 缓存（按号码，移植自原项目 .cmcc_jwt_cache_<尾号>.json） ----------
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

// ---------- 换会话（移植自原项目 exchange_session） ----------
async function exchangeSession(acc) {
  var jar = new Jar();
  var r1 = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(ACT_URL), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
  var m = /loginPath\s*=\s*'([^']+)'/.exec(r1.body || "");
  if (!m) throw new Error("登录页未返回 sid（HTTP " + r1.status + "，SSO 入口可能已变更）");
  var loginUrl = BASE + "/qwhdsso" + m[1];
  var baseBody = {
    provinceCode: acc.province, cityCode: acc.city,
    userCheckId: parseInt(acc.phone, 10).toString(16),
    carrierOperator: "002", appVersionCode: "12.5.2",
    took: 120 + Math.floor(Math.random() * 781)
  };
  var resp = null, viaJwt = false;
  var cached = loadJwt(acc.phone);
  if (cached) {
    var rj = await httpPost(loginUrl, Object.assign({}, baseBody, { jwtToken: cached.jwt, token: "" }), { "User-Agent": USER_AGENT }, jar);
    var cj = parseJsonSafe(rj.body) || {};
    if (cj.code === "SUCCESS") { resp = cj; viaJwt = true; log(tail(acc.phone) + " JWT 续期成功"); }
    else log(tail(acc.phone) + " JWT 续期失败(" + (cj.msg || cj.code) + ")，回落票据");
  }
  if (!resp) {
    if (!acc.ticket) throw new Error("无缓存 JWT 且未抓到票据（请在 App 打开一次签到页）");
    var rt = await httpPost(loginUrl, Object.assign({}, baseBody, { jwtToken: null, token: acc.ticket }), { "User-Agent": USER_AGENT }, jar);
    var ct = parseJsonSafe(rt.body) || {};
    if (ct.code !== "SUCCESS") throw new Error("appTokenLogin 失败: " + (ct.msg || ct.code || "未知") + "（省市 " + acc.province + "/" + acc.city + "，票据" + (acc.ticket ? "已抓" : "未抓") + "，JWT" + (cached ? "已缓存" : "无") + "）");
    resp = ct;
  }
  var data = resp.data || {};
  if (data.jwt) saveJwt(acc.phone, data.jwt);
  if (!data.url) throw new Error("登录响应无活动页地址");
  var r3 = await httpGet(data.url, { "User-Agent": USER_AGENT }, jar);
  if (!jar.sessionToken()) throw new Error("未取得活动会话令牌（活动页 HTTP " + r3.status + "，会话兑换失败）");
  return { jar: jar, referer: data.url, viaJwt: viaJwt };
}

// ---------- 业务接口 ----------
function apiHeaders(referer, jar) {
  return {
    "accept": "*/*",
    "origin": BASE,
    "referer": referer,
    "login-check": "1",
    "x-requested-with": "XMLHttpRequest",
    "User-Agent": USER_AGENT,
    "Cookie": jar.header()
  };
}
async function queryMarkstatus(jar, referer) {
  var r = await httpPost(API_MARK + "/mark31/markstatus", "{}", apiHeaders(referer, jar), null);
  var resp = parseJsonSafe(r.body) || {};
  if (resp.code !== "SUCCESS") throw new Error("markstatus 失败: " + (resp.code || "") + " " + (resp.msg || ""));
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
  var lines = [];
  var chance = statusData.taskAwardChance || [];
  for (var i = 0; i < chance.length; i++) {
    var tid = chance[i] && chance[i].id;
    if (!tid) continue;
    try {
      var r = await httpPost(API_MARK + "/mark31/taskAward/" + tid, "{}", apiHeaders(referer, jar), null);
      var resp = parseJsonSafe(r.body) || {};
      var d = resp.data || {};
      if (d && d.prizeName) {
        var unit = { "FLOW": "MB", "FEE": "元" }[d.prizeCategory] || "";
        lines.push("🎁 领取奖励: " + d.prizeName + (d.prizeValue ? "（" + d.prizeValue + unit + "）" : ""));
      } else {
        lines.push("🎁 奖励 " + tid + ": " + (resp.status || resp.code || "?") + " " + (resp.msg || ""));
      }
    } catch (e) { lines.push("🎁 奖励 " + tid + " 领取异常: " + (e.message || e)); }
  }
  return lines;
}

// ---------- 抓到的签到页会话（兜底） ----------
function loadSessions() {
  var a = parseJsonSafe(getData("cmcc_sessions_v2") || "");
  return Array.isArray(a) ? a : [];
}
function saveSessions(l) { setData(JSON.stringify(l), "cmcc_sessions_v2"); }
function reqCookie() {
  try {
    var h = ($request && $request.headers) || {};
    return h["Cookie"] || h["cookie"] || h["COOKIE"] || "";
  } catch (e) { return ""; }
}
function tokOf(cookie) {
  var m = /(?:^|;\s*)([A-Za-z0-9_]*SESSION_TOKEN)=([^;]+)/.exec(String(cookie || ""));
  return m ? { name: m[1], value: m[2] } : null;
}
function captureRequest() {
  var cookie = reqCookie();
  var tk = tokOf(cookie);
  if (tk) {
    var list = loadSessions();
    var hit = null;
    list.forEach(function (x) { if (x.value === tk.value) hit = x; });
    if (hit) { hit.saved_at = Date.now(); hit.cookie = cookie; }
    else { list.push({ name: tk.name, value: tk.value, cookie: cookie, saved_at: Date.now() }); while (list.length > 4) list.shift(); }
    saveSessions(list);
  }
  $done({});
}
function identify(body, phones) {
  var text = String(body || "");
  for (var a = 0; a < phones.length; a++) { if (text.indexOf(phones[a]) !== -1) return phones[a]; }
  var ms = text.match(/1\d{2}\*+\d{4}/g) || [];
  for (var b = 0; b < ms.length; b++) {
    var head = ms[b].slice(0, 3), tl = ms[b].slice(-4);
    for (var c = 0; c < phones.length; c++) {
      if (phones[c].slice(0, 3) === head && phones[c].slice(-4) === tl) return phones[c];
    }
  }
  return "";
}
function captureBind() {
  try {
    captureRequestSilent();
    var body = ($response && $response.body) || "";
    var phones = buildAccounts().map(function (a) { return a.phone; });
    var owner = identify(body, phones);
    var cookie = reqCookie();
    if (owner && cookie && tokOf(cookie)) {
      setData(cookie, "cmcc_sess_" + tail(owner));
      log("markstatus 认号 " + tail(owner) + "，会话已按号存");
    }
  } catch (e) { log("绑定异常: " + (e.message || e)); }
  $done({});
}
function captureRequestSilent() {
  var cookie = reqCookie();
  var tk = tokOf(cookie);
  if (tk) {
    var list = loadSessions();
    var hit = null;
    list.forEach(function (x) { if (x.value === tk.value) hit = x; });
    if (hit) { hit.saved_at = Date.now(); hit.cookie = cookie; }
    else { list.push({ name: tk.name, value: tk.value, cookie: cookie, saved_at: Date.now() }); while (list.length > 4) list.shift(); }
    saveSessions(list);
  }
}

// ---------- 票据抓取（核心）：App 自己的 appTokenLogin 请求体 ----------
function captureTicket() {
  try {
    var body = ($request && $request.body) || "";
    var obj = parseJsonSafe(body);
    if (!obj) { log("appTokenLogin 抓取：请求体非 JSON"); $done({}); return; }
    var phone = obj.userCheckId ? String(parseInt(String(obj.userCheckId), 16)) : "";
    if (!/^1\d{10}$/.test(phone)) { log("appTokenLogin 抓取：号码解析异常 " + obj.userCheckId); $done({}); return; }
    var t = tail(phone);
    var changed = false;
    if (obj.token) {
      if (getData("cmcc_ticket_" + t) !== String(obj.token)) changed = true;
      setData(String(obj.token), "cmcc_ticket_" + t);
    }
    if (obj.jwtToken) { saveJwt(phone, String(obj.jwtToken)); changed = true; }
    if (obj.provinceCode || obj.cityCode) {
      setData(JSON.stringify({ province: obj.provinceCode || "", city: obj.cityCode || "" }), "cmcc_geo_" + t);
    }
    log("票据已存 尾号 " + t + "（token " + (obj.token ? "有" : "无") + "，jwt " + (obj.jwtToken ? "有" : "无") + "）");
    if (changed) notify("✅ " + phoneTag(phone) + " 票据已保存", "", "签到凭证已抓到，之后自动签到；失效时重新打开一次签到页即可。");
  } catch (e) { log("票据抓取异常: " + (e.message || e)); }
  $done({});
}

// ---------- 签到主流程 ----------
async function runWithJar(jar, referer) {
  var st = await queryMarkstatus(jar, referer);
  var lines = [];
  var days = st.signDays || [];
  if (days.indexOf(todayStr()) !== -1) {
    lines.push("✅ 今日已签到（累计 " + (st.signDays ? st.signDays.length : 0) + " 天）");
  } else {
    var dr = await doMark(jar, referer, todayStr());
    if (dr.code === "SUCCESS") {
      var pz = parsePrize(dr);
      lines.push("✅ 签到成功" + (pz ? "：" + pz : ""));
      st = await queryMarkstatus(jar, referer);
    } else {
      throw new Error("domark 失败: " + (dr.msg || dr.code || "未知"));
    }
  }
  var awards = await claimAwards(jar, referer, st);
  lines = lines.concat(awards);
  return { ok: true, lines: lines };
}
async function runWithSessionCookie(cookieStr, phones) {
  var jar = new Jar();
  String(cookieStr).split(";").forEach(function (seg) {
    var m = /^\s*([A-Za-z0-9_\-\.]+)=([^;]*)/.exec(seg);
    if (m) jar.map[m[1]] = m[2];
  });
  if (!jar.sessionToken()) throw new Error("会话里没有 SESSION_TOKEN");
  var st = await queryMarkstatus(jar, ACT_URL);
  return { st: st, jar: jar };
}
async function runCheckin(acc) {
  var mintErr = "";
  for (var attempt = 1; attempt <= 2; attempt++) {
    try {
      var sess = await exchangeSession(acc);
      return await runWithJar(sess.jar, sess.referer);
    } catch (e) {
      mintErr = e.message || String(e);
      log(tail(acc.phone) + " 换会话第 " + attempt + " 次失败: " + mintErr);
    }
  }
  // 兜底：本号绑定的签到页会话 -> 匿名会话池
  var phones = buildAccounts().map(function (a) { return a.phone; });
  var candidates = [];
  var own = getData("cmcc_sess_" + tail(acc.phone));
  if (own) candidates.push(own);
  loadSessions().slice().sort(function (a, b) { return (b.saved_at || 0) - (a.saved_at || 0); }).forEach(function (s) { if (s.cookie) candidates.push(s.cookie); });
  var sessErr = "";
  for (var i = 0; i < candidates.length; i++) {
    try {
      var r = await runWithSessionCookie(candidates[i], phones);
      var owner = identify(JSON.stringify(r.st), phones);
      if (owner && owner !== acc.phone) { sessErr = "会话属于尾号 " + tail(owner); continue; }
      var jar = r.jar, st = r.st;
      var lines = [];
      var days = st.signDays || [];
      if (days.indexOf(todayStr()) !== -1) lines.push("✅ 今日已签到（会话兜底）");
      else {
        var dr = await doMark(jar, ACT_URL, todayStr());
        if (dr.code !== "SUCCESS") throw new Error("domark 失败: " + (dr.msg || dr.code));
        var pz = parsePrize(dr);
        lines.push("✅ 签到成功（会话兜底）" + (pz ? "：" + pz : ""));
        st = await queryMarkstatus(jar, ACT_URL);
      }
      var awards = await claimAwards(jar, ACT_URL, st);
      return { ok: true, lines: lines.concat(awards) };
    } catch (e) { sessErr = e.message || String(e); }
  }
  throw new Error("换会话失败[" + mintErr + "]" + (sessErr ? "；会话兜底失败[" + sessErr + "]" : ""));
}

// ---------- 保活主流程：只续 JWT ----------
async function runKeepalive(acc) {
  var sess = await exchangeSession(acc);
  return sess.viaJwt ? "✅ JWT 有效，已自动续期" : "✅ 已用票据重换 JWT（30 天）";
}

async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 中国移动" + (SCRIPT_MODE === "keepalive" ? "保活" : "签到"), "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      if (SCRIPT_MODE === "keepalive") {
        var line = await runKeepalive(acc);
        sections.push("👤 " + tag + "\n" + line);
        okCount++;
      } else {
        var rr = await runCheckin(acc);
        sections.push("👤 " + tag + "\n" + rr.lines.join("\n"));
        okCount++;
      }
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ " + (SCRIPT_MODE === "keepalive" ? "保活失败: " : "签到失败: ") + (e.message || e));
    }
  }
  var title = SCRIPT_MODE === "keepalive"
    ? (okCount === accounts.length ? "✅ 中国移动保活完成" : "中国移动保活结果（" + okCount + "/" + accounts.length + "）")
    : (okCount === accounts.length ? "✅ 中国移动签到完成" : "中国移动签到结果（" + okCount + "/" + accounts.length + "）");
  notify(title, "", sections.join("\n"));
  $done();
}

// ---------- 入口 ----------
if (typeof $request !== "undefined" && $request && String($request.url || "").indexOf("/qwhdsso/appTokenLogin") !== -1 && typeof $response === "undefined") {
  captureTicket();
} else if (typeof $response !== "undefined" && $response && typeof $request !== "undefined" && $request && String($request.url || "").indexOf("mark31/markstatus") !== -1) {
  captureBind();
} else if (typeof $request !== "undefined" && $request) {
  captureRequest();
} else {
  cronMain();
}
