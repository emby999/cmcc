// 抖音极速版去广告（QX 版 v2）
// 只做一件事：把推荐 / 关注 / 搜索流里的广告项从响应里删掉。
// 写法沿用 Choler Aweme.js 的 feed 过滤（极速版走同款 aweme 接口）。
// v2 修复（2026-12-07，用户实测 v1 导致黑屏、无视频）：
//  1) 只认 is_ads 明确为真才删——v1 还按 raw_ad_data / ad_info 删，
//     极速版当前接口里正常视频也可能带这两个字段，误删会清空整个列表。
//  2) 保险：过滤后列表为空、但原来非空时，原样返回，绝不返回空列表。
//  3) 去掉了顶层的 return，避免解析环境差异导致脚本整体不执行。
// 用法：[rewrite_local] 加下面那行；[mitm] hostname 加 *.amemv.com。
//   ^https?:\/\/.+?\.amemv\.com\/aweme\/v\d\/(feed|follow\/feed|search\/item|general\/search\/single|hot\/search\/video\/list)\/ url script-response-body https://raw.githubusercontent.com/emby999/cmcc/main/DouyinLite-AdBlock-QX.js

function isAd(a) {
  if (!a || typeof a !== "object") return false;
  return a.is_ads === true || a.is_ads === 1;
}

function pick(it) {
  if (!it || typeof it !== "object") return null;
  return it.aweme || it;
}

function filterAwemeList(obj) {
  if (!obj || !obj.aweme_list || !obj.aweme_list.length) return 0;
  var origLen = obj.aweme_list.length;
  var n = 0;
  for (var i = obj.aweme_list.length - 1; i >= 0; i--) {
    if (isAd(pick(obj.aweme_list[i]))) { obj.aweme_list.splice(i, 1); n++; }
  }
  // 保险：不能把列表删空
  if (obj.aweme_list.length === 0 && origLen > 0) return -1;
  return n;
}

// 关注流：obj.data，元素是 {aweme: {...}} 包裹
function filterFollowData(obj) {
  if (!obj || !obj.data || !obj.data.length) return 0;
  var origLen = obj.data.length;
  var n = 0;
  for (var i = obj.data.length - 1; i >= 0; i--) {
    if (isAd(pick(obj.data[i]))) { obj.data.splice(i, 1); n++; }
  }
  if (obj.data.length === 0 && origLen > 0) return -1;
  return n;
}

// 综合搜索：obj.data，元素是 {type, aweme_info}
function filterSearchData(obj) {
  if (!obj || !obj.data || !obj.data.length) return 0;
  var origLen = obj.data.length;
  var n = 0;
  for (var i = obj.data.length - 1; i >= 0; i--) {
    var it = obj.data[i];
    if (it && it.type == 1 && isAd(it.aweme_info)) { obj.data.splice(i, 1); n++; }
  }
  if (obj.data.length === 0 && origLen > 0) return -1;
  return n;
}

var done = false;
try {
  if (typeof $response !== "undefined" && $response && $response.body) {
    var url = ($request && $request.url) || "";
    var obj = JSON.parse($response.body);
    var removed = 0;
    var matched = true;
    if (url.indexOf("/follow/feed/") !== -1) {
      removed = filterFollowData(obj);
    } else if (url.indexOf("/general/search/") !== -1) {
      removed = filterSearchData(obj);
    } else if (url.indexOf("/feed/") !== -1 || url.indexOf("/search/item/") !== -1 || url.indexOf("/hot/search/video/") !== -1) {
      removed = filterAwemeList(obj);
    } else {
      matched = false;
    }
    if (matched && removed >= 0) {
      if (removed > 0) console.log("[dy-lite] removed " + removed + " ads");
      $done({ body: JSON.stringify(obj) });
      done = true;
    } else if (matched && removed === -1) {
      // 过滤会删空，原样返回
      console.log("[dy-lite] filter would empty list, passing through");
      $done({});
      done = true;
    }
  }
} catch (e) {
  console.log("[dy-lite] " + (e && e.message ? e.message : e));
}
if (!done) $done({});
