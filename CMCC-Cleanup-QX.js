// 中国移动 QX 缓存清理（一次性任务脚本，手动跑一次即可）
// 清掉历代签到脚本留在 QX $prefs 里的旧数据：票据池、JWT、会话、
// 待绑定、探针标记、金蛋/周三等杂项；BoxJS 里只清 ck/省市旧字段，
// phone1~4 保留。不会动 chavy_boxjs_web_cache（BoxJS 界面缓存）。
// 清完重新打开 4 个分身的签到页抓一次会话，再跑签到任务。

var FIXED_KEYS = [
  "cmcc_app_token", "cmcc_app_token_at",
  "cmcc_tickets", "cmcc_sessions_v2", "cmcc_accounts_v3", "cmcc_cookie_keys",
  "cmcc_token_pool_v1", "cmcc_jwt_v2",
  "cmcc_phones", "cmcc_phones_v2", "cmcc_bound_phones_v2", "cmcc_failed_v2",
  "cmcc_gold", "cmcc_wed", "cmcc_sign", "cmcc_seed", "cmcc_session",
  "cmcc_probe_seen", "cmcc_probe2_seen"
];
var PER_NUMBER_PREFIXES = [
  "cmcc_acc_", "cmcc_jwt_", "cmcc_ticket_", "cmcc_session_",
  "cmcc_jwt_v2_", "cmcc_ticket_v2_",
  "cmcc_pending_", "cmcc_coc7_", "cmcc_coc7_last_"
];
var BOXJS_KEYS = ["@boxjs.CMCC.checkin", "@boxjs.rl_CMCC.checkin"];
var BOXJS_DROP = ["ck1", "ck2", "ck3", "ck4", "province", "city"];

function log(m) { console.log("[cmcc-cleanup] " + m); }
function readPrefs(key) {
  try { var v = $prefs.valueForKey(key); return (v === undefined || v === null) ? null : v; } catch (e) { return null; }
}
function removePrefs(key) {
  if (readPrefs(key) === null) return false;
  try { $prefs.removeValueForKey(key); } catch (e) {}
  return true;
}
// 从 BoxJS 应用数据里找 phone1~4（顶层 + datas/data/settings 嵌套层）
function boxjsPhones() {
  var phones = [];
  for (var i = 0; i < BOXJS_KEYS.length; i++) {
    var raw = readPrefs(BOXJS_KEYS[i]);
    if (!raw) continue;
    var obj = null;
    try { obj = JSON.parse(raw); } catch (e) { continue; }
    var layers = [obj];
    ["datas", "data", "settings"].forEach(function (n) {
      if (obj && typeof obj[n] === "object" && obj[n]) layers.push(obj[n]);
    });
    layers.forEach(function (o) {
      for (var n = 1; n <= 4; n++) {
        var p = o && o["phone" + n];
        if (p && String(p).replace(/\D/g, "").length === 11) phones.push(String(p).replace(/\D/g, ""));
      }
    });
  }
  return phones.filter(function (p, idx, arr) { return arr.indexOf(p) === idx; });
}
// BoxJS 应用数据里清掉 ck/省市旧字段，手机号保留
function scrubBoxjs() {
  var changed = 0;
  BOXJS_KEYS.forEach(function (key) {
    var raw = readPrefs(key);
    if (!raw) return;
    var obj = null;
    try { obj = JSON.parse(raw); } catch (e) { return; }
    var hit = false;
    var layers = [obj];
    ["datas", "data", "settings"].forEach(function (n) {
      if (obj && typeof obj[n] === "object" && obj[n]) layers.push(obj[n]);
    });
    layers.forEach(function (o) {
      BOXJS_DROP.forEach(function (k) {
        if (o && Object.prototype.hasOwnProperty.call(o, k)) { delete o[k]; hit = true; }
      });
    });
    if (hit) {
      try { $prefs.setValueForKey(JSON.stringify(obj), key); changed++; } catch (e) {}
    }
  });
  return changed;
}

var removed = [];
FIXED_KEYS.forEach(function (k) { if (removePrefs(k)) removed.push(k); });

var phones = boxjsPhones();
var tails = phones.map(function (p) { return p.slice(-4); });
tails.forEach(function (tail) {
  PER_NUMBER_PREFIXES.forEach(function (pre) {
    var k = pre + tail;
    if (removePrefs(k)) removed.push(k);
  });
});

var scrubbed = scrubBoxjs();

var msg = "删了 " + removed.length + " 个缓存键" +
  (tails.length ? "（" + tails.length + " 个号）" : "（没读到 BoxJS 手机号）") +
  (scrubbed ? "，BoxJS 旧 ck 字段已清" : "") +
  "。\n重新打开 4 个分身的签到页抓一次会话，再跑签到。";
log("removed: " + JSON.stringify(removed) + " phones=" + JSON.stringify(phones) + " scrubbed=" + scrubbed);
$notify("中国移动缓存已清理", "", msg);
$done();
