// 中国移动 qwhdhub 拓展活动（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_extra.py 移植
// 内容（与原模块一致）：
//   A. 代币任务（diyTask）：周六游戏中心 / 追剧领福利 / 玩游戏抽话费三个活动页的打卡 + 代币任务
//   B. 签到页 AI豆任务（mark/task）：finishTask 阶梯 + 跳转类任务走 hlwyxhdhub 开放平台握手
//   C. 抽奖消耗（diyLottery）：先查余额，未到开放窗口只报余额不消耗（游戏币周六 12:00 起、追剧次数仅周日）
//   D. 追剧「看精彩视频」每日任务：QWHD 会话换 YDRZ 票据 -> 视频站(cmlive) JWT -> 直接完成上报（+1 抽奖机会）
// 外部合作区任务由合作方服务端记账，自动跳过并计数；需真实关注公众号的任务同样跳过。
// 任务行示例（每天 09:35）：
//   35 9 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Extra-QX2.js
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

function log(m) { console.log("[移动拓展] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }
function sleep(sec) { return new Promise(function (r) { setTimeout(r, Math.max(0, sec * 1000)); }); }
function rand(a, b) { return a + Math.random() * (b - a); }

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

// ---------- 换会话（移植自原项目 exchange_session；actUrl 可换成指定活动页） ----------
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

// 统一 API 调用；网关偶发返回 HTML（限流/会话过期），按失败结构返回而非抛异常（同原 api_call）
async function apiCall(jar, referer, method, path, body) {
  try {
    var r;
    if (method === "GET") r = await httpGet(BASE + path, apiHeaders(referer, jar), jar);
    else r = await httpPost(BASE + path, body || {}, apiHeaders(referer, jar), jar);
    var obj = parseJsonSafe(r.body);
    if (obj === null || typeof obj !== "object") return { code: "HTTP_" + r.status, msg: "响应非 JSON" };
    return obj;
  } catch (e) {
    return { code: "NETWORK_ERROR", msg: String(e.message || e) };
  }
}

// ---------- 活动配置（同原 ACTS） ----------
var ACTS = [
  {
    key: "saturday", name: "周六游戏中心",
    entry: BASE + "/qwhdhub/diy-client/1126086939?A_C_CODE=pXMkQhEmZ7&channelId=P00000119581",
    sign: { doMethod: "POST", doPath: "/qwhdhub/api/diySaturdayGame/clockIn", doBody: {},
            qMethod: "POST", qPath: "/qwhdhub/api/diySaturdayGame/getClockInStatus" },
    signed: function (d) { return !!d.signed || String(d.message || "").indexOf("已签到") !== -1; },
    taskComponent: "50HQAg0-9YaSW4St7MDT",
    // 游戏币 10 币/次，全时段可抽；周六 12:00 起奖池拓展（非周六只攒不抽），
    // 余额按 31 天周期清零，务必在清零前抽光；未中即停，防奖池抽空后白扣币
    lottery: { component: "50HQAg0-9YaSW4St7MDT", walletKey: "remainGameVal",
               cost: 10, countKey: "remain", weekday: 6, startHour: 12,
               label: "游戏币", stopOnMiss: true }
  },
  {
    key: "video", name: "追剧领福利",
    entry: BASE + "/qwhdhub/diy-client/1126082530?A_C_CODE=10hep1ZhkL&channelId=P00000119581",
    sign: { doMethod: "GET", doPath: "/qwhdhub/api/diyVideoDayRedesign/sign/doSign", doBody: null,
            qMethod: "GET", qPath: "/qwhdhub/api/diyVideoDayRedesign/sign/querySignStatus" },
    signed: function (d) { return d.todaySignFlag === "1"; },
    taskComponent: "4EC96l0-9btuobajC9Yu",
    videoDay: true,
    // 抽奖次数 1 次/抽；服务端 consumeRestrictionType=1，仅周日开放，
    // 次数过期作废 → 未中奖也抽满（stopOnMiss=false）
    lottery: { component: "4EC96l0-9btuobajC9Yu", walletKey: "remain",
               cost: 1, countKey: null, weekday: 7,
               label: "次数", stopOnMiss: false }
  },
  {
    key: "game666", name: "玩游戏抽话费（周任务）",
    entry: BASE + "/qwhdhub/diy-client/1126090514?A_C_CODE=aEvxYYAV3C&channelId=P00000119581",
    sign: null, // 该页无每日打卡，只有每周一刷新的任务
    taskComponent: "7M6vIq0-TFMj5T-ZGjks"
  }
];

// ---------- A. 代币任务（diyTask） ----------
// 对每个 UNDO 任务 POST finish 即发币
async function runDiyTasks(jar, referer, component) {
  var resp = await apiCall(jar, referer, "GET", "/qwhdhub/diyTask/list/" + component);
  var tasks = Array.isArray(resp.data) ? resp.data : [];
  if (!tasks.length && resp.code !== "SUCCESS") {
    return "任务清单获取失败: " + resp.code + " " + (resp.msg || "");
  }
  var todo = tasks.filter(function (t) { return t.taskStage === "UNDO"; });
  if (!todo.length) return "代币任务 " + tasks.length + " 个，待办 " + todo.length + " 个";
  var done = 0;
  for (var i = 0; i < todo.length; i++) {
    var tid = todo[i].taskId;
    if (!tid) continue;
    await apiCall(jar, referer, "POST", "/qwhdhub/diyTask/finish/" + tid, {});
    // 复查清单：完成后任务可能直接移出列表，按“消失”也算成功
    var chk = await apiCall(jar, referer, "GET", "/qwhdhub/diyTask/list/" + component);
    var cur = null;
    (Array.isArray(chk.data) ? chk.data : []).forEach(function (x) { if (String(x.taskId) === String(tid)) cur = x; });
    if (!cur || cur.taskStage === "DONE") done++;
    await sleep(rand(1, 2.5));
  }
  return "代币任务 " + todo.length + " 个待办，完成 " + done + " 个";
}

// ---------- C. 抽奖消耗（diyLottery） ----------
// 只读预检余额 → 到窗口才真扣。非窗口日只报余额不消耗。
// NOT_WON 是正常「未中奖」结果（次数/币照扣）：stopOnMiss=true 未中即停，false 抽满为止。
async function runLottery(jar, referer, cfg) {
  var comp = cfg.component;
  var rem = await apiCall(jar, referer, "POST", "/qwhdhub/diyLottery/period/remain/" + comp, {});
  if (rem.code !== "SUCCESS") {
    return "抽奖[" + cfg.label + "] 余额查询失败: " + rem.code + " " + (rem.msg || "");
  }
  var d = rem.data || {};
  var wallet = Number(d[cfg.walletKey] || 0);
  var limit = cfg.countKey ? d[cfg.countKey] : null;
  var n = Math.floor(wallet / cfg.cost);
  if (limit !== null && limit !== undefined) n = Math.min(n, Math.trunc(Number(limit)));
  var head = "抽奖[" + cfg.label + "] 余额 " + wallet + "（" + cfg.cost + "/次）→ 可抽 " + n + " 次";
  if (n <= 0) return head;

  var now = new Date();
  var isoWeekday = (now.getDay() + 6) % 7 + 1; // 周一=1 … 周日=7，同 Python isoweekday()
  if ((cfg.weekday && isoWeekday !== cfg.weekday) || (cfg.startHour && now.getHours() < cfg.startHour)) {
    var window = "周" + cfg.weekday + (cfg.startHour ? " " + cfg.startHour + ":00 起" : "");
    return head + "；未到窗口（" + window + "），本次不消耗";
  }

  var results = [];
  for (var i = 0; i < n; i++) {
    var r = await apiCall(jar, referer, "GET", "/qwhdhub/diyLottery/lotterySafely/" + comp);
    var won = null;
    if (r.code === "SUCCESS" && Array.isArray(r.data) && r.data.length) won = r.data[0];
    if (won && Object.keys(won).length) {
      results.push(String(won.prizeName || "?"));
    } else if (r.code === "SUCCESS" || r.code === "NOT_WON") {
      results.push("未中奖" + (cfg.stopOnMiss ? "(即停)" : ""));
      if (cfg.stopOnMiss) break;
    } else {
      results.push("失败(" + r.code + " " + (r.msg || "") + ")");
      break;
    }
    await sleep(rand(1.2, 2.8));
  }
  return head + "，已抽 " + results.length + " 次: " + results.join(" / ");
}

// ---------- B. 跳转类任务的开放平台握手（hlwyxhdhub） ----------
// 跳转任务握手页（hlwyxhdhub 域，会话令牌名为 HLWHD_SESSION_TOKEN）
var OPEN_TASK_ENTRY = BASE + "/hlwyxhdhub/act-wedrecharge/1024101716?pageId=1849008675699650560&channelId=P00000093619";

// 开放平台握手用的 hlwyxhdhub 会话，跨任务复用（cache 为 {jar, referer}）。
// SSO 换票偶发失败（当日多次换票后限频），重试一次。
async function openTaskSession(acc, cache) {
  if (cache.jar) return cache;
  var lastErr = null;
  var waits = [0, 3];
  for (var i = 0; i < waits.length; i++) {
    if (waits[i]) await sleep(waits[i]);
    try {
      var sess = await exchangeSession(acc, OPEN_TASK_ENTRY);
      cache.jar = sess.jar;
      cache.referer = sess.referer;
      return cache;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// 开放平台任务握手：getOneTaskInfo 取 cToken → openFinish。
// 先立即上报（实测可直接完成），失败再取新 cToken 并按客户端流程等满 scanTime 重试。
async function openHandshake(acc, cache, jtToken, scan) {
  scan = scan || 0;
  try {
    var cs = await openTaskSession(acc, cache);
    async function getCt() {
      var info = await apiCall(cs.jar, cs.referer, "POST",
        "/hlwyxhdhub/api/open/_pub/task/getOneTaskInfo", { jtToken: jtToken });
      var d = info.data || {};
      return { ct: d.cToken || "", d: d };
    }
    var g1 = await getCt();
    if (!g1.ct) return false;
    var fin = await apiCall(cs.jar, cs.referer, "POST",
      "/hlwyxhdhub/api/open/_pub/task/openFinish", { cToken: g1.ct });
    if (fin.code === "SUCCESS") return true;
    // 回退：服务端校验停留时长时，换新 cToken 等满 scanTime 再上报
    var g2 = await getCt();
    if (!g2.ct) return false;
    await sleep((parseInt(g2.d.scanTime, 10) || scan || 0) + 1);
    var fin2 = await apiCall(cs.jar, cs.referer, "POST",
      "/hlwyxhdhub/api/open/_pub/task/openFinish", { cToken: g2.ct });
    return fin2.code === "SUCCESS";
  } catch (e) {
    log("开放平台握手失败: " + (e.message || e));
    return false;
  }
}

// 跳转类任务握手：jumpUrl 自带 taskToken → 握手完成。成功后由调用方回主站 getTaskAward 领奖
async function openFinishTask(acc, task, cache) {
  var ju = String(task.jumpUrl || "");
  var m = /taskToken=([^&]+)/.exec(ju);
  if (!m) return false;
  return openHandshake(acc, cache || {}, m[1], 0);
}

// ---------- B. 签到页 AI豆任务（mark/task） ----------
async function finishTask(jar, referer, tid, ttype, hdrReferer) {
  try {
    var r = await httpPost(BASE + "/qwhdhub/api/mark/task/finishTask",
      { taskId: tid, taskType: ttype }, apiHeaders(hdrReferer || referer, jar), jar);
    var obj = parseJsonSafe(r.body);
    if (obj === null || typeof obj !== "object") return { code: "HTTP_" + r.status, msg: "响应非 JSON" };
    return obj;
  } catch (e) {
    return { code: "NETWORK_ERROR", msg: String(e.message || e) };
  }
}

// 按任务类别自适应（同原 run_mark_tasks）：
// - taskInfo 下发 taskToken 的任务（视频/浏览类）：开放平台握手即完成，无需 finishTask；
// - 其余任务：finishTask 阶梯——直接上报 → 失败则访问目标页后带目标页 Referer 重试
//   （仍失败再等 scanTime）→ 仍失败且提示特殊处理再走握手。
// 握手会话跨任务复用；taskType/scanTime 取自 taskInfo（taskList 的 taskType 是另一套枚举）。
async function runMarkTasks(acc, jar, referer) {
  var begun = Date.now();
  var tl = await apiCall(jar, referer, "POST", "/qwhdhub/api/mark/task/taskList", {});
  var tasks = (tl.data && tl.data.tasks) || [];
  // 外部合作区任务由合作方服务端回调记账，客户端无法代做，整区跳过
  var ext = tasks.filter(function (t) { return t.status == 0 && t.taskClasifiName === "外部合作区"; });
  var todo = tasks.filter(function (t) { return t.status == 0 && t.taskClasifiName !== "外部合作区"; });
  if (!todo.length) {
    return "AI豆任务 " + tasks.length + " 个，待办 " + todo.length + " 个（另有外部合作区 " + ext.length + " 个不做）";
  }

  var openCache = {};
  var got = 0, skipped = 0;

  // 上次运行握手中断/未领取的遗留（status=1 已完成待领奖）先补领
  var pending = tasks.filter(function (t) { return t.status == 1; });
  for (var pi = 0; pi < pending.length; pi++) {
    var pt = pending[pi];
    var ptid = String(pt.taskId || "");
    var aw0 = await apiCall(jar, referer, "POST", "/qwhdhub/api/mark/task/getTaskAward", { taskId: ptid });
    if (aw0.code === "SUCCESS") {
      log("[AI豆] 补领 " + (pt.taskName || ptid) + " +" + ((aw0.data || {}).awardNum));
      got++;
    }
    await sleep(rand(0.2, 0.5));
  }

  for (var i = 0; i < todo.length; i++) {
    var t = todo[i];
    var tid = String(t.taskId || "");
    if (!tid) continue;
    var ju = String(t.jumpUrl || "");
    var info = await apiCall(jar, referer, "POST", "/qwhdhub/api/mark/task/taskInfo", { taskId: tid });
    var d = info.data || {};
    var taskType = String(d.taskType || "");
    var scan = parseInt(d.scanTime, 10) || 0;
    var taskToken = d.taskToken || "";

    var done = false;
    if (taskToken) {
      // 开放平台任务：握手即完成
      done = await openHandshake(acc, openCache, taskToken, scan);
    }
    var r = { code: "" };
    if (!done) {
      r = await finishTask(jar, referer, tid, taskType, null);
      var msg = r.msg || "";
      if (r.code !== "SUCCESS" && msg.indexOf("公众号") !== -1) {
        // 需真实关注公众号，无法代做，立即放弃不重试
        skipped++;
        await sleep(rand(0.2, 0.5));
        continue;
      }
      // 访问目标页后带目标页 Referer 重试：先立即试，失败再停留 scanTime 重试
      if (r.code !== "SUCCESS" && ju.indexOf("https://") === 0) {
        try {
          await httpGet(ju, { "User-Agent": USER_AGENT }, jar);
          r = await finishTask(jar, referer, tid, taskType, ju);
          if (r.code !== "SUCCESS" && scan) {
            await sleep(Math.min(scan, 15) + 1);
            r = await finishTask(jar, referer, tid, taskType, ju);
          }
        } catch (e) {}
        msg = r.msg || "";
      }
      // 提示特殊处理：jumpUrl 自带 taskToken 的走握手
      if (r.code !== "SUCCESS" && (msg.indexOf("特殊处理") !== -1 || msg.indexOf("openFinish") !== -1)) {
        done = await openFinishTask(acc, t, openCache);
        if (done) r = { code: "SUCCESS" };
      }
    }

    if (done || r.code === "SUCCESS") {
      var aw = await apiCall(jar, referer, "POST", "/qwhdhub/api/mark/task/getTaskAward", { taskId: tid });
      var n2 = aw.code === "SUCCESS" ? (aw.data || {}).awardNum : "?";
      log("[AI豆] " + (t.taskName || tid) + " +" + n2);
      got++;
    } else {
      skipped++;
    }
    await sleep(rand(0.2, 0.6));
  }
  var cost = Math.round((Date.now() - begun) / 1000);
  return "AI豆任务 " + todo.length + " 个待办，完成 " + got + " 个，跳过 " + skipped + " 个" +
    "（第三方 App/真实操作类），外部合作区 " + ext.length + " 个未计入，耗时 " + cost + "s";
}

// ---------- D. 追剧「看精彩视频」每日任务（cmlive 视频站） ----------
// 视频站与 qwhdhub 是两套会话：QWHD 会话只能经 getYDRZToken 换 YDRZ 票据，
// 再调 cmpassLoginByCmToken 换视频站 JWT。017027 是 App 原生 getYDRZToken
// 使用的 sourceId（抓包实测，001191 会被视频站拒绝）。
var CMLIVE_BASE = "https://v.cmcc-cs.cn/cmlive/api";
var CMLIVE_SOURCE_ID = "017027";
// 仅作 Referer/播放页标识；jtToken 由任务下发
var VIDEO_REFERER = "https://v.cmcc-cs.cn/cmlive/live/feed?id=102518" +
  "&cmliveChannelId=203&belongChannelId=203&secondChannel=spr" +
  "&openSelfResearch=1&tagId=157&jtCode=1";

function cmliveHeaders(referer, jwt) {
  var h = {
    "accept": "application/json, text/plain, */*",
    "origin": "https://v.cmcc-cs.cn",
    "referer": referer,
    "x-requested-with": "XMLHttpRequest",
    "User-Agent": USER_AGENT
  };
  if (jwt) h["authorization"] = jwt;
  return h;
}

// QWHD 会话 → YDRZ 票据 → 视频站 JWT（全自动，无需抓包凭证）
async function openCmliveSession(jar, referer) {
  var ydrz = "";
  try {
    var r = await httpGet(BASE + "/qwhdhub/user/getYDRZToken?targetSourceId=" + CMLIVE_SOURCE_ID,
      apiHeaders(referer, jar), jar);
    var resp = parseJsonSafe(r.body) || {};
    ydrz = resp.data || "";
  } catch (e) {
    log("[视频] YDRZ 取票失败: " + (e.message || e));
    return null;
  }
  if (!ydrz) {
    log("[视频] YDRZ 取票为空（sourceId=" + CMLIVE_SOURCE_ID + "）");
    return null;
  }
  var cjar = new Jar();
  var resp2 = null;
  try {
    var r2 = await httpPost(CMLIVE_BASE + "/user/auth/cmpassLoginByCmToken",
      { cmpassToken: ydrz }, cmliveHeaders(VIDEO_REFERER, ""), cjar);
    resp2 = parseJsonSafe(r2.body) || {};
  } catch (e) {
    log("[视频] 视频站登录失败: " + (e.message || e));
    return null;
  }
  var jwt = (typeof resp2.object === "string") ? resp2.object : "";
  if (resp2.rtnCode !== "0" || !jwt) {
    log("[视频] 视频站登录被拒: " + resp2.rtnCode + " " + resp2.rtnMsg);
    return null;
  }
  return { jar: cjar, jwt: jwt };
}

// 视频站 GET；网关异常按失败结构返回，不抛异常
async function cmliveGet(cs, path, params, referer) {
  var qs = Object.keys(params || {}).map(function (k) {
    return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]);
  }).join("&");
  var url = CMLIVE_BASE + path + (qs ? "?" + qs : "");
  try {
    var r = await httpGet(url, cmliveHeaders(referer, cs.jwt), cs.jar);
    var obj = parseJsonSafe(r.body);
    if (obj === null || typeof obj !== "object") return { rtnCode: "HTTP_" + r.status, rtnMsg: "响应非 JSON" };
    return obj;
  } catch (e) {
    return { rtnCode: "NETWORK_ERROR", rtnMsg: String(e.message || e) };
  }
}

// 视频日抽奖次数余额（只读），用于核对任务是否真的 +1
async function videoRemain(jar, referer) {
  var r = await apiCall(jar, referer, "POST",
    "/qwhdhub/diyLottery/period/remain/4EC96l0-9btuobajC9Yu", {});
  if (r.code !== "SUCCESS") return null;
  var v = (r.data || {}).remain;
  return v === undefined ? null : v;
}

// 从任务清单中筛出今日可做的视频任务（按 taskStage/todayRemain/earnOpportunity
// 自适应，不写死任务 ID；周日会下发两个独立任务）
function videoTasks(data) {
  var todo = (data.undoTodayTaskList || []).filter(function (t) {
    return t.taskStage === "UNDO" &&
      parseInt(t.todayRemain || 0, 10) > 0 &&
      parseInt(t.earnOpportunity || 0, 10) > 0;
  });
  var video = todo.filter(function (t) {
    return (String(t.name || "") + String(t.description || "")).indexOf("视频") !== -1 ||
      String(t.url || "").indexOf("cmlive") !== -1;
  });
  // 服务端改名后若只剩一个待办，直接当作视频任务处理
  if (!video.length && todo.length === 1) video = todo;
  return video;
}

// 完成单个视频任务，成功返回 {ok:true, msg}
async function completeVideoTask(jar, referer, task, cs) {
  var name = task.name || "看精彩视频";
  var jt = String(task.param || "");
  if (jt.indexOf("QWHD_") !== 0 && task.taskId) jt = "QWHD_" + String(task.taskId);
  if (!jt) return { ok: false, msg: name + " 缺少 jtToken" };

  // ① 与 App 内点「去完成」一致：登记浏览入口。失败不阻断，
  //    真正的完成判定在 fiveMinuteTaskFinish。
  var turl = String(task.url || "");
  if (turl) {
    try {
      var target = turl.indexOf("/") === 0 ? BASE + turl : turl;
      if (target.indexOf(BASE) === 0) {
        await httpGet(target, apiHeaders(referer, jar), jar);
      }
    } catch (e) { log("[视频] startBrowse 失败（不阻断）: " + (e.message || e)); }
  }

  // ② 取 cToken
  var ref = VIDEO_REFERER + "&jtToken=" + jt;
  var info = await cmliveGet(cs, "/advert/lottery/getFiveMinuteTaskInfo", { token: jt }, ref);
  var obj = info.object || {};
  var d = obj.data || {};
  if (info.rtnCode !== "0" || obj.code !== "SUCCESS" || !d || (typeof d === "object" && !Object.keys(d).length)) {
    return { ok: false, msg: name + " 领取失败: " + info.rtnCode + " " + (obj.msg || info.rtnMsg || "") };
  }
  var status = String(d.status || "");
  if (status === "0") return { ok: true, msg: name + " 已完成（" + (d.finishDesc || "奖励已发放") + "）" };
  if (status !== "1") return { ok: false, msg: name + " 状态异常（status=" + (status || "空") + "）" };
  var ctoken = d.cToken || "";
  if (!ctoken) return { ok: false, msg: name + " 未下发 cToken" };

  // ③ 直接完成上报（实测无需等待倒计时）
  var fin = await cmliveGet(cs, "/advert/lottery/fiveMinuteTaskFinish", { token: ctoken }, ref);
  var fobj = fin.object || {};
  if (fin.rtnCode !== "0" || !fobj.data) {
    return { ok: false, msg: name + " 上报失败: " + fin.rtnCode + " " + (fobj.msg || fin.rtnMsg || "") };
  }
  return { ok: true, msg: name + " 完成" };
}

// 视频日「看精彩视频」任务：每完成一个 +1 抽奖机会。
// 每周最多 8 次；周日可做 2 次（两个独立任务），其他时间 1 次。
// 每完成一个都重新拉清单，把当天能做的全部做完。
async function runVideoDay(jar, referer) {
  var r = await apiCall(jar, referer, "GET",
    "/qwhdhub/api/diyVideoDayRedesign/task/queryDiyVideoTask");
  var data = r.data || {};
  if (r.code !== "SUCCESS") {
    return "视频任务清单获取失败: " + r.code + " " + (r.msg || "");
  }
  var tasks = videoTasks(data);
  if (!tasks.length) return "视频任务今日已完成（或已到上限）";

  var opened = await openCmliveSession(jar, referer);
  if (!opened) return "视频任务失败：视频站登录未成功";
  var remainBefore = await videoRemain(jar, referer);

  var results = [];
  var okCount = 0;
  for (var i = 0; i < 5; i++) { // 周日最多 2 个，留足余量并防异常循环
    // 每轮重新拉清单：完成一个后服务端才放出下一个（周日 2 个）
    var rr = await apiCall(jar, referer, "GET",
      "/qwhdhub/api/diyVideoDayRedesign/task/queryDiyVideoTask");
    if (rr.code !== "SUCCESS") {
      results.push("清单刷新失败: " + (rr.msg || ""));
      break;
    }
    var ts = videoTasks(rr.data || {});
    if (!ts.length) break;
    var res = await completeVideoTask(jar, referer, ts[0], opened);
    results.push((res.ok ? "✓ " : "✗ ") + res.msg);
    if (!res.ok) break;
    okCount++;
    await sleep(1); // 给任务清单一点刷新时间
  }

  var remainAfter = await videoRemain(jar, referer);
  var add = (remainBefore !== null && remainAfter !== null && remainAfter > remainBefore)
    ? "（+" + (remainAfter - remainBefore) + " 次）" : "";
  var detail = results.length ? results.join("；") : "今日已完成（或已到上限）";
  if (okCount > 1) return "视频任务完成 " + okCount + " 次：" + detail + add;
  return "视频任务 " + detail + add;
}

// ---------- 三个拓展活动：换票 → 打卡 → 代币任务 → 视频任务 → 抽奖 ----------
async function runGames(acc) {
  var lines = [];
  for (var ai = 0; ai < ACTS.length; ai++) {
    var act = ACTS[ai];
    try {
      var sess = await exchangeSession(acc, act.entry);
      var jar = sess.jar, referer = sess.referer;
      log("[" + act.name + "] 会话建立成功");

      if (act.sign) {
        var st = await apiCall(jar, referer, act.sign.qMethod, act.sign.qPath,
          act.sign.qMethod === "POST" ? {} : null);
        var data = (st.data && typeof st.data === "object") ? st.data : {};
        if (act.signed(data)) {
          lines.push(act.name + ": 今日已打卡");
        } else {
          var sr = await apiCall(jar, referer, act.sign.doMethod, act.sign.doPath, act.sign.doBody);
          var ok = sr.code === "SUCCESS" || String(sr.msg || "").indexOf("已签") !== -1;
          lines.push(act.name + ": 打卡" + (ok ? "成功" : "失败 " + (sr.msg || "")));
        }
      }

      if (act.taskComponent) {
        lines.push(act.name + " " + (await runDiyTasks(jar, referer, act.taskComponent)));
      }
      if (act.videoDay) {
        // 放在抽奖之前：视频任务 +1 次，周日抽奖能立刻用上
        lines.push(act.name + " " + (await runVideoDay(jar, referer)));
      }
      if (act.lottery) {
        lines.push(act.name + " " + (await runLottery(jar, referer, act.lottery)));
      }
    } catch (e) {
      lines.push(act.name + ": ❌ " + (e.message || e));
    }
    await sleep(rand(1.5, 4));
  }
  return lines;
}

// ---------- 单号完整流程 ----------
async function runExtra(acc) {
  var lines = [];
  // 主签到页会话（AI豆任务用）；会话建立失败重试一次（同主签到脚本的兜底）
  var sess = null, lastErr = null;
  for (var a = 1; a <= 2; a++) {
    try { sess = await exchangeSession(acc, ACT_URL); break; }
    catch (e) { lastErr = e; }
  }
  if (!sess) throw lastErr || new Error("会话建立失败");
  lines.push(await runMarkTasks(acc, sess.jar, sess.referer));
  var games = await runGames(acc);
  lines = lines.concat(games);
  return lines;
}

// ---------- 多号汇总 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 移动拓展活动", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    try {
      var lines = await runExtra(acc);
      sections.push("👤 " + phoneTag(acc.phone) + "\n" + lines.join("\n"));
      okCount++;
    } catch (e) {
      sections.push("👤 " + phoneTag(acc.phone) + "\n❌ 拓展活动失败: " + (e.message || e));
    }
  }
  var title = okCount === accounts.length ? "✅ 移动拓展活动完成" : "移动拓展活动结果（" + okCount + "/" + accounts.length + "）";
  notify(title, "", sections.join("\n"));
  $done();
}

// ---------- 入口 ----------
if (typeof $request !== "undefined" && $request) {
  $done({});
} else {
  cronMain();
}
