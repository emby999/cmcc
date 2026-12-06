// 中国移动「周三充值日」拼图抽奖（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_wed.py 移植
// 链路与原项目一致（hlwyxhdhub act-wedrecharge 活动）：
//   SSO 换会话（传本活动页 act_url，落 HLWHD_SESSION_TOKEN；同一 JWT 跨 hub 通用，优先 JWT 续期）
//   -> 进页登记 queryActivityInfo -> queryPictureActInfo 拼图状态 / taskList 任务清单
//   -> 每日任务自动完成（黑名单制：除邀请助力/充值/每日登录/签到页浏览外全部代做，
//      服务端动态新增任务自动覆盖；先 finishTask 直接上报，失败再走 jt 握手完整链）
//   -> drawPicture 抽光当日次数 -> 集齐档位 receiveNew 自动领券进位。
// 凭证与签到脚本共用：票据由 CMCC-Checkin-QX2.js 的抓取行存入（cmcc_ticket_<尾号>），
// JWT 按号码缓存在 cmcc_jwt_<尾号>，手机号读 BoxJS 的 phone1~phone4。
// QX 任务行（每天 1 次即可）：
//   15 9 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Wed-QX2.js
// 秒杀模式：把下方 SEKILL_ENABLED 改为 true 后，本脚本改为等场次连发 drawPrize；
//   建议任务行改到场次前几分钟触发（如周三 07:55），且秒杀时只跑一个号更稳。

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

// 拼图档位名（dpN 与 queryPictureActInfo.activeIndex / drawPicture.round 对应）
const TIER_NAMES = { "dp1": "95折话费券", "dp2": "9折话费券", "dp3": "8折话费券" };
// 集齐后的领取映射（receiveNew 的 round 与 dpN 不同源，取自前端表），拼图序号 -> 领取 round
const PUZZLE_RECEIVE = { 1: "r6", 2: "r5", 3: "r4" };
const RECEIVE_LABELS = { "r6": "95折话费券", "r5": "9折话费券", "r4": "8折话费券" };
// 代做黑名单：除以下外全部自动尝试（含服务端动态新增任务），失败如实报告
const MANUAL_SKIP = {
  "yqyh": "需邀请真实用户登录助力",
  "czhf": "需真实充值满10元（涉及消费，不做自动化）",
  "llym": "需在 App 内真实浏览签到页（每日1次/月4次，点一下即可）",
  "dlhd": "进页自动完成"
};
const BROWSE_SECONDS = 5; // llym 任务名「参与签到并浏览5秒」的语义（原版保留常量）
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

// ---------- 拼图状态渲染 ----------
function isCount(v) { return /^\d+$/.test(String(v)); }
function puzzleLines(state) {
  var pics = state.pictureList || {};
  var lines = [];
  Object.keys(pics).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); }).forEach(function (idx) {
    var pieces = pics[idx] || {};
    var held = {};
    Object.keys(pieces).forEach(function (k) {
      if (isCount(pieces[k]) && parseInt(pieces[k], 10) >= 1) held[k] = parseInt(pieces[k], 10);
    });
    var have = Object.keys(held).length, total = Object.keys(pieces).length;
    var dup = 0;
    Object.keys(held).forEach(function (k) { if (held[k] > 1) dup += held[k] - 1; });
    var tier = TIER_NAMES["dp" + idx] || ("dp" + idx);
    var mark = (pieces && total > 0 && have === total) ? " ✓已集齐" : "";
    if (dup) mark += "（重复抽到x" + dup + "）";
    lines.push("拼图" + idx + "（" + tier + "）碎片 " + have + "/" + total + mark);
  });
  return lines;
}
function puzzleComplete(pieces) {
  if (!pieces) return false;
  var ks = Object.keys(pieces);
  if (!ks.length) return false;
  return ks.every(function (k) { return isCount(pieces[k]) && parseInt(pieces[k], 10) >= 1; });
}

// ---------- 任务状态渲染 ----------
function quotaLeft(t) {
  var req = t.requireTimes, done = t.completedTimes || 0;
  if (typeof req === "number" && req > 0) return Math.max(0, req - done);
  return null;
}
function taskLines(tasks) {
  var lines = [];
  var sorted = tasks.slice().sort(function (a, b) { return (a.order || 99) - (b.order || 99); });
  sorted.forEach(function (t) {
    var tid = t.taskId;
    var title = t.title || tid;
    var left = quotaLeft(t);
    var done = t.status === 2 || left === 0;
    var add = t.addDrawTimes;
    var quota = left !== null ? ("，月度" + (t.completedTimes || 0) + "/" + t.requireTimes) : "";
    if (done) {
      lines.push("✓ " + title + "（+" + add + "次" + quota + "，" + (t.buttontxt || "已完成") + "）");
    } else if (MANUAL_SKIP[tid]) {
      lines.push("· " + title + "（+" + add + "次" + quota + "，" + MANUAL_SKIP[tid] + "）");
    } else {
      lines.push("→ " + title + "（+" + add + "次" + quota + "，脚本代做）");
    }
  });
  return lines;
}

// ---------- 任务完成：jt 握手完整链 ----------
// 开放平台完成链：携 jtToken 为目标页换会话 -> getOneTaskInfo 取 cToken
// -> openFinish（先立即试，失败再等 scanTime 重试）。
async function openHandshakeWed(acc, jump, jtToken) {
  var sep = jump.indexOf("?") !== -1 ? "&" : "?";
  var sess = null, lastErr = null;
  var waits = [0, 3];
  for (var wi = 0; wi < waits.length; wi++) {
    if (waits[wi]) await sleep(waits[wi] * 1000);
    try {
      sess = await exchangeSession(acc, jump + sep + "jtToken=" + jtToken);
      break;
    } catch (e) { lastErr = e; }
  }
  if (!sess) {
    log("[任务] 目标页会话换票失败: " + (lastErr && (lastErr.message || lastErr)));
    return false;
  }
  var jar2 = sess.jar, ref2 = sess.referer;
  async function getCt() {
    var resp = await wedPostRaw(jar2, ref2, BASE + "/hlwyxhdhub/api/open/_pub/task/getOneTaskInfo", { jtToken: jtToken });
    var d = resp.data || {};
    return { ct: d.cToken || "", d: d };
  }
  var g = await getCt();
  if (!g.ct) { log("[任务] getOneTaskInfo 未取得 cToken"); return false; }
  var fin = await wedPostRaw(jar2, ref2, BASE + "/hlwyxhdhub/api/open/_pub/task/openFinish", { cToken: g.ct });
  if (fin.code === "SUCCESS") return true;
  // 回退：换新 cToken 等满 scanTime 再上报
  g = await getCt();
  if (!g.ct) return false;
  await sleep(((parseInt(g.d.scanTime, 10) || 5) + 1) * 1000);
  fin = await wedPostRaw(jar2, ref2, BASE + "/hlwyxhdhub/api/open/_pub/task/openFinish", { cToken: g.ct });
  return fin.code === "SUCCESS";
}

// 对可代做的未完成任务逐一完成：1) finishTask 直接上报；2) 失败走 jt 握手；3) 握手后复查、补报。
async function finishTasks(acc, jar, referer, tasks, lines) {
  var todo = tasks.filter(function (t) {
    return !MANUAL_SKIP[t.taskId] && t.status !== 2 && quotaLeft(t) !== 0;
  });
  if (!todo.length) return;

  async function taskStatus(tid) {
    var list = await wedApi(jar, referer, "taskList");
    if (!Array.isArray(list)) return {};
    for (var i = 0; i < list.length; i++) { if (list[i].taskId === tid) return list[i]; }
    return {};
  }
  // 单次上报（160030 网络异常退避重试）
  async function finishOnce(tid) {
    var waits = [0, 3, 8];
    var lastErr = null;
    for (var wi = 0; wi < waits.length; wi++) {
      if (waits[wi]) await sleep(waits[wi] * 1000);
      try {
        return await wedApi(jar, referer, "finishTask", { taskId: tid });
      } catch (e) {
        lastErr = e;
        if (String((e && e.message) || e).indexOf("160030") === -1) throw e;
      }
    }
    throw lastErr;
  }
  function addOf(resp) {
    if (!resp) return null;
    if (resp.addDrawTimes != null) return resp.addDrawTimes;
    if (resp.data && resp.data.addDrawTimes != null) return resp.data.addDrawTimes;
    return null;
  }

  for (var ti = 0; ti < todo.length; ti++) {
    var t = todo[ti];
    var tid = t.taskId;
    var title = t.title || tid;
    var jump = t.jumpUrl || "";
    var done = false;

    // ① 快路径：直接上报
    try {
      var resp = await finishOnce(tid);
      var add = addOf(resp);
      lines.push("[任务] " + title + " 代做成功" + (add ? "，+" + add + " 次" : ""));
      done = true;
    } catch (e) {
      log("[任务] " + title + " 直接上报未过（" + ((e && e.message) || e) + "），改走 jt 握手");
    }

    // ② jt 握手完整链
    if (!done) {
      var hsOk = false;
      try {
        var jr = await wedPostRaw(jar, referer, API_WED + "/getJtToken", { taskId: tid });
        var jt = jr.data;
        if (typeof jt === "string" && jt) {
          hsOk = await openHandshakeWed(acc, jump, jt);
          log("[任务] jt 握手" + (hsOk ? "完成" : "未通过") + ": " + title);
        }
      } catch (e) {
        log("[任务] " + title + " jt 握手异常: " + ((e && e.message) || e));
      }
      if (hsOk) {
        try {
          var cur = await taskStatus(tid);
          if (cur.status !== 2) {
            await sleep(1000);
            cur = await taskStatus(tid);
          }
          if (cur.status === 2) {
            lines.push("[任务] " + title + " 代做成功（+1 次）");
            done = true;
          }
        } catch (e) {}
      }
    }

    // ③ 握手可能已登记但状态延迟，最后补一次上报
    if (!done) {
      var hm = /^https?:\/\/([^\/]+)/.exec(jump);
      if (hm && hm[1] === "wx.10086.cn") {
        try { await httpGet(jump, { "User-Agent": USER_AGENT }, jar); } catch (e) {}
      }
      try {
        var resp3 = await finishOnce(tid);
        var add3 = addOf(resp3);
        lines.push("[任务] " + title + " 代做成功" + (add3 ? "，+" + add3 + " 次" : ""));
        done = true;
      } catch (e) {
        lines.push("[任务] " + title + " 上报失败: " + ((e && e.message) || e));
      }
    }

    if (!done) await sleepRandom12();
  }
}

// ---------- 抽奖：抽光当前次数 ----------
async function drawAll(jar, referer, lines, maxDraws) {
  var limit = maxDraws || 30;
  var total = 0;
  for (var i = 0; i < limit; i++) {
    var state = await wedApi(jar, referer, "queryPictureActInfo");
    var times = parseInt(state.drawTimes, 10) || 0;
    if (times <= 0) break;
    var active = parseInt(state.activeIndex, 10) || 1;
    var pieces = (state.pictureList || {})[String(active)] || {};
    if (puzzleComplete(pieces)) {
      lines.push("[抽奖] 拼图" + active + "已集齐但还剩 " + times + " 次，暂存不用（解锁机制待观察）");
      break;
    }
    var resp = await wedPostRaw(jar, referer, API_WED + "/drawPicture", { round: "dp" + active });
    if (resp.code !== "0") {
      lines.push("[抽奖] 停止: " + resp.code + " " + (resp.msg || ""));
      break;
    }
    var prize = (resp.data || {}).prize || {};
    total += 1;
    log("[抽奖] dp" + active + " 第" + total + "抽 → " + prize.prizeId);
    await sleepRandom12();
  }
  lines.push("[抽奖] 本次共抽 " + total + " 次");
}

// ---------- 集齐自动领券 ----------
async function receiveReady(jar, referer, state, lines) {
  var pics = state.pictureList || {};
  var idxs = Object.keys(pics).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
  for (var ii = 0; ii < idxs.length; ii++) {
    var idxS = idxs[ii];
    if (!puzzleComplete(pics[idxS] || {})) continue;
    var rnd = PUZZLE_RECEIVE[parseInt(idxS, 10)];
    if (!rnd) continue;
    var label = RECEIVE_LABELS[rnd] || rnd;
    var resp = await wedPostRaw(jar, referer, API_WED + "/receiveNew", { round: rnd });
    var msg = resp.msg || "";
    if (resp.code === "0") {
      var prizes = (resp.data || {}).actPrizes || [];
      var names = prizes.map(function (p) { return p.prizeName; }).filter(Boolean).join("、");
      var sub = prizes.map(function (p) { return p.subTitle; }).filter(Boolean).join("、");
      lines.push("[领取] " + label + " 领取成功（" + (names || label) + (sub ? "，" + sub : "") + "）");
    } else if (msg.indexOf("已领取") !== -1) {
      lines.push("[领取] " + label + " 已领取过");
    } else {
      lines.push("[领取] " + label + " 领取失败: " + (msg || resp.code));
    }
    await sleepRandom12();
  }
}

// ---------- 主流程（单号） ----------
async function runWed(acc) {
  // SSO 换 hlwyxhdhub 会话；exchange 内部会访问活动页（即"每日登录"动作本身）
  var sess = await exchangeSession(acc, WED_ACT_URL);
  var jar = sess.jar, referer = sess.referer;

  await wedApi(jar, referer, "queryActivityInfo"); // 进页登记
  var state = await wedApi(jar, referer, "queryPictureActInfo");
  var tasks = await wedApi(jar, referer, "taskList");
  if (!Array.isArray(tasks)) tasks = [];

  var lines = [];
  var active = parseInt(state.activeIndex, 10) || 1;
  var tier = TIER_NAMES["dp" + active] || ("dp" + active);
  lines.push("剩余抽奖次数: " + state.drawTimes + "，当前拼图: " + tier + "（拼图" + active + "）");
  lines = lines.concat(puzzleLines(state));
  lines = lines.concat(taskLines(tasks));

  if (!DRY_RUN) {
    await finishTasks(acc, jar, referer, tasks, lines);
    await drawAll(jar, referer, lines);
  }

  // 终态
  var final = await wedApi(jar, referer, "queryPictureActInfo");
  lines.push("终态: 剩余 " + final.drawTimes + " 次");
  lines = lines.concat(puzzleLines(final));

  // 集齐即领（奖励月底清零）：dry-run 只报「可领」，正式运行代领
  var fpics = final.pictureList || {};
  var completed = Object.keys(fpics).filter(function (idx) { return puzzleComplete(fpics[idx] || {}); })
    .sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
  if (completed.length && DRY_RUN) {
    var tiers = completed.map(function (i) {
      var r = PUZZLE_RECEIVE[parseInt(i, 10)];
      return "拼图" + i + "（" + (RECEIVE_LABELS[r] || "?") + "）";
    }).join("、");
    lines.push("[领取] " + tiers + " 已集齐，正式运行将自动领取");
  } else if (completed.length) {
    await receiveReady(jar, referer, final, lines);
  }

  if (DRY_RUN) lines.push("[dry-run] 未做任务、未抽奖");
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
  var rec = {};
  try {
    var rr = await httpGet(API_WED + "/_pub/rec_login", { "User-Agent": USER_AGENT }, cur.jar, 15);
    rec = (parseJsonSafe(rr.body) || {}).data || {};
  } catch (e) { rec = {}; }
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
  var base = SEKILL_ENABLED ? "周三充值日秒杀" : "周三充值日拼图";
  var title = okCount === accounts.length ? ("✅ " + base + "完成") : (base + "结果（" + okCount + "/" + accounts.length + "）");
  notify(title, "", sections.join("\n"));
  $done();
}

if (typeof $request !== "undefined" && $request) {
  $done({}); // 本脚本只用于定时任务，凭证抓取由签到脚本负责
} else {
  cronMain();
}
