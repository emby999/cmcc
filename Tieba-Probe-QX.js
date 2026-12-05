// 百度贴吧「等级签到」探针（Quantumult X）：只记录请求结构，不改包。
// 用法：把贴吧签到的抓取行临时换成本脚本，进贴吧 App 点一次等级签到，
//      探针会把命中的接口逐个弹通知（方法+路径+参数名），截图发回即可定位接口。
// 敏感值（BDUSS/STOKEN/token 等）只显示字段名，不显示内容；其余值截断显示。

function notify(t, s, b) { try { $notify(t, s || "", b || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }

var KEYWORDS = ["sign", "growth", "level", "task", "exp", "tbmall", "checkin", "daily", "mission", "score", "welfare", "bonus"];
var KNOWN = ["/c/c/forum/sign", "/sign/add", "/dc/common/tbs", "/c/f/forum/like", "/mo/q/newmoindex"];
var SENSITIVE = /bduss|stoken|token|cookie|pass|session|uid|zid|sig/i;

function shortVal(v) {
  v = String(v);
  if (v.length > 14) return v.slice(0, 14) + "…(" + v.length + ")";
  return v;
}
function describeParams(qs, isBody) {
  var out = [];
  if (!qs) return out;
  var s = String(qs).trim();
  if (s.charAt(0) === "{") {
    try {
      var obj = JSON.parse(s);
      Object.keys(obj).forEach(function (k) {
        out.push(k + (SENSITIVE.test(k) ? "=(敏感,略)" : "=" + shortVal(obj[k])));
      });
      return out;
    } catch (e) { /* fall through */ }
  }
  s.split("&").forEach(function (pair) {
    if (!pair) return;
    var idx = pair.indexOf("=");
    var k = idx === -1 ? pair : pair.slice(0, idx);
    var v = idx === -1 ? "" : pair.slice(idx + 1);
    try { v = decodeURIComponent(v); } catch (e) {}
    if (k === "sign") { out.push("sign=(有签名)"); return; }
    out.push(k + (SENSITIVE.test(k) ? "=(敏感,略)" : "=" + shortVal(v)));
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
  var lowerPath = path.toLowerCase();
  for (var i = 0; i < KNOWN.length; i++) {
    if (lowerPath.indexOf(KNOWN[i]) !== -1) { $done({}); return; }
  }
  var hit = null;
  for (var j = 0; j < KEYWORDS.length; j++) {
    if (lowerPath.indexOf(KEYWORDS[j]) !== -1) { hit = KEYWORDS[j]; break; }
  }
  if (!hit) { $done({}); return; }
  var key = method + " " + host + path;
  var seen = [];
  try { seen = JSON.parse(getData("tieba_probe_seen") || "[]"); } catch (e) { seen = []; }
  if (seen.indexOf(key) !== -1) { $done({}); return; }
  seen.push(key);
  setData(JSON.stringify(seen.slice(-40)), "tieba_probe_seen");
  var lines = [method + " " + host + path, "命中词: " + hit];
  var qp = describeParams(query, false);
  if (qp.length) lines.push("Query: " + qp.join(", "));
  var bp = describeParams($request.body || "", true);
  if (bp.length) lines.push("Body: " + bp.join(", "));
  if (!qp.length && !bp.length) lines.push("(无参数)");
  notify("🔍 贴吧探针 #" + seen.length, "", lines.join("\n").slice(0, 900));
  console.log("[贴吧探针] " + lines.join(" | "));
  $done({});
})();
