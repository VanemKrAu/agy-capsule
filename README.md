# agy-capsule

**中文** | [English](./README.en.md)

在 Antigravity 输入框底栏显示上下文占用、多模型配额、缓存状态和生成速度，悬停胶囊即可查看面板详情，点击胶囊即可固定面板。

使用的是 **Antigravity IDE 独立编辑器**？可直接在 IDE 的扩展面板搜索 `agy-capsule-ide` 安装，或到 [Open VSX](https://open-vsx.org/extension/lumidarin/agy-capsule-ide/) 查看。详见 [IDE 版安装与功能](./ide/README.md)，以及 [App 与 IDE 的差异](./docs/ide-preview.md)。下文介绍桌面 App 版。

<p align="center">
  <img src="assets/readme/hero.gif" width="100%" alt="依次悬停上下文、配额和请求失败胶囊（无鼠标），弹出对应面板" />
</p>

宣传片（v1.4，也可以在 [B 站](https://www.bilibili.com/video/BV1bayvz5Ey1/) 观看）：

https://github.com/user-attachments/assets/3857a452-9fac-42b0-8f26-57759af8fefc

<details>
<summary>往期宣传片（v1.1）</summary>

也可以在 [B 站](https://www.bilibili.com/video/BV1ggsy6rEQM/) 观看：

https://github.com/user-attachments/assets/9f5bf1c6-1284-4e17-a380-defdee83f60c

</details>

本插件几乎所有功能都支持高度自定义，无论是极简底栏还是全面监控都能按需组合；下方带 `☑` 的条目均可在侧栏[设置](#设置)中自由开关或调整。

## 上下文

显示上下文占用、缓存命中率与缓存状态。上限按当前会话和模型实时读取。

☑ **显示缓存命中率**：默认关闭。开启后，第一个胶囊在上下文占用旁显示缓存命中率；没有实测数据或空间不足时，底栏不显示该数值。

☑ **缓存过期提醒**：胶囊图标距上一轮默认满 3 分钟变黄、满 4 分钟变红 `Cache` 过期，右侧输入框可自定义变黄/变红分钟数（上限 998 / 999 分钟）。面板里的 Cache 行同步变化。

☑ **上下文过载提醒**：上下文超过 75% 时，胶囊数字变黄，超过 90% 时变红。

☑ **生成速度**：显示本轮最近一次请求的速度，每完成一次请求更新一次。

☑ **速度动效**：在模型生成回复时会闪烁的小圆点。在生成速度低于 10 tok/s 时红色，10 至低于 25 时黄色，25 及以上绿色。停下后保持颜色 15 秒再变灰。

☑ **上下文明细**：将上下文拆分成首轮、读取、思考、写入四个部分，分别显示数值和占比。可选横条显示或竖列显示。横条显示可选方块或圆点标记。竖列显示可逐项开关名称、数值、百分比，可自由调节顺序。

☑ **最近请求**：显示最近一次请求从首 token 到结束的耗时范围（如 `4.5s–8.6s`）和生成速度。

☑ **本轮统计**：显示本轮的耗时、请求数、思考和写入。

## 额度

显示当前或所有额度池的 5 小时与每周剩余额度和重置倒计时。

**Vertex AI（Google Cloud 按量计费）**：当未返回套餐额度且 Antigravity 确认账号使用 Cloud 按量计费时，隐藏整个额度胶囊。

☑ **突出当前模型**：高亮当前所选模型所在的额度池，弱化其他池。

☑ **隐藏不存在的配额窗口**：例如 AI Pro 用户的 Argon 池没有 5 小时额度，会被隐藏掉。

☐ **导出配额 JSON 供外部工具使用**（桌面版，默认关闭）：开启时若已有成功缓存，立即导出该快照（保留原始测量时间）；否则等待下一次正常刷新。之后，在原有额度刷新成功时将各额度池最近一次测得的 5h / Week 已用百分比、已知重置时间与更新时间原子写入 `~/.gemini/config/agy-capsule/quota-export.json`（Windows：`%USERPROFILE%\.gemini\config\agy-capsule\quota-export.json`）。不新增轮询、网络请求或账号信息，不上传文件。配额未返回或读取失败时不会把上次快照冒充新数据；关闭后移除导出文件。可在 [Mac Island & Dock](https://island.caliberda.com.br/ai/mac-island-help.md) 3.3+ 的 AI usage / Custom (JSON file) 中选择该文件。Antigravity 不活跃或退出时，JSON 可能陈旧；HUD 可能自行按重置时间推算额度，并非实时查询。关闭导出后也请关闭 HUD 的该数据源。感谢 @ffainy 的 [Issue #36](https://github.com/Lumidarin/agy-capsule/issues/36) 建议。

## 报错与首字等待提醒

共用底栏第三胶囊（同时触发时优先显示请求失败）：

☑ **请求失败提醒**：仅在请求失败时弹出红色胶囊，悬停或点击后可在面板上查看原始报错和相关说明。请求超时和断连分别显示，单次请求超时不代表整轮停止。其他原因包括额度耗尽、限流（429）、验证异常、服务繁忙和未知原因。

☑ **首字等待提醒**：本轮等待达到阈值时显示黄色胶囊（默认 `30s`，可设 `1–999s`）。`等待×2 40s` 表示本轮有两段等待达到阈值，当前一段估计为 40 秒。工具执行和流式输出会停止实时计时，历史提醒仍可查看。

## 模型

关闭「模型」页顶部的「退回原生模型胶囊」，即可在底栏原位替换原生模型按钮。插件面板保留原生外观，直接点击模型会继承当前强度。退回原生时，本页功能暂时停用，已选设置会保留。

☑ **隐藏模型标签**：隐藏菜单中的 `New`、`Notice` 等标签徽章。

☑ **隐藏默认强度**：在下拉模型列表中隐藏档位预览（底栏当前档位与右侧展开的子菜单照常显示，直接点击仍按规则继承强度）。

☑ **模型圆点**：在模型名称旁显示彩色圆点。

☑ **定制模型列表**：开启后自动展开当前可用的模型列表，点击即可按模型隐藏或恢复显示（不会隐藏到列表为空）。

☑ **思考强度滑条和Orchestrator胶囊**：开启后，点模型不关面板，也不再弹出悬停子菜单。可在底部点击或用方向键直接切档；拖动时预览档位，松手后再切换。支持 Orchestrator 时也会显示对应的胶囊。右键滑条可调整动画、刻度和样式。关闭时继续使用原来的悬停子菜单。

## 用量统计

侧栏统计页底部的可选区块。

☑ **Token 活动**：显示今日、本周、本月和累计用量，以及最近一年的活动图，可在“每日”（一格一天）和“每周”（一格一周）之间切换，颜色越深用量越多；侧栏较窄时只保留最近的若干周。鼠标停在汇总数字或格子上可查看请求数以及非缓存输入、缓存读取、缓存写入和输出四项构成。

☑ **按模型统计用量**：用堆叠柱状图按模型系列显示用量，可切换日（一页 14 天）、周（一页 12 周）、月（一页 12 个月），用 ‹ › 翻到更早的时段。下方列出这一页里每个模型系列的用量和占比；默认去掉思考档位后缀按模型系列归并（档位拆分与四项构成在悬停提示里查看）。

## 启动面板

仅桌面 App；IDE 版（`agy-capsule-ide`）不支持。默认关闭，在侧栏「设置 → 启动面板」开启。

新对话页的输入框上方显示一张卡片：问候语、各额度池的 5 小时与每周剩余、今日 / 本周用量与本周缓存命中，按周 / 月 / 全部切换的模型占比，以及近一年的 Token 活动图。额度条上的刻度是「按时间匀速用完」时应剩的位置：刻度落在色条内（显示为缺口）表示用得比匀速慢，落在色条外（显示为同色竖线）表示用得快。可上传一张壁纸（常见图片格式均可，上传时自动缩到最长边 1600 像素并存为 WebP，保留透明背景；GIF 动图只取第一帧），卡片配色从壁纸中提取；可选「左图右文」或「图片作背景」（图铺满整张卡片，文字叠在上面；卡片太窄时左图右文也会自动改用这种）。问候语可自定义，用 `|` 分隔多条按天轮换，支持 `{时段}` `{星期}` `{日期}`。卡片显示时会隐藏 Antigravity 原有的 Logo 和问候语；窗口太矮放不下时卡片自动隐藏，原有内容恢复。

## 输入框桌宠

仅桌面 App；IDE 版不支持。默认关闭，在侧栏「设置 → 输入框桌宠」开启。

一只侧身的像素小猫（Gemini 娘变成的蓝紫色猫，红金异色瞳）站在主输入框右上角的边上，跟着当前对话变化：空闲时眨眼，AI 回复时冒星星，完成时开心跳一下，出错时皱眉冒汗，闲置 10 分钟后睡着。鼠标停留显示状态，点它会跳一下并冒出爱心，不会触发任何操作。可调大小；也可以换成自己的图片，每个状态一张，GIF、APNG、WebP 动图会直接播放。

## 语言和外观

☑ **设置语言**：English、简体中文、繁體中文。决定设置界面使用的语言。

☑ **显示语言**：English、简体中文、繁體中文。决定面板显示使用的语言。（两项语言设置只影响 agy-capsule 自己的界面，不会翻译 Antigravity 本身。）

☑ **面板高度**：自然高度下各面板按内容决定，对齐高度让所有面板等高。

☑ **面板间距**：紧凑、标准、舒展。

☑ **面板大小写**：全小写、首字母大写。

☑ **额度图形**：圆圈、长条。

☑ **缓存图形**：图标、圆环、进度条。选择圆环或进度条后，面板的 Cache 行会随距上一轮的时间线性增长，依次变黄、变红，变红后保持满状态。

☑ **重置倒计时**：紧凑、本地化样式。

### Antigravity 汉化补丁

如果想把 Antigravity 本身切成中文，下面两套第三方补丁选一套即可。已在 **Windows + Antigravity 2.34.0** 上分别实测，agy-capsule 的侧栏和底栏都能保留自己的语言设置。

- **优先推荐**：[Antigravity-Chinese-Localization v2.34.0](https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization/releases/tag/v2.34.0)。
- **也已实测兼容**：[antigravity2-cn（提交 `f7a0c4e`）](https://github.com/qqxpee/antigravity2-cn/tree/f7a0c4ebe088917bdc5121ac9b3bbad1c89b6059)。

遇到共装问题，欢迎到 [GitHub Issues](https://github.com/Lumidarin/agy-capsule/issues) 反馈。请附上 Antigravity、agy-capsule 和汉化补丁的版本，以及出问题的位置，方便我们复现并跟进适配。

## 设置

在对话顶部 **… → Extensions → agy-capsule** 打开侧栏，顶部可切换「统计」「设置」和「模型」。

设置页顶部显示已安装版本、默认开启的**「更新提醒」**和**「检查更新」**按钮。关闭提醒后不再后台检查，但仍可手动检查。发现新版本时，卡片会显示「当前版本 → 新版本」；点**「更新」**即可下载、校验并自动重载，保留设置，无需重启 Antigravity。也可以点「版本说明」查看 GitHub 发布页，或点 × 收起。更新失败时，卡片会显示原因，并提供重试、手动更新和复制诊断信息。也可以点「复制 AI 提示词」，把更新步骤和诊断信息一起发给 AI。

设置保存在 <code>~/.gemini/config/agy-capsule/settings.json</code>（Windows 为 <code>%USERPROFILE%\.gemini\config\agy-capsule\settings.json</code>），更新和卸载插件都不会覆盖；旧版本留下的文件缺少新选项时自动使用默认值。

## 安装

### Windows

请按 [Windows 安装指南](./docs/windows-install.md#中文) 安装，里面包含下载、安装、底栏胶囊设置、更新、卸载和排查的全部步骤。

想让 AI 代装的话，把这句话发给 Antigravity：

```text
请按 https://github.com/Lumidarin/agy-capsule/blob/main/docs/windows-install.md 帮我安装 agy-capsule。
```

### macOS

请按 [macOS 安装指南](./docs/macos-install.md#中文) 安装，里面包含下载、安装、底栏胶囊设置、更新、卸载和排查的全部步骤。

不熟悉终端的话，把这句话发给 Antigravity，让它替你装：

```text
请按 https://github.com/Lumidarin/agy-capsule/blob/main/docs/macos-install.md 帮我安装 agy-capsule。
```

### Linux

请按 [Linux 安装指南](./docs/linux-install.md#中文) 安装，里面包含下载、安装、底栏胶囊设置、更新、卸载和排查的全部步骤。

想让 AI 代装的话，把这句话发给 Antigravity：

```text
请按 https://github.com/Lumidarin/agy-capsule/blob/main/docs/linux-install.md 帮我安装 agy-capsule。
```

### 常见问题

> **客户端更新后胶囊消失，需要重新更新 agy-capsule 吗？**
> **不需要。** Windows 上，Antigravity 自动更新后可能沿用带 `--remote-debugging-port=0` 的开始菜单快捷方式。只有重启时没带调试参数，底栏胶囊才会因为调试端口没开而消失，侧栏统计不受影响。只需**完全退出 Antigravity 再从带参数的快捷方式（或 macOS 的启动图标）重新打开**即可恢复。如果之前已启用过底栏胶囊，插件会自动识别这一场景：在侧栏顶部提示「无需更新插件」（Windows 还会自动检测快捷方式参数是否被更新清除，支持一键补回），并可在设置中开启/关闭每次异常启动弹一次系统提醒（默认开启）。

## 数据口径

- **生成速度** = 总输出 ÷（TTFT + 流式耗时），包含等待首 token 的时间。
- **最近请求**只看最近一次模型请求，不是整轮；缺失的数据显示 `—`。
- **本轮统计**从你最近一条消息开始累计，耗时包含排队、等待和工具执行。
- **缓存过期提醒仅供参考**：缓存状态（默认 3 分钟变黄 / 4 分钟过期，可在设置中调整）系根据距上一轮对话的时间间隔本地估算，实际命中情况以服务端为准。
- **首字等待提醒**结合请求记录的 TTFT 与本地步骤时间估算。实时计时可从消息开始处理或上一步结束时算起，不使用消息入队的时间。等待原因未知；下一条消息开始处理后重新统计。
- **用量统计**：把当前产品目录的本机对话数据库里每次模型请求记录的非缓存输入、缓存读取、缓存写入和输出相加。合计包含缓存读取（长对话中占比通常很高，与额度消耗无直接换算），不等于账单；仅统计当前产品目录且不含已删除的对话（删除对话后累计数字会相应回落），同一个响应出现在多个对话文件里时只算一次。日期按本机时区划分，每周从周一开始。鼠标悬停汇总数字与活动图格子可查看四项构成。只有开启任一用量统计选项并打开侧栏统计页时才按需增量读取：对闲置闭库且无非空 `-wal` 的文件以 `immutable=1` 打开避免残留 `-wal` / `-shm`，对活跃或近期修改过的库改走普通只读并在读前 / 读后核对 `.db` / `-wal` 文件指纹（读取期间发生写入则丢弃本轮、下轮重读）；结果只留在内存里，不写文件、不上传。按模型统计优先取显示名称（缺失时回退响应模型名，再没有则归为“未知模型”），默认去掉思考档位后缀按模型系列归并（档位拆分见悬停提示）；模型系列多于 6 个时，累计用量最少的合并为“其他模型”。

<details>
<summary>详细说明</summary>

**最近请求**

- 速度的分子是总输出，等于回复（含工具调用指令）加思考。计时不全或分母为零时，不计算速度。
- TTFT 和流式耗时都取自 Antigravity 的记录，请求耗时是两者之和，不含工具执行。TTFT 的计时起点和首 token 的判定边界尚未确认，不能当作纯 prefill 耗时。

**本轮统计**

- 从最近一条已发送的用户消息开始，包含排队时间；新消息重新累计。
- 耗时用首尾时间相减，包含等待和工具；运行中本地计时，结束后固定，取消且缺少明确时间则显示未知。
- 请求数包含已记录的重试，不含纯预检和注入回复，不保证覆盖未记录的后端调用。

</details>

## 开发测试

在仓库根目录运行 Node 测试，无需安装 Playwright：

```sh
node --test "test/*.test.mjs"
```

浏览器回归是可选的。装好 Playwright 和 Chromium 后，可单独运行 `node test/browser-regressions.mjs`。

### 设置页 UI 规范

在 `agy-capsule/sidecars/agy_capsule/sidebar_ui.mjs` 中新增或调整设置项时，统一遵循以下约定：

- **分组标题（`.settings-scope`）**：简单分组直接使用 `<div class="settings-scope" data-settings-scope="..." data-i18n="..."></div>`；需要整组说明时加上 `.metric-setting`，内部包一层 `<div class="setting-head" tabindex="0" aria-describedby="help-...">`，再配 `.setting-help-dot` 与 `.metric-help`。
- **问号图标与悬停提示（`.setting-help-dot` + `.metric-help`）**：不要把大段解释文字直接铺在卡片内部。需说明的卡片或分组统一在容器上加 `.metric-setting`，在 `.setting-head` 内放置 `<span class="setting-help-dot" aria-hidden="true">?</span>`，并在 `.setting-head` 同级紧随其后放置 `<div class="metric-help" id="help-..." role="tooltip" data-i18n="..."></div>`（`aria-describedby` 指向该 `id`）。悬停 `.setting-head` 或键盘聚焦时自动浮现，支持 `Escape` 临时关闭。
- **选项卡片与预览**：开关/选择器使用 `.setting-card` 与 `data-setting-card="<key>"`；分段/色板按钮尽量复用 `data-pick-setting="<key>"` + `data-pick-value="<val>"` 统一走 `saveSettings`；有实时预览的卡片将预览区放在卡片底部（`aria-hidden="true"`）并随 `syncSettingsUi` 同步状态。
- **多语言与校验**：所有可见文案（含 tooltip 与预览示例）均需在 `ui.mjs` 的 `en`、`zh-CN`、`zh-TW` 三套词典中补齐；配置项需在 `settings.mjs` 的 `DEFAULT_SETTINGS` 与 `choices` / `numericRanges` 中登记校验。

## 其他场景

- **子 Agent 对话**：打开子 Agent 对话时，底部除额度胶囊外具备完整的底栏功能（模型为只读，本轮统计按最近一次执行计算）。缺少对应记录时隐藏该胶囊；父对话的模型和数据不会被拿来补位。
- **云端项目**：云端项目对话目前已能显示底栏胶囊（上下文、生成速度、最近请求等），但 Antigravity 宿主暂未在云端项目窗口中提供插件侧栏。插件设置仍与本地窗口共用，可在本地项目侧栏里修改。
- **Antigravity CLI（`agy`）**：如果你也在终端里使用 `agy`，可以搭配姐妹项目 **[agy-capsule-cli](https://github.com/Lumidarin/agy-capsule-cli)** —— 面向 Antigravity CLI 的可定制 statusline，支持自由开关与配色，并提供[在线配置器](https://lumidarin.github.io/agy-capsule-cli/)。

## 下一站

以下是以后可能会做的方向，不保证排期：

- **WSL 与 SSH 远程窗口**：支持在 WSL 和 SSH 远程窗口中显示胶囊。

## 贡献

欢迎提 Issue 和 PR，详见[贡献指南](./CONTRIBUTING.md#中文)。

## 声明

1. **参考 @z21100644 ([PR #1](https://github.com/Lumidarin/agy-capsule/pull/1))**：感谢提供的多语言、部分面板视觉、点击固定面板、当前模型高亮、生成指标与速度动效、统一的 `K` / `M` token 数值格式、Cache 与配额悬浮说明、上下文过载提醒、请求错误分类，以及隐藏不存在的配额窗口等思路。工程上也参考了其样式隔离、SQLite 读取缓存、CDP 增量推送、安装维护和 Sidecar 自动重载，并按本项目结构重新实现。未引入七类上下文估算与附件扫描。本版另行设计了设置语言与显示语言分离、独立外观控制、请求失败胶囊、新底栏的折叠优先级、本轮统计及 Sidebar 交互。
2. **参考 @Krwaby123 ([PR #2](https://github.com/Lumidarin/agy-capsule/pull/2))**：感谢报告网页翻译插件导致的配额面板溢出，并提出统一列对齐、让列宽适应长译文的修复思路。本版采用了不同的跨分组网格实现，并将百分比和倒计时标记为不翻译（可通过设置改为中文）。
3. **参考 [antigravity-Codex-Claude-effort-slider](https://github.com/LLYSH-HANNARI/antigravity-Codex-Claude-effort-slider)**：感谢提供从 Antigravity 模型按钮的 React 组件树读取宿主模型选项并一次提交模型与档位的思路。本版通过 CDP 渲染器重新实现，适配 Antigravity 2.33 与新对话页面，并补充了悬停二级强度菜单、强度继承与自定义模型列表等交互。
   可选的思考强度滑条经原作者许可移植了原版的星尘、点阵和滑块动效；模型切换仍用本项目的接口。见[第三方许可](agy-capsule/THIRD-PARTY-NOTICES.md)。
4. **参考 [wycocoyu/agy-context-dashboard](https://github.com/wycocoyu/agy-context-dashboard)（MIT）**：用量统计的每日 / 每周活动图和按模型统计用量的思路来自该项目的用量窗口，并按本项目结构重新实现：直接读取本机对话数据库，不调用本地接口，也不另存账本。

## License

[MIT](./LICENSE)
