// 抖音极速版去广告（QX 版 v1）
// 只做一件事：把推荐 / 关注 / 搜索流里的广告项从响应里删掉。
// 写法沿用 Choler Aweme.js 的 feed 过滤（极速版走同款 aweme 接口）：
//   aweme_list 里 is_ads 为真、或带 raw_ad_data / ad_info 的项就是广告。
// 注意：
//  - 信息流广告和视频走同一个 feed 接口，只能在响应里过滤，
//    不能按域名拦（拦 snssdk / amemv 会把视频一起拦掉）。
//  - 正常视频可能没有 is_ads 字段，所以只删 is_ads 明确为真、或带
//    广告数据的项；原版 `is_ads != false` 会把没字段的正常视频也删掉。
//  - 「看广告得金币」空回拿不到金币：金币是 luckycat 服务端结算的，
//    广告请求空回只会让广告加载失败，不会发奖励。真想拿奖励要调
//    luckycat 的 excitation_ad 领奖接口，带 task_key / ad_id 模拟
//    “已看完”（LinYuanovo 的 dyjsb.js 就是这么做的，见文末）。
// 用法：[rewrite_local] 加下面那行；[mitm] hostname 加 *.amemv.com。
//   ^https?:\/\/.+?\.amemv\.com\/aweme\/v\d\/(feed|follow\/feed|search\/item|general\/search\/single|hot\/search\/video\/list)\/ url script-response-body https://raw.githubusercontent.com/emby999/cmcc/main/DouyinLite-AdBlock-QX.js

// 领奖接口参考（LinYuanovo/scripts dyjsb.js，2022 年 Android 版，
// iOS 端参数不同，不能直接套用，需按你自己的抓包改）：
//   POST https://api5-normal-c-hl.amemv.com/luckycat/aweme/v1/task
//   领奖：excitation_ad / excitation_ad_signin / excitation_ad_treasure_box
//   （带 task_key、excitation_ad_info / ad_id、ad_inspire{score_amount}）

function isAd(a) {
  if (!a || typeof a !== "object") return false;
  return a.is_ads === true || a.is_ads === 1 || !!a.raw_ad_data || !!a.ad_info;
}

function filterAwemeList(obj) {
  if (!obj || !obj.aweme_list || !obj.aweme_list.length) return 0;
  var n = 0;
  for (var i = obj.aweme_list.length - 1; i >= 0; i--) {
    if (isAd(obj.aweme_list[i])) { obj.aweme_list.splice(i, 1); n++; }
  }
  return n;
}

// 关注流：obj.data，元素是 {aweme: {...}} 包裹
function filterFollowData(obj) {
  if (!obj || !obj.data || !obj.data.length) return 0;
  var n = 0;
  for (var i = obj.data.length - 1; i >= 0; i--) {
    var it = obj.data[i];
    if (it && isAd(it.aweme || it)) { obj.data.splice(i, 1); n++; }
  }
  return n;
}

// 综合搜索：obj.data，元素是 {type, aweme_info}
function filterSearchData(obj) {
  if (!obj || !obj.data || !obj.data.length) return 0;
  var n = 0;
  for (var i = obj.data.length - 1; i >= 0; i--) {
    var it = obj.data[i];
    if (it && it.type == 1 && it.aweme_info && isAd(it.aweme_info)) { obj.data.splice(i, 1); n++; }
  }
  return n;
}

try {
  if (typeof $response !== "undefined" && $response && $response.body) {
    var url = ($request && $request.url) || "";
    var obj = JSON.parse($response.body);
    var removed = 0;
    if (url.indexOf("/follow/feed/") !== -1) {
      removed = filterFollowData(obj);
    } else if (url.indexOf("/general/search/") !== -1) {
      removed = filterSearchData(obj);
    } else if (url.indexOf("/feed/") !== -1 || url.indexOf("/search/item/") !== -1 || url.indexOf("/hot/search/video/") !== -1) {
      removed = filterAwemeList(obj);
    } else {
      $done({});
      return;
    }
    if (removed > 0) console.log("[dy-lite] removed " + removed + " ads");
    $done({ body: JSON.stringify(obj) });
  } else {
    $done({});
  }
} catch (e) {
  console.log("[dy-lite] " + (e && e.message ? e.message : e));
  $done({});
}
