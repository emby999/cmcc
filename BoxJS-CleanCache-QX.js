// BoxJS 页面缓存清理（一次性脚本）：只删 chavy_boxjs_web_cache 这一个键，
// 逼 BoxJS 下次打开时重新下载界面。不碰 BoxJS 的账号、会话和应用设置（它们在别的键里）。
try { $prefs.removeValueForKey("chavy_boxjs_web_cache"); } catch (e) {}
try { $prefs.setValueForKey("", "chavy_boxjs_web_cache"); } catch (e) {}
$notify("BoxJS 缓存已清理", "", "现在重新打开 http://boxjs.com，它会重新下载界面（保持节点能打开 GitHub/jsDelivr）。");
console.log("[boxjs-clean] chavy_boxjs_web_cache removed");
$done();
