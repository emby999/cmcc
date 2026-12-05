// 京东赚话费请求抓取：存下签到/任务接口的请求体模板 + 京东 Cookie(pt_key/pt_pin)，
// 供定时脚本回放。抓两类：functionId 含 DATAWALLET 的（签到）与 dwapp_ 开头的（任务 dwapp_task_dwRecord/dwReceive 等）；
// 通知只报字段名不报值。
var url = ($request && $request.url) || "";
var fid = /[?&]functionId=([^&]+)/.exec(url);
if (fid && (fid[1].indexOf("DATAWALLET") !== -1 || fid[1].indexOf("dwapp_") === 0)) {
  var name = fid[1];
  var headers = $request.headers || {};
  var cookie = headers["Cookie"] || headers["cookie"] || "";
  var pt = /(pt_key=[^;]+)/.exec(cookie);
  var pin = /(pt_pin=[^;]+)/.exec(cookie);
  if (pt && pin) {
    try { $prefs.setValueForKey(pt[1] + "; " + pin[1] + ";", "jd_cookie"); } catch (e) {}
  }
  var store = {};
  try { store = JSON.parse($prefs.valueForKey("jd_dw_templates") || "{}"); } catch (e) {}
  var isNew = !store[name];
  store[name] = { body: $request.body || "", at: Date.now() };
  try { $prefs.setValueForKey(JSON.stringify(store), "jd_dw_templates"); } catch (e) {}
  var keys = "";
  try { keys = Object.keys(JSON.parse($request.body || "{}")).join(","); } catch (e) { keys = "非JSON体"; }
  $notify("京东抓取: " + name, isNew ? "新存模板" : "模板已存过，本次更新", "字段: " + (keys || "空"));
  console.log("[jd-capture] " + name + " new=" + isNew + " keys=" + keys);
}
$done({});
