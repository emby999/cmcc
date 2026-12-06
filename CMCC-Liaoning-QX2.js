// 中国移动辽宁「充值先领券」自动抽奖（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 liaoning/liaoning.py 移植
// ⚠️ 辽宁号码专用：仅限辽宁移动实名个人用户（行业卡/物联网卡/CPE/副号不支持），非辽宁号码会被活动地域校验拦截，报错原样呈现。
// 玩法：每日进活动页抽奖 1 次，随机中充值话费券（9~9.95 折折扣券/满减券/兑换券等，中奖存入 App「我的卡券」）；
//       做浏览任务可加抽奖机会；邀请类任务需真实好友，脚本跳过。
// 活动页：https://wx.10086.cn/qwhdhub/goldeneggs/1025093012（activityId 1025093012）
// 鉴权与签到脚本共用同一套：BoxJS 手机号 phone1~phone4 + $prefs 里的票据/JWT 缓存（cmcc_ticket_<尾号> / cmcc_jwt_<尾号>），
//       先用签到脚本的抓取行在 App 里抓过票据即可，本脚本只跑任务、不带抓取钩子。
// 换会话：GET /qwhdsso/login 取 sid（带会话 Cookie）-> POST appTokenLogin（优先缓存 JWT 续期，失效用票据）-> 回写新 JWT
//       -> GET 活动页地址落 SESSION_TOKEN -> task/list 做浏览任务 -> lottery/lotterySafely 抽奖（DO_TASK 时先做任务再重抽）。
// QX 任务行（task_local）：
//   45 9 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Liaoning-QX2.js, tag=辽宁充值领券, enabled=true

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const ACT_URL = BASE + "/qwhdhub/goldeneggs/1025093012?A_C_CODE=RLnnD8f2p6";
const BACK_URL = "https://wx.10086.cn/qwhdhub/goldeneggs/1025093012?A_C_CODE=RLnnD8f2p6&channelId=P00000003143#/";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;
const APP_VERSION_CODE = "12.0.3"; // 原项目 LNConfig 默认值（主签到脚本是 12.5.2，辽宁配置单独覆盖为 12.0.3）

function log(m) { console.log("[辽宁充值领券] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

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

// ---------- BoxJS（与签到脚本共用同一订阅） ----------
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
      province: geo.province || String(arg.province || "240"), // LNConfig 默认辽宁 240
      city: geo.city || String(arg.city || "0429")             // LNConfig 默认 0429
    });
  }
  return accounts;
}

// ---------- JWT 缓存（按号码，与签到脚本共用 cmcc_jwt_<尾号>） ----------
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

// ---------- 换会话（移植自原项目 exchange_session，act_url 换成本活动页） ----------
// 原项目 LNConfig 另有 jwt_seed（config.json 的 jwt 字段）首次播种缓存：QX 侧 JWT 由签到脚本
// 抓取 appTokenLogin 请求体时已写入同一缓存键，效果等价，故此处不另设播种入口。
async function exchangeSession(acc) {
  var jar = new Jar();
  var r1 = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(ACT_URL), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
  var m = /loginPath\s*=\s*'([^']+)'/.exec(r1.body || "");
  if (!m) throw new Error("登录页未返回 sid，SSO 入口可能已变更");
  var loginUrl = BASE + "/qwhdsso" + m[1];
  var baseBody = {
    provinceCode: acc.province, cityCode: acc.city,
    userCheckId: parseInt(acc.phone, 10).toString(16),
    carrierOperator: "002", appVersionCode: APP_VERSION_CODE,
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
    if (!acc.ticket) throw new Error("无缓存 JWT 且未抓到票据（请先用签到脚本在 App 打开一次签到页抓票据）");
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
async function fetchTaskList(jar, referer) {
  var r = await httpGet(BASE + "/qwhdhub/task/list?backUrl=" + encodeURIComponent(BACK_URL), apiHeaders(referer, jar), jar);
  var resp = parseJsonSafe(r.body) || {};
  return Array.isArray(resp.data) ? resp.data : [];
}

// 任务（移植自原项目 run_tasks，do=true 正式运行）：
// - type=browse：GET 任务 url 并跟随重定向访问目标页（startBrowse 即登记完成、无需 finish，
//   任务 url 须原样携带 dwzCode/targetUrl 参数），随后轮询 task/list 复查 taskStage；
// - type=share_view 等邀请类：需真实好友，跳过。
async function runTasks(jar, referer) {
  var out = [];
  var tasks = await fetchTaskList(jar, referer);
  for (var i = 0; i < tasks.length; i++) {
    var t = tasks[i] || {};
    var name = t.name || t.taskId;
    var stage = t.taskStage;
    var ttype = t.type || "";
    var turl = t.url || "";
    var add = t.earnOpportunity || 1;
    if (stage === "DONE") {
      out.push("✓ [任务] " + name + " 已完成");
    } else if (stage !== "UNDO") {
      out.push("· [任务] " + name + " 今日不可再做");
    } else if (ttype === "browse" && turl.indexOf("/qwhdhub/task/startBrowse") === 0) {
      try {
        await httpGet(BASE + turl, apiHeaders(referer, jar), jar);
        // 轮询代替固定等待：状态一登记为 DONE 就继续（原项目等待序列 0,1,2,3 秒）
        var cur = {};
        var waits = [0, 1, 2, 3];
        for (var w = 0; w < waits.length; w++) {
          if (waits[w]) await sleep(waits[w] * 1000);
          var list2 = await fetchTaskList(jar, referer);
          cur = {};
          for (var j = 0; j < list2.length; j++) { if (list2[j] && list2[j].taskId === t.taskId) { cur = list2[j]; break; } }
          if (cur.taskStage === "DONE") break;
        }
        if (cur.taskStage === "DONE") out.push("[任务] " + name + " 完成（+" + add + " 抽奖机会）");
        else out.push("[任务] " + name + " 未生效");
      } catch (e) {
        out.push("[任务] " + name + " 失败: " + (e.message || e));
      }
    } else {
      out.push("· [任务] " + name + "（" + (ttype || "未知类型") + "）需真实操作，跳过");
    }
    await sleep(300 + Math.random() * 300); // 原项目任务间随机停顿 0.3~0.6 秒
  }
  return out;
}

// 每日抽奖（移植自原项目 draw）：GET lotterySafely 一发直接开奖。
// 次数用完时返回 code=DO_TASK，data 为当前可做任务：browse 类直接访问其 url 即跳转完成，
// hvb 类对其 url 发 ajax（POST {}），完成后重抽一次；邀请类（share_view）需真实好友，跳过。
async function draw(jar, referer) {
  var r = await httpGet(BASE + "/qwhdhub/lottery/lotterySafely", apiHeaders(referer, jar), jar);
  var resp = parseJsonSafe(r.body);
  if (!resp) return "[抽奖] 响应异常（HTTP " + r.status + "）：该活动仅限辽宁移动号码参与";

  if (resp.code === "DO_TASK") {
    var task = resp.data || {};
    var ttype = task.type || "";
    var turl = task.url || "";
    if (ttype === "share_view" || ttype.indexOf("share") !== -1) {
      // 服务端按 UTC 计天：每日机会在北京时间 8 点刷新（原项目实测 winAt 差 8h）
      var bjHour = new Date(Date.now() + 8 * 3600 * 1000).getUTCHours();
      var tip = bjHour < 8 ? "（服务端按 UTC 计天，北京时间 8 点后刷新每日机会）" : "";
      return "[抽奖] 免费机会已用完；剩余任务为邀请类（需真实好友），跳过" + tip;
    }
    if (turl) {
      log("[任务] DO_TASK " + (task.name || "") + "（" + ttype + "），尝试完成");
      try {
        if (ttype === "hvb") await httpPost(BASE + turl, "{}", apiHeaders(referer, jar), jar);
        else await httpGet(BASE + turl, apiHeaders(referer, jar), jar);
        await sleep(1000);
        r = await httpGet(BASE + "/qwhdhub/lottery/lotterySafely", apiHeaders(referer, jar), jar);
        resp = parseJsonSafe(r.body);
        if (!resp) return "[抽奖] 响应异常（HTTP " + r.status + "）：该活动仅限辽宁移动号码参与";
      } catch (e) {
        return "[抽奖] 任务尝试失败: " + (e.message || e);
      }
    }
  }

  if (resp.code !== "SUCCESS") {
    return "[抽奖] 未完成: " + (resp.code || "") + " " + (resp.msg || "");
  }
  var d = resp.data || {};
  var prize = d.prizeName || "";
  if (d.prizeValue) {
    var unit = { "FLOW": "MB", "FEE": "元" }[d.prizeCategory] || "";
    prize += "（" + d.prizeValue + unit + "）";
  }
  if (!prize) return "[抽奖] 未中奖（" + (resp.msg || "") + "）";
  return "[抽奖] 中得 " + prize;
}

// ---------- 单号主流程（移植自原项目 main：建会话 -> 做任务 -> 抽奖） ----------
async function runLiaoning(acc) {
  var sess = await exchangeSession(acc);
  log(tail(acc.phone) + " 会话建立成功");
  var lines = await runTasks(sess.jar, sess.referer);
  var line = await draw(sess.jar, sess.referer);
  lines.push(line);
  return lines;
}

async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 辽宁充值领券", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      var lines = await runLiaoning(acc);
      sections.push("👤 " + tag + "\n" + lines.join("\n"));
      okCount++;
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ 失败: " + (e.message || e));
    }
  }
  var title = okCount === accounts.length ? "✅ 辽宁充值领券完成" : "辽宁充值领券结果（" + okCount + "/" + accounts.length + "）";
  notify(title, "", sections.join("\n"));
  $done();
}

// ---------- 入口（仅定时任务，无抓取钩子） ----------
cronMain();
