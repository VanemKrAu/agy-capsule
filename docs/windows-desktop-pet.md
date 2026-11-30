# Windows 桌宠原型

1. 在仓库根目录运行 `update.bat`。如果之前没安装过，运行 `install.bat`，并在 Antigravity 的插件界面启用 agy-capsule。
2. 在 Antigravity 桌面端打开一个项目和一条对话。在 agy-capsule 侧栏的 **设置 → 输入框桌宠** 分组里打开 **桌宠（Windows）**。只有 Windows 桌面 App 显示这个开关。桌宠会出现在主显示器，拖住桌宠可以移动。窗口跟随 Windows 的浅色 / 深色应用主题。
3. 鼠标移到桌宠上会出现一排图标按钮（新建对话、打开对话、跟随当前对话、隐藏），气泡显示正在跟随的话题和状态。点击桌宠或「新建对话」图标展开输入框，确认显示的项目 ID，输入第一条消息并点 **新建对话**。多行输入支持 Ctrl+Enter 发送。若看不到项目 ID，先在项目内打开侧栏。如果宿主版本仍未提供项目 ID，可以在 `~/.gemini/config/config.json` 的 `sidecars["agy-capsule/agy_capsule"].projectId` 设置固定项目 ID，然后重启 Antigravity。
4. 切到其他软件或最小化 Antigravity，观察「排队中 → 正在工作 → 已完成」，然后点 **打开对话**。打开具体会话使用现有的桌面调试连接。在已有对话中打开桌宠时，它先跟随选中的对话。从桌宠发起新话题后，它会继续跟踪刚创建的会话，点 **跟随当前对话** 可切回来。
5. **隐藏** 会关闭桌宠并关掉设置。退出 Antigravity 后悬浮窗也应一起退出。

原型一次显示一条会话的总体状态。Windows 原生窗口、新建对话返回值和最小化后唤回会话都需要用实际的 Antigravity 桌面端验证。

## Gemini · Argon

Windows 桌宠默认是正常动漫身材比例的 Gemini 半身像，坐在笔记本电脑前。输入框里的像素猫不变。

[打开动作预览页](pet-preview/index.html)：在本地浏览器打开即可，不需要启动 Antigravity。每种动作都可以暂停、逐帧查看，也可以打开「对照待机」检查人物大小和桌沿位置。

![Gemini 桌宠动作预览](../assets/readme/gemini-pet.gif)

| 触发时机 | 动作 |
| --- | --- |
| 空闲启动、待机 | 挥手，然后呼吸、眨眼 |
| 待机时靠近或拖动 | 播放托腮 01–04，停在 04，不追着鼠标转；移远恢复待机。忙时拖动只移动窗口。 |
| 排队或中断 | 抬手托腮等待 |
| 工作中 | 看着屏幕交替打字 |
| 完成 | 坐着后仰，一手拉住另一侧手肘伸懒腰，然后检查结果 |
| 出错 | 停下、扶额 |

素材为 `pet-assets/gemini-argon-v2.png`：Pets v2 透明图集，8 列 × 11 行，每格 192 × 208，显示为 144 × 156 逻辑像素。前九行动作按标准时序播放，后两行保留标准方向格；待机互动复用托腮动作的前四帧。换同规格的 PNG 后，关闭再打开桌宠即可加载。关闭 Windows 的动画效果时只显示状态静帧。

## 旧版逐帧素材

没有 v2 图集时，仍加载输入框桌宠同款的像素角色。旧版素材由 `scripts/render-pet-assets.py` 从 `input_pet.mjs` 导出（运行方式见脚本开头）。逐帧替换规则如下；旧版画师说明见 [桌宠美术需求](./pet-art-brief.md)。

素材放在安装目录的 `agy-capsule/sidecars/agy_capsule/pet-assets/`。也可以放到分支里的同名目录，再运行 `update.bat`。放好后关闭并重新启用桌宠。

- 使用透明 PNG，建议 160 × 160 像素。每帧使用相同画布和锚点，显示区域为 80 × 80 逻辑像素。
- 静帧命名为 `idle.png`、`running.png` 等。动画按 `running-01.png`、`running-02.png` 的顺序加载，约 12 FPS。
- 可用的状态是 `idle`、`unknown`、`queued`、`running`、`completed`、`failed`、`interrupted`。运行和排队动画循环，结束状态播放一遍后停住，空闲和等待状态使用静帧。
- 状态没有素材时用 `idle.png`。两者都没有时显示内置棱镜。
