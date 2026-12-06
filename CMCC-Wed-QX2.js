// 中国移动「周三充值日」云南版（Quantumult X）— 2026-12-07 按用户云南活动页实测接口重写
// 探针实测（用户 2026-12-07 03:04 日志）：云南页无拼图（isPictureShow 为 false），原版拼图流程不适用。
// 进页接口：_pub/rec_login（GET 后 POST）-> queryActivityInfo -> querySignActInfo（打卡）
//   -> getPrizeList -> queryDrawPrizeInfo -> queryYnActInfo（云南专区）。
// 号码识别：rec_login 直接返回 phone/mobile，会话本身绑着那个号，脚本与配置尾号核对后上报。
// 打卡动作：signFinishTask {"taskId": id}（探针 2026-12-07 03:09 实测，code=0 成功；160030 为原版定义的网络异常，退避重试）。
// 领券：receiveWy {"prizeId": id}（探针 03:10 实测 code=0，已领到一张券；getPrizeList 的 prizeId）。
// 周三 8 点抢券：秒杀模式（SEKILL_ENABLED=true）连发 drawPrize；任务行改到周三 07:55。
// 凭证与签到脚本共用：票据由 CMCC-Checkin-QX2.js 的抓取行存入（cmcc_ticket_<尾号>），
// JWT 按号码缓存在 cmcc_jwt_<尾号>，手机号读 BoxJS 的 phone1~phone4。
// QX 任务行（每天 1 次即可）：
//   15 9 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Wed-QX2.js

const BASE = "https://wx.10086.cn";
const SSO_LOGIN = BASE + "/qwhdsso/login";
const WED_ACT_URL = "https://wx.10086.cn/hlwyxhdhub/act-wedrecharge/1024101716?pageId=1849008675699650560&channelId=P00000093619";
const WED_ACT_URL_BARE = "https://wx.10086.cn/hlwyxhdhub/act-wedrecharge/1024101716"; // 用户实测入口（App 打开的活动页就是这个地址，带 SSO token，见 2026-12-07）
const API_WED = BASE + "/hlwyxhdhub/api/wedrecharge";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;

// ---------- 开关（对应原版命令行参数） ----------
const DRY_RUN = false;          // 对应 --dry-run：只查状态，不做任务不抽奖
const SEKILL_ENABLED = false;   // 对应 --seckill：场次秒杀模式（默认关）
const SEK_AT = "";              // 对应 --at：场次时间 "08:00:00"，空 = 自动选最近未开始场次
const SEK_FORCE = false;        // 对应 --force：目标日非周三也强制等待
const SEK_LEAD = 0.4;           // 对应 --lead：提前开火秒数
const SEK_INTERVAL = 0.35;      // 对应 --interval：连发间隔秒
const SEK_MAX_ATTEMPTS = 120;   // 对应 --max-attempts：最多连发次数

// 秒杀：无库存等终态码命中即停，其余继续打满预算
const SEK_STOP_CODES = { "160002": true }; // 无库存
const SEK_SUCCESS_CODE = "0";

function log(m) { console.log("[周三充值日] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function sleepRandom12() { return sleep(1000 + Math.random() * 1000); } // 对应原版 random.uniform(1, 2) 秒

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

// ---------- JWT 缓存（按号码，与签到脚本共用同一份） ----------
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

// ---------- 换会话（移植自原项目 exchange_session，act_url 可传：本活动传 WED_ACT_URL） ----------
async function exchangeOnce(acc, target) {
  var jar = new Jar();
  var r1 = await httpGet(SSO_LOGIN + "?dlwmh=true&actUrl=" + encodeURIComponent(target), { "User-Agent": USER_AGENT, "Accept-Language": "zh-CN,zh-Hans;q=0.9" }, jar);
  var m = /loginPath\s*=\s*'([^']+)'/.exec(r1.body || "");
  if (!m) throw new Error("登录页未返回 sid，SSO 入口可能已变更（HTTP " + r1.status + "）");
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

// ---------- 换会话（移植自原项目 exchange_session，act_url 可传：本活动传 WED_ACT_URL） ----------
// 用户实测入口与原作者入口只差 pageId/channelId：先试原作者版，SSO 失败改试裸入口。
async function exchangeSession(acc, actUrl) {
  var targets = [actUrl || WED_ACT_URL, WED_ACT_URL_BARE];
  var lastErr = null;
  for (var i = 0; i < targets.length; i++) {
    if (i > 0 && targets[i] === targets[0]) break;
    try { return await exchangeOnce(acc, targets[i]); }
    catch (e) {
      lastErr = e;
      log(tail(acc.phone) + " 换会话入口 " + targets[i] + " 失败: " + (e.message || e));
    }
  }
  throw lastErr || new Error("换会话失败");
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
// 调 wedrecharge API。本 hub 的成功码是字符串 "0"（区别于 qwhdhub 的 SUCCESS）。
async function wedApi(jar, referer, path, payload) {
  var r = await httpPost(API_WED + "/" + path, payload || {}, apiHeaders(referer, jar), jar);
  var resp = parseJsonSafe(r.body) || {};
  if (resp.code !== "0") throw new Error(path + " 失败: " + resp.code + " " + (resp.msg || ""));
  return resp.data || {};
}
// 不抛错的原始 POST（drawPicture / receiveNew / openFinish 等需按 code 分流的接口）
async function wedPostRaw(jar, referer, url, payload, timeout) {
  var r = await httpPost(url, payload || {}, apiHeaders(referer, jar), jar, timeout);
  return parseJsonSafe(r.body) || {};
}

// ---------- 云南版流程（探针实测接口） ----------
// rec_login：页实际做法是 GET 后 POST；原版只 GET。GET 有数据就用 GET，否则 POST {}。
async function recLogin(jar, referer) {
  var data = {};
  try {
    var g = await httpGet(API_WED + "/_pub/rec_login", { "User-Agent": USER_AGENT }, jar, 15);
    data = (parseJsonSafe(g.body) || {}).data || {};
  } catch (e) {}
  if (!data || !Object.keys(data).length) {
    try {
      var p = await httpPost(API_WED + "/_pub/rec_login", {}, apiHeaders(referer, jar), jar, 15);
      data = (parseJsonSafe(p.body) || {}).data || {};
    } catch (e) {}
  }
  return data;
}

function signTaskLines(tasks) {
  var lines = [];
  (tasks || []).slice().sort(function (a, b) { return (a.order || 99) - (b.order || 99); }).forEach(function (t) {
    var title = t.title || t.taskId || "任务";
    var prog = (typeof t.requireTimes === "number") ? (" " + (t.completedTimes || 0) + "/" + t.requireTimes) : "";
    var done = t.status === 2 || (typeof t.requireTimes === "number" && (t.completedTimes || 0) >= t.requireTimes);
    lines.push((done ? "✓ " : "→ ") + title + prog + "（" + (t.buttontxt || (done ? "已完成" : "未完成")) + "）");
  });
  return lines;
}

// signFinishTask 单次上报；160030 按原版退避（0/3/8 秒）重试，其余码直接返回。
async function signFinishOnce(jar, referer, tid) {
  var last = { ok: false, code: "", msg: "" };
  var waits = [0, 3, 8];
  for (var i = 0; i < waits.length; i++) {
    if (waits[i]) await sleep(waits[i] * 1000);
    var resp = await wedPostRaw(jar, referer, API_WED + "/signFinishTask", { taskId: tid });
    var code = String(resp.code);
    if (code === "0") return { ok: true, code: code, msg: resp.msg || "" };
    last = { ok: false, code: code, msg: resp.msg || "" };
    if (code !== "160030") break;
  }
  return last;
}

async function runWed(acc) {
  var sess = await exchangeSession(acc, WED_ACT_URL);
  var jar = sess.jar, referer = sess.referer;
  var lines = [];

  // 1) rec_login：识别会话绑定的号码（服务端直接返回 phone/mobile）
  var rec = await recLogin(jar, referer);
  var serverPhone = rec.phone || rec.mobile || rec.telNo || "";
  if (serverPhone) {
    var match = String(serverPhone).slice(-4) === tail(acc.phone);
    lines.push("会话号码: 尾号 " + String(serverPhone).slice(-4) + (match ? "（与配置一致）" : "（⚠️ 与配置 " + tail(acc.phone) + " 不一致）"));
  } else {
    lines.push("会话号码: rec_login 未返回号码");
  }
  var nfos = rec.Seckillnfos || [];
  if (nfos.length) lines.push("周三 8 点抢: " + nfos.map(function (p) { return (p.name || "") + (p.subTitle ? "（" + p.subTitle + "）" : ""); }).join("；"));

  // 2) 活动信息
  var act = await wedApi(jar, referer, "queryActivityInfo");
  lines.push("活动: 拼图 " + (act.isPictureShow ? "有" : "无") + "，打卡模块 " + (act.isSignShow ? "有" : "无") + "，订阅 " + (act.subscribeStatus || "?"));
  if (act.telNo) lines.push("活动页号码: 尾号 " + String(act.telNo).slice(-4));

  // 3) 打卡状态与任务清单；未完成任务逐一 signFinishTask 上报（邀请/充值类不做）
  var sign = await wedApi(jar, referer, "querySignActInfo");
  lines.push("打卡: 今日" + (sign.isTodaySign ? "已打卡" : "未打卡") + "，累计 " + (sign.signTimes || 0) + " 天" + (sign.isBroken ? "（已断签）" : "") + (sign.isEndMonth ? "（本月已结束）" : ""));
  lines = lines.concat(signTaskLines(sign.taskList || []));
  if (!DRY_RUN) {
    var todo = (sign.taskList || []).filter(function (t) {
      var title = (t.title || "") + (t.description || "");
      if (t.status === 2) return false;
      if (typeof t.requireTimes === "number" && (t.completedTimes || 0) >= t.requireTimes) return false;
      if (/邀请|充值/.test(title)) return false;
      return true;
    });
    for (var ti = 0; ti < todo.length; ti++) {
      var t = todo[ti];
      var r = await signFinishOnce(jar, referer, t.taskId);
      lines.push((r.ok ? "✓ 打卡任务完成: " : "→ 打卡任务失败: ") + (t.title || t.taskId) + (r.ok ? "" : "（" + r.code + " " + (r.msg || "") + "）"));
    }
    if (todo.length) {
      var sign2 = await wedApi(jar, referer, "querySignActInfo");
      lines.push("打卡复查: 今日" + (sign2.isTodaySign ? "已打卡" : "仍未打卡") + "，累计 " + (sign2.signTimes || 0) + " 天");
    }
  }

  // 4) 券列表 + 领取（receiveWy {"prizeId": id}；未开场/已领等码只上报不报错）
  var prizes = [];
  try {
    var pl = await wedApi(jar, referer, "getPrizeList");
    prizes = pl.prizeList || [];
    if (prizes.length) lines.push("券: " + prizes.map(function (p) { return (p.prizeName || p.name || p.title || "券") + (p.num != null ? "x" + p.num : ""); }).join("；"));
  } catch (e) { lines.push("券列表查询失败: " + (e.message || e)); }
  if (!DRY_RUN && prizes.length) {
    for (var pi = 0; pi < prizes.length; pi++) {
      var pz = prizes[pi];
      var pid = pz.prizeId || pz.id;
      if (!pid) continue;
      var rr = await wedPostRaw(jar, referer, API_WED + "/receiveWy", { prizeId: pid });
      var rc = String(rr.code);
      if (rc === "0") {
        var rd = rr.data || {};
        lines.push("✓ 已领: " + (rd.prizeName || pz.prizeName || pz.name || pid) + (rd.couponCode ? "（券码已下发）" : ""));
      } else {
        lines.push("→ 未领: " + (pz.prizeName || pz.name || pid) + "（" + rc + " " + (rr.msg || "") + "）");
      }
    }
  }

  // 5) 云南专区登记 + 抽奖状态（queryYnActInfo 实测常回 160001 未开始，不当错误）
  var yn = await wedPostRaw(jar, referer, API_WED + "/queryYnActInfo", {});
  lines.push("云南专区: " + (String(yn.code) === "0" ? "已登记" : "未开（" + yn.code + " " + (yn.msg || "") + "）"));
  var dp = await wedApi(jar, referer, "queryDrawPrizeInfo");
  lines.push("抽奖状态: " + (dp.rdStatus != null ? dp.rdStatus : "?"));

  if (DRY_RUN) lines.push("[dry-run] 只读状态");
  return lines;
}

// ---------- 秒杀 ----------
function pad2(n) { return (n < 10 ? "0" : "") + n; }
function fmtMDHMS(d) { return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds()); }
function fmtMD(d) { return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function fmtHMS(d) { return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds()); }
function pyWeekday(d) { return (d.getDay() + 6) % 7; } // 周一=0 … 周日=6，与 Python weekday() 一致
var WEEK_CN = "一二三四五六日";
function atTime(base, h, mi, s) { var d = new Date(base.getTime()); d.setHours(h, mi, s, 0); return d; }

async function serverTime(jar, referer) {
  var d = await wedApi(jar, referer, "queryDrawPrizeInfo");
  return { t: d.currentTime / 1000, d: d };
}

// 场次抢购：等服务器时间到点，快速连发 drawPrize 直到命中或打完预算。
// 等待期间校时失败自动重建会话，开火前约 2 分钟强制刷新一次会话。
// 注意：QX 定时任务有运行时长上限，长时间等待可能被系统终止；
// 建议把任务行设在场次前几分钟触发（如周三 07:55 跑 08:00 场）。
async function seckillRun(acc) {
  var cur = await exchangeSession(acc, WED_ACT_URL);
  async function freshSession() { cur = await exchangeSession(acc, WED_ACT_URL); }

  var st = await serverTime(cur.jar, cur.referer);
  var nowSv = st.t;
  var skewMs = (nowSv - Date.now() / 1000) * 1000;
  var nowDt = new Date(nowSv * 1000);
  var weekdayCn = WEEK_CN[pyWeekday(nowDt)];

  // 场次与奖品（rec_login 下发；seckillTime 缺省 [8,12,18]）
  var rec = await recLogin(cur.jar, cur.referer);
  // seckillTime 服务端未下发时（实测为 null）不采信前端兜底，按 App 实际显示只取 08:00 一场
  var skHours, sessNote;
  if (rec.seckillTime) {
    skHours = rec.seckillTime.map(function (h) { return parseInt(h, 10); });
    sessNote = "服务端下发";
  } else {
    skHours = [8];
    sessNote = "服务端未下发，按 App 显示取 08:00";
  }
  var nfos = rec.Seckillnfos || [];

  var lines = [];
  lines.push("服务器时间 " + fmtMDHMS(nowDt) + "，本机时钟偏移 " + (skewMs >= 0 ? "+" : "") + Math.round(skewMs) + "ms");
  var sessLines = skHours.map(function (h) {
    var t = atTime(nowDt, h, 0, 0);
    return "  " + pad2(h) + ":00" + (t.getTime() / 1000 < nowSv ? "（已过）" : "");
  });
  lines.push("共 " + skHours.length + " 个场次（" + sessNote + "）:\n" + sessLines.join("\n"));
  if (nfos.length) {
    lines.push("秒杀奖品: " + nfos.map(function (p) {
      return (p.name || "") + (p.subTitle ? "（" + p.subTitle + "）" : "");
    }).join("；"));
  }

  // 选定目标场次：SEK_AT 优先，否则取最近一个未开始的场次
  var target, src;
  if (SEK_AT) {
    var parts = SEK_AT.split(":");
    target = atTime(nowDt, parseInt(parts[0], 10), parseInt(parts[1] || "0", 10), parseInt(parts[2] || "0", 10));
    src = "指定场次 " + SEK_AT;
  } else {
    var future = skHours.filter(function (h) { return atTime(nowDt, h, 0, 0).getTime() / 1000 >= nowSv; });
    if (!future.length) {
      lines.push("今日场次已全部结束，明日再跑（或在文件头 SEK_AT 指定场次）");
      return lines;
    }
    target = atTime(nowDt, future[0], 0, 0);
    src = "场次 " + pad2(future[0]) + ":00";
  }
  if (target.getTime() / 1000 < nowSv - 3600) { // 已过目标 1 小时以上则等明天
    target = new Date(target.getTime() + 86400 * 1000);
    src += "+1天";
  }

  // 场次在周三（活动规则），非周三等待只会到点空打
  if (pyWeekday(target) !== 2 && !SEK_FORCE) {
    lines.push("目标日 " + fmtMD(target) + " 为周" + WEEK_CN[pyWeekday(target)] + "，非周三；确认活动改期可把文件头 SEK_FORCE 改为 true");
    return lines;
  }

  var away = Math.floor(target.getTime() / 1000 - nowSv);
  lines.push("选定目标：" + fmtMDHMS(target) + "（" + src + "，周" + weekdayCn + "），距开始 " + away + " 秒；提前 " + SEK_LEAD + "s 开火，间隔 " + SEK_INTERVAL + "s，预算 " + SEK_MAX_ATTEMPTS + " 发");
  lines.forEach(function (ln) { log(ln); });

  if (DRY_RUN) {
    lines.push("[dry-run] 不发抢购请求");
    return lines;
  }

  // 等待到点（含 lead 提前量）。分段：
  // - 距开火 >150s：每 30s 校时一次（会话失效则重建），并按服务器时钟校准截止
  // - 150s ≥ 距开火 >30s：强制重建会话（Cookie 有效期 30 分钟），随后静候
  // - ≤30s：0.2s 步进贴等待，到点即开火
  var targetTs = target.getTime() / 1000;
  var deadlineLocal = Date.now() + Math.max(0, targetTs - SEK_LEAD - nowSv) * 1000;
  var refreshed = false;
  while (true) {
    var remain = (deadlineLocal - Date.now()) / 1000;
    if (remain <= 0) break;
    if (refreshed && remain > 30) {
      await sleep(Math.min(remain - 30, 20) * 1000);
      continue;
    }
    if (remain > 150) {
      await sleep(Math.min(30, remain - 150) * 1000);
      if (!refreshed) {
        try {
          var st2 = await serverTime(cur.jar, cur.referer);
          nowSv = st2.t;
          deadlineLocal = Date.now() + Math.max(0, targetTs - SEK_LEAD - nowSv) * 1000;
        } catch (e) {
          await freshSession();
        }
      }
      continue;
    }
    if (!refreshed && remain > 30) {
      await freshSession(); // 开火前刷新会话，保证到点时 Cookie 有效
      refreshed = true;
      continue;
    }
    await sleep(Math.min(0.2, remain) * 1000);
  }

  var last = "", fired = 0, broke = false;
  for (var i = 1; i <= SEK_MAX_ATTEMPTS; i++) {
    fired = i;
    var t0 = Date.now();
    var resp;
    try {
      resp = await wedPostRaw(cur.jar, cur.referer, API_WED + "/drawPrize", {}, 10);
    } catch (e) {
      resp = { code: "EXC", msg: String((e && e.message) || e) };
    }
    var code = String(resp.code), msg = resp.msg || "";
    log("[秒杀] 第" + i + "发: " + code + " " + msg);
    if (code === SEK_SUCCESS_CODE) {
      var prizes = (resp.data || {}).actPrizes || [];
      prizes.forEach(function (p) {
        lines.push("[秒杀] 抢中: " + (p.prizeName || p.shortName || "") + (p.subTitle ? "（" + p.subTitle + "）" : ""));
      });
      broke = true;
      break;
    }
    last = code + " " + msg;
    if (SEK_STOP_CODES[code]) {
      lines.push("[秒杀] 停止: " + last);
      broke = true;
      break;
    }
    // 按间隔节奏连发（扣除本次请求耗时）
    var rest = SEK_INTERVAL * 1000 - (Date.now() - t0);
    if (rest > 0) await sleep(rest);
  }
  if (!broke) lines.push("[秒杀] " + SEK_MAX_ATTEMPTS + " 发打完未中，最后响应: " + last);
  lines.push("[秒杀] 共尝试 " + fired + " 发");
  return lines;
}

// ---------- 入口：多号逐个跑，一条汇总通知 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ 周三充值日", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      var lines = SEKILL_ENABLED ? await seckillRun(acc) : await runWed(acc);
      sections.push("👤 " + tag + "\n" + lines.join("\n"));
      okCount++;
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ 执行失败: " + ((e && e.message) || e));
    }
  }
  var base = SEKILL_ENABLED ? "周三充值日秒杀" : "周三充值日";
  var title = okCount === accounts.length ? ("✅ " + base + "完成") : (base + "结果（" + okCount + "/" + accounts.length + "）");
  notify(title, "", sections.join("\n"));
  $done();
}

if (typeof $request !== "undefined" && $request) {
  $done({}); // 本脚本只用于定时任务，凭证抓取由签到脚本负责
} else {
  cronMain();
}
