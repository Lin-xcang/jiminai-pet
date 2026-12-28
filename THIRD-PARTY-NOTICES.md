# 第三方组件与署名 · Third-party notices

本文件与 [LICENSE](LICENSE)、[LICENSE-skin](LICENSE-skin) 一起构成项目的完整许可说明。
**代码 MIT、素材 CC BY-NC-SA 4.0，两者按文件范围分开，MIT 不会覆盖素材条款。**

## 运行时（随发行包附带）

| 组件 | 版本 | 许可 | 说明 |
| --- | --- | --- | --- |
| [Electron](https://www.electronjs.org/) | 33.4.11 | MIT | 发行包里的 `runtime/`（文件夹版）或 exe 内置的 Electron 运行时 |
| Chromium | （Electron 33 对应版本） | BSD-3-Clause 等 | Chromium 及其第三方库的完整文本随 Electron 发行包提供（`LICENSES.chromium.html`） |
| Node.js | （Electron 内置版本） | MIT | 同上 |

发行包内保留了 Electron 自带的 `LICENSE` 与 `LICENSES.chromium.html`；如果你重新分发本程序的二进制，
请一并保留这些文件。

## 构建期依赖（不随发行包提供）

| 组件 | 许可 | 用途 |
| --- | --- | --- |
| [electron-builder](https://www.electron.build/) | MIT | 打包 |
| [7-Zip](https://www.7-zip.org/)（`7zip-bin`） | LGPL / BSD | electron-builder 解包 |
| NSIS | zlib/libpng | 便携版 exe 的包装（仅在构建时使用） |

## 形象素材 `skins/`

- **许可**：CC BY-NC-SA 4.0（署名、非商业、相同方式共享）。
- **形象设定**：参考社区流行的「Gemini 娘」设定（猫耳、异色瞳、四芒星发饰）。
  「Gemini」是 Google LLC 的商标；本项目为非官方同人作品，与 Google LLC 无关。
- **立绘来源**：[CrossPet](https://github.com/lokicorvus/crosspet) 的 `characters/gemini`
  （作者 lokicorvus 与 CrossPet 贡献者，其素材同样以 CC BY-NC-SA 4.0 授权）。
- **参考发布页**（仅用于溯源，不作为授权依据）：
  <https://genderswapai.com/zh-CN/ai-gijinka/gemini>。该页面对 Gemini 形象的说明是
  「ZipZipPipe 立绘的使用条件另按原帖确认」，因此本仓库**不**声称 ZipZipPipe 已对本项目授权；
  若其中某张图的权利人对用法有异议，见下方「下架通道」。
- **本项目的改动**：按桌面宠物的画框做裁切、缩放、配色统一、透明通道清理与帧切分；
  `greet-noon` / `greet-evening` / `greet-night` 等立绘是在原有设定基础上用 AI 图像模型辅助重绘/补绘的；
  `skin.json` 的动画、状态池、台词、时间窗由本项目编写。
- **未使用**：Google 的 logo、产品图标或任何品牌视觉元素。

## AI 使用说明

- 部分立绘（标准版的时段问候图、补耳素材等）使用 AI 图像模型辅助重绘/补绘，再经本项目做几何、
  配色与 alpha 修正。具体做法记录在开发交接文档中，不随发行包提供。
- 代码、`skin.json`、台词、文档均由人工编写，不含 AI 生成的音频或视频。

## 下架通道（Rights-holder takedown）

如果你是上述素材的作者或权利人，认为本项目的使用方式不妥，请按
[.github/ISSUE_TEMPLATE/takedown-request.yml](.github/ISSUE_TEMPLATE/takedown-request.yml)
提交 Issue（或直接联系仓库所有者）。我们会在确认后修改或移除相关内容，
不会把「已注明来源」当作已获授权。
