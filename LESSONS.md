# 踩坑记录 · BiliMinimal

按版本累积。只记**已经付过代价**的坑，以及对应的代码/脚本改动，避免同一个错误踩第二次。
通用方法（AMO 状态机、四步校验、后台化签名）另见 [docs/浏览器扩展签名与产物校验清单.md](../../docs/浏览器扩展签名与产物校验清单.md)。

## 1.3.0：拦截页 AI 总结

### 一、字幕只能在内容脚本里取

第一版把「拿字幕」放在 background，因为想绕开页面 CORS。结果是字幕列表恒定为空 —— 扩展源与 `bilibili.com` 跨站，SESSDATA 默认 `SameSite=Lax`，后台 `fetch` 带不上登录态，B 站便按未登录处理（`subtitles: []`）。

- 对策：`player/wbi/v2`、`view/conclusion/get` 全部放进内容脚本（`bili-sub.js`），与页面同站才有 cookie；只有字幕 JSON 文件走后台兜底（无 cookie 需求，且 content 脚本受页面 CORS 限制时有用）
- 验证方法：未登录 curl 也能拿到 `code: 0`，**看 code 无法判断是否带上了 cookie**，要看 `data.subtitle.subtitles` 是否为空
- WBI 签名（md5 + 64 位置换）自己实现即可，无依赖；`nav` 未登录也返回密钥，`-352/-403` 时重取 key 再试一次

### 二、AMO 不让 homepage_url 指向自家站点

1.3.0 首次签名直接被拒：`RESTRICTED_HOMEPAGE_URL`（tier 1 error）—— `manifest.firefox.json` 里 `homepage_url: https://addons.mozilla.org/firefox/addon/biliminimal/` 是旧规则下能过的写法，现在 AMO 明确不允许。

- 对策：删掉 `homepage_url`（1.2.x 一直带着它，说明规则是后来收紧的，不能拿「上次签过了」当依据）
- 注意：报错是**提交后 AMO 校验**返回的，此时版本号还没被占用，改完直接重签即可，不用升版本

### 三、`web-ext lint` 在本机直接 Bus error

`npx web-ext lint` 无论 8.x / 10.x 都 `Bus error: 10`（exit 138），`--version` 却正常 —— 与项目代码无关，是 lint 子命令在 node 24 下的原生崩溃。

- 对策：本机不再依赖 `web-ext lint`，靠 `sign.sh` 提交时 AMO 返回的校验结果 + 自己写脚本核对 manifest 里引用的文件是否都存在

## 1.2.0 → 1.2.1：「在看视频」上线过程

### 一、签名流程（三个连环坑）

**坑 1：提交成功了，本地不知道**

`web-ext sign` 前台等审核，命令被中断 → 服务端其实已建版本 → 版号被永久占用。再跑只会得到 `Version 1.2.0 already exists`，看着像失败，实际是成功。

- 对策：`sign.sh` 捕获 `already exists` 并区分「取回即可」/「改过代码必须升版本」两种情况
- 长任务改成 `nohup` + 分批轮询，不再用单条命令等几分钟

**坑 2：「版本存在」≠「已签名」**

AMO 在 `file.status = unreviewed` 阶段返回的 `file.url` 是**未签名的 zip**（44K，无 `META-INF/`），但能正常解压，`fetch-signed.js` 原先照样存盘并打印「hash 一致 ✓」。

- 对策：`fetch-signed.js` 先卡 `file.status !== 'public'` 直接报错；下载后再校验包内含 `META-INF/cose.sig` 或 `mozilla.rsa`，否则拒绝保存

**坑 3：AMO 上那份是旧代码**

1.2.0 是在代码审核修复**之前**提交的。逐文件 `diff` 才发现 6 个文件不同，其中包含下面这个封面 bug。

- 对策：README 写清「`already exists` 时取回的是当初提交的那份代码」；每次签名后做一次 `diff -rq extension/src <包内 src>`
- 结果：1.2.0 弃用（已从 `dist/signed/` 删除），升到 1.2.1 重签

### 二、代码（三个真 bug）

**封面加载不出来 —— 混合内容拦截**

B 站 `view` 接口返回的 `pic` 常是 `http://i1.hdslb.com/...`。扩展页（`chrome-extension://`）与 HTTPS 页面都会当混合内容拦掉，表现是卡片一片空白。

- 对策：`BMM.httpsify()` 在 `fetchVideoInfo` / `api.meta()` 源头升级协议，两处渲染再兜底
- 教训：任何第三方 URL 进 storage 或进 DOM 前，先规范化协议

**刚添加的视频可能不落盘 —— 事件绑定竞态**

设置页用一条 `querySelectorAll('input[type="text"]...')` 给所有文本框绑 `save()`，新增的「视频链接」输入框被一起绑上：每敲一个字符就写存储并把内存 `state` 换成新对象。`addWatch()` 里 `await fetchVideoInfo()` 期间若发生这种替换，`push` 就落到旧引用上，静默丢失。

- 对策：`bind()` 里显式排除 `watch-input`；`persistWatch()` 改为 `state = await BMM.saveSettings(state)`，异步写状态一律把返回值赋回
- 教训：新增表单控件要主动检查是否被通用绑定误伤；异步流程里不要长期持有 `state` 的引用

**功能「看不见」 —— 空状态缺失**

`buildWatch()` 在 `watchlist` 为空时 `return null`，首页完全不渲染该区块。功能上线后第一反应是「好像没实现」。

- 对策：空列表时仍渲染一个轻量入口（点击打开设置页添加）
- 教训：新功能即使无数据，也要有可见的入口或空状态

### 三、流程

**先看项目里已有什么**

为了从 AMO 取签名包，手写了 `/tmp/amo-fetch.js`、`/tmp/amo-wait.js`，而项目根目录**早就有 `fetch-signed.js`** 干这件事。浪费两轮，还把它「不校验状态」的缺陷当成了可用行为。

- 教训：动手前先 `ls` 项目根 + 读 README 的工具清单

**`edit` 替换小片段要带上下文**

把 `const render = () => {` 改成 `const buildWatch = () => {` 时，同文件另有一处 `render`，误删了整个函数体，结构崩溃，直到读回文件才发现。

- 教训：改函数头这类短行必须带足够上下文；改完立刻读回验证

**「看起来成功」必须有独立校验**

这次三个真 bug 全靠校验抓到：`curl` 发现封面是 `http`、happy-dom 断言发现列数与时长格式化、逐文件 `diff` 发现签名包是旧代码。

- 打包成功 → `unzip -p` 确认包内是新代码，不看文件大小
- 签名成功 → `META-INF` + `sha256` + 源码 `diff`
- 渲染正确 → 断言 DOM 结果，不靠「逻辑上应该对」

**测试桩要打全**

happy-dom 里 `fetch` 走真实网络、`chrome` 没挂到 `window`，Node 进程挂住不退（表现为「卡住了」）。

- 对策：`fetch` / `chrome` 都打桩（同时挂 `global` 和 `window`），测试末尾显式 `process.exit`