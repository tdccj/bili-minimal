# 上架材料与发布流程

这里放 [addons.mozilla.org](https://addons.mozilla.org/) 公开上架（listed）用的文案、截图和流程说明。扩展本体仍在 `../extension/`。

| 文件 | 用途 |
|---|---|
| [listing.md](listing.md) | AMO 后台各字段的填写内容（摘要 / 详细描述 / 分类 / 标签 / 审核备注） |
| [privacy.md](privacy.md) | 隐私政策全文，需要托管到公开地址后把 URL 填进 AMO |
| `screenshots/` | 商店截图，1280×800 PNG |

## 发布流程

1. 改完代码后升版本：`./bump.sh 1.3.0`，在 `CHANGELOG.md` 顶部加一节。
2. 生成截图（可选，只在 UI 变更时重拍）：见下方「截图怎么来」。
3. `AMO_CHANNEL=listed ./sign.sh` —— 构建 + 提交 AMO 公开审核。
   - 同一个版本号只能提交一次；被拒或要改就 `./bump.sh` 再提。
   - 第一次走 listed 时，AMO 会把这个附加组件从「未列出」转成公开，需要先在后台补齐 listing 字段。
4. 在 AMO 后台按 `listing.md` 填：摘要、详细描述、分类、标签、许可证（MIT）、隐私政策 URL、截图。
5. 提交审核 → 通过后页面公开。

## 截图怎么来

用无头 Chromium 加载 `dist/chrome`，屏幕 1280×800、设备像素比 2，截完再缩到 1280×800：

```bash
"/Applications/Chromium.app/Contents/MacOS/Chromium" --headless=new --disable-gpu \
  --remote-debugging-port=9399 --user-data-dir=/tmp/bmm-shots \
  --load-extension="$PWD/../dist/chrome" --window-size=1280,800 about:blank
```
然后用 CDP 打开 `https://www.bilibili.com/`，`Emulation.setDeviceMetricsOverride` 设 1280×800 / DPR 2 截图；深色版把 `html[data-bmm-theme]` 切成 `dark`；设置页直接开
`chrome-extension://<扩展 id>/src/options/options.html`。

## 注意事项

- 公开上架要求选许可证：仓库根目录已放 MIT（`../LICENSE`），AMO 里选内置 MIT 即可。
- manifest 里已声明 `data_collection_permissions.required = ["none"]`，后台「是否收集数据」要选「不会」保持一致。
- 名称里带「B站」是描述用途，别在文案里暗示与哔哩哔哩官方有关；详细描述里已写明「非官方」。
