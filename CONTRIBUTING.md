# 贡献指南 · Contributing

先谢谢你愿意花时间。这个项目的目标是「一个小而稳的 Windows 桌宠」，所以下面几条比速度更重要。

## 开发环境

- Node.js 20+（Electron 33）
- Windows 10/11（应用本身只支持 Windows；测试在其它系统上未验证）

```bash
npm install
npm start
npm test
npx electron test/settings-page.js
```

## 改代码的规矩

1. **先跑测试**。`npm test` 四套 + 设置页测试必须全绿；改渲染逻辑/主进程逻辑时**同时补断言**，
   而不是只改实现。测试是这份代码唯一的验收标准。
2. **贴边期间只画贴边图**：任何让宠物在贴边状态下换整身立绘的改动都会被 `test/render-smoke.js` 的
   `tuckStableOk` 拦下。离开贴边必须发 `{ state: 'idle', untucked: true }`。
3. **peek 系列不进任何轮换池**（主进程 `cleanStatePool()` 与 `skinManifest.poolAnimations` 都会拒绝）。
4. **新增设置项**要同时改四处：`main.js` 默认值/钳制/快照、`renderer/settings.html` 控件、
   `renderer/settings.js` 渲染与 `collect()`、以及三套测试里的断言；渲染端需要的值随
   `pet:init` / `pet:skin` 下发，让保存即时生效。
5. **注释写「为什么」**。这个仓库里很多行为是为了绕开具体的 Windows/Electron 坑，
   只写「做了什么」的注释下次就会被改坏。

## 提交 PR

- 一个 PR 做一件事，说明动机、改了哪些文件、怎么验证（贴测试输出）。
- 不要提交 `dist/`、`node_modules/`、`*.exe`、`*.zip`、`pet-settings.json`。
- 提交信息用中文或英文都行，但要说清楚「为什么」。

## 形象包 / 素材贡献

- 只提交**你有权授权**的素材；在 PR 里写清来源、作者、许可（必须是 CC BY-NC-SA 4.0 或更严格兼容的协议）。
- 不要使用 Google 的 logo、产品图标，也不要把 `Gemini` 等第三方商标放进项目名/形象名里。
- 新增形象包请附 `skin.json` 与所有图片，并确保 `node lib/selftest.js` 能加载它。

## 禁止

- 商业用途的素材、付费皮肤、广告变现在本仓库内是不允许的（素材是 NC 许可）。
- 提交他人立绘但不写来源/许可。
- 在讨论中要求维护者「只要不被发现就行」——版权问题一律按规则处理。
