// 中国移动抓取探针（Quantumult X，临时诊断用）
// 挂在 wx.10086.cn 的任意请求上（script-request-header）：每遇到一个没见过的路径就弹一条通知，
// 把路径记到 $prefs 去重。用完删掉这条重写即可，探针本身不存任何凭证、不改请求。
var KEY = "cmcc_probe_seen";
var seen = {};
try { seen = JSON.parse($prefs.valueForKey(KEY) || "{}"); } catch (e) { seen = {}; }
try {
  var u = new URL($request.url);
  var path = u.pathname || "/";
  if (!seen[path]) {
    seen[path] = 1;
    try { $prefs.setValueForKey(JSON.stringify(seen), KEY); } catch (e) {}
    $notify("🔍 探针收到移动请求", $request.method + " " + u.hostname, path);
    console.log("[probe] " + $request.method + " " + u.hostname + path);
  }
} catch (e) {
  console.log("[probe] error: " + (e.message || e));
}
$done({});
