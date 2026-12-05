// BoxJS 界面缓存种子（一次性脚本）：
// BoxJS 脚本自己去 jsDelivr 拉界面老失败，改为从本仓库（GitHub，QX 一直能连）
// 拉同一份官方界面 HTML，直接写进 BoxJS 的页面缓存键，之后打开 boxjs.com 走缓存、不再联网拉界面。
var URL = "https://raw.githubusercontent.com/emby999/cmcc/main/boxjs-ui.html";
$task.fetch({ url: URL, method: "GET" }).then(function (resp) {
  var body = resp.body || "";
  if (body.indexOf("<title>BoxJs</title>") !== -1 && body.indexOf("boxServerData: null") !== -1) {
    var ok = $prefs.setValueForKey(JSON.stringify({ version: "0.19.30", cache: body }), "chavy_boxjs_web_cache");
    $notify("BoxJS 界面已写入缓存", "", ok ? "现在打开 http://boxjs.com 应该直接出界面。" : "写入返回异常，再跑一次试试。");
    console.log("[boxjs-seed] cached " + body.length + " bytes, set=" + ok);
  } else {
    $notify("BoxJS 种子失败", "", "拉到的内容不对（" + body.length + " 字节），再跑一次。");
    console.log("[boxjs-seed] bad body " + body.length);
  }
  $done();
}, function (err) {
  $notify("BoxJS 种子失败", "", "拉取失败: " + (err.error || err));
  console.log("[boxjs-seed] fetch error " + JSON.stringify(err));
  $done();
});
