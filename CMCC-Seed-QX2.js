// 中国移动「AI豆苗养成记」自动任务（Quantumult X）— 2026-12-07 按 yupaiLy/cmcc-auto-checkin 的 cmcc_seed.py 移植
// 活动：移动爱购 AI豆苗养成记（activityId 17692，dev.coc.10086.cn/coc3），做任务赚阳光值。
//
// 鉴权（与签到完全不同，照源码）：
//   长效凭证 coc3_ticket = 任一条 client.app.coc.10086.cn 请求的整串 Cookie 头。
//   每次运行先 POST https://dev.coc.10086.cn/coc3/gr/login/ssoRights/userLoginV2
//   把 coc3_ticket 同时填入 body 的 ticket 与 jsid 字段（ticketType=11、businessType=RIGHTS_MARKET，
//   无签名/加密），响应 data.token 即短效 token，之后所有活动接口带请求头 phone=<token> 调用。
//   userLoginV2 响应还带 data.mobileMask（脱敏号码），认号绑定靠它。
//
// coc3_ticket 存法（本脚本）：
//   抓取钩子（script-request-header 命中 client.app.coc.10086.cn）拿到整串 Cookie 后：
//   1) 若该 Cookie 已按号存过（与某号 cmcc_coc3_<尾号> 完全一致）→ 已在册，跳过；
//   2) 若能从请求 URL/请求头里找到名单内的完整手机号 → 按号存 cmcc_coc3_<尾号>；
//   3) 识别不了号码 → 入池 cmcc_coc3_pool（[{cookie, at}]，按 Cookie 串去重，最多 6 份）。
//   任务时每号先用自己名下的 cmcc_coc3_<尾号>；没有则逐份试池中票据：
//   以「userLoginV2 换到 token 且 queryGrowthValue 不报登录失效」为准；若响应 mobileMask
//   能对上名单里的某个号，就回写绑定到那个号名下（对不上当前号则不给当前号用）。
//
// 业务流程（照源码全量）：凭证探测 -> 每日签到 accumulateSign（本地状态防重复）
//   -> 任务清单（浏览/直播 visit、分享 share 逐个完成，订购/邀请类跳过）
//   -> 领取全部待领阳光值气泡 -> 阳光值余额汇总。多号 phone1~phone4 逐个跑，一条汇总通知。
//
// QX 配置行：
//   抓取：^https:\/\/client\.app\.coc\.10086\.cn\/ url script-request-header https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Seed-QX2.js
//         （需 MITM 主机名包含 client.app.coc.10086.cn；在 App 里打开一次移动爱购/我的页面即可触发）
//   任务：20 9 * * * https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Seed-QX2.js, tag=移动AI豆苗, enabled=true
//   可选 BoxJS 覆盖：coc3_channel（默认 P00000011939）、coc3_wtac（默认 P00000008211_）。

const BASE = "https://dev.coc.10086.cn/coc3/coc3-market-activity";
const LOGIN_URL = "https://dev.coc.10086.cn/coc3/gr/login/ssoRights/userLoginV2";
const PAGE_URL = "https://dev.coc.10086.cn/coc3/canvas/rightsmarket-h5-canvas/online/2026dmycj?pageRecorded=true";
const PAGE_KEY = "2026dmycj";
const ACTIVITY_ID = 17692;
const TASK_LIST_ID = 55;
const SIGN_TASK_ID = 3115;
const DEFAULT_CHANNEL = "P00000011939";
const DEFAULT_WTAC = "P00000008211_";
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview leadeon/12.5.2/CMCCIT";
const HTTP_TIMEOUT = 30;

// 任务类型：1 浏览/直播；2 分享；3 订购；4/5 领取/关注；6 邀请
const SKIP_REASONS = { 3: "需真实办理/订购", 6: "需真实好友助力" };

function log(m) { console.log("[AI豆苗] " + m); }
function notify(title, sub, body) { try { $notify(title, sub || "", body || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function todayDateStr() { var d = new Date(); function p(n) { return (n < 10 ? "0" : "") + n; } return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); }
function phoneTag(p) { return p ? ("手机尾号 " + String(p).slice(-4)) : "未知账号"; }
function tail(p) { return String(p).slice(-4); }
function toInt(v) { var n = parseInt(v, 10); return isNaN(n) ? 0 : n; }
function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
function uuid4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    var r = (Math.random() * 16) | 0;
    var v = c === "x" ? r : ((r & 0x3) | 0x8);
    return v.toString(16);
  });
}
function fmtAge(seconds) {
  seconds = Math.max(0, Math.floor(seconds));
  if (seconds < 60) return "不到 1 分钟";
  var days = Math.floor(seconds / 86400), rem = seconds % 86400;
  var hours = Math.floor(rem / 3600); rem = rem % 3600;
  var minutes = Math.floor(rem / 60);
  if (days) return days + " 天 " + hours + " 小时";
  if (hours) return hours + " 小时 " + minutes + " 分钟";
  return minutes + " 分钟";
}

// ---------- SHA-256（纯 JS 实现：QX 无 crypto 模块，仅用于照源码给 coc3_ticket 做指纹计存活时长，不落明文） ----------
function sha256hex(input) {
  function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
  var maxWord = Math.pow(2, 32);
  var result = "";
  var words = [];
  var ascii = unescape(encodeURIComponent(String(input)));
  var bitLen = ascii.length * 8;
  var hash = sha256hex.h = sha256hex.h || [];
  var k = sha256hex.k = sha256hex.k || [];
  var primeCounter = k.length;
  var isComposite = {};
  for (var candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (var i = 0; i < 313; i += candidate) { isComposite[i] = candidate; }
      hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
  ascii += "\x80";
  while ((ascii.length % 64) !== 56) { ascii += "\x00"; }
  for (var i2 = 0; i2 < ascii.length; i2++) {
    words[i2 >> 2] = (words[i2 >> 2] || 0) | (ascii.charCodeAt(i2) << (((3 - i2) % 4) * 8));
  }
  words[words.length] = (bitLen / maxWord) | 0;
  words[words.length] = bitLen;
  for (var j2 = 0; j2 < words.length;) {
    var w = words.slice(j2, j2 += 16);
    var oldHash = hash;
    hash = hash.slice(0, 8);
    for (var i3 = 0; i3 < 64; i3++) {
      var w15 = w[i3 - 15], w2v = w[i3 - 2];
      var a = hash[0], e = hash[4];
      var temp1 = hash[7]
        + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25))
        + ((e & hash[5]) ^ ((~e) & hash[6]))
        + k[i3]
        + (w[i3] = (i3 < 16) ? w[i3] : (
            w[i3 - 16]
            + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3))
            + w[i3 - 7]
            + (rr(w2v, 17) ^ rr(w2v, 19) ^ (w2v >>> 10))
          ) | 0);
      var temp2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22))
        + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash = [(temp1 + temp2) | 0].concat(hash);
      hash[4] = (hash[4] + temp1) | 0;
    }
    for (var i4 = 0; i4 < 8; i4++) { hash[i4] = (hash[i4] + oldHash[i4]) | 0; }
  }
  for (var i5 = 0; i5 < 8; i5++) {
    for (var j3 = 3; j3 + 1; j3--) {
      var b = (hash[i5] >> (j3 * 8)) & 255;
      result += (b < 16 ? "0" : "") + b.toString(16);
    }
  }
  return result;
}

// ---------- Cookie 罐（与签到脚本同款，模拟 requests.Session 的 Cookie 保持） ----------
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

// ---------- BoxJS（与签到脚本同款，只取手机号名单与可选覆盖项） ----------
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

// ---------- coc3_ticket 存储：按号 cmcc_coc3_<尾号> + 未认号池 cmcc_coc3_pool ----------
function loadPool() {
  var a = parseJsonSafe(getData("cmcc_coc3_pool") || "");
  return Array.isArray(a) ? a.filter(function (x) { return x && x.cookie; }) : [];
}
function savePool(list) { setData(JSON.stringify(list), "cmcc_coc3_pool"); }
function removeFromPool(cookie) {
  var list = loadPool().filter(function (x) { return x.cookie !== cookie; });
  savePool(list);
}
function reqCookie() {
  try {
    var h = ($request && $request.headers) || {};
    return h["Cookie"] || h["cookie"] || h["COOKIE"] || "";
  } catch (e) { return ""; }
}

// ---------- 每号本地状态（对应源码 .cmcc_seed_state_<尾号>.json） ----------
function loadState(phone) {
  var o = parseJsonSafe(getData("cmcc_seed_state_" + tail(phone)) || "");
  return (o && typeof o === "object") ? o : {};
}
function saveState(phone, state) { setData(JSON.stringify(state), "cmcc_seed_state_" + tail(phone)); }
function trackToken(state, ticket) {
  var now = Date.now() / 1000;
  var fp = sha256hex(ticket);
  if (state.coc3_phone_hash !== fp) {
    state.coc3_phone_hash = fp;
    state.coc3_phone_first_seen = now;
    state.coc3_phone_last_ok = null;
    return { age: 0, isNew: true };
  }
  var first = Number(state.coc3_phone_first_seen || now);
  return { age: Math.max(0, now - first), isNew: false };
}

// ---------- SeedAPI（照源码 SeedAPI） ----------
function SeedApi(ticket, channel, wtac) {
  this.ticket = ticket;
  this.channel = channel;
  this.wtac = wtac;
  this.token = "";
  this.mobileMask = "";
  this.jar = new Jar();
}
SeedApi.prototype.headers = function () {
  var h = {
    "User-Agent": USER_AGENT,
    "accept": "application/json, text/plain, */*",
    "origin": "https://dev.coc.10086.cn",
    "referer": PAGE_URL,
    "accept-language": "zh-CN,zh-Hans;q=0.9"
  };
  if (this.token) h["phone"] = this.token;
  return h;
};
// 大网 SSO ticket → userLoginV2 换新 token 作 phone 头（无签名/加密，ticket 同时填 jsid）
SeedApi.prototype.refreshByTicket = async function () {
  var ticket = this.ticket;
  var body = {
    "ticket": ticket, "ticketType": 11, "businessType": "RIGHTS_MARKET",
    "wxoaType": "", "m1": "", "m2": "", "s1": "", "s2": "", "from": "",
    "jsid": ticket
  };
  var resp;
  try {
    var r = await httpPost(LOGIN_URL, body, this.headers(), this.jar);
    resp = parseJsonSafe(r.body);
    if (!resp) { log("coc3_ticket 换 token：响应非 JSON"); return false; }
  } catch (e) {
    log("coc3_ticket 换 token 请求失败: " + (e.message || e));
    return false;
  }
  var token = (resp.data || {}).token;
  if (!token) {
    log("coc3_ticket 换 token 未成功（ticket 可能已失效）: " + JSON.stringify(resp).slice(0, 150));
    return false;
  }
  this.token = token;
  this.mobileMask = (resp.data || {}).mobileMask || "";
  log("coc3_ticket 换新 token 成功（账号 " + (this.mobileMask || "未知") + "）");
  return true;
};
// 统一 POST；网络异常重试一次，网关异常按失败结构返回，不抛异常（照源码 post）
SeedApi.prototype.post = async function (path, body) {
  var lastErr = null;
  for (var attempt = 1; attempt <= 2; attempt++) {
    try {
      var r = await httpPost(BASE + path, body, this.headers(), this.jar);
      var resp = parseJsonSafe(r.body);
      if (!resp) return { resultCode: "HTTP_" + r.status, msg: "响应非 JSON" };
      return resp;
    } catch (e) {
      lastErr = e;
      if (attempt === 1) await sleep(1000);
    }
  }
  return { resultCode: "NETWORK_ERROR", msg: String((lastErr && lastErr.message) || lastErr) };
};
SeedApi.prototype.home = function () {
  return this.post("/api/activity/slgCredits/getSlgCreditsHomePage", { activityId: ACTIVITY_ID });
};
SeedApi.prototype.authCheck = async function () {
  var r = await this.post("/api/activity/slgCredits/queryGrowthValue", { activityId: ACTIVITY_ID });
  var msg = String(r.msg || "");
  if (Number(r.resultCode) === -516 || msg.indexOf("登录") !== -1) return msg || "登录已失效";
  return "";
};
SeedApi.prototype.growth = async function () {
  var r = await this.post("/api/activity/slgCredits/queryGrowthValue", { activityId: ACTIVITY_ID });
  if (Number(r.resultCode) !== 0) return null;
  var v = (r.data || {}).growthValue;
  return (v === undefined || v === null) ? null : v;
};
SeedApi.prototype.tasks = function () {
  return this.post("/cmpp-manage/task/getGrowthTaskList", { taskListId: TASK_LIST_ID });
};
SeedApi.prototype.signInfo = function () {
  return this.post("/cmpp-manage/task/getTaskSignInfo", { taskId: SIGN_TASK_ID, needQyCredits: 1, needLimit: 0 });
};
SeedApi.prototype.sign = function () {
  var body = { taskId: SIGN_TASK_ID, channelCode: this.channel, needLimit: 0 };
  if (this.wtac) { body.wtAc = this.wtac; body.wtAcId = uuid4(); }
  return this.post("/cmpp-manage/task/accumulateSign", body);
};
SeedApi.prototype.visit = function (taskId, visitUrl) {
  return this.post("/cmpp-manage/task/visit", { channelCode: this.channel, visitUrl: visitUrl, taskId: taskId });
};
SeedApi.prototype.share = function (taskId) {
  return this.post("/cmpp-manage/task/share", { channelCode: this.channel, visitUrl: PAGE_KEY, taskId: taskId });
};
SeedApi.prototype.claim = function (recordId) {
  return this.post("/api/activity/slgCredits/getGrowthBubble", {
    activityId: ACTIVITY_ID, creditsRecordId: recordId, referer: PAGE_KEY, channelNo: this.channel
  });
};

// ---------- 号码识别：完整号 / 脱敏号（头3尾4）对名单 ----------
function matchMask(mask, phones) {
  var text = String(mask || "");
  if (!text) return "";
  for (var a = 0; a < phones.length; a++) { if (text.indexOf(phones[a]) !== -1) return phones[a]; }
  var m = /(1\d{2})\*+(\d{4})/.exec(text);
  if (m) {
    for (var b = 0; b < phones.length; b++) {
      if (phones[b].slice(0, 3) === m[1] && phones[b].slice(-4) === m[2]) return phones[b];
    }
  }
  return "";
}

// ---------- 票据解析：本号绑定优先，其次逐份试池（换 token + 活动接口探测为准） ----------
async function resolveApi(acc, allPhones) {
  var channel = String(boxGet("coc3_channel") || "") || DEFAULT_CHANNEL;
  var wtac = String(boxGet("coc3_wtac") || "") || DEFAULT_WTAC;
  var candidates = [];
  var own = getData("cmcc_coc3_" + tail(acc.phone));
  if (own) candidates.push({ ticket: own, fromPool: false });
  loadPool().slice().sort(function (a, b) { return (b.at || 0) - (a.at || 0); }).forEach(function (e) {
    if (e.cookie && e.cookie !== own) candidates.push({ ticket: e.cookie, fromPool: true });
  });
  if (!candidates.length) return { skip: true };
  var lastErr = "";
  for (var i = 0; i < candidates.length; i++) {
    var cand = candidates[i];
    var api = new SeedApi(cand.ticket, channel, wtac);
    var ok = await api.refreshByTicket();
    if (!ok) { lastErr = "换 token 失败（ticket 可能已失效）"; continue; }
    var owner = matchMask(api.mobileMask, allPhones);
    if (owner && owner !== acc.phone) {
      // 票据属于别的号：回写绑定到那个号名下，不给当前号用
      setData(cand.ticket, "cmcc_coc3_" + tail(owner));
      if (cand.fromPool) removeFromPool(cand.ticket);
      lastErr = "池中票据属于尾号 " + tail(owner);
      log("池中票据认号为尾号 " + tail(owner) + "，已回写绑定");
      continue;
    }
    var authErr = await api.authCheck();
    if (authErr) { lastErr = authErr; continue; }
    if (cand.fromPool) {
      setData(cand.ticket, "cmcc_coc3_" + tail(acc.phone));
      removeFromPool(cand.ticket);
      log("池中票据已绑定到尾号 " + tail(acc.phone));
    }
    return { api: api, ticket: cand.ticket };
  }
  return { error: lastErr || "coc3_ticket 已失效" };
}

// ---------- 每日签到（照源码 run_sign：本地状态 + accumulateCount 双重防重复） ----------
async function runSign(api, acc, state) {
  var info = await api.signInfo();
  if (Number(info.resultCode) !== 0) return "签到信息获取失败: " + info.resultCode + " " + (info.msg || "");
  var data = info.data || {};
  var count = toInt(data.accumulateCount);
  var today = todayDateStr();
  var lastDate = state.last_sign_date;
  var lastCount = (state.last_sign_count === undefined || state.last_sign_count === null) ? null : Number(state.last_sign_count);

  if (lastDate === today) return "今日已签到（本地记录），跳过";
  if (lastCount !== null && count > lastCount) {
    state.last_sign_date = today; state.last_sign_count = count; saveState(acc.phone, state);
    return "今日已签到（签到天数已增加），跳过";
  }
  if (lastCount === null && count > 0) {
    state.last_sign_date = today; state.last_sign_count = count; saveState(acc.phone, state);
    return "检测到已有签到记录，今日不重复签到";
  }

  var resp = await api.sign();
  var awards = resp.data || [];
  if (Number(resp.resultCode) === 0 && Array.isArray(awards) && awards.length) {
    var names = awards.map(function (a) { return String((a && a.awardName) || "奖励"); }).join("、");
    state.last_sign_date = today; state.last_sign_count = count + 1; saveState(acc.phone, state);
    return "签到成功：" + names;
  }
  var msg = String(resp.msg || "");
  var code = resp.resultCode;
  if (Number(code) === 500 || Number(code) === 502 || msg.indexOf("已签") !== -1 || msg.indexOf("重复") !== -1) {
    state.last_sign_date = today; state.last_sign_count = count; saveState(acc.phone, state);
    return "今日已签到（" + (msg || code) + "），跳过";
  }
  return "签到失败: " + code + " " + msg;
}

// ---------- 任务清单（照源码 run_tasks） ----------
function targetKey(task) {
  var url = String((task && task.unfinishRedirectUrl) || "");
  var m = /\/online\/([^/?#]+)/.exec(url);
  return m ? m[1] : "";
}
function doTask(api, task) {
  if (Number(task.taskType) === 2) return api.share(task.taskId);
  return api.visit(task.taskId, targetKey(task));
}
async function runTasks(api) {
  var r = await api.tasks();
  if (Number(r.resultCode) !== 0) return { lines: ["任务清单获取失败: " + r.resultCode + " " + (r.msg || "")], done: 0 };
  var tasks = Array.isArray(r.data) ? r.data : [];
  var todo = tasks.filter(function (t) { return Number(t.isFinish) === 0; });
  var lines = [];
  var done = 0;
  var acceptedIds = [];
  for (var i = 0; i < todo.length; i++) {
    var t = todo[i];
    var title = t.taskMainTitle || ("任务" + t.taskId);
    var ttype = Number(t.taskType);
    var tid = t.taskId;
    if (ttype === 3 || ttype === 6) { lines.push("· " + title + "（" + SKIP_REASONS[ttype] + "，跳过）"); continue; }
    if ([1, 2, 4, 5].indexOf(ttype) === -1) { lines.push("· " + title + "（类型 " + t.taskType + "，跳过）"); continue; }
    if (ttype !== 2 && !targetKey(t)) { lines.push("· " + title + "（缺少目标页，跳过）"); continue; }

    var resp = await doTask(api, t);
    var data = resp.data;
    if (typeof data === "string" && data.indexOf("频繁") !== -1) {
      await sleep(5000);
      resp = await doTask(api, t);
      data = resp.data;
    }
    if (Number(resp.resultCode) !== 0) {
      lines.push("✗ " + title + "：" + (resp.msg || resp.resultCode));
    } else if (data === null || data === undefined || data === true) {
      lines.push("✓ " + title + " 已上报");
      acceptedIds.push(tid);
      done++;
    } else if (typeof data === "string") {
      lines.push("· " + title + "：" + data);
    } else {
      lines.push("· " + title + "：" + JSON.stringify(data));
    }
    await sleep(800 + Math.random() * 700);
  }
  // 统一复查：只检查已接受上报的任务
  if (acceptedIds.length) {
    await sleep(2000);
    var chk = await api.tasks();
    if (Number(chk.resultCode) === 0) {
      var still = (Array.isArray(chk.data) ? chk.data : []).filter(function (t) {
        return acceptedIds.indexOf(t.taskId) !== -1 && Number(t.isFinish) !== 1;
      });
      if (still.length) lines.push("· 复查：" + still.length + " 个任务状态待刷新");
    }
  }
  if (!lines.length) lines.push("任务已全部完成");
  return { lines: lines, done: done };
}

// ---------- 领取待领阳光值（照源码 claim_all） ----------
async function claimAll(api) {
  var r = await api.home();
  if (Number(r.resultCode) !== 0) return { lines: ["待领阳光值获取失败: " + r.resultCode + " " + (r.msg || "")], got: 0 };
  var records = (r.data || {}).unreceivedCreditsVOList || [];
  if (!Array.isArray(records) || !records.length) return { lines: ["待领阳光值：无"], got: 0 };
  var lines = [];
  var got = 0;
  for (var i = 0; i < records.length; i++) {
    var rec = records[i];
    var resp = await api.claim(rec.recordId);
    var name = rec.showName || "阳光值";
    var num = toInt(rec.showNum);
    if (Number(resp.resultCode) === 0) {
      lines.push("✓ 领取 " + name + " +" + num);
      got += num;
    } else {
      lines.push("✗ 领取 " + name + " 失败: " + (resp.msg || resp.resultCode));
    }
    await sleep(500);
  }
  return { lines: lines, got: got };
}

// ---------- 单号主流程（照源码 run） ----------
async function runSeed(acc, allPhones) {
  var resolved = await resolveApi(acc, allPhones);
  if (resolved.skip) {
    return { ok: true, lines: ["⏭ 未抓到 coc3_ticket，跳过（在 App 打开一次移动爱购/我的页面即可自动抓取）"] };
  }
  var state = loadState(acc.phone);
  if (!resolved.api) {
    var ageNote = "";
    var own = getData("cmcc_coc3_" + tail(acc.phone));
    if (own) {
      var tr0 = trackToken(state, own);
      saveState(acc.phone, state);
      ageNote = "，已服役 " + fmtAge(tr0.age);
    }
    return { ok: false, lines: ["❌ coc3_ticket 已失效（" + (resolved.error || "") + "）" + ageNote + "。重新抓取：在 App 打开一次移动爱购/我的页面即可自动保存；或抓包任选一条 client.app.coc.10086.cn 请求，复制 Cookie 头整串"] };
  }
  var api = resolved.api;
  var tr = trackToken(state, resolved.ticket);
  state.coc3_phone_last_ok = Date.now() / 1000;
  saveState(acc.phone, state);
  var tokenLine = "coc3_ticket 已服役 " + fmtAge(tr.age) + "（token 每次现签）";
  log("[凭证] " + tokenLine);

  var growthBefore = await api.growth();
  var signLine = await runSign(api, acc, state);
  var t = await runTasks(api);
  var c = await claimAll(api);
  var growthAfter = await api.growth();
  var lagged = c.got && growthBefore !== null && growthAfter !== null && growthAfter < growthBefore + c.got;

  var lines = [];
  lines.push("[凭证] " + tokenLine);
  lines.push("[签到] " + signLine);
  lines = lines.concat(t.lines);
  lines = lines.concat(c.lines);
  lines.push("[阳光值] " + (growthBefore === null ? "?" : growthBefore) + " → " + (growthAfter === null ? "?" : growthAfter)
    + (c.got ? "（本次领取 +" + c.got + "）" : "")
    + (lagged ? "（入账延迟，请以活动页余额为准）" : ""));
  return { ok: true, lines: lines };
}

// ---------- 抓取钩子：client.app.coc.10086.cn 请求头整串 Cookie ----------
function captureCoc3() {
  try {
    var url = String(($request && $request.url) || "");
    if (url.indexOf("client.app.coc.10086.cn") === -1) { $done({}); return; }
    var cookie = reqCookie();
    if (!cookie || (cookie.indexOf("JSESSIONID") === -1 && cookie.indexOf("UID=") === -1)) {
      log("coc3 抓取：该请求无完整 Cookie 头，跳过");
      $done({}); return;
    }
    var accounts = buildAccounts();
    var phones = accounts.map(function (a) { return a.phone; });
    // 1) 已按号存过同一份 -> 已在册
    var boundTo = "";
    phones.forEach(function (p) { if (getData("cmcc_coc3_" + tail(p)) === cookie) boundTo = p; });
    if (boundTo) { log("coc3_ticket 已在册（尾号 " + tail(boundTo) + "）"); $done({}); return; }
    // 2) 能从 URL/请求头识别号码 -> 按号存
    var hay = url + " " + JSON.stringify(($request && $request.headers) || {});
    var owner = "";
    for (var i = 0; i < phones.length; i++) { if (hay.indexOf(phones[i]) !== -1) { owner = phones[i]; break; } }
    if (owner) {
      setData(cookie, "cmcc_coc3_" + tail(owner));
      removeFromPool(cookie);
      log("coc3_ticket 已按号存 尾号 " + tail(owner));
      notify("✅ AI豆苗凭证已保存", phoneTag(owner), "coc3_ticket 已按号保存，任务时直接使用。");
      $done({}); return;
    }
    // 3) 识别不了 -> 入池，任务时逐号试
    var pool = loadPool();
    var hit = null;
    pool.forEach(function (x) { if (x.cookie === cookie) hit = x; });
    var isNew = false;
    if (hit) { hit.at = Date.now(); }
    else { pool.push({ cookie: cookie, at: Date.now() }); isNew = true; }
    while (pool.length > 6) pool.shift();
    savePool(pool);
    log("coc3_ticket 已入池（未识别号码，任务时逐号试并认号绑定）");
    if (isNew) notify("✅ AI豆苗凭证已保存", "", "coc3_ticket 已存入池，跑任务时会自动认号绑定。");
  } catch (e) { log("coc3 抓取异常: " + (e.message || e)); }
  $done({});
}

// ---------- 定时任务入口：多号逐个跑，一条汇总通知 ----------
async function cronMain() {
  var accounts = buildAccounts();
  if (!accounts.length) {
    notify("⚠️ AI豆苗养成记", "", "BoxJS 里还没填手机号（phone1~phone4）。");
    $done(); return;
  }
  var allPhones = accounts.map(function (a) { return a.phone; });
  var sections = [];
  var okCount = 0;
  for (var i = 0; i < accounts.length; i++) {
    var acc = accounts[i];
    var tag = phoneTag(acc.phone);
    try {
      var rr = await runSeed(acc, allPhones);
      sections.push("👤 " + tag + "\n" + rr.lines.join("\n"));
      if (rr.ok) okCount++;
    } catch (e) {
      sections.push("👤 " + tag + "\n❌ 运行异常: " + (e.message || e));
    }
  }
  var title = okCount === accounts.length ? "✅ AI豆苗养成记完成" : "AI豆苗养成记结果（" + okCount + "/" + accounts.length + "）";
  notify(title, "", sections.join("\n"));
  $done();
}

// ---------- 入口 ----------
if (typeof $request !== "undefined" && $request) {
  captureCoc3();
} else {
  cronMain();
}
