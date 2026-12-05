// 百度贴吧探针 v2（Quantumult X）：全量上报版——凡是本脚本能看到的 tieba 请求都弹通知（按 方法+路径 去重，最多 20 条）。
// 用来定位等级签到接口；若 App 里一条都不弹，多半是 App 证书锁定导致 QX 解不开，改用 Safari 打开网页版贴吧点签到测试。

function notify(t, s, b) { try { $notify(t, s || "", b || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }

var SENSITIVE = /bduss|stoken|token|cookie|pass|session|zid/i;
function shortVal(v) { v = String(v); return v.length > 14 ? v.slice(0, 14) + "…(" + v.length + ")" : v; }
function describeParams(qs) {
  var out = [];
  if (!qs) return out;
  var s = String(qs).trim();
  if (s.charAt(0) === "{") {
    try {
      var obj = JSON.parse(s);
      Object.keys(obj).forEach(function (k) { out.push(k + (SENSITIVE.test(k) ? "=(略)" : "=" + shortVal(obj[k]))); });
      return out;
    } catch (e) {}
  }
  s.split("&").forEach(function (pair) {
    if (!pair) return;
    var idx = pair.indexOf("=");
    var k = idx === -1 ? pair : pair.slice(0, idx);
    var v = idx === -1 ? "" : pair.slice(idx + 1);
    try { v = decodeURIComponent(v); } catch (e) {}
    if (k === "sign") { out.push("sign=(有)"); return; }
    out.push(k + (SENSITIVE.test(k) ? "=(略)" : "=" + shortVal(v)));
  });
  return out;
}

(function probe() {
  if (typeof $request === "undefined" || !$request) { $done({}); return; }
  var url = String($request.url || "");
  var method = String($request.method || "GET").toUpperCase();
  var m = /^https?:\/\/([^\/]+)(\/[^\?]*)(\?(.*))?$/.exec(url);
  if (!m) { $done({}); return; }
  var host = m[1], path = m[2] || "/", query = m[4] || "";
  var key = method + " " + host + path;
  var seen = [];
  try { seen = JSON.parse(getData("tieba_probe2_seen") || "[]"); } catch (e) { seen = []; }
  if (seen.indexOf(key) !== -1 || seen.length >= 20) { $done({}); return; }
  seen.push(key);
  setData(JSON.stringify(seen), "tieba_probe2_seen");
  var lines = [method + " " + host + path];
  var qp = describeParams(query);
  if (qp.length) lines.push("Q: " + qp.join(", "));
  var bp = describeParams($request.body || "");
  if (bp.length) lines.push("B: " + bp.join(", "));
  notify("🔍 探针v2 #" + seen.length, "", lines.join("\n").slice(0, 900));
  console.log("[贴吧探针v2] " + lines.join(" | "));
  $done({});
})();
