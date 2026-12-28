# 形象包格式（skin.json）

一个形象包是一个目录，至少包含 `skin.json` 和它引用的图片：

```text
skins/<id>/
  skin.json
  *.png | *.webp | *.svg
```

目录名必须等于 `skin.json` 里的 `id`。

## 最小示例

```json
{
  "schemaVersion": 1,
  "id": "my-pet",
  "name": "我的宠物",
  "frame": { "width": 256, "height": 320 },
  "animations": {
    "idle": { "image": "idle.png", "frameMs": [1200] }
  }
}
```

## 字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 是 | 目前固定为 `1` |
| `id` | 是 | 小写字母、数字、连字符；必须等于目录名 |
| `name` | 否 | 显示名，字符串或 `{ "zh": "...", "en": "..." }` |
| `description` | 否 | 说明，同上 |
| `author` | 否 | 作者，最长 200 字 |
| `license` | 否 | 许可标识，例如 `CC-BY-NC-SA-4.0` 或 `MIT` |
| `frame` | 是 | 单帧画布尺寸 `{ "width": 16–4096, "height": 16–4096 }` |
| `anchors.badge` | 否 | 状态标记落点 `[x, y]`（相对 frame） |
| `animations` | 是 | 动画表，必须包含 `idle` |
| `states.idle` | 否 | 待机（平时轮换）的动画名列表 |
| `states.working` | 否 | 工作中轮换的动画名列表 |
| `states.relax` | 否 | 放松轮换的动画名列表（伸懒腰、打哈欠、发呆这类；为空时退回 `states.idle`） |
| `schedule` | 否 | 按系统时间限定哪些动画能进轮换：`{ "greet-morning": [[5,0],[11,30]], ... }`（终点早于起点表示跨午夜）；只有窗口内的条目参与待机轮换，启动问候也从这里挑 |
| `tuck` | 否 | 两级贴边：`{ "big": 动画名, "small": 动画名, "switch": 0.3–0.95, "max": 0.3–0.95 }`；`max` 是这套图允许的最大露出比例（默认 0.75，超出时窗口会被钳到这个值） |
| `lines` | 否 | 气泡台词，按状态名分组 |

## 动画

每个动画三选一指定画面来源：

```json
"idle":   { "image": "idle.png", "frameMs": [1200] }
"walk":   { "image": "walk.png", "frames": 3, "fps": 8 }
"sheet":  { "sheet": "atlas.png", "frames": 6, "columns": 3, "row": 0, "fps": 8 }
```

- `image`：单张图；
- `frames` 为数字 + `image`/`sheet`：把图片按 `frame` 尺寸横向排列裁切（`columns` 可改列数，`row` 选择行）；
- `frames` 为数组：显式列出多张图，`[{ "image": "a.png", "frameMs": 800 }, ...]`。

时长优先级：`frameMs`（数字或数组）> `fps` > 默认 1000ms。`frameMs` 每项 60–60000。

其它可选字段：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `playback` | `loop`（默认）/`once`/`pingpong`/`blink` | 播放方式；`blink` 目前按 `loop` 处理（保留值） |
| `repeat` | 1–20 | 有限次循环次数 |
| `motion` | `float`/`hop`/`dangle`/`breathe`/`sway`/`shake` | 程序化动作（位移/旋转/呼吸） |
| `facing` | `left`（默认）/`right` | 素材朝向，**保留字段**：目前只做校验，渲染不依赖它（左右差异请用 `-right` 贴边图表达） |

## 两级贴边 tuck

贴边时可以准备两个姿势：露得多的（探出）和露得少的（缩回）。露出的比例决定用哪个：

```json
"tuck": { "big": "peek-out", "small": "peek-in", "switch": 0.5 }
```

- `big` / `small` 是动画名，右边贴边用同名的 `-right`（例如 `peek-in-right`）；缺 `-right` 时退回旧的随机挑一个；
- **`big` 和 `small` 写成同一个名字 = 单图模式**：整个 50–75% 区间都用同一张图，没有换图也没有过渡
  （现在标准版就是这样：`{ "big": "peek", "small": "peek" }`，用的是上游原画，
  之前那套 AI 拼出来的宽幅 `peek-out` / `peek-out-right` 已弃用）；
- `switch` 是分界：露出比例 **小于等于** 它时用 `small`，否则用 `big`（默认 0.6）；
- 跨过 `switch` 时渲染器会播一个「下沉+微缩+淡入」的过渡（`renderer/pet.js` 的 `MORPH_MS`）；
- 没写 `tuck` 的形象沿用旧行为：在 `peek` / `peek-head` / `peek-side` 里随机挑一个现有的。
- **`max`（可选）**：露出比例的上限。某张大图本身的画幅比窗口窄时，比例一旦超过 `画幅宽/画框宽`，
  它自己那条裁切边就会从屏幕边缘后面露出来（一条竖直硬边）。两个形象现在都不用填（默认 0.75）：
  标准版用的 `peek`（左缘在画框 90px 处）能撑到 0.85，`peek-right`（右缘在 552px）能撑到 0.92，
  都远大于 0.75，所以 `max` 保持默认。`switch` 必须 ≤ `max`。
- **`reference`（可选，画布宽度 px）**：贴边图当初是**为多宽的画布**画的。画框后来变宽（为了放下宽幅立绘）时，
  同样一个露出比例会露得更多；写上 `reference`，程序就按 `visible = 画框宽×(reference/frame.width)×比例` 算，
  观感和原设计完全一致。Q 版从 500 加宽到 630 就是靠它保住了手感：
  `{ "big": "peek-out", "small": "peek-in", "switch": 0.6, "reference": 500 }`
  （0.5/0.6/0.75 对应屏幕露出 50/60/75px，加宽前后一模一样）。
  摆位规则：贴边图**贴画框的可见侧边缘**（左侧贴 x=画框宽，右侧贴 x=0），比画框宽的图则按"人物中心对齐"
  摆放、多余部分超出画布（离屏一侧，天然看不见裁切边）。

## 时间问候 schedule

四种问候按系统时间进待机轮换，并决定启动时播哪一张：

```json
"schedule": {
  "greet-morning": [[5, 0], [11, 30]],
  "greet-noon":    [[11, 30], [17, 0]],
  "greet-evening": [[17, 0], [22, 0]],
  "greet-night":   [[22, 0], [5, 0]]
}
```

- 窗口是左闭右开，终点早于起点表示跨午夜（`22:00→05:00`）；
- 被 `schedule` 列出的动画只有在自己的窗口内才会被 `states.idle` 抽到；
- 启动问候（`greet` 事件）在窗口内的条目里挑一张；
- 列出的动画必须同时出现在 `states.idle` 里，`selftest` 会检查；
- 这些问候被播放时（启动或轮换抽到）都会顶一个**带时间的气泡**，台词里的 `{time}`
  会被替换成本机当前时间 `HH:MM`，见下一节。

## 台詞 lines

```json
"lines": {
  "done":      { "zh": ["做完啦"], "en": ["All done"] },
  "attention": ["需要你确认一下"],
  "failed":    ["出错了"],
  "greet-night": ["已经 {time} 了…该睡了喵，晚安～"]
}
```

既支持纯数组，也支持按语言分组（程序取 `zh` 或 `en`）。每组 1–8 条，每条最多 120 字。

`{time}` 会被替换成当前的 `HH:MM`（24 小时制，本机时区）；`greet-morning` / `greet-noon` /
`greet-evening` / `greet-night` 各自可以有自己的台词，缺了就回落到 `greet`。

### 按时间段细分的问候台词 windows

同一个问候可以按钟点换台词，比如「只有饭点才提吃饭」：

```json
"greet-noon": {
  "windows": [
    { "from": "11:30", "to": "13:30", "zh-CN": ["午饭 {time} 啦，该吃饭了喵！"] },
    { "from": "13:30", "to": "15:00", "zh-CN": ["午休时间，{time}…打个盹喵"] },
    { "from": "15:00", "to": "17:00", "zh-CN": ["下午好，{time} 啦，继续加油！"] }
  ],
  "zh-CN": ["现在 {time}，有什么安排喵？"]
}
```

- 窗口是左闭右开 `[from, to)`；`from` 晚于 `to` 表示跨午夜（如 `22:00 → 00:00`）；
- 每次要说话时按本机时间挑**命中窗口**里的那一组，组内随机取一条，且不会连着重复同一条；
- 全部窗口都没命中（或该问候没写 `windows`）时回落到外层 `zh-CN` 列表，再没有就用 `greet`；
- 每个问候最多 8 个窗口，每个窗口 1–8 条台词，格式与普通 `lines` 相同。

## 程序里怎么用

- 启动时读 `skins/<PET_SKIN>/skin.json`（默认 `gemini`）；
- **模式**决定用哪个池子（托盘「模式」或设置页切换）：`待机` 用 `states.idle`、
  `工作中` 用 `states.working`、`放松` 用 `states.relax`（空则退回 `states.idle`）；
- `idle` 每隔 18–45 秒从池子里抽一个动画播一次（受 `schedule` 时间窗约束），
  一次至少停留 2.6 秒（抽到时间问候时翻倍，上限 14 秒）；`relax` 的节奏是 9–20 秒；
- 托盘菜单「演示状态」可切到 `working`/`attention`/`done`/`failed`/`sleep`/`bye`；
- 退出（托盘「退出」）时会先把 `bye` 动画播 1.4 秒再关窗；形象没有 `bye` 就回落到 `idle`；
- 台詞用于完成、需要确认、失败、互动和问候时的气泡；`lines.working` / `lines.relax`
  在切到对应模式时说一句；
- 用户可以在设置窗口里改台词 / 给某个状态指定别的立绘 / **勾选三个模式各自包含哪些动作** /
  勾选右键菜单项，这些覆盖保存在 `%APPDATA%/gemini-desktop-pet/pet-overrides.json`，
  **不写进形象包**。
