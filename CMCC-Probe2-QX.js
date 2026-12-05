// 中国移动抓取探针 v2（Quantumult X，临时诊断用）
// 挂在 *.10086.cn 任意请求上（script-request-header）：每遇到一个新的「主机名+路径」就弹一条通知，
// 记到 $prefs 去重。用完删掉这条重写即可，探针本身不存任何凭证、不改请求。
var KEY = "cmcc_probe2_seen";
var seen = {};
try { seen = JSON.parse($prefs.valueForKey(KEY) || "{}"); } catch (e) { seen = {}; }
try {
  var u = new URL($request.url);
  var id = u.hostname + u.pathname;
  if (!seen[id]) {
    seen[id] = 1;
    try { $prefs.setValueForKey(JSON.stringify(seen), KEY); } catch (e) {}
    $notify("🔍 探针收到移动请求", $request.method + " " + u.hostname, u.pathname);
    console.log("[probe2] " + $request.method + " " + u.hostname + u.pathname);
  }
} catch (e) {
  console.log("[probe2] error: " + (e.message || e));
}
$done({});
