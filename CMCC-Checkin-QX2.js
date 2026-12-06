// 中国移动 App「签到有礼」自动签到（Quantumult X 版 v2，变量走 BoxJS）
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
const CHANNEL_ID = "P00000057578";
const HTTP_TIMEOUT = 30;
const SCRIPT_MODE = "checkin"; // QX4: 票据/JWT 现换会话

function log(m) { console.log("[中国移动] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }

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
  ["phone1","phone2","phone3","phone4","ck1","ck2","ck3","ck4","sess1","sess2","sess3","sess4","province","city"].forEach(function (k) {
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
    try { setData(cookie, "cmcc_pending_cookie"); setData(String(Date.now()), "cmcc_pending_cookie_at"); } catch (e) {}
    try {
      var l3 = loadAccountsV3();
      var mtk = /(?:^|;\s*)[A-Za-z0-9_]*SESSION_TOKEN=([^;]+)/.exec(cookie);
      var dup3 = false;
      l3.forEach(function (x) { if (mtk && x.cookie.indexOf(mtk[1]) !== -1) { x.cookie = cookie; x.saved_at = Date.now(); dup3 = true; } });
      if (!dup3) l3.push({ phone: "", cookie: cookie, saved_at: Date.now() });
      while (l3.length > 6) l3.shift();
      setData(JSON.stringify(l3), "cmcc_accounts_v3");
    } catch (e) {}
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


// 原生票据抓取：client.app.coc.10086.cn 任意请求的 Cookie 头（含 JSESSIONID/UID/ticketID）
// 这是长效凭证：换 JWT（30 天）靠它引导，之后每次现换 30 分钟活动会话。
function captureTicket() {
  var headers = $request.headers || {};
  var cookie = headers["Cookie"] || headers["cookie"] || "";
  if (!cookie) { $done({}); return; }
  var names = cookie.split(";").map(function (p) { return p.split("=")[0].trim(); }).filter(Boolean);
  var sig = names.join(",");
  if (getData("cmcc_cookie_keys") !== sig) {
    setData(sig, "cmcc_cookie_keys");
    notify("原生请求 Cookie 字段", "", sig);
    log("cookie keys: " + sig);
  }
  if (cookie.indexOf("JSESSIONID") !== -1) {
    var old = getData("cmcc_app_token") || "";
    if (old !== cookie) {
      setData(cookie, "cmcc_app_token");
      setData(String(Date.now()), "cmcc_app_token_at");
      try {
        var pool = JSON.parse(getData("cmcc_tickets") || "[]");
        if (!Array.isArray(pool)) pool = [];
        pool = pool.filter(function (t) { return t && t.cookie && t.cookie !== cookie; });
        pool.unshift({ cookie: cookie, saved_at: Date.now() });
        while (pool.length > 6) pool.pop();
        setData(JSON.stringify(pool), "cmcc_tickets");
        log("ticket pool size=" + pool.length);
      } catch (e) {}
      notify("✅ 移动原生票据已保存", "", "长效凭证已更新，签到将用它换 JWT 现换会话。");
      log("ticket saved len=" + cookie.length);
    }
  }
  $done({});
}

function captureMain() {
  if (($request.url || "").indexOf("client.app.coc.10086.cn") !== -1) { captureTicket(); return; }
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

// 按号码绑定：markstatus 响应里带当前登录号（明文或打码），识别后把刚抓到的票据绑到该号名下。
function captureBindPhone() {
  try {
    var body = ($response && $response.body) || "";
    var arg = parseArgument();
    var phones = [];
    for (var i = 1; i <= 4; i++) { var p = String(arg["phone" + i] || "").trim(); if (/^1\d{10}$/.test(p)) phones.push(p); }
    var found = "";
    for (var a = 0; a < phones.length && !found; a++) { if (body.indexOf(phones[a]) !== -1) found = phones[a]; }
    if (!found) {
      var ms = body.match(/1\d{2}\*+\d{4}/g) || [];
      for (var b = 0; b < ms.length && !found; b++) {
        var head = ms[b].slice(0, 3), tail = ms[b].slice(-4);
        for (var c = 0; c < phones.length; c++) { if (phones[c].slice(0, 3) === head && phones[c].slice(-4) === tail) { found = phones[c]; break; } }
      }
    }
    if (!found) { log("markstatus 未识别号码 body=" + String(body).slice(0, 200)); $done({}); return; }
    var at = parseInt(getData("cmcc_app_token_at") || "0", 10);
    var ticket = getData("cmcc_app_token") || "";
    if (ticket && Date.now() - at < 30 * 60 * 1000) {
      if (savedTicketFor(found) !== ticket) {
        saveTicketFor(found, ticket);
        if (!writeBoxCk(found, ticket)) notify("⚠️ 票据已绑定但写 BoxJS 失败", phoneTag(found), "BoxJS 存储里没找到这个应用的数据区，把这条截图发我。");
        notify("✅ 票据已按号码绑定", phoneTag(found), "这个号的票据已存好，并自动写入 BoxJS 对应号的 ck 栏。继续换下一个号登录、打开签到页，直到每个号都绑定。");
        log("ticket bound for " + phoneTag(found));
      } else { writeBoxCk(found, ticket); log("票据已绑定过 " + phoneTag(found)); }
    } else {
      log("识别到 " + phoneTag(found) + " 但无近期票据（先打开 App 首页停几秒再进签到页）");
    }
    // 按号存整串 Cookie jar：号码是变量，嗅探到哪个号就存哪个号
    try {
      var pc = getData("cmcc_pending_cookie") || "";
      var pcat = parseInt(getData("cmcc_pending_cookie_at") || "0", 10);
      if (pc && Date.now() - pcat < 10 * 60 * 1000) {
        var up = upsertAccount(found, pc);
        var mt2 = /(?:^|;\s*)([A-Za-z0-9_]*SESSION_TOKEN)=([^;]+)/.exec(pc);
        if (mt2) writeBoxSession(found, mt2[1] + "=" + mt2[2]);
        if (up.changed) notify("✅ 已嗅探保存", phoneTag(found), "这个号的登录 Cookie 已按号存好（共 " + up.count + " 个号），任务将用它签到。");
      }
    } catch (e) { log("jar 绑定异常: " + (e.message || e)); }
    // 会话也按号绑：取刚抓到的最新会话（就是这个号这次打开签到页的会话），存到这个号名下并写 BoxJS sess 栏
    try {
      var slist = loadSessions();
      var fresh = null;
      for (var si = 0; si < slist.length; si++) { if (!fresh || (slist[si].saved_at || 0) > (fresh.saved_at || 0)) fresh = slist[si]; }
      if (fresh && Date.now() - (fresh.saved_at || 0) < 10 * 60 * 1000) {
        var skey = "cmcc_session_" + found.slice(-4);
        var oldRec = null;
        try { oldRec = JSON.parse(getData(skey) || "null"); } catch (e) {}
        if (!oldRec || oldRec.value !== fresh.value) {
          setData(JSON.stringify({ name: fresh.name, value: fresh.value, saved_at: Date.now() }), skey);
          writeBoxSession(found, fresh.name + "=" + fresh.value);
          log("会话已按号绑定 " + phoneTag(found));
        }
      }
    } catch (e) { log("会话绑定异常: " + (e.message || e)); }
  } catch (e) { log("绑定异常: " + (e.message || e)); }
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

function ticketPool() {
  try {
    var p = JSON.parse(getData("cmcc_tickets") || "[]");
    if (Array.isArray(p)) return p.map(function (t) { return t && t.cookie; }).filter(Boolean);
  } catch (e) {}
  return [];
}
function savedTicketFor(phone) { return getData("cmcc_ticket_" + String(phone).slice(-4)) || ""; }
function saveTicketFor(phone, ticket) { if (ticket) setData(ticket, "cmcc_ticket_" + String(phone).slice(-4)); }
// 洗票据：抓到的原生 Cookie 串混着 Set-Cookie 属性，只留三字段服务器才认
function cleanTicket(t) {
  if (!t) return "";
  var keep = {};
  String(t).split(/[;,]/).forEach(function (part) {
    var i = part.indexOf("=");
    if (i <= 0) return;
    var k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === "JSESSIONID" || k === "UID" || k === "ticketID") keep[k] = v;
  });
  if (!keep.ticketID && !keep.JSESSIONID) return "";
  var out = [];
  ["JSESSIONID", "UID", "ticketID"].forEach(function (k) { if (keep[k]) out.push(k + "=" + keep[k]); });
  return out.join("; ");
}

// 把抓到的票据自动写入 BoxJS 对应号的 ck 栏（ck1~ck4），任务直接读 BoxJS
function boxIdxOf(phone) {
  var tail = String(phone || "").slice(-4);
  if (!tail) return 0;
  var arg = parseArgument();
  var found = 0, n = 0;
  for (var i = 1; i <= 4; i++) {
    var p = String(arg["phone" + i] || "").trim();
    if (p && p.slice(-4) === tail) { found = i; n++; }
  }
  return n === 1 ? found : 0;
}
function writeBoxField(key, value) {
  if (!value) return false;
  var done = false;
  ["@boxjs." + BOXJS_APP_ID, "@boxjs.rl_" + BOXJS_APP_ID].forEach(function (sk) {
    try {
      var raw = getData(sk);
      if (!raw) return;
      var o = JSON.parse(raw);
      if (!o || typeof o !== "object") return;
      o[key] = value;
      if (o.datas && typeof o.datas === "object") o.datas[key] = value;
      setData(JSON.stringify(o), sk);
      done = true;
    } catch (e) {}
  });
  try { if (setData(value, key)) done = true; } catch (e) {}
  return done;
}
function writeBoxSession(phone, cookieStr) {
  var idx = boxIdxOf(phone);
  if (!idx || !cookieStr) return false;
  return writeBoxField("sess" + idx, cookieStr);
}
function writeBoxCk(phone, ticket) {
  ticket = cleanTicket(ticket) || ticket;
  if (!ticket) return false;
  var idx = boxIdxOf(phone);
  if (!idx) return false;
  return writeBoxField("ck" + idx, ticket);
}



// ---- 按号 Cookie jar（学官方余量脚本：号码是变量，抓到哪个号就存哪个号的整串 Cookie，任务按号取用） ----
function loadAccountsV3() {
  try { var a = JSON.parse(getData("cmcc_accounts_v3") || "[]"); if (Array.isArray(a)) return a.filter(function (x) { return x && x.cookie; }); } catch (e) {}
  return [];
}
function upsertAccount(phone, cookie) {
  var list = loadAccountsV3();
  try {
    var mmc = /(?:^|;\s*)[A-Za-z0-9_]*SESSION_TOKEN=([^;]+)/.exec(cookie);
    if (mmc) { var tk = mmc[1]; list = list.filter(function (x) { return !(x.cookie.indexOf(tk) !== -1 && x.phone !== phone); }); }
  } catch (e) {}
  var changed = false, hit = null;
  list.forEach(function (x) { if (x.phone === phone) hit = x; });
  if (hit) { if (hit.cookie !== cookie) { hit.cookie = cookie; changed = true; } hit.saved_at = Date.now(); }
  else { list.push({ phone: phone, cookie: cookie, saved_at: Date.now() }); changed = true; }
  while (list.length > 6) list.shift();
  setData(JSON.stringify(list), "cmcc_accounts_v3");
  return { count: list.length, changed: changed };
}
function accountCookie(phone) {
  var l = loadAccountsV3();
  for (var i = 0; i < l.length; i++) { if (l[i].phone === phone) return l[i].cookie; }
  return "";
}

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
  if (sc) h["cookie"] = sc.raw ? sc.raw : (sc.name + "=" + sc.value);
  return h;
}

async function mintSession(acc) {
  var actUrl = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
  var loginResp = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(actUrl), { "User-Agent": USER_AGENT });
  var m = /loginPath\s*=\s*'([^']+)'/.exec(loginResp.body || "");
  if (!m) throw new Error("SSO 登录页未返回 sid");
  var postUrl = BASE + "/qwhdsso" + m[1];
  var jwt = loadJwt(acc.phone);
  var ticketSet = [];
  function addTicket(t) { t = cleanTicket(t); if (t && ticketSet.indexOf(t) === -1) ticketSet.push(t); }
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
    if (j.code === "SUCCESS" && j.data) { data = j.data; if (attempts[a][1]) { saveTicketFor(acc.phone, attempts[a][1]); writeBoxCk(acc.phone, attempts[a][1]); } break; }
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

async function queryMarkstatus(session) {
  var r = await httpPost(API_MARK + "/mark31/markstatus", "{}", apiHeaders(session.referer, session.sessionCookie));
  try {
    var tok2 = extractSessionToken(r.headers);
    if (tok2 && session.sessionCookie && session.sessionCookie.raw) {
      var raw0 = session.sessionCookie.raw;
      var re2 = new RegExp(tok2.name + "=[^;]*");
      var nraw = re2.test(raw0) ? raw0.replace(re2, tok2.name + "=" + tok2.value) : (raw0 + "; " + tok2.name + "=" + tok2.value);
      if (nraw !== raw0) { session.sessionCookie.raw = nraw; if (session.phone) upsertAccount(session.phone, nraw); }
    }
  } catch (e) {}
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

async function markstatusRaw(session) {
  var r = await httpPost(API_MARK + "/mark31/markstatus", "{}", apiHeaders(session.referer, session.sessionCookie));
  var resp = parseJsonSafe(r.body) || {};
  return { code: resp.code || "", body: r.body || "", data: resp.data || {} };
}
function identifyPhone(body) {
  var arg = parseArgument();
  var phones = [];
  for (var i = 1; i <= 4; i++) { var p = String(arg["phone" + i] || "").trim(); if (/^1\d{10}$/.test(p)) phones.push(p); }
  for (var a = 0; a < phones.length; a++) { if (body.indexOf(phones[a]) !== -1) return phones[a]; }
  var ms = body.match(/1\d{2}\*+\d{4}/g) || [];
  for (var b = 0; b < ms.length; b++) {
    var head = ms[b].slice(0, 3), tail = ms[b].slice(-4);
    for (var c = 0; c < phones.length; c++) { if (phones[c].slice(0, 3) === head && phones[c].slice(-4) === tail) return phones[c]; }
  }
  return "";
}

async function runCheckin(acc) {
  var hasJwt = !!loadJwt(acc.phone);
  var hasTicket = !!(acc.ticket || savedTicketFor(acc.phone));
  var jarErr = "";
  var jar0 = accountCookie(acc.phone);
  if (jar0) {
    try {
      return await runWithSession({ sessionCookie: { raw: jar0 }, referer: BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID, phone: acc.phone });
    } catch (e) { jarErr = (e.message || String(e)); log("[" + phoneTag(acc.phone) + "] 本号 Cookie 失效，改走换会话: " + jarErr); }
  }
  var mintErr = "";
  if (hasJwt || hasTicket) {
    try {
      var session = await mintSession(acc);
      return await runWithSession(session);
    } catch (e) {
      // 票据/JWT 换会话失败（如 APP登录状态已过期）：不直接报错，改走抓到的签到页会话
      mintErr = (e.message || String(e));
      log("[" + phoneTag(acc.phone) + "] 换会话失败，改走会话兜底: " + mintErr);
    }
  }
  var preErr = (jarErr ? "本号Cookie失败[" + jarErr + "]；" : "") + (mintErr ? "换会话失败[" + mintErr + "]；" : "");
  var bs = null;
  try { bs = JSON.parse(getData("cmcc_session_" + acc.phone.slice(-4)) || "null"); } catch (e) {}
  if ((!bs || !bs.value) && acc.sessionStr) {
    var eqi = String(acc.sessionStr).indexOf("=");
    if (eqi > 0) bs = { name: String(acc.sessionStr).slice(0, eqi).trim(), value: String(acc.sessionStr).slice(eqi + 1).trim(), saved_at: 0 };
  }
  if (bs && bs.name && bs.value) {
    try {
      return await runWithSession({ sessionCookie: { name: bs.name, value: bs.value }, referer: BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID });
    } catch (e) {
      var be = (e.message || String(e));
      throw new Error(preErr + "本号会话失败[" + be + "]（会话只有 30 分钟，过期重开签到页）");
    }
  }
  var sessions = loadSessions();
  if (sessions.length) {
    var lastErr = null;
    for (var i = 0; i < sessions.length; i++) {
      try {
        return await runWithSession({ sessionCookie: { name: sessions[i].name, value: sessions[i].value }, referer: BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID });
      } catch (e) { lastErr = e; }
    }
    var se = lastErr ? (lastErr.message || String(lastErr)) : "抓到的会话已失效";
    throw new Error(preErr + "会话兜底失败[" + se + "]");
  }
  if (preErr) throw new Error(preErr + "且无抓到的会话可兜底");
  throw new Error("无可用凭证：先打开移动 App 首页停留几秒抓票据（或把票据粘到 BoxJS 的 ck 里）");
}

// ------------------------------------------------------------ 定时模式
async function cronMain() {
  var arg = parseArgument();
  var mode = SCRIPT_MODE;
  var sections = [];
  var allOk = true;
  var didWork = false;

  // 账号：BoxJS 手机号（票据从抓取存档读，JWT 按号缓存 30 天，每次现换 30 分钟会话）
  var accounts = [];
  for (var i = 1; i <= 4; i++) {
    var phone = String(arg["phone" + i] || (i === 1 ? arg.phonenumber : "") || "").trim();
    if (!phone) continue;
    if (!/^1\d{10}$/.test(phone)) { sections.push("👤 " + phone + "\n手机号格式不对"); allOk = false; continue; }
    var rec = null;
    try { rec = JSON.parse(getData("cmcc_acc_" + phone) || "null"); } catch (e) {}
    var rawCk = String(arg["ck" + i] || "").trim();
    var ticket = (rawCk.indexOf("ticketID") !== -1 || rawCk.indexOf("JSESSIONID") !== -1) ? rawCk : savedTicketFor(phone);
    accounts.push({
      phone: phone, ticket: ticket, sessionStr: String(arg["sess" + i] || "").trim(),
      province: String((rec && rec.province) || arg.province || "731"),
      city: String((rec && rec.city) || arg.city || "0731")
    });
  }

  var doneMap = {};
  if (mode === "checkin") {
    var pool = loadAccountsV3().filter(function (x) { return !x.phone; });
    pool.sort(function (a, b) { return (b.saved_at || 0) - (a.saved_at || 0); });
    for (var pi = 0; pi < pool.length; pi++) {
      var jarC = pool[pi].cookie;
      var sessP = { sessionCookie: { raw: jarC }, referer: BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID, phone: "" };
      var rawMs = null;
      try { rawMs = await markstatusRaw(sessP); } catch (e) {}
      if (!rawMs || rawMs.code !== "SUCCESS") continue;
      var owner = identifyPhone(rawMs.body);
      if (!owner || doneMap[owner]) continue;
      var inRoster = false;
      accounts.forEach(function (a2) { if (a2.phone === owner) inRoster = true; });
      if (!inRoster) continue;
      sessP.phone = owner;
      try {
        var rr = await runWithSession(sessP);
        if (!rr.ok) allOk = false;
        sections.push("👤 " + phoneTag(owner) + "\n" + rr.lines.join("\n"));
      } catch (e) {
        allOk = false;
        sections.push("👤 " + phoneTag(owner) + "\n❌ 签到失败: " + (e.message || e));
      }
      upsertAccount(owner, jarC);
      doneMap[owner] = true;
      didWork = true;
    }
  }

  for (var j = 0; j < accounts.length; j++) {
    var acc = accounts[j];
    var tag = phoneTag(acc.phone);
    if (doneMap[acc.phone]) { didWork = true; continue; }
    try { writeBoxCk(acc.phone, savedTicketFor(acc.phone) || acc.ticket); } catch (e) {}
    try {
      if (mode === "keepalive") {
        var ks = await mintSession(acc);
        await queryMarkstatus(ks);
        sections.push("👤 " + tag + "\n保活成功（凭证有效）");
      } else {
        var res = await runCheckin(acc);
        if (!res.ok) allOk = false;
        sections.push("👤 " + tag + "\n" + res.lines.join("\n"));
      }
      didWork = true;
    } catch (e) {
      allOk = false; didWork = true;
      sections.push("👤 " + tag + "\n❌ " + (mode === "keepalive" ? "保活失败" : "签到失败") + ": " + (e.message || e));
      log("[" + tag + "] 失败: " + (e.message || e));
    }
  }

  // 没配手机号时才走抓到的签到页会话（30 分钟有效，只适合刚抓完手动跑）
  if (!accounts.length) {
    var sessions = loadSessions();
    for (var s = 0; s < sessions.length; s++) {
      var sess = sessions[s];
      var label = "账号 " + (s + 1);
      var session = { sessionCookie: { name: sess.name, value: sess.value }, referer: BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID };
      try {
        if (mode === "keepalive") { await queryMarkstatus(session); sections.push("👤 " + label + "\n保活成功"); }
        else { var r1 = await runWithSession(session); if (!r1.ok) allOk = false; sections.push("👤 " + label + "\n" + r1.lines.join("\n")); }
        didWork = true;
      } catch (e) {
        allOk = false; didWork = true;
        sections.push("👤 " + label + "\n❌ 失败: " + (e.message || e) + "\n会话只有 30 分钟：请在 BoxJS 填手机号走票据/JWT 路线。");
      }
    }
  }

  if (!didWork && !sections.length) {
    if (mode === "checkin") notify("中国移动 ❌ 未配置账号", "", "到 BoxJS「移动签到」填手机号，并打开移动 App 首页一次抓原生票据。");
    else log("无账号，保活跳过");
    $done(); return;
  }
  var title = mode === "keepalive" ? "中国移动保活 " : "中国移动签到 ";
  notify(title + (allOk ? "✅ 完成" : "❌ 有失败"), "", sections.join("\n\n"));
  $done();
}

// ------------------------------------------------------------ 入口
if (typeof $response !== "undefined" && $response && typeof $request !== "undefined" && $request && String($request.url || "").indexOf("mark31/markstatus") !== -1) {
  captureBindPhone();
} else if (typeof $request !== "undefined" && $request) {
  captureMain();
} else {
  cronMain();
}
