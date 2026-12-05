// 百度贴吧自动签到（Quantumult X）：吧内签到（全部关注吧逐个签）
// 凭证：BDUSS。用抓取行打开贴吧 App/网页一次自动存（$prefs: tieba_bduss），之后定时任务自动跑。
// 链路（移动端接口，移植自开源实现 TiebaSignIn）：
//   tbs: GET https://tieba.baidu.com/dc/common/tbs
//   吧列表: POST https://c.tieba.baidu.com/c/f/forum/like（sign = MD5(参数按 key 排序拼 k=v + "tiebaclient!!!") 大写）
//   签到: POST https://c.tieba.baidu.com/c/c/forum/sign（error_code 0 成功 / 160002 已签 / 340006 已屏蔽）

var SIGN_KEY = "tiebaclient!!!";
var UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

function log(m) { console.log("[贴吧签到] " + m); }
function notify(t, s, b) { try { $notify(t, s || "", b || ""); } catch (e) {} }
function getData(k) { try { return $prefs.valueForKey(k); } catch (e) { return null; } }
function setData(v, k) { try { return $prefs.setValueForKey(v, k); } catch (e) { return false; } }

function md5(input) {
  // 按 RFC 1321 实现：T 常量由 floor(2^32*|sin(i)|) 现算，避免手抄常数出错；加法用 double 精确求和后 |0 取模 2^32。
  var K = [];
  for (var ki = 0; ki < 64; ki++) K.push(Math.floor(Math.abs(Math.sin(ki + 1)) * 4294967296) | 0);
  var S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  function F(r, x, y, z) {
    if (r === 0) return (x & y) | (~x & z);
    if (r === 1) return (x & z) | (y & ~z);
    if (r === 2) return x ^ y ^ z;
    return y ^ (x | ~z);
  }
  function add(x, y) { return (x + y) | 0; }
  function rot(v, s) { return (v << s) | (v >>> (32 - s)); }
  var bytes = [];
  for (var i = 0; i < input.length; i++) {
    var code = input.charCodeAt(i);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) { bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f)); }
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      var cp = 0x10000 + ((code - 0xd800) << 10) + (input.charCodeAt(++i) - 0xdc00);
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  var bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (var b = 0; b < 4; b++) bytes.push((bitLen >>> (8 * b)) & 0xff);
  for (var b4 = 0; b4 < 4; b4++) bytes.push(0);
  var A = 0x67452301 | 0, B = 0xefcdab89 | 0, C = 0x98badcfe | 0, D = 0x10325476 | 0;
  for (var off = 0; off < bytes.length; off += 64) {
    var X = [];
    for (var w = 0; w < 16; w++) {
      var j4 = off + w * 4;
      X.push(bytes[j4] | (bytes[j4 + 1] << 8) | (bytes[j4 + 2] << 16) | (bytes[j4 + 3] << 24));
    }
    var a = A, bb = B, c = C, d = D;
    for (var step = 0; step < 64; step++) {
      var round = Math.floor(step / 16);
      var k;
      if (round === 0) k = step;
      else if (round === 1) k = (5 * step + 1) % 16;
      else if (round === 2) k = (3 * step + 5) % 16;
      else k = (7 * step) % 16;
      var nb = add(bb, rot(add(add(a, F(round, bb, c, d)), add(X[k], K[step])), S[step]));
      var na = d;
      d = c;
      c = bb;
      bb = nb;
      a = na;
    }
    A = add(A, a); B = add(B, bb); C = add(C, c); D = add(D, d);
  }
  function hex(n) { var s = ""; for (var i2 = 0; i2 < 4; i2++) { var v = (n >>> (8 * i2)) & 0xff; s += (v < 16 ? "0" : "") + v.toString(16); } return s; }
  return hex(A) + hex(B) + hex(C) + hex(D);
}

function signParams(data) {
  var keys = Object.keys(data).sort();
  var s = "";
  keys.forEach(function (k) { s += k + "=" + data[k]; });
  return md5(s + SIGN_KEY).toUpperCase();
}
function formBody(data) {
  return Object.keys(data).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(data[k]); }).join("&");
}
function fetchReq(url, method, body, cookie) {
  var headers = { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" };
  if (cookie) headers["Cookie"] = cookie;
  var opt = { url: url, method: method, headers: headers, timeout: 30 };
  if (body) opt.body = body;
  return $task.fetch(opt).then(function (r) { return r.body; });
}
function sleep(ms) { return new Promise(function (res) { if (typeof setTimeout === "function") setTimeout(res, ms); else res(); }); }
function parseJson(t) { try { return JSON.parse(t); } catch (e) { return null; } }

function capture() {
  var found = "";
  var headers = ($request && $request.headers) || {};
  var cookie = headers["Cookie"] || headers["cookie"] || "";
  var m = /(?:^|[&;]\s*)BDUSS=([^&;\s]+)/.exec(cookie);
  if (m) found = m[1];
  if (!found && $request && $request.body) {
    var m2 = /(?:^|&)BDUSS=([^&\s]+)/.exec(String($request.body));
    if (m2) found = decodeURIComponent(m2[1]);
  }
  if (found && getData("tieba_bduss") !== found) {
    setData(found, "tieba_bduss");
    notify("✅ 贴吧 BDUSS 已保存", "", "之后定时任务会自动签到全部关注的吧。");
    log("bduss saved len=" + found.length);
  }
  $done({});
}

async function cronMain() {
  var bduss = getData("tieba_bduss") || "";
  if (!bduss) { notify("贴吧签到 ❌ 无 BDUSS", "", "先加抓取行，打开一次贴吧 App 或网页版贴吧。"); $done(); return; }
  var cookie = "BDUSS=" + bduss;
  var tbsBody = await fetchReq("https://tieba.baidu.com/dc/common/tbs", "GET", null, cookie);
  var tbsObj = parseJson(tbsBody) || {};
  var tbs = tbsObj.tbs || "";
  if (!tbs || tbsObj.is_login === 0) { notify("贴吧签到 ❌ BDUSS 失效", "", "重新打开一次贴吧 App 刷新抓取。"); $done(); return; }
  // 关注吧列表（分页）
  var forums = [];
  var pageNo = 1;
  while (pageNo <= 10) {
    var data = {
      "BDUSS": bduss, "_client_type": "2", "_client_id": "wappc_1534235498291_488",
      "_client_version": "9.7.8.0", "_phone_imei": "000000000000000", "from": "1008621y",
      "page_no": String(pageNo), "page_size": "200", "model": "MI+5", "net_type": "1",
      "timestamp": String(Math.floor(Date.now() / 1000)), "vcode_tag": "11"
    };
    data["sign"] = signParams(data);
    var resp = parseJson(await fetchReq("https://c.tieba.baidu.com/c/f/forum/like", "POST", formBody(data), null)) || {};
    var fl = resp.forum_list || {};
    ["non-gconforum", "gconforum"].forEach(function (k) {
      var items = fl[k];
      if (Array.isArray(items)) items.forEach(function (f) { forums.push(f); });
      else if (items && typeof items === "object") forums.push(items);
    });
    if (String(resp.has_more) !== "1") break;
    pageNo++;
    await sleep(800);
  }
  if (!forums.length) { notify("贴吧签到 ❌ 没拿到关注列表", "", "确认账号有关注的吧，或 BDUSS 已失效。"); $done(); return; }
  var ok = 0, already = 0, failed = [];
  for (var i = 0; i < forums.length; i++) {
    var f = forums[i];
    var name = f.name || f.forum_name || "";
    var fid = String(f.id || f.fid || "");
    if (!name || !fid) continue;
    var sd = {
      "_client_type": "2", "_client_version": "9.7.8.0", "_phone_imei": "000000000000000",
      "model": "MI+5", "net_type": "1",
      "BDUSS": bduss, "fid": fid, "kw": name, "tbs": tbs,
      "timestamp": String(Math.floor(Date.now() / 1000))
    };
    sd["sign"] = signParams(sd);
    var sr = parseJson(await fetchReq("https://c.tieba.baidu.com/c/c/forum/sign", "POST", formBody(sd), null)) || {};
    var code = String(sr.error_code || "");
    if (code === "0") ok++;
    else if (code === "160002") already++;
    else failed.push(name + "(" + code + " " + (sr.error_msg || "") + ")");
    await sleep(600 + Math.floor(Math.random() * 600));
  }
  var lines = ["共 " + forums.length + " 个吧：新签 " + ok + "，已签 " + already + (failed.length ? "，失败 " + failed.length : "")];
  if (failed.length) lines.push("失败: " + failed.slice(0, 10).join("、"));
  notify("贴吧签到 ✅ 完成", "", lines.join("\n"));
  log(lines.join(" | "));
  $done();
}

if (typeof $request !== "undefined" && $request) { capture(); } else { cronMain(); }
