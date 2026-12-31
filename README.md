# 基米奈桌宠 · Jiminai Pet

![hero](screenshots/hero.png)

![license](https://img.shields.io/badge/code-MIT-8f6bff)
![artwork](https://img.shields.io/badge/artwork-CC%20BY--NC--SA%204.0-ff8ac8)
![platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-4a9eff)
![electron](https://img.shields.io/badge/Electron-33-2b2e3a)

一个跑在 Windows 桌面上的**透明置顶桌宠**：会待机、会工作、会摸鱼打盹，会贴着屏幕边缘偷看，
也可以换成你自己的形象包。免费、开源、不联网。

> **非官方同人作品**，与 Google LLC、OpenAI, Inc. 无关；「Gemini」「ChatGPT / GPT」是各自权利人的商标。
> 内置形象包含社区同人「基米奈（Gemini 娘）」与「白龙娘（群星 Astra / GPT 娘同人设定）」的再创作，授权见 [许可与署名](#许可与署名)。

## 她们长这样

![showcase](screenshots/showcase.png)

内置 **4 套完整形象**：`基米奈（Q版）`、`基米奈（标准版）`、`白龙娘（Q版）`、`白龙娘（标准版）`，随时就地热缓存切换；
各自独立记忆大小、动作分组、日常与 Agent 联动台词，每个状态用哪张立绘都能改。

## 功能

- **透明置顶窗口**：只占宠物那一小块，其余区域鼠标可以点穿；按住拖动、滚滚轮改大小。
- **贴边与多屏防漏边**：拖到屏幕左/右边缘自动收起，露出比例 50–75% 可调；两级贴边图（探得多 / 收得紧），
  跨过分界有下沉 + 微缩 + 淡入的过渡。**贴边期间只画贴边立绘**，并在多显示器内侧接缝处按宿主屏精确裁剪画布与点击区，绝不漏边串屏；
  贴边时不会被「跟随前台程序」自动切成工作中/放松，也不会因保存设置而换脸（贴边高优先级）。
- **三档模式**：待机 / 工作中 / 放松，各有独立的动作池和节奏。
- **轮换节奏可调**：待机、工作中、放松三个间隔 + 动作停留，都是设置页滑杆（见下表），保存即生效。
- **系统联动**（可选）：按系统空闲时间打盹（不需要任何权限）；跟随前台程序自动切换工作/放松模式
  （只读进程名，不读窗口标题、不截屏、不记录按键，可随时关闭）。
- **反重力额度监控**（可选，默认关闭）：对接官方命令行工具 **Antigravity CLI（`agy`）**，通过 `agy usage --json`
  定时读取各模型组剩余配额与重置倒计时（**0 token 消耗**），带设置页彩色进度条、托盘子菜单、低额度气泡提醒，
  并内置**代理防漏护盾**（自动跟随 Antigravity 代理 / Windows 系统代理 + 端口探活防裸连，保护账号安全）。
- **Agent 状态实时联动**（可选，默认关闭）：仅在开启后监听本机回环 `127.0.0.1:27182`（绝不暴露局域网），通过官方 Lifecycle Hooks 实时同步 **Antigravity / Qoder（含 Qoder CN）/ DeepSeek Harness（词元工坊）/ Claude Code / Cursor / Gemini CLI / Codex** 及任意自定义脚本的状态——自动切换思考、读文件、改代码、搜索、跑命令、派子任务、需要确认（`?` 角标）、完成（`!` 角标）与失败（准确识别超时/报错终止）；收到提醒时**点击立绘或气泡可一键跳回对应 Agent 窗口**（贴边状态下也能直接跳转不先取消贴边），联动台词按角色独立自定义，并内置设置页一键接入/卸载与自动备份。
- **动作分组**：每种模式勾选哪些动作参与轮换，带缩略图；点一下选中，长按放大预览并播放。
- **台词与立绘**：每个状态的台词（含按时段的问候台词、`{time}` 占位符）、每句指定用哪张立绘。
- **贴边报时**：贴边时按 1–60 分钟用气泡报一次时间，台词可自定义。
- **托盘与右键菜单**：显示宠物、形象、大小、取消贴边、贴边露出、查询反重力额度 / 详情、模式、演示状态、设置、重置位置、退出（亮度与饱和度统一收归总设置页调节）。
- **开机自启**（文件夹版）、**单实例**（重复启动只把已经在跑的那只叫到前面）、`bye` 告别动画。
- **纯本地（默认）**：默认不联网、不读 API、不上报任何数据；仅在你主动开启「反重力额度」后才会通过本机官方 `agy` CLI 查询配额；设置存在 `%APPDATA%\gemini-desktop-pet\`。

## 下载与安装

到 [Releases](../../releases) 下载最新版：

| 文件 | 说明 |
| --- | --- |
| `JiminaiPet-<版本>-win-x64.exe` | **便携版**，双击即用，不安装。每次启动会解压到临时目录，所以**开机自启不可靠**。 |
| `JiminaiPet-<版本>-win-x64.zip` | 解压到任意文件夹（路径别太深），双击 `JiminaiPet.exe`。推荐长期使用，开机自启正常。 |

系统要求：Windows 10 / 11 x64。不需要 Node.js、不需要管理员权限。

> **首次运行会弹「Windows 已保护你的电脑」（SmartScreen）**：因为没有买代码签名证书。
> 点「更多信息」→「仍要运行」即可。想完全确认安全性，可以按下面的「从源码运行」自己构建。

## 从源码运行 / 构建

```bash
npm install          # 首次会下载 Electron（约 100 MB）
npm start            # 直接运行
npm test             # 六套不弹窗的回归测试（Node）
npx electron test/settings-page.js   # 第七套：设置页真渲染器测试（会开一个隐藏窗口）
npm run dist         # 打包：dist/ 下的 portable exe
npm run dist:zip     # 打包：dist/ 下的 zip
```

`node`、`electron` 版本见 `package.json`（Electron 33）。

## 上手

- 宠物默认在屏幕右下角；鼠标移到它身上才会响应，其余区域可以点穿；
- **按住拖动**移动；拖到屏幕左右边缘自动贴边，**单击**展开；
- **单击**（不拖动）会触发互动表情；**滚轮中键点击宠物**一键查询反重力额度（先冒泡「查询中」，再简化显示各模型组余量）；**右键**打开菜单；
- 托盘图标有同一套菜单，「设置…」打开独立设置窗口，改动即时生效。

## 设置一览

| 分组 | 能改什么 | 默认 |
| --- | --- | --- |
| 形象 | 四套形象切换（基米奈 Q版/标准版 + 白龙娘 Q版/标准版，热缓存零闪烁） | 基米奈（Q版） |
| 显示与贴边 | 各形象独立大小（4 套形象分开记忆）、亮度、饱和度、贴边露出比例 | 100%、75% |
| 贴边行为 | 贴边高优先级（贴边时不播动作）、贴边报时 + 间隔 | 开、关、15 分钟 |
| 模式 | 待机 / 工作中 / 放松 | 待机 |
| **轮换节奏** | **待机 5–180 秒、工作中 2–60 秒、放松 4–120 秒、动作停留 1–10 秒、时间问候间隔 0–180 分钟 + 全模式问候开关** | **30 / 6 / 15 / 4.5 秒、30 分、开** |
| 开机自启 | 登录 Windows 后自动出现（仅文件夹版可靠） | 关 |
| 系统联动 | 空闲打盹 + 阈值、跟随前台程序 + 名单 | 开、10 分钟、关 |
| 反重力额度 | 开关、网络与防漏模式、防裸连保护、刷新间隔、低额度提醒阈值、`agy` 路径 | 关、自动代理、防裸连开、10 分钟、20% |
| **Agent 状态联动** | **开关、本机端口、细分读写搜/跑命令动作、工作冒泡开关、贴边弹提醒、工作时允许报时开关、7 家 Agent 一键安装/卸载与模拟自测** | **关、27182、细分开、工作冒泡关、贴边提醒开、工作报时关** |
| 动作分组 | 每种模式包含哪些动作（带缩略图，长按预览） | 形象包自带 |
| 台词与立绘 | 每个状态 / 时段的台词，指定立绘 | 形象包自带 |
| 右键快捷菜单 | 托盘与右键菜单里显示哪些「演示状态」 | 全开 |

轮换节奏的滑杆值是**平均间隔**，实际会在 **±35%** 之间随机（例如 30 秒 ≈ 19.5–40.5 秒），
所以不会像钟摆一样准点换动作。贴边期间不轮换，展开后按当前节奏继续。

![设置页的「轮换节奏」](screenshots/settings-rhythm.png)

## 反重力剩余额度监控（可选 · 防裸连保护）

如果你在使用 **Google Antigravity**，可以开启本功能，让基米奈在托盘菜单和设置页里展示各模型组（如 Gemini / Claude & GPT 的 5 小时与周额度）剩余百分比与重置倒计时，并在额度偏低时用气泡提醒你。

### 1. 运行前提与环境要求
- **依赖官方 Antigravity CLI（`agy`）**：Antigravity 桌面端未对外开放本地额度接口，因此本功能通过本机调用官方非交互命令 `agy usage --json` 获取配额元数据（**实测 `total_tokens: 0`，不消耗任何对话额度**）。
- **未安装 `agy` 的电脑完全不影响桌宠使用**：该功能默认关闭；即便打开，未装 `agy` 也只会在状态栏给出提示，不会报错崩溃。
- **不适用于纯 Gemini API Key 模式**：`agy usage` 仅支持登录了 Google / Workspace 账号的 Antigravity 订阅配额（纯 API Key 请在 Google AI Studio 查看）。

### 2. 如何安全安装并登录 `agy` CLI（避免账号风控）

> **账号安全提醒**：如果你所在地区需要通过代理软件（Clash / FlClash / v2rayN 等）访问 Google，且**未开启全局 TUN 虚拟网卡**，终端里的命令行工具默认可能不读取系统代理。安装和登录 `agy` 前请务必先在当前 PowerShell 窗口中指定你的本地代理端口（把下面命令里的 `7897` 换成你代理软件的混合/HTTP 端口，例如 Clash 常见 `7897` / `7890`、v2rayN 常见 `10808`），**严禁裸连登录美区/常用 Google 账号**！

1. **打开 PowerShell 安装 `agy`**：
   - 使用本地代理软件（未开 TUN）：
     ```powershell
     $env:HTTP_PROXY  = "http://127.0.0.1:7897"
     $env:HTTPS_PROXY = "http://127.0.0.1:7897"
     $env:NO_PROXY    = "localhost,127.0.0.1"
     irm https://antigravity.google/cli/install.ps1 | iex
     ```
   - 已开启全局 TUN / 软路由透明代理 / 身处海外直连网络：
     ```powershell
     irm https://antigravity.google/cli/install.ps1 | iex
     ```
2. **新开 PowerShell 并登录账号**（未开 TUN 同样先执行上面三行 `$env:` 设置）：
   ```powershell
   agy
   ```
   按终端提示完成与 Antigravity 桌面端相同账号的 Google 登录，登录成功后输入 `/exit` 退出即可。

### 3. 内置「代理防漏护盾」怎么选（人人通用）

在桌宠 **右键 → 设置… → 反重力额度（Antigravity CLI）** 中提供三种网络模式，默认同时开启 **「防裸连保护」**：

| 你的网络环境 | 推荐设置 | 说明 |
| --- | --- | --- |
| **Clash / v2rayN 系统代理**，或在 Antigravity 中配置了 `http.proxy`（最常见） | **自动跟随（默认）** + **防裸连保护：开** | 按顺序自动读取：① 环境变量 → ② `%APPDATA%\Antigravity\User\settings.json` 中的 `http.proxy`（与反重力走完全同一条路线）→ ③ Windows 系统代理；并注入给 `agy` 子进程。 |
| **固定专用端口 / 双跳代理端口** | **指定固定代理地址** + **防裸连保护：开** | 手填如 `http://127.0.0.1:10808` 或 `socks5://127.0.0.1:1080`，只走该端口。 |
| **全局 TUN 虚拟网卡 / 旁路由 / 海外直连** | **直连（仅限 TUN / 软路由 / 海外）** | 不额外注入代理变量，交由系统 TUN / 路由器转发。 |

- **防裸连保护如何工作**：在「自动跟随」和「指定固定代理」模式下，每次调用 `agy` 之前桌宠都会先对目标代理端口做一次快速 TCP 探活；如果代理软件没启动或端口不通，会**立刻拦截并取消本次查询**，绝不让 `agy` 回落裸连。
- **使用与确认**：在设置页先点 **「立即检测 / 刷新」**，确认状态卡片顶部显示的 **「出口路线」**（例如 `http://127.0.0.1:10808（Antigravity 配置）`）与进度条数据正常后，再勾选 **「开启额度监控」** 并点「保存并应用」。
- **隐私边界**：仅读取 Antigravity 设置文件中的 `http.proxy` 字段与 `agy usage --json` 返回的配额百分比，不读取任何账号凭据、聊天记录或工作区文件，不向第三方上传任何数据。

## Agent 状态实时联动（Antigravity / Qoder / DeepSeek Harness 等 · 可选）

通过各家 Agent 官方公开的 **Lifecycle Hooks（生命周期钩子）** 与桌宠内置本机回环服务（仅监听 `127.0.0.1`，默认端口 `27182`，默认关闭），让基米奈实时跟着你的 AI 助手做出对应动作：

> **什么是钩子（Hook）？** 可以理解为 Agent 内部关键节点上的「门铃」——在思考、调工具、等确认、完成或出错时，顺手给本机 `127.0.0.1` 发一条极简状态通知。它**不读聊天隐私、不走外网**；即使桌宠未启动，所有钩子也会在几十毫秒内自动放行（fail-open），绝不阻塞或影响 Agent 工作。

| 支持的 Agent | 接入方式 | 思考 / 读写搜跑 | 需要确认 | 完成 / 失败 |
| --- | --- | --- | --- | --- |
| **Antigravity** | 设置页一键装全局插件（`~/.gemini/config/plugins/jiminai-pet-bridge/`） | ✅ 精准 | ✅ `ask_question` 等阻塞提问（不误报已放行命令） | ✅ 精准（自动识别 `fullyIdle: false` 后台任务） |
| **Qoder / Qoder CN** | 设置页一键写入原生 HTTP Hook（`~/.qoder-cn/settings.json` 或 `~/.qoder/settings.json`） | ✅ 精准 | ✅ 100% 精准（`PermissionRequest` / `Notification`） | ✅ 精准（仅整轮 `Stop`，忽略单项 `TaskCompleted`） |
| **DeepSeek Harness (`dsh`)** | 设置页一键挂载本地非阻塞 Cordis 插件（`cordis.patch.yml` 指向 `index.mjs`，兼容 CLI 与词元工坊桌面版；安装后需从托盘完全退出并重启） | ✅ 精准 | ✅ 100% 精准（`approval/asked`） | ✅ 精准（过滤子会话 `turn/end`） |
| **Claude Code** | 设置页一键写入原生 HTTP Hook（`~/.claude/settings.json`） | ✅ 精准 | ✅ 100% 精准 | ✅ 精准 |
| **Cursor / Gemini CLI / Codex** | 设置页一键写入或复制官方配置 | ✅ 支持 | Gemini CLI / Codex 支持 | ✅ 支持 |

- **防闪切与防误触发**：快速工具调用（20–80ms）自带 **1.5 秒最短可视停留**不再一闪而过；`done` 带 **600ms 防抖**避免连贯子步骤提前庆祝；默认静静切姿势不刷屏，也可在设置页开启「工作动作也弹简短气泡」与「工作时允许报时/问候（确认/完成/失败和额度气泡时自动避让）」。
- **多任务并发不打架**：支持同 Agent 开多个对话，也支持 Antigravity + Qoder + DeepSeek Harness 同时运行——按 `(来源, 会话ID)` 独立隔离，气泡带 `[Agent名]` 来源前缀；优先级严格固定为 `需要确认 > 完成/失败横幅（受保护不被别家工作动作砍断，并提示另有 N 个任务进行中）> 工作中`。
- **一键安全接入**：在 **设置… → Agent 与额度** 中点击「一键安装」会自动备份原配置（`.jiminai-backup`）并仅增删桌宠项；随时可一键卸载。所有 `curl.exe` 钩子均自带 `--noproxy "*"`，开了 Clash / v2rayN 环境变量也能稳定直连 `127.0.0.1`。
- **任意其他 Agent / 脚本通用接口**：向 `http://127.0.0.1:27182/event` POST 极简 JSON 即可驱动：
  ```powershell
  curl.exe --noproxy "*" -X POST http://127.0.0.1:27182/event -H "Content-Type: application/json" -d "{\"state\":\"write\",\"agent\":\"MyAgent\",\"text\":\"正在改代码…\"}"
  ```
  `state` 支持 `think / read / write / search / run / delegate / attention / done / failed / idle`。

## 做自己的形象包

形象包 = `skins/<id>/` 目录：一个 `skin.json` + 若干图片帧。格式见
[docs/SKIN-FORMAT.md](docs/SKIN-FORMAT.md)，动作语义见 [docs/ACTIONS.md](docs/ACTIONS.md)。

最少需要：`frame`（画框尺寸）、`animations`（每个动作的帧与时长）、`states`（三个轮换池）、
`lines`（台词）和两张贴边图（可选）。放好之后在设置页或托盘「形象」里就能切到它。

> 自制形象请确认你拥有素材版权。本仓库自带的形象包是 CC BY-NC-SA 4.0（见下），
> 不能用 MIT 代码许可证去覆盖素材条款。

## 自测

```bash
node lib/selftest.js        # 形象加载 + 帧时序 + 三个轮换池
node test/render-smoke.js   # 渲染端（桩 DOM）：贴边守卫、绘制循环、轮换节奏、拖拽、sheet、放松
node test/greet-time.js     # 时段问候 + 气泡时间
node test/agy-quota.js      # 反重力 CLI 额度解析 + 自动代理继承 + 防裸连拦截
node test/agent-bridge.js   # 本机 Agent 钩子桥接 + 多会话优先级 + 安全安装/卸载
node test/main-process.js   # 主进程（假 electron）：拖拽/贴边/设置/换皮/模式/自启/联动/下载标记/反重力额度/Agent 联动
npx electron test/settings-page.js   # 设置页（真渲染器）
```

全部输出 `"ok": true` 才算过。这套测试也是本项目的「验收标准」，改代码后请先跑它。

## 常见问题

**透明窗口变成白块？** 少数显卡/远程桌面下透明合成会失效，程序已经用软件合成规避；仍发白就升级显卡驱动。

**双击没反应 / 启动后立刻退出？** 通常已经有一只在跑（单实例）。看托盘，或先托盘右键「退出」再启动。
如果托盘里也没有、任务管理器里也看不到进程，那多半是这台机器的安全软件拦了未签名的 exe：
换 zip 文件夹版试试，或按「从源码运行」构建，然后到 Issues 反馈（附系统版本与安全软件名称）。

**设置里的坐标/大小乱了？** 托盘 →「重置位置」。

**从别的电脑拷过来打不开？** 右键文件夹 → 属性 → 勾「解除锁定」；或对 `JiminaiPet.exe` 单独做一次。
用源码/文件夹方式运行时，`lib/package-hygiene.js` 启动时也会自动清理自己文件夹里的「来自互联网」标记。

**能改程序名/做成别的桌宠吗？** 代码 MIT，可以；但请换掉形象素材并遵守各自的许可，
也不要把 `Gemini` 等第三方商标放进你的产品名里。

## 许可与署名

- **程序代码**（`main.js`、`preload.js`、`lib/`、`renderer/`、`assets/`、`test/`、`docs/`）：**MIT**，见 [LICENSE](LICENSE)。
- **形象素材**（`skins/`）：**CC BY-NC-SA 4.0**（署名、非商业、相同方式共享），见 [LICENSE-skin](LICENSE-skin)。
  - **基米奈（`gemini/`、`gemini-standard/`）**：形象设定参考社区「Gemini 娘」（猫耳、异色瞳、四芒星发饰）；立绘素材来自 CrossPet / lokicorvus（<https://github.com/lokicorvus/crosspet/tree/main/characters/gemini>）；参考发布页（仅溯源）：<https://genderswapai.com/zh-CN/ai-gijinka/gemini>；
  - **白龙娘（`white-dragon/`、`white-dragon-standard/`）**：形象设定参考 B 站创作者 **ZipZipPipe** 的「白龙娘 / GPT 娘」同人设定；Q 版立绘素材来自 CrossPet / lokicorvus（<https://github.com/lokicorvus/crosspet/tree/main/characters/gpt>）；标准版立绘由本项目参考原设使用 AI 图像模型全套高定重绘并经绿幕抠图、去边与画框对齐；参考发布页（仅溯源）：<https://genderswapai.com/zh-CN/ai-gijinka/gpt>；
  - 本项目的改动：裁切/缩放/配色/透明通道清理与双级贴边适配，部分立绘用 AI 辅助重绘，帧切分、角色台词与 `skin.json` 封装。
- 第三方组件与完整署名见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

**非官方声明**：本项目是非官方同人作品，与 Google LLC、OpenAI, Inc.、ZipZipPipe、CrossPet 作者均无隶属或背书关系。
「Gemini」「ChatGPT / GPT」等名称是各自权利人的商标，本项目仅在说明性文字中指代对应产品。

**权利人下架**：如果你是素材原作者且认为这里的用法不妥，请按
[.github/ISSUE_TEMPLATE/takedown-request.yml](.github/ISSUE_TEMPLATE/takedown-request.yml) 提 Issue，
我们会修改或移除相关内容。

## English

A free, open-source, **unofficial fan-made** desktop pet for Windows 10/11, built with Electron 33.
Ships 4 complete skins — Jiminai (chibi & standard) and White Dragon / Astra (chibi & standard) — with
transparent always-on-top window, drag & multi-monitor-safe edge-tuck, independent per-skin sizing and
per-character customizable lines with zero-flash cached skin switching, three rotation modes
(idle / working / relax) with user-adjustable intervals, action pools, compact 4-tab settings UI, and
optional integrations: idle nap, foreground-app follow-up, an opt-in Antigravity CLI (`agy usage --json`)
quota monitor with proxy auto-detection & anti-leak guard, and an opt-in loopback-only (`127.0.0.1`)
Agent lifecycle hook bridge supporting Antigravity, Qoder / Qoder CN, DeepSeek Harness (`dsh`),
Claude Code, Cursor, Gemini CLI, Codex, and any custom script (with click-to-jump back to the
originating Agent window). Strictly offline and zero listening ports by default.

- Code: MIT. Artwork inside `skins/`: CC BY-NC-SA 4.0 (attribution, non-commercial, share-alike).
- Not affiliated with Google LLC or OpenAI, Inc. "Gemini" and "GPT / ChatGPT" are trademarks of their
  respective owners; the characters are unofficial fan re-creations.
- Download the portable `.exe` or the `.zip` from Releases. Windows SmartScreen will warn because the
  binary is unsigned — build from source if you prefer.

## 致谢

- [CrossPet](https://github.com/lokicorvus/crosspet)（lokicorvus）提供的同人立绘与许可模板；
- B 站创作者 **ZipZipPipe** 的白龙娘原设灵感，以及社区「Gemini 娘」与相关同人创作者；
- [Electron](https://www.electronjs.org/) 与 [electron-builder](https://www.electron.build/)；
- 以及把这只桌宠一轮轮打磨出来的每一次反馈。
