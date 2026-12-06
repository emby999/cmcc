// 周三充值日探针（临时用）：记录活动页实际发出的接口与返回字段，不做任务不领券。
// 用法：
//   1) QX 加两条重写（MITM 已有 wx.10086.cn）：
//      ^https:\/\/wx\.10086\.cn\/hlwyxhdhub\/ url script-request-header https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Wed-Probe-QX2.js
//      ^https:\/\/wx\.10086\.cn\/hlwyxhdhub\/api\/ url script-response-body https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Wed-Probe-QX2.js
//   2) 在 App 打开周三充值日页，上下划一遍（不用点领取）。
//   3) 手动跑一次本脚本（或等通知），它把记到的接口清单发通知；把通知原文发给 Ren。
// 记录内容只有接口路径与返回字段名，不存手机号、token、会话等敏感值。

function log(m) { console.log("[周三探针] " + m); }
function notify(t, s, b) { try { $notify(t, s || "", b || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }
function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }

var STORE = "cmcc_wed_probe";
function loadList() { var a = parseJsonSafe(getData(STORE) || ""); return Array.isArray(a) ? a : []; }
function saveList(l) { setData(JSON.stringify(l), STORE); }
function pathOf(url) {
  try {
    var u = String(url || "");
    var i = u.indexOf("://");
    if (i >= 0) u = u.slice(i + 3);
    var j = u.indexOf("/");
    var p = j >= 0 ? u.slice(j) : "/";
    var h = p.indexOf("#");
    if (h >= 0) p = p.slice(0, h);
    var q = p.indexOf("?");
    if (q >= 0) p = p.slice(0, q);
    return p;
  } catch (e) { return String(url || ""); }
}
function topKeys(obj, depth) {
  if (!obj || typeof obj !== "object") return [];
  var keys = Object.keys(obj);
  if (depth > 0) {
    var first = null;
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (Array.isArray(v) && v.length && typeof v[0] === "object") { first = v[0]; break; }
    }
    if (first) keys.push("[]:" + Object.keys(first).join(","));
  }
  return keys;
}
function maskBody(b) {
  try {
    var t = String(b || "");
    if (!t) return "";
    t = t.replace(/\b1\d{10}\b/g, "[手机号]");
    t = t.replace(/"token"\s*:\s*"[^"]*"/g, '"token":"[***]"');
    t = t.replace(/token=[^&\s"]+/g, "token=[***]");
    t = t.replace(/"jwtToken"\s*:\s*"[^"]*"/g, '"jwtToken":"[***]"');
    return t.slice(0, 400);
  } catch (e) { return ""; }
}
function record(method, url, respObj, reqBody) {
  var p = pathOf(url);
  var list = loadList();
  var hit = null;
  list.forEach(function (x) { if (x.path === p && x.method === method) hit = x; });
  var entry = hit || { path: p, method: method, count: 0, code: "", keys: [], lastBody: "" };
  entry.count++;
  if (respObj) {
    entry.code = String(respObj.code != null ? respObj.code : (respObj.status != null ? respObj.status : ""));
    var dk = topKeys(respObj.data || respObj, 1);
    entry.keys = dk.slice(0, 20);
  }
  var mb = maskBody(reqBody);
  if (mb) entry.lastBody = mb;
  if (!hit) list.push(entry);
  while (list.length > 40) list.shift();
  saveList(list);
  log(method + " " + p + " code=" + entry.code + " keys=" + entry.keys.join(",") + (mb ? " body=" + mb : ""));
}

if (typeof $response !== "undefined" && $response && typeof $request !== "undefined" && $request) {
  var body = $response.body || "";
  var obj = parseJsonSafe(body);
  record(($request.method || "POST"), $request.url, obj, $request.body);
  $done({});
} else if (typeof $request !== "undefined" && $request) {
  record($request.method || "GET", $request.url, null, $request.body);
  $done({});
} else {
  var list = loadList();
  if (!list.length) {
    notify("周三探针：暂无记录", "", "还没抓到接口：确认两条重写已加、MITM 有 wx.10086.cn，然后在 App 打开一次周三充值日页再跑本脚本。");
  } else {
    var lines = list.map(function (x) { return x.method + " " + x.path + (x.code ? " [" + x.code + "]" : "") + " x" + x.count + (x.keys.length ? "\n  字段: " + x.keys.join(", ") : "") + (x.lastBody ? "\n  请求体: " + x.lastBody : ""); });
    notify("周三探针：接口清单（" + list.length + " 条）", "", lines.join("\n"));
  }
  $done();
}
