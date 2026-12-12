# Aether 工作区使用说明

这次改动参考 Anvil、Ember、Frost 和 Forge 的桌面工作区。Aether 继续使用 Tauri、WebKitGTK、原有 PTY 和共享的 jterm_core。下文记录当前实现及差异，便于按同一组操作核对。

## 打开与恢复

- 第一次打开时，若 PATH 中有 jsh 且没有指定本地 Shell，直接进入 Block。找不到 jsh 或已保存其他 Shell 路径时，进入普通 Shell。
- 上次有已保存的布局时，选择 **Restore shell tabs** 或对应的工作区恢复操作。Aether 不会自动重放旧命令或接管 SSH 输入。
- 在右上角 **Settings → New terminals** 更改启动和新标签的默认视图。可选自动、Shell、Block、Chat，或保留欢迎页并使用普通新标签。已保存的自定义 Shell 用于普通标签。显式选择 Block 或 Chat 时，若 jsh 可用，就为新标签启动 jsh。界面字号和终端字号分别保存。
- `--mode block` 与 `--mode chat` 显式请求 jsh。临时覆盖偏好可用 `AETHER_STARTUP=terminal`、`block`、`chat` 或 `welcome`。启动参数优先。使用 `--safe-mode` 可进入隔离的普通 Shell。
- `AETHER_AGENT_WORKSPACE=0` 关闭本次启动的会话侧栏自动发现，仍可手动打开工具。设置中的 **Agent Workspace** 控制日常显示。

## 使用工作区

| 目标 | 操作 |
| --- | --- |
| 调整空间 | 拖动左右分隔条，或聚焦后用方向键调整。按住 Shift 加大步长，Enter 或双击复位。窄窗口使用浮层，放大后恢复原宽度。 |
| 整理终端 | 右键标签或在标签上按 Shift+F10，可置顶、标记、移动或隐藏标题。选中标签还能重命名、复制或关闭。 |
| 浏览文件 | 左侧 Files 优先保留已打开的项目。首次从普通本地终端打开时可直接查看当前目录。双击或按 Enter 打开目录或预览可读文本。 |
| 查找会话 | 左栏可叠加项目、类型、归档、置顶、运行中和待处理筛选，也支持 `provider:codex` 等查询。列表每页 32 条。同名会话以窗口内编号区分。 |
| 管理会话 | 使用会话旁的省略号或右键重命名、置顶、归档或还原。操作写入共享本地工作区。正在运行或当前已连接的会话不能直接归档。 |
| 连接 CLI | 选择具体条目连接。先断开已有输入视图再切换。工作区输入框中按 Ctrl+] 断开，宿主仍保留运行中的程序。 |
| 编写 API 消息 | 点击加号新建 API conversation。草稿自动存入本地共享工作区，也可手动保存。发生并发冲突时可核对两个版本。Earlier messages、Newer messages 和 Latest 用来翻页。 |
| 创建任务 | 加号菜单中的 Native task 打开任务表单。创建并启动、跟进、验证和验收保留各自的确认步骤。 |
| 查看队列 | Task queue 可按状态和多个关键词筛选任务与依赖。按 Enter 打开首个可用结果。Show current task 清除筛选并定位当前任务。筛选依赖项或刷新列表会保留已选项。 |
| 找回命令 | 历史默认保留重复执行记录。按 `Ctrl+D` 限定当前目录，`Ctrl+O` 切换成功或失败，`Ctrl+U` 在筛选后按命令和目录去重。最多读取最近 4 MiB 内的 2,000 条记录。 |
| 浏览工作流 | 在搜索框按 Enter 预览工作流，在参数框按 Enter 将结果插入原提示符。历史与工作流均可用 `Ctrl+N`、`Ctrl+P`、Page Up、Page Down、`Ctrl+Home`、`Ctrl+End` 浏览结果。 |
| 切换工具 | 左侧图标栏提供终端、文件、对话、历史搜索、远程桌面、Vim9、笔记本等入口。中心工具左上角的 Terminal 返回原终端。 |

## 键盘与命令块

打开 **Shortcuts** 可查找动作名和当前快捷键。`--check-config`、`--doctor` 和备份恢复都会校验动作名与保留的粘贴键。实时重载会跳过错误条目，恢复无效备份时会保留原配置。[动作别名表](../README.md#shortcut-overrides) 列出了命令面板、AI 对话、历史、工作流及折叠操作的兼容写法。

按 `Ctrl+Shift+P` 打开命令面板，按 `Esc` 退出。直接输入会匹配操作、快捷键和可见的标签标题。也可点击类别或输入下列前缀。

| 输入示例 | 打开的范围 |
| --- | --- |
| `> split` | 内置操作 |
| `# jsh` | 当前打开的标签 |
| `@ cargo test` | 可写 jsh 提示符对应的命令历史 |
| `: build` | 工作流模板 |
| `? provider:codex` | 共享工作区会话 |
| `/ readme` | Files 当前目录已载入的条目 |

使用顶部 Shell、Block、Chat 切换同一终端。Block 紧凑显示命令和输出，Chat 分行展示。两者都使用真实 Shell 编辑器，前台程序接管键盘时会展开终端。命令卡片只使用已确认的有限记录，更多历史可从命令历史或终端回滚查找。

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl+\`、`Ctrl+Alt+B` | 显示或隐藏侧栏、顶部标签栏 |
| `Ctrl+Shift+O`、`Ctrl+Shift+R` | 设置、重载键盘快捷键 |
| `Ctrl+Shift+T`、`Ctrl+Shift+W`、`Ctrl+Shift+L` | 新建标签、关闭当前终端、查找终端。要连同所有分屏关闭一个标签，请使用标签栏的关闭按钮。 |
| `Ctrl+Shift+E`、`Ctrl+Shift+D` | 左右、上下分屏 |
| `Ctrl+Alt` 加方向键或 H/J/K/L | 移动分屏焦点，加 Shift 调整分隔位置 |
| `Ctrl+Shift+Z`、`Ctrl+Shift+Enter` | 最大化当前分屏或还原 |
| `Ctrl+Shift+H`、`Ctrl+Shift+M` | 命令历史、工作流 |
| `Ctrl+Shift+F`、`Ctrl+Shift+G` | 查找终端回滚、查找命令块 |
| `Ctrl+Shift+N`、`Ctrl+Shift+B` | 定位最早的保留卡片、切换书签 |
| `Ctrl+Shift+A`、`Ctrl+Shift+I` | 全选可见卡片、检查选中的命令 |
| `Ctrl+Shift+Q`、`Ctrl+Alt+Z` | 针对选中命令提问、折叠或展开选中卡片的输出 |
| `Ctrl+Alt+E`、`Ctrl+Alt+X` | 提问分析失败命令、查看纠正建议。没有选中卡片时取最近一次可见失败。 |
| Page Up、Page Down、`Ctrl+Home`、`Ctrl+End` | 在 Block 或 Chat 的空闲提示符翻阅记录、回到开头或最新命令 |
| `Ctrl+Shift+Alt+C`、`Ctrl+Shift+K` | 复制单条输出、确认清空当前命令卡片。清空后可撤销。 |
| `Ctrl+Shift+S`、`Ctrl+Alt+I` | 远程主机选择器、Vim9 |
| `Ctrl+Shift+Alt+A`、`Ctrl+Shift+Alt+T` | 开关 API 对话、打开任务队列 |
| `Ctrl+Alt+G`、`Ctrl+Shift+Alt+G` | 打开 Shell Agent、查找 CLI 会话 |
| `Ctrl+Enter` | 在 Shell Agent、API 草稿或已确认共享的任务跟进框中提交 |

单击卡片标题选中，Ctrl 单击多选，Shift 单击选择连续范围。右键标题可查看来源、复制、回填或使用其他可用操作。选择 **Live** 返回最新命令。输入法组合期间不会触发发送快捷键。

### 运行中的命令

在 Block 或 Chat 中选择 **Live** 可回到正在运行的程序。对于本地 Linux jsh，确认前台进程后会显示程序名、运行时间和 **Stop**。点击 Stop 时会再次核对当前终端和前台进程，匹配后通过原 PTY 发送一次 Ctrl+C。程序可能自行处理或忽略中断。SSH、全屏应用和无法确认前台进程的命令不提供这个按钮。

### 工作流示例

桌面安装和 Debian 包包含与另外四个终端相同的六个 YAML 示例。直接运行原 Cargo 构建目录内的应用也能读取源码中的示例。用户安装脚本保留已有的同名文件，使用 `--no-desktop` 时只安装程序。

按 `Ctrl+Shift+M` 打开工作流，选择 **Add workflows** 查看配置目录。保存 TOML 或 YAML 后按 **Reload**，搜索条件会保留。同名工作流优先读取用户配置，其次是 `AETHER_WORKFLOW_DIR`、用户和系统数据目录，最后才是源码示例。自定义安装目录未加入 XDG 搜索路径时，可将 `AETHER_WORKFLOW_DIR` 指向安装后的工作流文件夹。

### 并排使用终端和 API 对话

工作区可用宽度达到 980 像素时，首次打开 API 对话默认停靠在右侧。可用标题栏按钮展开或停靠，拖动分隔条单独调整宽度。缩窄窗口时，左侧导航先收起，右侧对话可临时浮在终端上。隐藏面板会保留当前连接和草稿。要释放会话请点击 **Detach conversation**。

启用 Agent Workspace 且窗口有足够空间时，重启可恢复之前打开的右侧面板。如果上次会话仍在首页，会预选该项，点击打开后再连接。面板偏好只保存位置、宽度和会话标识。

对话中按 `Ctrl+F` 查找当前页的已保存消息，用 Enter 或 Shift+Enter 在匹配消息间移动，按 Escape 关闭。**Copy message** 复制整条消息，**Copy code** 可分别复制前八段带完整围栏的代码。请求失败、中断或取消后，**Review retry** 可把原问题放回编辑框，保留已有的不同草稿。核对并点击发送才会重试。一次性命令附件不会再次发送。

### 从命令块提问

在空闲的本地 jsh 中选中已完成的卡片，按 `Ctrl+Shift+Q` 或选择 **Ask about command**。新 API 会话默认只附命令和退出码。勾选 **Include output** 会附上预览中的输出，最多 8 KiB。系统会尝试遮盖疑似密钥，发送前仍需自行检查敏感内容。工作目录字段不随附件发送，命令和输出本身可能含有路径。

可以输入自己的问题，或点击建议问题填入草稿，确认后再发送。发送时会重新检查原终端与记录版本。关闭输出捕获时或使用恢复的卡片时不可提问。附件仅用于本条请求，切换会话、断开或重载窗口会移除附件。草稿只保存问题，模型回复仍可能引用所附内容。

从其他终端打开的对话可能已有长期保存的命令上下文。展开会话标题下的提示可查看。若其他终端在保存草稿时改动了上下文，本次发送会暂停，核对后可重新发送。

### Shell Agent

在空闲的本地 jsh 提示符按 `Ctrl+Alt+G`，或选择 **Pane → Shell Agent**。快捷键动作是 `agent:toggle`，兼容 `open_agent`。启动 Aether 前用 `AETHER_AI_PROVIDER` 指定提供商，模型和地址与 API 对话共用。打开面板不会请求模型。

输入任务后用 **Send** 或 `Ctrl+Enter` 发送，Enter 换行。可以编辑、复制提案，或填写反馈后点 **Reject and ask again** 要求改写。**Insert for review** 只把单行草稿粘贴到原提示符，在终端按 Enter 才执行。如果提示符收过输入，即使已经删空，也可能需要按 Ctrl+C 换一行再提问。原提示符变化后，旧提案只能复制或重新请求。

后续请求会带上本次对话中的原提案和主动填写的反馈。工作目录、终端输出和本地编辑不会自动附加。要让模型了解执行结果，请自行选择需要分享的内容。停止请求或关闭面板后，可点 **Retry** 重试。对话仅留在当前终端的内存中，切换终端、重载窗口或点 **New task** 会清空。每项任务默认 20 轮，可通过 `AETHER_AGENT_MAX_TURNS` 调整为 1 到 100。安全模式、隐藏标题详情的标签和远程 Shell 不提供此功能。

### 远程主机

按 `Ctrl+Shift+S`，或从 **Settings → Remote hosts**、侧栏 **＋ → Remote hosts** 打开。用空格组合搜索名称、地址、用户名、端口或会话名。上下键选中连接按钮，Enter 打开选中的主机，Esc 返回。选择 **Quick SSH** 可手动输入地址。主机名、用户名和端口分别填写，端口留空时使用 OpenSSH 的配置。

| 方式 | 使用条件和行为 |
| --- | --- |
| SSH · Aether helper | 默认。远端需要 `aether-terminal-host`，并已配置密钥和主机信任。通过 **Saved SSH shells** 在重启后只读重连。修改或删除主机不会关闭会话或改变已保存的地址。 |
| SSH · Remote shell | 使用交互式 SSH。可填已安装的 `jsh`、`/bin/bash` 等可执行文件名或路径。会话 ID 只适用于 jsh。 |
| Docker · Remote shell | 使用 `docker exec -it`。指定运行中的容器名称或 ID，用户可选。 |
| Files | **Use host** 只带入地址。填写项目目录并确认打开后才连接。使用额外 SSH 参数或指定 Docker 用户的配置无法直接带入，避免以其他身份打开文件。 |

远程 Shell 会列出目标、程序、参数和部署方式，确认后才启动。**Deploy jsh** 默认关闭。选择 **Incognito** 会使用临时主目录并跳过启动文件，不上传本机的 `~/.jshrc`。**Persist** 使用目标账户的主目录并可缓存二进制文件。自动选择程序时可能下载 jsh。手动选择的本机程序须为可执行的 ELF 普通文件，不接受符号链接。部署失败时停止连接。远程 Shell 标签不会获得本地剪贴板协议或本地目录授权，也不会保留为可自动重启的工作区。此类标签打开时保留上次完整布局，关闭后继续保存当前布局。

配置文件为 `$XDG_CONFIG_HOME/aether/remote-hosts.toml`，默认位于 `~/.config/aether/`。可以拷入其他终端的 `[[remote_hosts]]` 表。未写 `connection` 时按远程 Shell 处理。允许连接前 128 项，最多显示 256 项以便清理。保存冲突时先保留要修改的内容，返回列表点 **Reload** 再核对。安全模式禁用主机列表。

在快捷键配置中写入 `"F7" = "connect_remote_1"` 可选择第一个主机。索引按配置文件顺序，从 `connect_remote_1` 到 `connect_remote_9`，与搜索排序无关。删除条目会改变后续索引。选择器动作名称为 `remote:hosts`，也接受 `show_remote_picker`。

## 保留的差异

- Aether 的 Shell、Block 和 Chat 共用现有 PTY 渲染器。普通 Shell 和 SSH 不会伪造 jsh 的命令边界。这里的 Chat 是终端显示方式，API 对话单独打开。
- Aether 保留 `Ctrl+Shift+X` 交换分屏。前后失败命令用 `Ctrl+Shift+,` 和 `Ctrl+Shift+.`。回填后由用户在提示符按 Enter 执行。清空只影响当前保留的命令卡片。
- `Ctrl+Alt+X` 打开纠正建议窗口。请求建议需要先启用此功能，用户可以单独决定是否共享输出。接受建议只会把可编辑的命令回填到原提示符。
- Shell Agent 支持逐条审阅和手动插入。面板内批准执行、自动关联命令结果及跨重启续接尚未对齐。
- 跨应用共享的对话和任务受本机宿主及原有控制权约束。浏览列表不会启动提供商。API 提交仍需配置提供商，Shared Eva 继续沿用已有显式启用设置。未改变云端共享、SSH 或剪贴板权限。

## 验证

在 Aether 根目录执行。真实窗口测试需要 WebKitWebDriver、Xvfb、D-Bus、jsh，以及同目录的桌面程序和终端助手。脚本使用临时用户目录、独立的本地宿主、模拟 CLI、记录参数的 SSH 与 Docker 替身，以及仅监听本机的模拟 API 服务。SSH 终端专项用例另使用隔离 OpenSSH 服务。验证任务队列还需要可用的用户级 systemd。

```sh
npm test
python3 scripts/check-core-pin.py
cargo test --locked --manifest-path src-tauri/Cargo.toml -- --test-threads=2
cargo test --locked --manifest-path bridge/Cargo.toml --lib -- --test-threads=2
scripts/build-release.sh
xvfb-run -a -s '-screen 0 1600x1080x24 -nolisten tcp' dbus-run-session -- \
  python3 -B scripts/test-workbench-webkit.py target/release/tauri-terminal-lab \
  --jsh "$(command -v jsh)"
xvfb-run -a -s '-screen 0 1600x1080x24 -nolisten tcp' dbus-run-session -- \
  python3 -B scripts/test-two-local-webkit.py target/release/tauri-terminal-lab \
  --jsh "$(command -v jsh)" --workspace --api-chat --native-task --output-review --notebook --vim9
```

[原生窗口测试说明](NATIVE-LOCAL-WEBKIT-SMOKE.md) 还包括分屏、布局、文件、输入和宿主恢复等测试。
