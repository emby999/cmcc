// 中国移动「评价有礼」自动满分评价 + 评价币兑换（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_rate.py 移植
// 用途：同一 qwhdhub SSO 通道下的评价活动（入口 /qwhdhub/assess/1024071116，活动名「评价得好礼」，
//       2026-12-31 结束），每周可评价一次，满分 10 分得 10 评价币；评价币可兑换流量/话费券，
//       每月限兑 4 次，活动结束即清零。
// 逻辑（照原脚本）：markStatus 看本周机会（chance，服务端判定，每周一次）→ 有机会则满分提交
//       assess?score=10 → account/query 查余额 → activity/info 档位 + prizeStatus 库存/资格/月剩余次数
//       → 默认自动兑「2元话费券」（20 币，原脚本 --exchange 的默认行为；余额不足先攒币跳过，不误扣）。
// 会话：JWT 是账号级凭证，换会话时 actUrl 换成评价活动页 ENTRY 即可（不消耗新的票据）；
//       票据/JWT 与签到脚本共用本机存储，BoxJS 填 phone1~phone4，逐号执行、一条汇总通知。
// QX 任务行（task_local，每周一 09:25）：
//   25 9 * * 1 https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Rate-QX2.js, tag=评价有礼, enabled=true

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const QWHD_BASE = BASE + "/qwhdhub";
const ACTIVITY_ID = "1021122301";
const CHANNEL_ID = "P00000109876";
const ACT_URL = BASE + "/qwhdhub/qwhdmark/" + ACTIVITY_ID + "?channelId=" + CHANNEL_ID;
// 评价活动页入口（原脚本 ENTRY，公开分享链接，非个人凭证；不同省份/渠道入口不同时替换 query 参数）
const ENTRY = BASE + "/qwhdhub/assess/1024071116?A_C_CODE=mbQ0p2z44K&channelId=P00000054182&yx=1182211444";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;

function log(m) { console.log("[移动评价有礼] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }
function showVal(v) { return (v === undefined || v === null) ? "?" : v; }   // 近似原脚本 .get(key, '?')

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

// ---------- 换会话（与签到脚本一致；actUrl 可换，原脚本 ActConfig 的做法） ----------
async function exchangeSession(acc, actUrl) {
  var jar = new Jar();
  var r1 = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(actUrl || ACT_URL), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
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

// ---------- qwhdhub 接口统一调用（移植自 cmcc_rate.py 的 _request） ----------
// 网关偶发返回 HTML（限流/会话过期）按失败结构返回，不抛错中断后续查询。
async function request(jar, referer, method, path, params) {
  var url = QWHD_BASE + path;
  try {
    var r;
    if (method === "GET") {
      var qs = [];
      if (params) Object.keys(params).forEach(function (k) { qs.push(encodeURIComponent(k) + "=" + encodeURIComponent(params[k])); });
      if (qs.length) url += "?" + qs.join("&");
      r = await httpGet(url, apiHeaders(referer, jar), null);
    } else {
      r = await httpPost(url, params || {}, apiHeaders(referer, jar), null);
    }
    var resp = parseJsonSafe(r.body);
    if (!resp) return { code: "HTTP_" + (r.status || 0), msg: "响应非 JSON" };
    return resp;
  } catch (e) {
    return { code: "NETWORK_ERROR", msg: String((e && e.message) || e) };
  }
}

// ---------- 评价业务（移植自 cmcc_rate.py 的 run） ----------
async function runRate(acc) {
  // act_url 换成评价活动页（原脚本 ActConfig：jwt 账号级通用，换票不消耗新的 app_token）
  var sess = await exchangeSession(acc, ENTRY);
  var jar = sess.jar, referer = sess.referer;
  var lines = [];
  var failed = false;

  // ① 本周评价机会：markStatus.data = {score: 上次评分, chance: 本周是否还有机会}
  var st = (await request(jar, referer, "GET", "/assess/markStatus")).data || {};
  if (st.chance) {
    var r = await request(jar, referer, "GET", "/assess/assess", { score: 10, time: Date.now() });
    if (r.code === "SUCCESS") {
      lines.push("满分评价成功，+10 评价币");
    } else {
      lines.push("评价失败: " + r.code + " " + (r.msg || ""));
      failed = true;
    }
  } else {
    lines.push("本周已评过（上次 " + showVal(st.score) + " 分），无需操作");
  }

  // ② 评价币余额：account/query 的 balance 是真实余额（prizeStatus.remain 是月剩余兑换次数）
  var accData = (await request(jar, referer, "POST", "/account/query")).data || {};
  lines.push("评价币余额 " + showVal(accData.balance) + "（累计获得 " + showVal(accData.income) + "，累计消费 " + showVal(accData.outcome) + "）");

  // ③ 档位表：activity/info 给名称与所需评价币，prizeStatus 给库存/资格与剩余次数
  var info = (await request(jar, referer, "GET", "/activity/info")).data || {};
  var prizeMeta = {};
  (Array.isArray(info.prizes) ? info.prizes : []).forEach(function (p) { if (p && p.id != null) prizeMeta[String(p.id)] = p; });
  var pz = (await request(jar, referer, "GET", "/assess/prizeStatus")).data || {};
  var statusMap = pz.prizeStatusHashMap || {};
  var statusKeys = {};
  Object.keys(statusMap).forEach(function (k) { statusKeys[String(k)] = true; });
  var remainLabel = pz.convertType === "mon" ? "月剩余兑换次数" : "剩余兑换次数";
  var tierList = Object.keys(statusMap).map(function (pid) {
    var v = statusMap[pid] || {};
    var meta = prizeMeta[String(pid)] || {};
    return {
      text: (meta.name || pid) + "(" + showVal(meta.exchangePrice) + "币," + (v.stockStatus ? "有货" : "无货") + "/" + (v.chanceStatus ? "有资格" : "无资格") + ")",
      price: parseFloat(meta.exchangePrice) || 0
    };
  }).sort(function (a, b) { return a.price - b.price; }).map(function (x) { return x.text; });
  lines.push(remainLabel + ": " + showVal(pz.remain) + " 次；档位: " + (tierList.length ? tierList.join("、") : "无"));

  // ④ 兑换：默认自动兑话费券（原脚本 --exchange 的默认行为）——
  //    优先全名匹配「2元话费券」，避免未来新增其他话费类档位时误选；
  //    余额不足本地先跳过（对定时攒币场景友好），其余错误以服务端校验为准，不会误扣。
  var candidates = Object.keys(prizeMeta).filter(function (id) { return statusKeys[id]; }).map(function (id) { return prizeMeta[id]; });
  var meta = null;
  for (var i = 0; i < candidates.length; i++) { if (String(candidates[i].name || "").trim() === "2元话费券") { meta = candidates[i]; break; } }
  if (!meta) { for (var j = 0; j < candidates.length; j++) { if (String(candidates[j].name || "").indexOf("话费") !== -1) { meta = candidates[j]; break; } } }
  if (!meta) {
    lines.push("兑换: 档位列表中未找到话费券，跳过");
    failed = true;
  } else {
    var name = String(meta.name || meta.id);
    var price = parseFloat(meta.exchangePrice) || 0;
    var balance = accData.balance;
    if (typeof balance === "number" && price && balance < price) {
      lines.push("兑换 " + name + ": 余额 " + balance + " 币不足（需 " + price + "），先攒币，本次跳过");
    } else {
      var rr = await request(jar, referer, "GET", "/assess/redeem", { prizeId: meta.id, time: Date.now() });
      if (rr.code === "SUCCESS") {
        lines.push("兑换成功: " + name + "，券 48 小时内到账，请到 App「我的奖品」查看");
      } else {
        lines.push("兑换失败: " + rr.code + " " + (rr.msg || ""));
        failed = true;
      }
    }
  }

  if (failed) log(tail(acc.phone) + " 本次有失败项，详见通知");
  return lines;
}

// ---------- 入口：逐号执行，一条汇总通知 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 中国移动评价有礼", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      var lines = await runRate(acc);
      sections.push("👤 " + tag + "\n" + lines.join("\n"));
      okCount++;
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ 评价失败: " + (e.message || e));
    }
  }
  notify(okCount === accounts.length ? "✅ 中国移动评价有礼完成" : "中国移动评价有礼结果（" + okCount + "/" + accounts.length + "）", "", sections.join("\n"));
  $done();
}

if (typeof $request !== "undefined" && $request) {
  $done({});  // 本脚本只用于定时任务，误挂重写时直接放行
} else {
  cronMain();
}
