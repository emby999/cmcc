// 中国移动「签到专属AI豆」话费券自动兑换（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_gold.py 全新移植
// 用途：签到有礼页「签到专属AI豆兑换」商城自动兑换话费券（AI豆 1:1 抵扣月度话费额度，
//       getExchangeList 的 currentFee 即 AI豆余额）。话费券每日限量、先到先得。
// 兑换策略（照原脚本 issue #12）：只兑话费券，按面额从高到低顶格兑——
//   5元 → 2元 → 1.5元 → 1元；0.5 元档与「充值加赠券」一律不兑。
//   每兑一张重新取余额与状态再选下一档；库存 stock<=100 视为已抢光（前端同款判定）；
//   商品每期限兑一次（兑过显示 USED），AI豆不足/当日抢光/已兑过均安全跳过，重复运行幂等。
//   错误码（原版）：1 内部员工不在兑换范围；2/3 今日已抢光；其他 兑换失败。
// 会话：与签到脚本共用同一套 SSO/JWT——票据由 CMCC-Checkin-QX2.js 的抓取行存入本机，
//       BoxJS 里填 phone1~phone4，逐号执行、一条汇总通知。本文件只有兑换，没有其他逻辑。
// QX 任务行（task_local，每天 09:05）：
//   5 9 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Gold-QX2.js, tag=AI豆兑换话费券, enabled=true

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const API_TASK = BASE + "/qwhdhub/api/mark/task";
const LIST_URL = API_TASK + "/getExchangeList";
const STOCK_URL = API_TASK + "/checkStock";
const EXCHANGE_URL = API_TASK + "/exchange";
const ACTIVITY_ID = "1021122301";
const CHANNEL_ID = "P00000109876";
const ACT_URL = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;

// 兑换优先级：面额从高到低顶格；0.5 元档与「充值加赠券」不在清单，一律不兑
const TIER_NAMES = ["5元话费券", "2元话费券", "1.5元话费券", "1元话费券"];
const MIN_STOCK = 100;   // 前端同款判定：剩余 <=100 即视为已抢光
const MAX_ROUNDS = 8;    // 单商品每期限兑一次，轮次上限仅作兜底

function log(m) { console.log("[移动AI豆兑换] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }
function fmtG(x) { var n = parseFloat(x); return isNaN(n) ? "0" : String(n); }        // 近似 Python 的 %g
function fmtInt(x) { var n = parseFloat(x); return isNaN(n) ? 0 : Math.trunc(n); }     // 近似 Python int(float(x))
function sleep(ms) { return new Promise(function (res) { try { setTimeout(res, ms); } catch (e) { res(); } }); }

// ---------- Cookie 罐（与签到脚本一致，移植自原项目 requests.Session 的行为） ----------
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

// ---------- BoxJS（与签到脚本一致） ----------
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

// ---------- JWT 缓存（按号码，与签到脚本一致） ----------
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

// ---------- 换会话（与签到脚本一致，移植自原项目 exchange_session） ----------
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
    if (ct.code !== "SUCCESS") throw new Error("appTokenLogin 失败: " + (ct.code || "") + " " + (ct.msg || "") + " —— 通常是 app_token 过期，请重新抓包更新凭证");
    resp = ct;
  }
  var data = resp.data || {};
  if (data.jwt) saveJwt(acc.phone, data.jwt);
  if (!data.url) throw new Error("登录响应无活动页地址");
  if (String(data.url).indexOf("https://wx.10086.cn/") !== 0) throw new Error("登录响应活动页地址不在白名单");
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

// ---------- 兑换业务（移植自 cmcc_gold.py） ----------
async function apiPost(jar, referer, url, payload) {
  var r = await httpPost(url, payload, apiHeaders(referer, jar), null);
  var resp = parseJsonSafe(r.body);
  if (!resp) throw new Error("接口响应非 JSON: " + url);
  return resp;
}
async function fetchState(jar, referer) {
  var resp = await apiPost(jar, referer, LIST_URL, { channel: "app" });
  var data = resp.data || {};
  var prizes = Array.isArray(data.prizes) ? data.prizes : [];
  function num(key) { var n = parseFloat(data[key]); return isNaN(n) ? 0 : n; }
  return { balance: num("currentFee"), data: data, prizes: prizes };
}
function pickTarget(prizes, balance) {
  // 按 TIER_NAMES 顺序选第一个可兑档：在架、库存充足、AI豆足够
  var byName = {};
  prizes.forEach(function (p) { if (p && p.name != null) byName[p.name] = p; });
  for (var i = 0; i < TIER_NAMES.length; i++) {
    var p = byName[TIER_NAMES[i]];
    if (!p || p.status !== "WITHOUT") continue;              // USED 已兑过 / IN_QUEUE 发货中 / 下架
    if ((parseFloat(p.stock) || 0) <= MIN_STOCK) continue;
    if ((parseFloat(p.cost) || 0) > balance) continue;
    return p;
  }
  return null;
}

async function runGold(acc) {
  // 会话建立失败重试一次（照原脚本）
  var sess = null, lastErr = null;
  for (var attempt = 1; attempt <= 2; attempt++) {
    try { sess = await exchangeSession(acc); break; }
    catch (e) { lastErr = e; log(tail(acc.phone) + " 会话建立失败，重试一次"); }
  }
  if (!sess) throw lastErr || new Error("会话建立失败");
  var jar = sess.jar, referer = sess.referer;

  var state = await fetchState(jar, referer);
  var lines = ["[余额] AI豆 " + fmtG(state.balance) + "（累计 " + fmtG(state.data.totalFee) + "，已兑 " + fmtG(state.data.exchangeFee) + "）"];
  TIER_NAMES.forEach(function (name) {
    var p = null;
    state.prizes.forEach(function (x) { if (x && x.name === name && !p) p = x; });
    if (p) {
      var stock = fmtInt(p.stock);
      var stateText = { "WITHOUT": "可兑", "USED": "已兑过" }[p.status] || p.status || "?";
      if (p.status === "WITHOUT" && stock <= MIN_STOCK) stateText = "已抢光";  // 前端同款判定
      lines.push("[档位] " + name + " " + fmtInt(p.cost) + "豆 库存 " + stock + "（" + stateText + "）");
    }
  });

  var exchanged = [], failed = [];
  for (var round = 0; round < MAX_ROUNDS; round++) {
    state = await fetchState(jar, referer);                    // 每兑一张重取余额与状态
    var target = pickTarget(state.prizes, state.balance);
    if (!target) break;

    var stockResp = await apiPost(jar, referer, STOCK_URL, { prizeId: target.id });
    var left = (stockResp.data || {}).stock;
    if (typeof left !== "number" || left <= MIN_STOCK) {
      log(target.name + " 库存不足（" + left + "），看下一档");
      target.status = "SOLDOUT";
      continue;
    }

    var resp = await apiPost(jar, referer, EXCHANGE_URL, { prizeId: target.id });
    if (resp.code === "SUCCESS") {
      exchanged.push(target.name);
      lines.push("[兑换] " + target.name + " 成功，去 App「我的奖品」核销");
      await sleep(1000);
      continue;
    }
    // FAILED 时 data=错误码：1 内部员工不在范围；2/3 今日已抢光；其他 兑换失败
    var err = resp.data;
    var reason = ({ 1: "内部员工不在兑换范围", 2: "今日已抢光", 3: "今日已抢光" })[err] || ("未知错误码 " + err);
    lines.push("[兑换] " + target.name + " 失败：" + reason);
    failed.push(target.name);
    if (err === 1) break;
  }

  if (!exchanged.length && !failed.length) {
    lines.push("[兑换] 本次无可兑档位（AI豆不足/已兑过/已抢光）");
  }
  return lines;
}

// ---------- 入口：逐号执行，一条汇总通知 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ AI豆兑换话费券", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      var lines = await runGold(acc);
      sections.push("👤 " + tag + "\n" + lines.join("\n"));
      okCount++;
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ 兑换失败: " + (e.message || e));
    }
  }
  notify(okCount === accounts.length ? "✅ AI豆兑换话费券完成" : "AI豆兑换话费券结果（" + okCount + "/" + accounts.length + "）", "", sections.join("\n"));
  $done();
}

if (typeof $request !== "undefined" && $request) {
  $done({});  // 本脚本只用于定时任务，误挂重写时直接放行
} else {
  cronMain();
}
