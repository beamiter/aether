# Aether 工作区使用说明

这次改动参考 Anvil、Ember、Frost 和 Forge 的桌面工作区。Aether 继续使用 Tauri、WebKitGTK、原有 PTY 和共享的 jterm_core。下文记录当前实现及差异，便于按同一组操作核对。

## 打开与恢复

- 第一次打开时，若 PATH 中有 jsh 且没有指定本地 Shell，自动进入 Unified。找不到 jsh 或已保存其他 Shell 路径时，进入普通 Shell。
- 上次有已保存的布局时，选择 **Restore shell tabs** 或对应的工作区恢复操作。Aether 不会自动重放旧命令或接管 SSH 输入。
- 在 **Settings → On startup** 选择启动视图，也可以保留欢迎页。**New tab · Ctrl+Shift+T** 可独立指定 Shell、Block、Unified 或 Chat，同时适用于加号按钮。默认的 **Follow startup** 沿用启动偏好，选择欢迎页时新标签使用普通 Shell。普通标签使用已保存的自定义 Shell。Block、Unified 和 Chat 使用 jsh，找不到 jsh 时回退到普通 Shell。
- 临时指定模式时，按 `Ctrl+Shift+P` 搜索 **New Shell tab**、**New Block tab**、**New Unified tab** 或 **New Chat tab**。五端都可用这四个动作新建本地标签，原会话和默认模式保持不变。Aether 侧栏的 **New session** 也有相同选项。安全模式或缺少 jsh 时，Aether 会禁用后三项并说明原因。顶部模式按钮仍切换当前终端的视图。
- `--mode shell` 单次启动普通终端，不改动新标签页偏好。`--mode block`、`--mode unified` 与 `--mode chat` 显式请求 jsh。临时覆盖偏好可用 `AETHER_STARTUP=terminal`、`block`、`unified`、`chat` 或 `welcome`。启动参数优先。使用 `--safe-mode` 可进入隔离的普通 Shell。
- `AETHER_AGENT_WORKSPACE=0` 关闭本次启动的会话侧栏自动发现，仍可手动打开工具。设置中的 **Agent Workspace** 控制日常显示。
- 用户安装和 Debian 包都提供 `aether` 命令。支持桌面快捷操作的启动器可右键选择新窗口、连续视图、终端对话视图或安全模式。连续视图和终端对话视图需要 jsh。
- 切换到本次更新前的分组版本时，Unified 会以 Block 打开。回到新版后，同一分屏会恢复连续视图。新版只在额外的显示偏好中记录视图 ID，不重复保存命令或目录。Vim 集成和本地伙伴偏好保存在私有的 `$XDG_CONFIG_HOME/aether/workbench.json`，旧版仍能读取原有外观、字体、回滚行数和 Shell 设置。

### 直接打开项目

在项目目录运行 `aether --ide`，或传入目录、已有文件、父目录已存在的新文件。以短横线开头的路径可用 `aether --ide -- ./-name`。该入口单独使用。目录会打开快速文件选择器。重载窗口会重新连接原有编辑进程，保留未保存的缓冲区。直接启动编辑器无需先打开终端。

在 **Settings** 勾选 **Open interactive vim in Vim9 Workbench** 后，新开的本地交互式 Shell 可以将支持的 `vim 文件` 调用交给工作台。原 Shell 会等待 Vim 退出并收到它的退出码。`vim --version` 等不适用的调用仍在终端运行。默认关闭此选项，远程终端、安全模式和 `--execute` 不使用这个转接。

在编辑区按 `Ctrl+Shift+P` 快速找文件，`Ctrl+Shift+G` 跳转，`Ctrl+Shift+F` 搜索项目，`Ctrl+Shift+B` 定位构建命令。`F5` 只执行当前可见的构建命令，未显示时先打开输入框。**Save all & build** 会在所有缓冲区写入成功后构建。`F8` 和 `Shift+F8` 在诊断之间移动。`Ctrl+S` 保存，`Ctrl+Shift+S` 全部保存，`Ctrl+Shift+PageUp/PageDown` 切换缓冲区，`Alt+←/→` 浏览跳转记录。关闭窗口时，隐藏在其他工具后面的未保存编辑器也会触发提醒。

### 从编辑区使用 Vimrc v15 快速导航

在 Vim9 编辑区按 `Ctrl+Shift+P`，输入 `%test` 切换到其他已命名的本地缓冲区，或输入 `=warning` 查找当前文件的诊断。启用对应的 Simple 动作后，Aether 会在本地会话中显示最多 8 条匹配项。缓冲区名旁的 `[+]` 表示有未保存的修改。

用 `↑`、`↓` 或 `Ctrl+P`、`Ctrl+N` 选择结果，按回车或单击打开。`Page Up`、`Page Down` 按列表可见高度翻页，`Ctrl+Home`、`Ctrl+End` 跳到首尾可用项。回到 Vim 后按 `Ctrl+O` 可返回原位置。如果结果出现前就按了回车，请先查看列表，再按一次确认。已失效的结果会在原位变灰，编辑查询可重新搜索。最后一行 **Open Vim picker** 会将原查询带入 Vim，方便继续筛选或查看其他文件的问题。

Vim 开启 Simple 直接查询后，在编辑区按 `Ctrl+Shift+P`，输入 `@main` 并回车，Vim 的符号列表会带着 `main` 打开。只输入前缀也可以打开对应的选择器，具体功能由已启用的插件提供。

| 输入 | 打开的选择器 | 输入 | 打开的选择器 |
| --- | --- | --- | --- |
| `@main` | 文件符号 | `#Parser` | 工作区符号 |
| `!超时` | 项目全文搜索 | `=warning` | 问题和诊断 |
| `~main` | 跨标签页窗口 | `%test` | 已打开的缓冲区 |
| `^FIXME` | 代码待办 | `,src` | 最近编辑位置 |
| `;error` | 任务输出 | `*test` | 关联文件 |

查询最多 256 个字符，含前缀。查找以特殊字符开头的文件时，在前面加 `./`，例如 `./@main`。文件位置 `src/main.rs:42:8`、当前文件行号 `:42` 和命令筛选 `>simplegit` 仍可用。若 Vim 的窗口、缓冲区、内容或光标位置发生变化，请刷新列表后重新选择。

## 使用工作区

| 目标 | 操作 |
| --- | --- |
| 调整空间 | 拖动左右分隔条，或聚焦后用方向键调整。按住 Shift 加大步长，Enter 或双击复位。窄窗口使用浮层，放大后恢复原宽度。 |
| 整理终端 | 右键标签或在标签上按 Shift+F10，可置顶、标记、移动或隐藏标题。选中标签还能重命名、复制或关闭。 |
| 拖动标签和分屏 | 拖动标签在同类置顶状态内排序。拖住分屏手柄悬停在另一个标签上可预览布局，落到目标边缘后再拆分。Esc 取消。隐藏标题的标签不能合并到公开标签。 |
| 选择主题 | 在 **Appearance** 预览提示符、16 个 ANSI 色块和前景背景对比度。点 **Apply theme** 才会更改终端和界面的深浅配色。 |
| 自定义主题 | 点 **Customize…**，用色块或六位十六进制色值调整前景、背景、光标及 ANSI 配色。**Save copy** 另存为新的 TOML 文件，仍处于预览状态。重名时保留编辑和撤销记录，改名后可重试。安全模式关闭保存入口。 |
| 撤销配色修改 | **Reset colors** 恢复起始色板。关闭编辑器前，**Undo**（`Ctrl+Z`）和 **Redo**（`Ctrl+Shift+Z` 或 `Ctrl+Y`）可回退和重做最近 64 步，包括重置和未输完的色值。在主题名称框中，快捷键只编辑名称。 |
| 保存终端和伙伴偏好 | 使用输入法时，先确认文字再保存主题副本或偏好。**Appearance** 打开期间，应用或刷新主题会保留已修改的偏好，未改动的字段可随之更新。**Save settings** 只保存点击时的偏好，预览的主题仍需单独应用。等待期间的新修改需再次保存。重新打开时会载入已保存的设置和已应用的主题。 |
| 浏览文件 | 左侧 Files 优先保留已打开的项目。首次从普通本地终端打开时可直接查看当前目录。双击或按 Enter 打开目录或预览可读文本。 |
| 查找文件内容 | 在 Files 文本预览中按 `Ctrl+F` 查找当前快照，支持区分大小写和整词。用 `F3` 和 `Shift+F3` 浏览前 4,096 处匹配。按 `Ctrl+G` 输入行号或 `12:5` 跳到第 12 行第 5 列，列按 Unicode 码点计数。在查找框按 Esc 返回上次跳转位置。查找 SSH 和 Docker 快照时无需重新读取远端文件。 |
| 查找会话 | 左栏可叠加项目、类型、归档、置顶、运行中和待处理筛选，也支持 `provider:codex` 等查询。输入法确认文字后才会送到本地服务检索。按 Enter 打开首个可用结果，按 ↓ 进入列表。每页 32 条，`Page Up`、`Page Down` 在当前页内按可见高度移动。同名会话以窗口内编号区分。 |
| 管理会话 | 使用会话旁的省略号或右键重命名、置顶、归档或还原。操作写入共享本地工作区。正在运行或当前已连接的会话不能直接归档。 |
| 连接 CLI | 选择具体条目连接。先断开已有输入视图再切换。工作区输入框中按 Ctrl+] 断开，宿主仍保留运行中的程序。 |
| 编写 API 消息 | 点击加号新建 API conversation。草稿自动存入本地共享工作区，也可手动保存。发生并发冲突时可核对两个版本。Earlier messages、Newer messages 和 Latest 用来翻页。 |
| 创建任务 | 加号菜单中的 Native task 打开任务表单。创建并启动、跟进、验证和验收保留各自的确认步骤。 |
| 查看队列 | Task queue 可按状态和多个关键词筛选任务与依赖。在搜索框按 Enter 打开首个可用结果。用 ↑、↓ 或 `Ctrl+P`、`Ctrl+N` 选任务，按 Enter 打开。`Page Up`、`Page Down` 翻页，`Ctrl+Home`、`Ctrl+End` 跳到首尾。按 Esc 返回搜索框，再按一次清除筛选。Show current task 清除筛选并定位当前任务。筛选依赖项或刷新列表会保留已选项。 |
| 找回命令 | 历史默认保留重复执行记录。按 `Ctrl+D` 限定当前目录，`Ctrl+O` 切换成功或失败，`Ctrl+U` 在筛选后按命令和目录去重。最多读取最近 4 MiB 内的 2,000 条记录。 |
| 浏览工作流 | 在搜索框按 Enter 预览工作流，松开后在参数框再次按 Enter 将结果插入原提示符。历史与工作流均可用 `Ctrl+N`、`Ctrl+P`、`Ctrl+Home`、`Ctrl+End` 浏览结果。在工作流列表和侧栏按 Page Up、Page Down 可按可见高度翻页，按 `Ctrl+F` 返回搜索框。 |
| 查找笔记本 | 在 Notebook 按 `Ctrl+F` 查找源文本。Case 区分大小写，Word 匹配整词。搜索框中按 `Page Up`、`Page Down` 跨匹配段落或代码单元跳转，按 `Ctrl+Home`、`Ctrl+End` 到首尾匹配。位置显示段内或单元内行号。清空搜索后可用 `F3` 逐个浏览代码单元。这些操作不会运行代码。 |
| 切换工具 | 左侧图标栏提供终端、文件、对话、历史搜索、远程桌面、Vim9、笔记本等入口。中心工具左上角的 Terminal 返回原终端。 |

### 区分标签与查看 Git 差异

按 `Ctrl+Alt+P` 切回最近用过的标签。想留在当前标签内，可按 `Ctrl+Alt+PageDown` 或 `Ctrl+Alt+PageUp` 按布局顺序循环切换窗格，按 `Ctrl+Shift+Alt+P` 切回最近用过的窗格。切换会跳过不可用的窗格。也可在命令面板输入“下一个窗格”“上一个窗格”或“最近窗格”。这三个操作分别支持通过 `pane:next`、`pane:prev` 和 `pane:recent` 改键。

按 `Ctrl+Shift+L` 查找终端。在弹窗内按 `Ctrl+Tab` 可在 **Tabs** 和 **Panes** 间切换，保留筛选词。只有一个分屏标签时会直接列出窗格。也可在命令面板输入“查找窗格”直接打开 **Panes**。按 `Ctrl+F` 选中搜索词，按 Enter 切换到所选窗格，原分屏布局保持不变。

在 **Panes** 中输入 `状态：分屏 -状态：当前` 可查找其他分屏窗格。输入 `类型：本地 目录：「/项目 甲」` 可按窗格自己的目录精确查找，包括后台标签中的非活动窗格。置顶和标记沿用标签设置。隐藏标题后，窗格的原名、目录、模式和本地 Shell 编号都不会参与匹配。

终端标签只在左栏 **Terminals** 中显示。手动命名优先，其次采用活动窗格内程序报告的标题，例如 `jsh: ~/repo/xsoma`。没有标题时显示工作目录，同名标签加序号。可以按标题或目录搜索，按 ↑、↓ 和 Enter 切换，右键打开标签菜单，中键关闭指定标签。拖动标签上下排序，分屏标题拖回左栏可独立成标签。**Local panes** 可单独选择本地窗格。隐藏标题也会隐藏目录、分支和相关搜索结果。

在本地仓库中点击工具栏的分支名，或在命令面板选择 **Git changes**。只读窗口分别列出未暂存、已暂存、未跟踪和冲突文件。选中文件后可查看行号和增删行，使用上下箭头在改动段之间跳转。**Wrap** 控制长行换行，按 Esc 返回终端。普通 `git diff` 比较工作区和暂存区，不包含未跟踪文件。运行该命令后，如果 jsh 记录为空或分页器使用了屏幕操作，可从底部提示或命令块打开当前变更。这个视图读取当前文件，不能重建历史快照。

未跟踪的文本文件按新增显示。如果本地 `main` 分支已有同路径的普通文件，可点 **Compare with main** 对比两份内容。操作不会暂存、覆盖文件或切换分支。预览不访问远程仓库，跳过子模块和忽略文件。最多列出 512 条变更，未跟踪文件预览上限 256 KiB，补丁上限 512 KiB，最多渲染 5,000 行。

## 键盘与命令块

Shell、Block、Unified 和 Chat 使用同一套终端配色。已完成的命令、普通输出、彩色输出和过滤结果跟随终端字号与行高。调整 **Interface size** 只改变界面控件。切换主题时，原有命令的 ANSI 色号会重新映射，显式 RGB 颜色保留。

Block 底部输入区按终端行高预留空间。默认字号下可显示三行，内容高 72 像素，工具栏单独计算。长命令自动换行时输入区按整行增高，达到上限后跟随光标滚动。清空命令会恢复初始高度。历史区滚动和调整字号时，输入焦点仍在原来的终端。

双击可选取完整的路径与行号、网址、命令参数或中文词段。实时终端支持按住第二次点击，向左或向右按整词扩展；软换行处的同一条路径仍可一起选中。前台程序接管鼠标时可按住 Shift 本地选择，Alt 拖动仍为矩形选择。

Codex CLI 在主屏内运行时（例如 `codex --no-alt-screen`），向上滚动或按 Page Up 即可查看历史。直接拖动可跨行选择，双击可选中完整路径，按住 Alt 拖动可矩形框选。Ctrl+Shift+C 复制当前选区并保留阅读位置。换页或切换会话时清除旧选区。用 Page Down 或 **Live** 返回实时画面。

用 `JTERM_AGENT_SCROLLBACK=1 aether` 启动后，本地交互式 Shell 通过 PATH 找到的 `codex` 会自动补上一次 `--no-alt-screen`。直接启动也可用 `JTERM_AGENT_SCROLLBACK=1 aether -e codex resume --last`。已有选项不会重复添加，`--` 后的同名提示词原样保留。未设置或设为 `0` 时沿用 Codex 自己的屏幕偏好。安全模式、SSH、Workspace 后台会话和 Codex IDE 的 app-server 保持原有启动方式。

启动本地 jsh 时可以先输入第一行。键盘、粘贴和 **Send line** 都会等待行编辑器进入原始模式。启动脚本自身需要读取终端时，等待上限为启动后 5 秒。首个中断组合键可以直接送达。等待期间释放终端控制权后，旧按键会被拒绝。

打开 **Shortcuts** 可查找动作名和当前快捷键。`--check-config`、`--doctor` 和备份恢复都会校验动作名与保留的粘贴键。实时重载会跳过错误条目，恢复无效备份时会保留原配置。[动作别名表](../README.md#shortcut-overrides) 列出了命令面板、AI 对话、历史、工作流及折叠操作的兼容写法。

点 **Find by key** 后按组合键可查当前归属。用 ↑、↓ 或 `Ctrl+P`、`Ctrl+N` 浏览结果，Page Up、Page Down 翻页，`Ctrl+F` 返回筛选框。按 Enter 或点 **Configure**，选择当前键、默认键，或用 **Record key** 录入新组合。预览会提示哪个动作将失去该键。勾选 **Unbind** 可生成解绑条目。若重载时绑定已变更，需重新选键。Esc 取消录制或返回列表。

**Copy entry** 只复制一行 TOML。将它粘贴到面板所示的 `keybindings.toml` 中，替换同一按键的旧条目（包括别名），保存后自动重载。

按 `Ctrl+Shift+P` 打开命令面板，按 `Esc` 退出。直接输入会匹配操作、快捷键和可见的标签标题。按 ↓ 或 `Ctrl+N` 进入结果列表，用 ↑、↓ 或 `Ctrl+P`、`Ctrl+N` 浏览，在首行按 ↑ 返回搜索框。`Page Up`、`Page Down` 按可见高度翻页，`Ctrl+Home`、`Ctrl+End` 跳到首尾。按 Enter 执行所选操作。也可点击类别或输入下列前缀。

| 输入示例 | 打开的范围 |
| --- | --- |
| `> split` | 内置操作 |
| `# jsh` | 当前打开的标签 |
| `@ cargo test` | 可写 jsh 提示符对应的命令历史 |
| `: build` | 工作流模板 |
| `? provider:codex` | 共享工作区会话 |
| `/ readme` | Files 当前目录已载入的条目 |
| `! error` | 跨本地 jsh 分屏搜索命令与输出 |
| `= 汇总当前修改` | 填入 Shell Agent 草稿，等待手动发送 |

使用顶部 Shell、Block、Unified、Chat 切换同一终端。Block 紧凑显示命令和输出，Unified 连续滚动长输出，Chat 分行展示。各视图共用真实 Shell 编辑器，前台程序接管键盘时会展开终端。命令卡片只使用已确认的有限记录，更多历史可从命令历史或终端回滚查找。

在可写的 jsh 提示符按 `Ctrl+Shift+H` 打开命令历史。输入 `命令：git 目录：“项目 甲” 状态：失败，中断` 可找出目录包含“项目 甲”、命令含有 git 且执行失败或中断的记录。命令片段忽略大小写，目录片段区分大小写。状态还支持“成功”和“挂起”。可用 `退出码：1，2` 匹配任一退出码，或用 `-退出码：0` 排除成功记录。最多组合 16 个筛选条件，先筛选再去重。以 `-- ` 开头可将后面的内容作为普通文本模糊查找。

在命令历史中按 `Ctrl+F` 选中查询词，按 Page Up 或 Page Down 在本页内按可见高度移动，按 `Alt+PageUp` 或 `Alt+PageDown` 换页。按 Enter 将选中的命令填入原提示符，确认后再次按 Enter 执行。

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl+\`、`Ctrl+Alt+B` | 显示或隐藏侧栏、展开或收起侧栏的 Terminals 列表 |
| `Ctrl+Shift+O`、`Ctrl+Shift+R` | 设置、重载键盘快捷键 |
| `Ctrl+Shift+T`、`Ctrl+Shift+W`、`Ctrl+Shift+L` | 新建标签、关闭当前终端、查找终端。要连同所有分屏关闭一个标签，请使用工具栏的关闭按钮。 |
| `Ctrl+Shift+E`、`Ctrl+Shift+D` | 左右、上下分屏 |
| `Ctrl+Alt` 加方向键或 H/J/K/L | 移动分屏焦点，加 Shift 调整分隔位置 |
| `Ctrl+Shift+Z`、`Ctrl+Shift+Enter` | 最大化当前分屏或还原 |
| `Ctrl+Shift+H`、`Ctrl+Shift+M` | 命令历史、工作流 |
| `Ctrl+Shift+F`、`Ctrl+Shift+G` | 查找终端回滚、查找命令块 |
| 回滚视图中的 `Ctrl+F` | 将手动选中的单行文本填入搜索框，保留大小写选项，按 Enter 开始查找。限 128 个 UTF-8 字节。当前匹配仍被选中时会返回原查询并保留正则选项和位置。用 **Use selection** 可把该匹配改作普通文本查找。 |
| 回滚查询框中的 ↑、↓ | 召回查询和大小写、正则选项，按 Enter 查找 |
| 命令块查询框中的 `Alt+↑`、`Alt+↓` | 连同作用范围、书签、失败等筛选条件召回，↑、↓ 仍定位匹配结果 |
| `Ctrl+Shift+Alt+F` | 搜索本机已打开的非私密 jsh 分屏，每条记录取一个命中，最多 200 条。用 `Ctrl+↑`、`Ctrl+↓` 在有匹配的分屏间循环定位首条结果。F5 刷新时保留仍在结果中的原版本，Enter 定位并选中原文。 |
| `Ctrl+Shift+Space` | Quick Select 提取可见终端及可用的近期输出中的路径、链接和标识符。用 ↑、↓ 或 `Ctrl+P`、`Ctrl+N` 浏览，`Page Up`、`Page Down` 按可见高度翻页，`Ctrl+Home`、`Ctrl+End` 跳到首尾。Enter 复制，Alt+1 至 9 快选，Ctrl+Enter 复制过滤后的列表。 |
| Quick Select 中的 `Ctrl+Shift+A`、`Ctrl+M` | 将当前筛选结果追加到标记中。按 `Ctrl+F` 换一组筛选词继续收集。用 `状态：已标记` 或 `状态：未标记` 筛选。按 `Ctrl+M` 查看全部标记，再按一次恢复原筛选和高亮项。存在隐藏标记时暂停批量复制，查看全部标记后按 `Ctrl+Enter` 逐行复制，或按 `Shift+Enter` 复制 JSON 数组。刷新或关闭后清空标记。 |
| `Alt+Shift+F` | 筛选一条命令的输出行，可用正则、整词、大小写、反选和上下文。Copy lines 只复制筛选结果，Esc 恢复原文。 |
| `Ctrl+↑/↓` | 在空闲提示符或卡片标题间逐条浏览，越过最新命令回到输入区。在选中的标题上输入文字会把首字符带回提示符。 |
| `Ctrl+Shift+N`、`Ctrl+Shift+B` | 定位最早的保留卡片、切换书签 |
| `Ctrl+Shift+A`、`Ctrl+Shift+I` | 全选可见卡片、检查选中的命令 |
| `Ctrl+Shift+Q`、`Ctrl+Alt+Z` | 针对选中命令提问、折叠或展开选中卡片的输出 |
| `Ctrl+Alt+E`、`Ctrl+Alt+X` | 提问分析失败命令、查看纠正建议。没有选中卡片时取最近一次可见失败。 |
| Page Up、Page Down、`Ctrl+Home`、`Ctrl+End` | 在 Block、Unified 或 Chat 的空闲提示符翻阅记录、回到开头或最新命令 |
| `Ctrl+Shift+Alt+C`、`Ctrl+Shift+K` | 复制单条输出、确认清空当前命令卡片。清空后可撤销。 |
| `Ctrl+Shift+S`、`Ctrl+Alt+I` | 远程主机选择器、Vim9 |
| `Ctrl+Shift+Alt+A`、`Ctrl+Shift+Alt+T` | 开关 API 对话、打开任务队列 |
| `Ctrl+Alt+G`、`Ctrl+Shift+Alt+G` | 打开 Shell Agent、查找 CLI 会话 |
| `Ctrl+Enter` | 在 Shell Agent、API 草稿或已确认共享的任务跟进框中提交 |

单击卡片标题选中，Ctrl 单击多选，Shift 单击选择连续范围。右键标题可查看来源、复制、回填或使用其他可用操作。选择 **Live** 返回最新命令。输入法组合期间不会触发发送快捷键。

向下越过最新搜索会恢复原来的输入草稿和匹配选项。两类搜索记录按分屏分开，各自在内存中保留最多 50 条查询，并限制总长度。命令块只记录提交过或打开过匹配项的查询。输入过程中的临时片段、无效表达式和其它终端的查询不会出现在召回列表中。

### 选区查找替换

选中终端或历史文本，也可以跨命令、输出区拖选。按 `Ctrl+Alt+R` 预览选区副本，原始输出保持不变。支持大小写、整词、首处或全部替换。正则捕获组可用 `$1`、`$name`，字面美元符号用 `$$`。选区和结果各限 256 KiB，超限不产生部分结果。

用 `F3` 和 `Shift+F3` 逐处检查。匹配不超过 200 处时，按 `Alt+S` 或点 **Skip change** 可保留当前这处原文，再按一次可重新纳入替换。**Include all** 恢复所有改动。修改输入或匹配选项会重置跳过记录。超过 200 处时，预览高亮前 200 处，复制或回填使用完整替换结果。缩小查找范围即可逐项选择。

`Ctrl+Enter` 复制结果。只有原本空闲的本地 jsh 提示符可以接收 **Insert for editing** 回填，限 16 KiB 内的单行可见文本，提示符或输入版本变动后拒绝回填。多行及远程结果可以复制。

### 连续记录与复查

每个启用命令观察的 Shell 最多保留 64 条实时记录，序列化缓存预算 1 MiB。每条命令最多保留 256 KiB 的 UTF-8 文本。长输出默认显示末尾，可在卡片内向上滚动。超过上限时会提示开头已省略，复制、筛选和搜索使用保留的文本。如果更早的内容仍在终端回滚记录中，可按 `Ctrl+Shift+F` 查找。

启用输出持久化时，每个分屏在 2 MiB 内最多保存最近 8 条记录。命令历史索引、终端回滚和卡片各自保留。**All commands** 菜单可以筛选失败、慢命令和书签。慢命令指前后都观测到且耗时至少 1 秒的命令。中断和暂停保留原始退出码，单独标注。

Unified 时间线上单击跳转，拖动选择连续范围。选两条有文本输出的命令可按时间先后比较。按 Delete 预览移除清单，确认后可以撤销。单个文本区域内拖动按字符选取，跨越多个命令、输出或可见终端时按完整区域选取。`Ctrl+Shift+C` 复制前会重新核对记录。

在命令搜索中按 `Ctrl+P` 打开当次搜索的静态预览。用 `F3` 和 `Shift+F3` 逐次定位，`Home` 和 `End` 跳到首尾。命令与对应的输出各自成组。结果有多组时，`Page Up` 和 `Page Down` 跳到上一组或下一组的首个匹配。焦点在预览文本中时，按回车可在历史中定位当前匹配。

单条实时卡片可选 **Actions → Run again…**，也可在已选标题按 `Ctrl+Enter`。原生对话框列出确切命令，在当前目录和当前 Shell 环境中重跑，默认选中取消。确认前后都要通过提示符、输入版本和记录校验。多行、恢复记录及多选不能走此路径。普通 Enter 仍打开批量复查，回填需要在终端另按 Enter 才运行。

选择一条命令时，**Compare** 会查找同一已知目录中原始命令逐字相同的最近一次运行。较近的一次被筛选隐藏或没有保留文本时，可在命令面板选择 **Compare command output** 查看原因。也可以直接选择两条卡片。展开退出状态可查看命令、目录、来源、版本、恢复标记和有记录的耗时。**Copy comparison** 仅复制差异，**Copy report** 还会包含这些信息和对比范围说明。两者都只处理已捕获的文本。

在比较面板按 `Ctrl+F` 查找当前显示的文本。用 `F3` 或 `Shift+F3` 跳到下一个或上一个匹配。切换到 **Both outputs** 后，先查较早的输出，再查较晚的输出，每栏最多保留 4,096 个匹配。查找与 `F7` 变更导航各自保留位置。搜索框中按 Esc 清空查询并回到输出。

在失败卡片上选择 **Suggest correction** 或按 `Ctrl+Alt+X`。先启用纠错，再请求建议。可以修改草稿，按 Enter 回填编辑。**Review and run once…** 需要在本机确认窗口单独批准。取消保留草稿，确认时会重新检查原命令、目录、提示符和输入版本。本地能给出建议时不会联系模型。只有主动勾选共享选项后，才可在本地证据不足时向配置的模型提供失败命令、目录和输出。

### 运行中的命令

在 Block、Unified 或 Chat 中选择 **Live** 可回到正在运行的程序。对于本地 Linux jsh，确认前台进程后会显示程序名、运行时间和 **Stop**。点击 Stop 时会再次核对当前终端和前台进程，匹配后通过原 PTY 发送一次 Ctrl+C。程序可能自行处理或忽略中断。SSH、全屏应用和无法确认前台进程的命令不提供这个按钮。

### 工作流示例

桌面安装和 Debian 包包含与另外四个终端相同的六个 YAML 示例。直接运行原 Cargo 构建目录内的应用也能读取源码中的示例。用户安装脚本保留已有的同名文件，使用 `--no-desktop` 时只安装程序。

按 `Ctrl+Shift+M` 打开工作流，选择 **Add workflows** 查看配置目录。保存 TOML 或 YAML 后按 **Reload**，搜索条件会保留。同名工作流优先读取用户配置，其次是 `AETHER_WORKFLOW_DIR`、用户和系统数据目录，最后才是源码示例。自定义安装目录未加入 XDG 搜索路径时，可将 `AETHER_WORKFLOW_DIR` 指向安装后的工作流文件夹。

### 并排使用终端和 API 对话

工作区可用宽度达到 980 像素时，首次打开 API 对话默认停靠在右侧。可用标题栏按钮展开或停靠，拖动分隔条单独调整宽度。缩窄窗口时，左侧导航先收起，右侧对话可临时浮在终端上。隐藏面板会保留当前连接和草稿。要释放会话请点击 **Detach conversation**。

启用 Agent Workspace 且窗口有足够空间时，重启可恢复之前打开的右侧面板。如果上次会话仍在首页，会预选该项，点击打开后再连接。面板偏好只保存位置、宽度和会话标识。

对话中按 `Ctrl+F` 查找当前页的已保存消息，同一条消息里的多处匹配可逐个定位，每页最多 4,096 处。**Aa** 区分大小写，**Whole word** 匹配整词。按 F3 或 Shift+F3 前后移动，在查找框中也可用 Enter 或 Shift+Enter。按 `Ctrl+Home`、`Ctrl+End` 定位首末匹配，按 Esc 关闭。

**Copy message** 复制整条消息，**Copy code** 可分别复制前八段带完整围栏的代码。请求失败、中断或取消后，**Review retry** 可把原问题放回编辑框，保留已有的不同草稿。核对并点击发送才会重试。一次性命令附件不会再次发送。

### 原生任务、计划与证据

在 **Native tasks** 中，编辑任务信息、验证设置或跟进消息后，需要重新确认共享。文件审批卡会列出操作类型和移动目标。若点击后任务版本发生变化，请先核对新状态再操作。

在 **Missions** 起草计划时切换任务，草稿仍关联原任务。核对工作树和运行实例后，可用 **Use this draft for selected task** 转交。切换计划后请先打开再编辑。切换或编辑后，冻结候选提交前需重新检视。若创建未得到确认，先刷新计划列表核对是否已保存。

在 **Search evidence** 中勾选 **Selected native task only** 后，任务暂时不可用时会保留勾选。要搜索整个工作区，请主动取消勾选。

本地和远程证据检索都支持在搜索框按 ↓ 或 ↑ 定位首末结果，按 Page Up、Page Down 翻页，按 Enter 打开记录。记录内按 `Ctrl+F` 在已读取的文本中查找，按 F3 或 Shift+F3 前后移动。按 `Ctrl+G` 输入行号或 `行:列`，行列从 1 开始，列按 Unicode 码点计算。查找框里按 Esc 清空查询，正文里按 Esc 或点 **Back to results** 返回原结果。

### 从命令块提问

在空闲的本地 jsh 中选中已完成的卡片，按 `Ctrl+Shift+Q` 或选择 **Ask about command**。新 API 会话默认只附命令和退出码。勾选 **Include output** 会附上预览中的输出，最多 8 KiB。系统会尝试遮盖疑似密钥，发送前仍需自行检查敏感内容。工作目录字段不随附件发送，命令和输出本身可能含有路径。

可以输入自己的问题，或点击建议问题填入草稿，确认后再发送。发送时会重新检查原终端与记录版本。关闭输出捕获时或使用恢复的卡片时不可提问。附件仅用于本条请求，切换会话、断开或重载窗口会移除附件。草稿只保存问题，模型回复仍可能引用所附内容。

从其他终端打开的对话可能已有长期保存的命令上下文。展开会话标题下的提示可查看。若其他终端在保存草稿时改动了上下文，本次发送会暂停，核对后可重新发送。

### AI 提供商

在 **Settings → AI provider** 设置 API 对话、Shell Agent 和已同意分享的纠错请求。默认关闭。保存设置不会发起网络请求。可指定模型、输出令牌上限和采样温度，始终启用敏感信息过滤。

- Ollama 和本机 OpenAI 兼容服务只连接 `127.0.0.1` 上的指定端口，不会读取或携带环境里的密钥。
- OpenAI 和 Anthropic 使用各自的固定服务地址。通过本机文件选择器指定仅本人能读取的单行密钥文件。缺少系统 MIME 数据时可填写绝对路径。私有的 `$XDG_CONFIG_HOME/aether/ai.json` 仅保存路径和偏好。切换服务不会沿用上一家的文件。
- 在启动环境中显式指定 `AETHER_AI_PROVIDER` 时沿用共享加载器，支持 `AETHER_AI_BASE_URL` 等自定义设置，优先于桌面配置。取消该环境变量并重启后即可编辑桌面设置。安全模式关闭两种来源。
- 修改影响当前进程和后续启动。已发起的请求继续使用原目标。切换提供商后，请在发送旧会话前检查会随请求附带的历史内容。纠错分享许可仅在当前审阅中生效，变更提供商或关闭审阅将清除许可。

### Shell Agent

在空闲的本地 jsh 提示符按 `Ctrl+Alt+G`，或选择 **Pane → Shell Agent**。快捷键动作是 `agent:toggle`，兼容 `open_agent`。模型和地址与 API 对话共用。打开面板不会请求模型。

输入任务后用 **Send** 或 `Ctrl+Enter` 发送，Enter 换行。可以编辑、复制提案，或填写反馈后点 **Reject and ask again** 要求改写。**Insert for review** 只把单行草稿粘贴到原提示符，在终端按 Enter 才执行。如果提示符收过输入，即使已经删空，也可能需要按 Ctrl+C 换一行再提问。原提示符变化后，旧提案只能复制或重新请求。

**Review & run…** 会打开原生确认窗口，显示编辑后的确切单行内容。默认取消，带风险提示时还需勾选确认。点击 **Run once** 后仅向原来的空闲提示符提交一次。停止或关闭面板会取消正在进行的模型请求，重试需要手动点击 **Retry**。

再次打开面板时，只有下一条完成记录与原提示符、命令文本完全匹配，才会就地关联退出状态。选择 **Preview output** 查看已过滤的最多 4 KiB 文本。请自行核对敏感信息，勾选后仅下一次发送附带该片段，历史和重试不自动附带。提供商的回答可能引用已分享的内容。后续请求仍会包含对话、原提案和主动填写的反馈。

切换本地标签时，每个仍保留的 PTY 各自保留任务，未发出的编辑不会跟随。需要跨重启续接时，选择 **Saved tasks → Save for later**。本机 `$XDG_STATE_HOME/aether/shell-agent` 最多保存 8 个任务，包含消息、模型说明和原提案。保存后开始空任务。恢复时只允许移入空任务，成功后会取走对应文件。旧批准、未发送草稿和终端输出附件不会转移。旧提案可以复制或要求改写，不能直接执行。

### 项目工作集

在 **Project working set** 选择本地主机或已验证的远程工作区，填写主机上的绝对路径，点击 **Review project working set**。每次最多返回 64 项，列表不完整时会保留提示。按 `Ctrl+F` 可组合搜索标题、类型、状态和路径，再按类型和状态筛选。筛选只查当前快照。

在筛选框按 ↓ 或 Enter 定位首项，按 ↑ 定位末项。使用上下键或 `Ctrl+N`、`Ctrl+P` 移动，按 Page Up、Page Down 翻页，按 Tab 进入操作按钮。展开 **Activity identity** 可查看会话标识和运行实例。**View terminal screen** 只读取一次屏幕，按 Esc 返回，筛掉该项也会关闭预览。

先在原窗口释放终端，再点击 **Continue terminal here** 进入 **Agent Workspace** 接管。点击 **Detach terminal** 可释放输入权。切换主机或提交新的项目路径也会释放输入权，取消输入法组字会保留当前连接。

### 远程主机

按 `Ctrl+Shift+S`，或从 **Settings → Remote hosts**、侧栏 **＋ → Remote hosts** 打开。用空格组合搜索名称、地址、用户名、端口或会话名。用上下键或 `Ctrl+N`、`Ctrl+P` 移动，按 Page Up、Page Down 按可见高度翻页，按 `Ctrl+Home`、`Ctrl+End` 定位首末可用主机。按 Enter 打开选中的主机，需要确认时松开再按一次，Esc 返回。选择 **Quick SSH** 可手动输入地址。主机名、用户名和端口分别填写，端口留空时使用 OpenSSH 的配置。

| 方式 | 使用条件和行为 |
| --- | --- |
| SSH · Aether helper | 默认。远端需要 `aether-terminal-host`，并已配置密钥和主机信任。通过 **Saved SSH shells** 在重启后只读重连。修改或删除主机不会关闭会话或改变已保存的地址。 |
| SSH · Remote shell | 使用交互式 SSH。可填已安装的 `jsh`、`/bin/bash` 等可执行文件名或路径。会话 ID 只适用于 jsh。 |
| Docker · Remote shell | 使用 `docker exec -it`。指定运行中的容器名称或 ID，用户可选。 |
| Files | **Use host** 只带入地址。填写项目目录并确认打开后才连接。使用额外 SSH 参数或指定 Docker 用户的配置无法直接带入，避免以其他身份打开文件。 |

远程 Shell 会列出目标、程序、参数和部署方式，确认后才启动。**Deploy jsh** 默认关闭。选择 **Incognito** 会使用临时主目录并跳过启动文件，不上传本机的 `~/.jshrc`。**Persist** 使用目标账户的主目录并可缓存二进制文件。自动选择程序时可能下载 jsh。手动选择的本机程序须为可执行的 ELF 普通文件，不接受符号链接。部署失败时停止连接。远程 Shell 标签不会获得本地剪贴板协议或本地目录授权，也不会保留为可自动重启的工作区。此类标签打开时保留上次完整布局，关闭后继续保存当前布局。

配置文件为 `$XDG_CONFIG_HOME/aether/remote-hosts.toml`，默认位于 `~/.config/aether/`。可以拷入其他终端的 `[[remote_hosts]]` 表。未写 `connection` 时按远程 Shell 处理。允许连接前 128 项，最多显示 256 项以便清理。保存冲突时先保留要修改的内容，返回列表点 **Reload** 再核对。安全模式禁用主机列表。

在快捷键配置中写入 `"F7" = "connect_remote_1"` 可选择第一个主机。索引按配置文件顺序，从 `connect_remote_1` 到 `connect_remote_9`，与搜索排序无关。删除条目会改变后续索引。选择器动作名称为 `remote:hosts`，也接受 `show_remote_picker`。

在 **Remote Workspace (read-only)** 中，如果连接、查询或读取后没有收到回执，点击 **Retry status** 可核对当前状态，不会重复执行原操作。点击 **Disconnect Workspace** 后立即清空已显示的证据。若断开未得到确认，可再次点击核对原连接。

在 **Files** 筛选框按 ↑ 或 ↓ 可回到列表并保留已有选择。没有选中项时，↑ 选中末项，↓ 选中首项。切换项目或自动跟随终端换目录后，请重新选择目标。上传文件和新建名称只对原目录有效，更换目录后需重新选择文件或填写名称。

## 本地 ASCII 伙伴

在 **Settings → Local companion and Shared Eva** 取消勾选 **Shared Eva on startup**，保存后重启。**Local ASCII companion** 默认勾选，同时取消两项即可关闭所有伙伴。切换本地标签时，同一个窗口内的伙伴会保留性格和故事进度。关闭窗口会清除交互内容，设置会保留。

- 启动时使用欢迎卡片右侧或下方的空白，执行命令后使用命令下方的留白。空间不足或切到普通 Shell 时使用状态栏小图标。选择文本、输入、全屏、远程会话及隐藏标题的标签会让它暂时退开。
- **Automatic** 跟随系统减少动画偏好，读取不到偏好时选 Calm。**Static** 在无活动、无提醒和无待结束反馈时不安排周期刷新。
- 点击伙伴查看当前动作的原因、听故事或打招呼。它只接收当前本地会话的运行阶段、命令分类、退出状态和 Shell Agent 活动，不保存命令、目录和终端文本，也不向模型发送内容。
- **Gentle break reminders** 默认关闭。只累计处于前台且近期有输入的工作时间，达到 45 分钟后在空闲时提醒。**Later** 延后 20 分钟，**Take a break** 重置计时。

## 共享 Eva

Linux 上默认启用 Shared Eva，由图形会话中的 `jcompaniond` 统一协调。共享模式下只显示 Eva，断开连接时也不会自动切换到本地伙伴。共享协调器会收到本地 Shell 的完成状态和不含命令正文的标识符。显式环境变量优先于设置。用 `EVA_COMPANION_MODE=shared aether` 临时启用，用 `EVA_COMPANION_MODE=off aether` 临时关闭。安全模式下两种伙伴均关闭。

窗口至少为 760 × 640 时，可用 **Expand Eva** 将底部形象从 16 × 6 展开至 40 × 22。窗口变窄后自动收起，宽度低于 480 像素时隐藏形象，仍可使用 **Ask Eva** 工作卡。

终端能保留 80 列时，工作卡可以停靠在右侧。空间不足时，工作卡覆盖终端，左侧导航仍然可用。按 `Shift+Enter` 换行，或在 **Conversation and memory** 中改用 `Ctrl+Enter` 发送。切回终端可继续输入，重新打开工作卡可以接着编辑草稿。查看选区或失败输出后，还要点发送才会提交。

## 保留的差异

- Aether 的 Shell、Block、Unified 和 Chat 共用现有 PTY 渲染器。普通 Shell 和 SSH 不会伪造 jsh 的命令边界。这里的 Chat 是终端显示方式，API 对话单独打开。
- Aether 保留 `Ctrl+Shift+X` 交换分屏。前后失败命令用 `Ctrl+Shift+,` 和 `Ctrl+Shift+.`。回填后由用户在提示符按 Enter 执行。清空只影响当前保留的命令卡片。
- 重跑、纠错运行和 Shell Agent 提交均需要本机逐条确认。Aether 不会自动连续执行模型建议。跨分屏搜索不会纳入远程会话或隐藏标题的标签。
- 跨应用共享的对话和任务受本机宿主及原有控制权约束。浏览列表不会启动提供商。API 提交仍需配置提供商。未改变云端共享、SSH 或剪贴板权限。

## 验证

[五端输入时延与空闲开销](INPUT-LATENCY.md) 给出带哈希的原始样本、复算方法，以及 JWM 软件合成下的尾延迟限制。
[五端彩色文本滚动测试](OUTPUT-THROUGHPUT.md) 单独记录 12 轮共 7,200 批输出到光标位置响应的吞吐量、分位数和波动范围。

在 Aether 根目录执行。真实窗口测试需要 WebKitWebDriver、Xvfb、D-Bus、jsh，以及同目录的桌面程序和终端助手。脚本使用临时用户目录、独立的本地宿主、模拟 CLI、记录参数的 SSH 与 Docker 替身，以及仅监听本机的模拟 API 服务。SSH 终端专项用例另使用隔离 OpenSSH 服务。验证任务队列还需要可用的用户级 systemd。

```sh
npm test
python3 scripts/check-core-pin.py
cargo test --locked --manifest-path session/Cargo.toml -- --test-threads=2
cargo test --locked --manifest-path src-tauri/Cargo.toml -- --test-threads=2
cargo test --locked --manifest-path bridge/Cargo.toml --lib -- --test-threads=2
scripts/build-release.sh
xvfb-run -a -s '-screen 0 1600x1080x24 -nolisten tcp' dbus-run-session -- \
  python3 -B scripts/test-workbench-webkit.py target/release/tauri-terminal-lab \
  --jsh "$(command -v jsh)"
xvfb-run -a -s '-screen 0 1600x1080x24 -nolisten tcp' dbus-run-session -- \
  python3 -B scripts/test-two-local-webkit.py "$PWD/target/release/tauri-terminal-lab" \
  --jsh "$(command -v jsh)" --workspace --api-chat --native-task --output-review --notebook --vim9
```

[原生窗口测试说明](NATIVE-LOCAL-WEBKIT-SMOKE.md) 还包括分屏、布局、文件、输入和宿主恢复等测试。
