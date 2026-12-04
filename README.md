# B站极简 · BiliMinimal

当前版本 **v1.3.14**（更新记录见 [CHANGELOG.md](CHANGELOG.md)）。

一个 Chrome / Edge / Firefox 通用的浏览器扩展（Manifest V3），把 B 站从「推荐信息流」改造成「我要看什么就搜什么」：

1. **极简首页** —— 打开 `bilibili.com` 不再看到推荐流，只有搜索框、时钟和几个入口；下方还能手动放最多 9 个「在看视频」。
2. **视频页推荐过滤** —— 右侧「相关推荐」按「与当前视频是否真的相关」打分，只留强相关的，其余直接移除（或淡化）。
3. **分区 / 关键词拦截** —— 打开你屏蔽的分区、或标题标签命中关键词的视频时，整页拦截并给一个提醒页；拦截页上还能临时暂停拦截（30 分钟 / 今天）。
4. **AI 总结** —— 根据字幕让 AI 提炼核心论点 / 结论 / 数据，不看画面也知道它讲了什么；被拦下的视频和正常视频都能用。
5. **深色 / 浅色外观** —— 跟随系统 / 浅色 / 深色三态，首页一键切换，拦截页与提示条同步。

扩展目录：[`extension/`](extension/)

---

## 一、安装

同一套源码，两个 manifest，`./build.sh` 打包到 `dist/`：

```bash
./build.sh
# dist/chrome/         Chrome / Edge 加载已解压用（manifest.json）
# dist/firefox/        Firefox 加载用（manifest.firefox.json → manifest.json）
# dist/bilibili-minimal-chrome.zip
# dist/bilibili-minimal-firefox.xpi
```

**Chrome / Edge**（102+）

1. `chrome://extensions/`（Edge 为 `edge://extensions/`）→ 打开「开发者模式」
2. 「加载已解压的扩展程序」→ 选 `dist/chrome/`（或直接选 `extension/`）
3. 打开 `https://www.bilibili.com/` 验证首页已变成极简版

**Firefox**（140+，含 140 ESR）

> **`.xpi` 不能直接双击安装**：会提示「此附加组件无法安装，因为它未通过验证」。
> 这是 Firefox 的签名策略 —— Release / ESR 版只接受 AMO 签名的扩展，改 `about:config` 也无效
> （`xpinstall.signatures.required` 只有 Nightly / Developer Edition 认）。三条路选一条：

| 路线 | 做法 | 代价 |
|---|---|---|
| **A. 临时载入**（最快） | `about:debugging#/runtime/this-firefox` →「临时载入附加组件」→ 选 `dist/firefox/manifest.json`（也可直接选 `.xpi`） | 浏览器重启后失效，重载一次即可 |
| **B. AMO 自签名**（推荐常驻，**本项目已完成签名**） | 直接双击 `dist/signed/bilibili-minimal-firefox-signed.xpi`；要出包就 `./sign.sh` | 需要注册 AMO（两分钟），自动审核通常几分钟 |
| **C. Nightly / Developer Edition** | 装 Nightly 或 Developer Edition → `about:config` 把 `xpinstall.signatures.required` 设为 `false` → 双击 `dist/bilibili-minimal-firefox.xpi` | 要装第二个 Firefox |

路线 B 已经签过一次，现成的包在 `dist/signed/bilibili-minimal-firefox-signed-1.2.3.xpi`
（id `biliminimal@bmm.local`，AMO「未列出」私有签名）。

> **签名包一定要从 AMO 取，别用本地 build 的 xpi 改名**。万一 `dist/signed/` 被清掉，不用升版本重签：
> `node fetch-signed.js` 会按 `VERSION` 里那一条从 AMO 下载已签名包并校验 sha256。
>
> **反过来也有坑**：如果 `web-ext` 报 `Version X already exists`，说明该版本号在 AMO 已被占用（可能是上次提交成功但本地没拿到产物）。
> 此时 `fetch-signed.js` 取回的是**当初提交的那份代码**，若之后又改过代码，必须 `./bump.sh` 升版本重新签名，否则用户装到的还是旧代码。

重新签名的凭据与用法（`sign.sh` 里也写了提示）：

```bash
# 1) 打开 https://addons.mozilla.org/developers/addon/api/key/ 生成 JWT 凭据
export AMO_API_KEY='user:12345678:123'
export AMO_API_SECRET='xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
# 2) 打包 + 提交签名
./sign.sh
# 3) 双击 dist/signed/bilibili-minimal-firefox-signed.xpi 安装
```

注意两点：
- 凭据也可以写在 `~/.amo.env`（两行 `export AMO_API_KEY=…` / `export AMO_API_SECRET=…`，权限 600），`sign.sh` 会自动读取，不必每次 export。
- 同一个版本号在 AMO 只能签一次，发新版本前先改两份 manifest 里的 `version`。
- `api.addons.mozilla.org` 在国内可能 DNS 不通，但 web-ext 默认提交地址是 `addons.mozilla.org/api/v5/`（可访问），不影响签名。

两版的差异只在 manifest：

| | Chrome / Edge | Firefox |
|---|---|---|
| manifest | `extension/manifest.json` | `extension/manifest.firefox.json` |
| 后台形态 | MV3 service worker（`background.service_worker`） | MV3 事件页（`background.scripts`，公共模块按顺序预加载） |
| 版本要求 | Chrome 102+ | Firefox 140+（`data_collection_permissions` 需要 140） |
| 扩展 ID | 由浏览器分配 | `biliminimal@bmm.local` |

`src/background.js` 用 `if (typeof importScripts === 'function')` 兼容两种后台形态，其余代码完全一致。

---

## 二、五块功能怎么用

### 1. 极简首页

打开首页即生效。页面元素：

- 大号时钟 + 日期 + 时段问候（可在设置里关掉）
- 搜索框：直接回车搜索；**粘贴 BV 号回车会直达视频页**
- 快捷入口：默认「动态 / 稍后再看 / 观看历史 / 热门 / 排行榜 / 我的空间」，可在设置里换
- **在看视频**：首页下方最多 9 个紧凑卡片（158px、封面 16:9、标题两行），设置在「极简首页 → 在看视频」里粘贴链接 / BV 号添加，自动拉取标题、封面和时长；按数量自动排布（1 个单列、2-4 个两列、5-9 个三列，9 个正好 3×3，末行不满时自动居中），整体居中并随窗口宽度自适应，点一下直达视频页；点区块标题可向下折叠（只留一行「在看视频 N/9」，状态记在 localStorage 刷新后保持），右侧「管理」直达设置页；支持删除和上移 / 下移排序；列表为空时首页保留一个虚线的添加入口
- 底部小字：今日拦截次数 / 今日过滤推荐条数
- 右上角「原首页」：临时看 10 分钟原版首页（不卸载扩展），此时原首页左下角常驻「回到极简首页」按钮，随时能点回来；「设置」打开选项页
- 底部小字右侧显示当前运行版本（如 `v1.2.0`），可与 `about:addons` 里的版本核对
- 键盘：按 `/` 直接聚焦搜索框

### 2. 视频页推荐过滤

打开任意视频页，右侧 `相关推荐` 会被逐条打分：

- **保留**：分数 ≥ 阈值（默认 60）
- **移除**：分数 < 阈值（默认行为）；也可以在设置里改成「淡化保留」，淡化的卡片鼠标移上去会恢复，仍可点开
- 右下角会出现一个小浮条：「已过滤 N 条不相关推荐 · 显示 ×」，点「显示」可临时看全（再点「恢复过滤」还原），点 × 关掉本次提示
- 播放器进入网页全屏 / 真全屏时浮条自动隐藏，退出全屏再回来

两种打分方式：

| 模式 | 说明 |
|---|---|
| 本地规则（不联网） | 纯文本相似度 + 分区/标签/UP 主信号，离线可用 |
| 本地规则 + AI 复判 | 本地先算一遍，再把候选（默认前 20 条）交给你的 AI 接口复判，最终分 = AI×0.7 + 本地×0.3 |
| 只看 AI | 完全以 AI 分为准，AI 失败时退回本地分 |

本地规则打分的信号（见 `extension/src/common/relevance.js`）：

- 同分区 +26，同大区 +10
- 标题 bigram 余弦相似度，最多 +36
- 当前视频的标签词出现在候选标题里（同系列/同话题的强信号）+10~24
- 标签重合 +16 上限；同 UP 主 +16；时长接近 +4
- 泛娱乐分区（鬼畜、搞笑、明星综合、综艺…）−28；标题党特征 −8；无分区信息 −4
- 完全没有任何主题交集时，分数封顶 26 —— 所以「同分区热门但不相关」也会被过滤掉

### 3. 深色 / 浅色外观

三态：**跟随系统**（默认）/ **浅色** / **深色**。

- 极简首页右上角有「跟随系统 / 浅色 / 深色」按钮，点一下循环切换并立刻生效
- 设置页顶部「外观」分组也能选，两边共用同一份设置
- 拦截页、检查幕布、过滤提示浮条、设置页本身全部跟随
- 选「跟随系统」时会监听 `prefers-color-scheme` 变化，系统切换深浅色后页面自动跟着变（不用刷新）
- 只改外观时不会重挂载页面，视频页不会重新跑一遍推荐过滤

### 4. 分区 / 关键词拦截

在设置页勾选要屏蔽的分区（如「娱乐杂谈」「鬼畜剧场」「综艺」），或填关键词。

设置页左上角有一个一键开关，不想拦的时候直接关掉整块功能（与「分区 / 关键词拦截」分组里的开关是同一个）。

打开命中规则的视频时：整页盖一层提醒，显示命中的是分区还是关键词、视频标题、分区与 UP 主，并提供这几个按钮：

- **返回首页**（主按钮）
- **本次继续观看**：仅当前视频、30 分钟内有效
- **修改规则**：直接跳到设置页

放行两次之后，卡片底部会多出一行 **「总被拦？ 暂停拦截 30 分钟 / 今天都不拦截」**：同一标签页里 30 分钟内连续点了两次「本次继续观看」，才认为你确实被拦烦了，这时才把「暂停拦截」露给你；单独一次放行不会出现。暂停期间任何视频都不再拦，「今天」到本地 24:00 自动恢复。

细节：

- 关键词可分别作用于「标题 / 标签 / UP 主 / 简介」，默认只查标题 + 标签
- 白名单关键词优先级最高，命中就不拦截
- 可设置「N 秒后自动返回首页」
- 「同时隐藏直播 / 活动 / 广告卡」默认关闭（会误伤正常推荐，需要时再开）
- 命中规则的视频也会一并从右侧推荐里隐藏（可关）
- 拦截时会自动暂停并静音页面里的播放器，避免「拦了但还在放声音」
- 暂停拦截的状态存在 `chrome.storage.local`，跨标签页共享；设置页「拦截规则」顶部会出现「拦截已暂停至 …」提示条，点「恢复拦截」可提前结束
- 暂停到期不会打断正在看的视频，下一次进视频页才重新判定；「本次继续观看」和「暂停拦截」在设置页里可以分别关掉
- 分区名来自本地 tid→分区表 + 运行时从接口自动学习补齐；遇到不认识的分区可先按关键词处理

### 5. 拦截页 AI 总结

被规则拦下的视频，拦截卡片里会多一行 **「AI 总结」开关**；没被拦下的视频，页面右下角也会有一个低调的「AI 总结」小胶囊（播放器全屏时隐藏），点它打开的是同一套全屏界面，只是不含任何拦截内容。

> 两个入口都要求先在设置页「AI 设置」里打开「拦截页提供 AI 总结」开关（默认关）。
打开后才开始工作，流程是：

1. 取字幕：`/x/player/wbi/v2`（WBI 签名）拿字幕地址 → 下载字幕 JSON。**需要登录 B 站**，未登录拿不到字幕列表。
2. 没有字幕就退到 B 站官方 AI 总结（`view/conclusion/get`）。
3. 交给设置页里配置的 AI 接口提炼，输出四块：
   - **一句话**：这视频到底讲了什么、结论倾向如何
   - **核心论点**：3-6 条，带支撑和 `mm:ss` 时间戳
   - **结论**：作者明确给出的判断 / 建议
   - **数据**：价格、参数、型号、对比数值，附限定条件与时间戳
   - 另有「前提与局限」，把作者自己提到的前提、争议、未验证部分单列

总结下方还有一排动作：**点赞 / 投币 / 收藏 / 分享 / 关注**，带页面上的实时数字和激活态（已赞 / 已投币 / 已收藏 / 已关注）。这些动作不调接口，而是**转发给页面上的原按钮**，登录态、投币面板、收藏夹、关注逻辑全交给 B 站自己处理；投币和收藏会弹 B 站面板，此时遮罩自动让位（透明 + 点击穿透），右下角出现「← 回到总结」。分享是扩展自己实现的复制链接，不弹窗；旁边的「导出 MD」会把总结连同视频信息（标题 / 分区 / UP 主 / 时长 / 发布 / 链接 / 导出时间）写成一个 Markdown 文件，「导出长图」则把面板本体渲染成一张 PNG 长图（用内嵌的 [html2canvas](https://html2canvas.hertzen.com)，MIT 许可，见 `extension/vendor/`；渲染失败会自动退回内置的 Canvas 自绘方案），两个都是直接下载。

几个细节：

- **点时间戳** = 跳到那一段并解除本次拦截（等同「本次继续观看」，30 分钟有效）
- 长视频分块：≤1.2 万字一次出品；更长的按块抽要点（并发 3）再汇总，超过 6 块会等距取样并在结果里注明覆盖比例
- 结果按「视频 + 模型」缓存 7 天，同一个视频不会反复花钱
- 字幕里没有的信息不让 AI 补，宁可少写；没有可用字幕时直接说「无法总结」，不拿标题 / 简介凑数
- 未启用 AI 时：官方总结能直接看原文，纯字幕则提示去配置接口

> 隐私：字幕全文会发给你自己配置的 AI 接口（不含 cookie、账号信息）。介意的话就别开这个开关。

---

## 三、配置 AI（可选）

不配 AI 也能完整使用，只是过滤精度靠本地规则。

设置页 →「AI 设置」，填 OpenAI 兼容接口：

| 项 | 示例 |
|---|---|
| 接口地址 | `https://api.openai.com/v1`、`https://api.deepseek.com/v1`、`http://localhost:11434/v1` |
| API Key | `sk-...`（本地 Ollama 可留空） |
| 模型 | `gpt-4o-mini`、`deepseek-chat`、`qwen-plus`、`llama3.1` 等 |

保存后必须点一次 **「授权该域名」**（浏览器要求：扩展访问你的自定义接口域名需要手动授权）。然后点「测试连接」确认。

发给 AI 的内容只有：当前视频的标题 / 分区 / 标签 / UP 主，以及候选视频的标题 / 分区 / UP 主。**不发送 cookie、不发送账号信息、不发送播放历史**。AI 判定结果按 `当前视频 + 候选视频 + 模型` 缓存 7 天，同一个视频不会反复花钱。

同一分组里还有一个独立开关「拦截页提供 AI 总结」（默认关），它跟上面的复判是两件事，用的是同一套接口，但只在你自己打开拦截页那个开关时才会把字幕发过去。**只开总结时不必启用复判**，填好接口地址、点过「授权该域名」就能用。

AI 输出被要求严格为：

```json
{"results":[{"id":"BV1xxxxxxxxx","score":72,"reason":"12字以内理由"}]}
```

扩展对返回做了容错（代码块包裹、多余文字、按序号返回都能解析）。

---

## 四、隐私与网络请求

| 请求 | 目标 | 用途 |
|---|---|---|
| `view/detail` | `api.bilibili.com` | 拿当前视频的分区、标签和关联列表（用于打分） |
| `view` | `api.bilibili.com` | 补全关联列表里没有的卡片（有缓存） |
| `nav` / `player/wbi/v2` | `api.bilibili.com` | 拿 WBI 密钥、当前稿件 cid 与字幕列表（仅拦截页开启 AI 总结时） |
| 字幕 JSON | `*.hdslb.com` | 下载逐字稿（内容脚本优先，受页面 CORS 限制时由后台代理，仅允许该域名） |
| `view/conclusion/get` | `api.bilibili.com` | 无字幕时取 B 站官方 AI 总结（仅拦截页开启 AI 总结时） |
| `chat/completions` | 你自己配置的 AI 接口 | 相关度复判、拦截页 AI 总结 |

不注入远程脚本、不上报任何数据、不做统计埋点。设置与缓存只存在 `chrome.storage.local`。

**Firefox 的跨域差异**：Firefox 对扩展发出的 AI 请求会照常做 CORS 预检，所以接口必须返回 CORS 头（OpenAI / DeepSeek / Kimi / Ollama 默认都返回，正常可用）；若接口不支持跨域，页面上会显示「网络请求失败…Firefox 下该接口需要允许浏览器跨域调用」。Chrome 下后台请求带 host 权限可绕过 CORS，没有这个限制。

---

## 五、版本管理

```bash
cat VERSION          # 1.1.0 —— 唯一来源
./bump.sh 1.2.0      # 同步 VERSION + 两份 manifest，并提示去写 CHANGELOG
./build.sh           # 校验三者一致，产物名带版本：bilibili-minimal-chrome-1.2.0.zip
./sign.sh            # Firefox 走 AMO 重新签名（同版本只能签一次）
node fetch-signed.js # 本地签名包丢了/被删了：从 AMO 把当前版本的签名包取回来
./secret-scan.sh --install   # 只需一次：装上 pre-commit 密钥扫描
```

- `VERSION` 是唯一版本来源，`build.sh` 发现两份 manifest 与它不一致会直接报错退出
- `extension/src/common/util.js` 的 `BMM.VERSION` 从 `manifest.json` 读，不再手写
- `build.sh` 只清 `dist/chrome`、`dist/firefox` 和旧包，不动 `dist/signed/`
- **提交前会扫密钥**：`./secret-scan.sh --install` 把 `core.hooksPath` 指到 `githooks/`，之后每次 `git commit` 自动扫暂存区里的 token / 私钥 / cookie / `.env` 这类文件，命中就打码打印并拒绝提交（误报在该行加注释 `secret-scan:allow`；跳过用 `git commit --no-verify`，不推荐）。全量审计用 `./secret-scan.sh --all`
- `.gitignore` 挡住了 `.env` / `*.pem` / `*.key` / `amo.env` 等凭据文件，别为了图方便把它们移进项目目录
- `dist/signed/` 只保留**每个大版本（主.次）的最后一个构建** + **最近两次构建**；`sign.sh` 跑完会自动执行 `./prune-dist.sh`（也可手动跑，`--dry` 先看会删什么）。被清掉的历史签名包随时能从 AMO 取回：`node fetch-signed.js`
- Firefox 的 AMO unlisted 扩展**不会自动更新**，新版本要手动装一次：`about:addons` → 齿轮 →「从文件安装附加组件」，或直接双击 xpi
- 每个版本在 [CHANGELOG.md](CHANGELOG.md) 记一节（新增 / 变更 / 修复）
- 扩展内「设置页右上角」显示的版本号就是 manifest 里的版本

## 六、目录结构

```
VERSION                        # 版本号唯一来源
CHANGELOG.md                   # 每个版本记一节
build.sh                       # 打包出 dist/chrome 与 dist/firefox（校验版本一致）
bump.sh                        # 升版本号：VERSION + 两份 manifest
fetch-signed.js                # 从 AMO 取回当前版本的已签名 xpi
secret-scan.sh                 # 提交前密钥扫描：--staged（默认）/ --all / --install
githooks/pre-commit            # 上面那个扫描的 hook 入口（core.hooksPath=githooks）
sign.sh                        # Firefox 走 AMO 自签名，产出双击可装的 .xpi
prune-dist.sh                  # 清理 dist/signed：每个大版本留最后一个 + 最近两次
dist/                          # 构建产物（可删可重建，含 安装说明.txt）
extension/
├── vendor/html2canvas.min.js  # 导出长图用（MIT，1.4.1，非本项目代码）
├── manifest.json              # Chrome / Edge 用
├── manifest.firefox.json      # Firefox 用（build.sh 会改名成 manifest.json）
├── icons/                     # 16/32/48/128 图标
├── src/
│   ├── background.js          # AI 请求代理、统计、打开设置页
│   ├── common/
│   │   ├── util.js            # DOM/字符串/消息/学习型 tid 表等工具
│   │   ├── partitions.js      # 分区 tid→名称表、大区分组、娱乐分区、拦截匹配
│   │   ├── settings.js        # 默认设置 + 深层合并 + 存储读写
│   │   ├── relevance.js       # 本地相关性打分 + 拦截规则匹配
│   │   ├── bili-api.js        # B 站接口封装（带本地缓存）
│   │   └── bili-sub.js        # WBI 签名 + 字幕 / 官方 AI 总结抓取
│   ├── content/
│   │   ├── bootstrap.js       # 页面路由（首页 / 视频页 / 站内无刷新跳转）
│   │   ├── home.js            # 极简首页
│   │   ├── video.js           # 拦截页 + 推荐过滤
│   │   ├── summary.js         # 拦截页的 AI 总结开关与结果面板
│   │   └── ui.css             # 全部注入样式（bmm- 前缀）
│   └── options/               # 设置页
└── ...
```

---

## 七、实现要点（踩过的坑）

- **只改 class，不改 DOM 结构**。B 站视频页是 Vue 渲染的，往它的容器里插节点会打乱 vdom diff，直接抛出 `Cannot read properties of undefined (reading '$scopedSlots')` 并把页面搞坏。所以「已过滤 N 条」做成 `position: fixed` 的独立浮条挂在 `body` 上。
- **接口走内容脚本而不是后台**。`api.bilibili.com` 会反射 `Origin: https://www.bilibili.com` 并允许携带 cookie，内容脚本发的请求天然带 Referer，比后台裸请求更不容易被风控。
- **字幕也只能在内容脚本取**。扩展源与 `bilibili.com` 是跨站，SESSDATA 默认 `SameSite=Lax`，后台 `fetch` 带不上登录态 → `player/wbi/v2` 恒返回空字幕列表。内容脚本与页面同站，cookie 自动带上（和上一条是同一个根因）。
- **WBI 签名用纯 JS 实现**（md5 + 64 位置换表），不引第三方库；`nav` 未登录也返回密钥，遇 `-352/-403` 重新取 key 再试一次即可。
- **分区名没有公开接口**。`view` 接口的 `tname` 现在经常返回空字符串，只能靠 `tid` + 本地表；表里没有的会在拿到 `related` 接口数据时自动学习并落盘。
- **站内无刷新跳转**。B 站「自动连播」不会重新加载文档，所以路由是 400ms 轮询 `location.href`，视频页另有 1s 轮询补充新出现的推荐卡片。
- **文档开始就拦截**。`document_start` 时先铺一层检查幕布，规则核对完再撤，避免「内容闪一下又被拦住」。
- **主题用两套变量 + JS 解析**。CSS 里只有 `:root`（深色）与 `html[data-bmm-theme='light']` 两套 `--bmm-*` 变量；「跟随系统」由 JS 解析成 light/dark 再写进 `data-bmm-theme`，所以不用在 CSS 里写三份，也不会出现媒体查询与属性选择器互相打架。

---

## 八、已知限制

- 侧边栏选择器依赖 `.rec-list / #reco_list / .recommend-list-v1`，B 站改版可能需要跟着改（集中在 `video.js` 的 `LIST_SELECTORS`）。
- 分区表收录了 91 个常见二级分区，冷门分区靠运行时学习；不认识的可以在设置里用关键词代替。
- 番剧 / 影视（`/bangumi/play/`）等 PGC 页面不属于「视频页」，目前只做首页接管和视频页处理，不拦 PGC 播放页。
- 动作条里的关注按钮依赖 B 站视频页的关注按钮结构；页面改版找不到时就整块不渲染（点赞 / 投币 / 收藏 / 分享不受影响）。
- AI 总结依赖字幕：B 站只对登录用户返回字幕列表，且并非每个视频都有（纯音乐、无人声、部分外语视频没有）。没有字幕时退到官方 AI 总结，两者都没有就明确提示，不做语音转写（浏览器内跑 Whisper 不现实）。
- 首屏若已渲染完才加载扩展（例如刚安装完没刷新），需要刷新一次页面。
- Firefox 临时载入（路线 A）的扩展在浏览器重启后失效，需重新载入；想常驻就用 `sign.sh` 自签名。
- Firefox 的 AI 请求受 CORS 约束（见第四节），Chrome 不受。

---

## 九、调试

- 打开扩展详情页 →「Service Worker」可看后台日志
- 内容脚本日志：页面 Console 里过滤 `BiliMinimal`（把 `util.js` 里 `BMM.DEBUG = true` 打开）
- 改代码后到 `chrome://extensions/` 点扩展卡片上的刷新按钮，再刷新 B 站页面
- Firefox：`about:debugging` → 对应扩展点「重新载入」；后台日志看 `about:debugging` 的「检查」按钮打开的 devtools
- Firefox 校验 manifest：`npx web-ext lint --source-dir=dist/firefox`（当前 0 error / 0 warning）