// 抖音极速版诊断脚本（QX 版）
// 什么都不改，只上报一次推荐流的真实结构，用来定位黑屏原因。
// 用法：把重写行的脚本地址换成这个文件，打开极速版刷一次，
// 看通知里报的数字，把通知原文发给 Ren。
//   ^https?:\/\/.+?\.amemv\.com\/aweme\/v\d\/(feed|follow\/feed|search\/item|general\/search\/single|hot\/search\/video\/list)\/ url script-response-body https://raw.githubusercontent.com/emby999/cmcc/main/DouyinLite-Diag-QX.js
// 诊断完把重写行改回 DouyinLite-AdBlock-QX.js 即可；通知只发一次。

var KEY = "dy_lite_diag_done";

try {
  if (typeof $response !== "undefined" && $response && $response.body) {
    var url = ($request && $request.url) || "";
    // 只看推荐流，排除关注流
    if (url.indexOf("/feed/") !== -1 && url.indexOf("/follow/feed/") === -1) {
      var done = null;
      try { done = $prefs.valueForKey(KEY); } catch (e) {}
      if (!done) {
        var obj = null;
        try { obj = JSON.parse($response.body); } catch (e) { obj = null; }
        if (obj) {
          var list = obj.aweme_list || null;
          var total = (list && list.length) || 0;
          var ads = 0;
          var sample = "";
          var hasList = !!obj.aweme_list;
          if (list) {
            for (var i = 0; i < list.length; i++) {
              var it = list[i];
              var a = (it && (it.aweme || it)) || null;
              if (a && (a.is_ads === true || a.is_ads === 1)) ads++;
              if (i === 0 && a && typeof a === "object") sample = Object.keys(a).slice(0, 8).join(",");
            }
          }
          try { $prefs.setValueForKey("1", KEY); } catch (e) {}
          $notify("极速版诊断", "", "aweme_list:" + (hasList ? "有" : "无") + "，共 " + total + " 条，is_ads 真 " + ads + " 条；首项字段：" + sample);
        }
      }
    }
  }
} catch (e) {}
$done({});
