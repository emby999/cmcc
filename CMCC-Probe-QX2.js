// 临时探针：只记录，不改任何东西。用来找 App 实际调了哪个地址。
// 加这一行：
//   ^https:\/\/wx\.10086\.cn\/ url script-request-header https://raw.githubusercontent.com/emby999/cmcc/main/CMCC-Probe-QX2.js
// 然后在分身里打开签到页，把 QX 日志里 [探针] 的行发给 Ren。用完就删。
function log(m) { console.log("[探针] " + m); }
try {
  var u = ($request && $request.url) || "";
  var m = ($request && $request.method) || "";
  log(m + " " + u);
} catch (e) { log("异常 " + (e.message || e)); }
$done({});
