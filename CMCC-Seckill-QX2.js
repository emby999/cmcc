// 中国移动「签到有礼」假期秒杀抢券（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_seckill.py 移植
// 流程（与原脚本一致）：SSO 换会话 -> markSeckill/sysTime 校时 -> secConfig 取场次
//   -> todayMarkStatus 查资格（未签先 domark 补签）-> 等到开抢前 0.4 秒开始循环 redeem
//   （默认最多 6 发，间隔 0.35 秒；每 2 秒核对 leaveStock，没货立刻停手）。
// 场次时间以 secConfig 实际返回为准，任务行须设在最早一场开抢前 1 分钟启动；
// 假期场次各期不同，每期先手动跑一次看日志/通知里的场次，再改任务行时间。
// 任务行示例（周三 08:00 场，提前 1 分钟启动）：
//   59 7 * * 3 https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Seckill-QX2.js
// 凭证与主签到脚本共用（BoxJS phone1~phone4 + 抓到的票据/JWT 缓存），无需单独抓取。
// 本文件只作定时任务运行，不要配到重写里。

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const API_MARK = BASE + "/qwhdhub/api/mark";
const ACTIVITY_ID = "1021122301";
const CHANNEL_ID = "P00000109876";
const ACT_URL = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;

function log(m) { console.log("[移动秒杀] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }
function sleep(sec) { return new Promise(function (r) { setTimeout(r, Math.max(0, sec * 1000)); }); }
function fmtG(x) { var n = Number(x); if (!isFinite(n)) return String(x); return String(Math.round(n * 1e6) / 1e6); }
// 北京时间格式化（活动时间均为北京时间；用 UTC+8 平移后取 UTC 字段，不依赖设备时区）
function fmtBJ(ms, withSec) {
  var d = new Date(ms + 8 * 3600 * 1000);
  function p(n) { return (n < 10 ? "0" : "") + n; }
  var s = p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes());
  if (withSec) s += ":" + p(d.getUTCSeconds());
  return s;
}
function beijingTodayStr() {
  var d = new Date(Date.now() + 8 * 3600 * 1000);
  function p(n) { return (n < 10 ? "0" : "") + n; }
  return "" + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate());
}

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

function httpGet(url, headers, jar, timeout) {
  var h = Object.assign({}, headers || {});
  if (jar && jar.header()) h["Cookie"] = jar.header();
  return $task.fetch({ url: url, method: "GET", headers: h, timeout: timeout || HTTP_TIMEOUT }).then(function (resp) {
    if (jar) jar.absorb(resp.headers || {});
    return { status: resp.statusCode, headers: resp.headers || {}, body: resp.body };
  });
}
function httpPost(url, body, headers, jar, timeout) {
  var h = Object.assign({ "Content-Type": "application/json;charset=UTF-8" }, headers || {});
  if (jar && jar.header()) h["Cookie"] = jar.header();
  return $task.fetch({ url: url, method: "POST", headers: h, body: (typeof body === "string" ? body : JSON.stringify(body || {})), timeout: timeout || HTTP_TIMEOUT }).then(function (resp) {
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

// ---------- JWT 缓存（按号码，与主签到脚本共用同一份） ----------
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
async function exchangeSession(acc, actUrl) {
  actUrl = actUrl || ACT_URL;
  var jar = new Jar();
  var r1 = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(actUrl), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
  var m = /loginPath\s*=\s*'([^']+)'/.exec(r1.body || "");
  if (!m) throw new Error("登录页未返回 sid，SSO 入口可能已变更");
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
    if (ct.code !== "SUCCESS") throw new Error("appTokenLogin 失败: " + (ct.msg || ct.code || "未知"));
    resp = ct;
  }
  var data = resp.data || {};
  if (data.jwt) saveJwt(acc.phone, data.jwt);
  if (!data.url) throw new Error("登录响应无活动页地址");
  await httpGet(data.url, { "User-Agent": USER_AGENT }, jar);
  if (!jar.sessionToken()) throw new Error("未取得活动会话令牌，会话兑换失败");
  return { jar: jar, referer: data.url, viaJwt: viaJwt };
}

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
async function doMark(jar, referer, date) {
  var r = await httpPost(API_MARK + "/mark31/domark", JSON.stringify({ date: date }), apiHeaders(referer, jar), null);
  return parseJsonSafe(r.body) || {};
}

// ---------- 秒杀业务（移植自 cmcc_seckill.py） ----------
var SYSTIME_URL = API_MARK + "/markSeckill/sysTime";
var SECCONFIG_URL = API_MARK + "/markSeckill/secConfig";
var TODAY_MARK_URL = API_MARK + "/markSeckill/todayMarkStatus";
var REDEEM_URL = API_MARK + "/markSeckill/redeem";
// 触达即终态的 redeem status：不再浪费请求
var STOP_STATUSES = {
  "PRIZE_NO_STOCK": "券已抢完",
  "ZONE_TODAY_COMPLETE": "今日已完成中奖（无需再抢）",
  "PRIZE_LIMIT_DAY": "当日中奖次数已用完",
  "PRIZE_LIMIT_MONTH": "当月中奖次数已用完",
  "PRIZE_RESTRIC_LIMIT": "活动期间中奖次数已达上限",
  "WORK_ORDER_RESTRIC_LIMIT": "工单限流（黑名单/风控）"
};
var KEEPALIVE_INTERVAL = 480; // 会话 cookie 滑动 30 分钟，长等时的心跳间隔（秒）
var REDEEM_INTERVAL = 0.35;   // 重试间隔秒（原脚本 --interval 默认值）
var REDEEM_LEAD = 0.4;        // 提前开火秒数，抵消网络延迟（原脚本 --lead 默认值）
var REDEEM_MAX_ATTEMPTS = 6;  // 最大尝试次数（原脚本 --max-attempts 默认值）

async function apiPost(jar, referer, url, payload) {
  var r = await httpPost(url, payload || {}, apiHeaders(referer, jar), jar, 10);
  return parseJsonSafe(r.body) || {};
}

// 服务器当前毫秒时间；sysTime 解析失败时用 Date 响应头兜底（秒级精度）
async function serverNowMs(jar, referer) {
  try {
    var resp = await apiPost(jar, referer, SYSTIME_URL);
    var ms = (resp.data || {}).sysTime;
    if (typeof ms === "number" && isFinite(ms)) return ms;
    log("sysTime 响应格式变化: " + JSON.stringify(resp).slice(0, 200));
  } catch (e) { log("sysTime 请求失败: " + (e.message || e)); }
  try {
    var r = await httpPost(SYSTIME_URL, {}, apiHeaders(referer, jar), jar, 10);
    var date = r.headers["Date"] || r.headers["date"];
    if (date) { var t = Date.parse(date); if (!isNaN(t)) return t; }
  } catch (e) { log("Date 响应头兜底失败: " + (e.message || e)); }
  throw new Error("无法获取服务器时间（sysTime 与 Date 响应头均不可用）");
}

// 拉秒杀场次。风控/异常时 data 会退化为字符串，这里只判类型不硬解
async function secConfigZones(jar, referer) {
  var resp = await apiPost(jar, referer, SECCONFIG_URL);
  var data = resp.data;
  var skd = (data && typeof data === "object") ? data.secKillData : null;
  var zones = (skd && typeof skd === "object" && Array.isArray(skd.secKillZones)) ? skd.secKillZones : null;
  return { zones: zones, resp: resp };
}

// 指定场次当前剩余库存；查询失败/字段异常一律返回 null（未知）
async function queryStock(jar, referer, secId) {
  var zones = null;
  try { zones = (await secConfigZones(jar, referer)).zones; }
  catch (e) { log("库存查询失败: " + (e.message || e)); return null; }
  var list = zones || [];
  for (var i = 0; i < list.length; i++) {
    if (String(list[i].id) === String(secId)) {
      var v = Number((list[i].prize || {}).leaveStock);
      return isNaN(v) ? null : v;
    }
  }
  return null;
}

// 选出当前进行中或下一场即将开始的场次
function pickZone(zones, nowMs) {
  for (var i = 0; i < zones.length; i++) {
    if (Number(zones[i].startTime) <= nowMs && nowMs <= Number(zones[i].endTime)) {
      return { zone: zones[i], active: true };
    }
  }
  var upcoming = zones.filter(function (z) { return Number(z.startTime) > nowMs; })
    .sort(function (a, b) { return Number(a.startTime) - Number(b.startTime); });
  return { zone: upcoming.length ? upcoming[0] : null, active: false };
}

// 秒杀资格 = 完成当日签到。未签则先走同活动的 domark 补签
async function ensureEligible(jar, referer) {
  var resp = await apiPost(jar, referer, TODAY_MARK_URL);
  var data = resp.data;
  if (data && typeof data === "object" && data.markStatus === "marked") return true;
  log("今日未签到，先补签获取秒杀资格...");
  try {
    var result = await doMark(jar, referer, beijingTodayStr());
    log("补签响应: code=" + result.code + " status=" + result.status + " msg=" + (result.msg || ""));
  } catch (e) { log("补签请求失败: " + (e.message || e)); }
  var resp2 = await apiPost(jar, referer, TODAY_MARK_URL);
  var data2 = resp2.data;
  return !!(data2 && typeof data2 === "object" && data2.markStatus === "marked");
}

// 睡到 targetSec（本地时钟秒）。超过一个心跳周期就定期发请求保活会话
async function waitUntil(targetSec, jar, referer) {
  while (true) {
    var remain = targetSec - Date.now() / 1000;
    if (remain <= 0) return;
    await sleep(Math.min(remain, KEEPALIVE_INTERVAL));
    if (targetSec - Date.now() / 1000 > 60) {
      try {
        await apiPost(jar, referer, TODAY_MARK_URL);
        log("会话心跳 ok，距开抢还有 " + ((targetSec - Date.now() / 1000) / 60).toFixed(1) + " 分钟");
      } catch (e) { log("会话心跳失败: " + (e.message || e)); }
    }
  }
}

// 开抢主循环。被拒后核对 leaveStock，没货立刻停手。返回 {resp, reason}
async function fireRedeem(jar, referer, zone, deadlineSrvMs, offsetMs) {
  var payload = { secId: String(zone.id), prizeId: String(zone.prize.id) };
  log("开始抢购: " + zone.prize.name + " (secId=" + payload.secId + " prizeId=" + payload.prizeId + ")");
  // 开场几秒专心出手，2 秒内不插库存查询；之后每次被拒间隔 2 秒核对一次
  var lastStockCheck = Date.now() / 1000;
  for (var attempt = 1; attempt <= REDEEM_MAX_ATTEMPTS; attempt++) {
    if (Date.now() + offsetMs > deadlineSrvMs) return { resp: null, reason: "场次窗口已结束" };
    var resp = null;
    try {
      resp = await apiPost(jar, referer, REDEEM_URL, payload);
    } catch (e) {
      log("第" + attempt + "发请求异常: " + (e.message || e));
      await sleep(REDEEM_INTERVAL);
      continue;
    }
    var code = resp.code, status = resp.status, msg = resp.msg || "";
    log("第" + attempt + "发: code=" + code + " status=" + status + " msg=" + msg);
    if (code === "SUCCESS") return { resp: resp, reason: "SUCCESS" };
    if (status && Object.prototype.hasOwnProperty.call(STOP_STATUSES, status)) {
      return { resp: resp, reason: status };
    }
    // NOT_TIME_IN（提前量打早了）与其他未知错误：密集重试直到开抢/窗口结束
    var now = Date.now() / 1000;
    if (now - lastStockCheck >= 2.0) {
      lastStockCheck = now;
      var stock = await queryStock(jar, referer, payload.secId);
      log("库存核对: " + (stock === null ? "未知" : "剩 " + fmtG(stock)));
      if (stock === 0) return { resp: null, reason: "库存已抢完（leaveStock=0），停手" };
    }
    await sleep(status === "NOT_TIME_IN" ? 0.05 : REDEEM_INTERVAL);
  }
  // 收尾再核对一次，区分“没抢到”和“根本没货”
  var stock2 = await queryStock(jar, referer, payload.secId);
  if (stock2 === 0) return { resp: null, reason: "库存已抢完（leaveStock=0）" };
  if (stock2 === null) return { resp: null, reason: "连续 " + REDEEM_MAX_ATTEMPTS + " 发未中（库存未知）" };
  return { resp: null, reason: "连续 " + REDEEM_MAX_ATTEMPTS + " 发未中（剩余库存 " + fmtG(stock2) + "）" };
}

// 单号完整流程（对应原脚本 run() 的常规路径，不含 --dry-run/--once/--at 调试开关）
async function runSeckill(acc) {
  // 会话建立兜底重试一次
  var sess = null, lastErr = null;
  for (var a = 1; a <= 2; a++) {
    try { sess = await exchangeSession(acc); break; }
    catch (e) { lastErr = e; if (a === 1) log("会话建立失败，重试一次"); }
  }
  if (!sess) throw lastErr || new Error("会话建立失败");
  var jar = sess.jar, referer = sess.referer;

  var srvMs = await serverNowMs(jar, referer);
  var offsetMs = srvMs - Date.now();
  log("服务器时间 " + fmtBJ(srvMs, true) + "，本机时钟偏移 " + (offsetMs >= 0 ? "+" : "") + Math.round(offsetMs) + " ms");

  var cz = await secConfigZones(jar, referer);
  if (!cz.zones) {
    return { ok: false, text: "今日无场次（secConfig 未返回场次：活动未配置/已结束/风控）" };
  }
  log("共 " + cz.zones.length + " 个场次:");
  cz.zones.forEach(function (z) {
    var prize = z.prize || {};
    var stock = prize.leaveStock;
    var stockTxt = (stock === undefined || stock === null) ? "未知" : (Number(stock) ? "剩 " + fmtG(stock) : "已抢完");
    log("  场次" + z.id + " " + fmtBJ(Number(z.startTime), true) + " ~ " + fmtBJ(Number(z.endTime), true) + "  " + prize.name + " (prizeId=" + prize.id + ", 库存" + stockTxt + ")");
  });

  var picked = pickZone(cz.zones, srvMs);
  var zone = picked.zone, active = picked.active;
  if (!zone) return { ok: false, text: "没有可参与的场次（全部已结束）" };
  var startSrvMs = Number(zone.startTime), endSrvMs = Number(zone.endTime);
  var prize = zone.prize || {};
  var sessTime = fmtBJ(startSrvMs, false);
  log("选定场次" + zone.id + "：" + fmtBJ(startSrvMs, true) + " 开抢（" + (active ? "进行中" : "距开始 " + Math.round((startSrvMs - srvMs) / 1000) + " 秒") + "）");

  // 已抢到优先于库存判断（前端「去使用」>「已抢完」）：本场中过就不再打 redeem
  if (String(prize.status) === "1") {
    return { ok: true, text: "🎉 " + prize.name + "\n场次 " + sessTime + "，今日已抢到，无需重复抢购" };
  }
  // 开抢前先看库存：没货就不补签也不打 redeem，白费请求还容易被风控
  if (prize.leaveStock !== undefined && prize.leaveStock !== null && Number(prize.leaveStock) === 0) {
    return { ok: false, text: "选定场次库存已为 0（已被抢完），不发起抢购\n场次 " + sessTime + " " + prize.name };
  }

  var eligible = await ensureEligible(jar, referer);
  log("秒杀资格（当日签到）: " + (eligible ? "已具备" : "未获取！"));
  if (!eligible) {
    return { ok: false, text: "❌ 当日未签到且补签失败，无法参与秒杀" };
  }

  // 等到开抢（提前 lead 秒出手，抵消 RTT），然后循环抢
  if (!active) {
    await waitUntil(startSrvMs / 1000 - offsetMs / 1000 - REDEEM_LEAD, jar, referer);
  }
  var fr = await fireRedeem(jar, referer, zone, endSrvMs, offsetMs);
  if (fr.reason === "SUCCESS") {
    return { ok: true, text: "🎉 秒杀成功：" + prize.name + "\n场次 " + sessTime + "，请去 App「我的奖品」核销" };
  }
  if (fr.resp && fr.resp.status === "ZONE_TODAY_COMPLETE") {
    return { ok: true, text: "🎉 " + prize.name + "\n场次 " + sessTime + "，今日已完成中奖，无需重复抢购" };
  }
  var reasonTxt = STOP_STATUSES[fr.reason] ? (STOP_STATUSES[fr.reason] + "（" + fr.reason + "）") : fr.reason;
  return { ok: false, text: "秒杀未成功：" + reasonTxt + "\n场次 " + sessTime + " " + prize.name };
}

// ---------- 多号汇总 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 移动秒杀", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    try {
      var rr = await runSeckill(acc);
      sections.push("👤 " + phoneTag(acc.phone) + "\n" + rr.text);
      if (rr.ok) okCount++;
    } catch (e) {
      sections.push("👤 " + phoneTag(acc.phone) + "\n❌ 秒杀异常: " + (e.message || e));
    }
  }
  var title = okCount === accounts.length ? "✅ 移动秒杀完成" : "移动秒杀结果（" + okCount + "/" + accounts.length + "）";
  notify(title, "", sections.join("\n"));
  $done();
}

// ---------- 入口 ----------
if (typeof $request !== "undefined" && $request) {
  $done({});
} else {
  cronMain();
}
