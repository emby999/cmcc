// 京东活动接口探针（临时诊断用）：记录京东 App 里出现的接口域名+路径/functionId，只报路径不存凭证。
// 用法：开重写后进目标活动页操作一遍，看通知/日志里出现的接口，再针对性写正式脚本。
var url = ($request && $request.url) || "";
var seen = {};
try { seen = JSON.parse($prefs.valueForKey("jd_probe_seen") || "{}"); } catch (e) {}
var key = "";
try {
  var u = new URL(url);
  var fid = /[?&]functionId=([^&]+)/.exec(url);
  key = u.host + u.pathname + (fid ? "?functionId=" + fid[1] : "");
} catch (e) { key = url.slice(0, 120); }
if (key && !seen[key]) {
  seen[key] = 1;
  try { $prefs.setValueForKey(JSON.stringify(seen), "jd_probe_seen"); } catch (e) {}
  $notify("京东探针", "", key);
  console.log("[jd-probe] " + key);
}
$done({});
