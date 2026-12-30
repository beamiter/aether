# Aether 输入时延与空闲开销

2026-12-12 的本地对照测试。Linux，Core Ultra 7 270K Plus，24 个逻辑 CPU，WebKitGTK 2.52.6，Xvfb，软件绘制。下表均为毫秒，数值越低越好。

**在这台机器的直连 PTY 测试中，Aether 的中位数最低，Anvil 的 P95 最低。** Aether 通过 jsh 和 JWM 软件合成显示时，P95 从 154.14 增至 170.29。不同后端、显示器或工作负载下的表现需要独立测量。

[原始样本和二进制 SHA-256](input-samples.json) 包含每次成功采样的纳秒值、时间、前一分钟系统负载、窗口像素尺寸或合成阶段统计，以及空闲 CPU 计数。原版由 `ba0f4541d8027efb02b55d4ab8ba495152cc4e6e` 单独构建。优化版是本次开发过程中的 release 快照 `2fdb2d09c31e`，已包含输入和空闲优化，早于桌面 AI 设置和选区替换。其它四端为同机已有 release 文件，以各自的哈希标识。

## 相同键盘探针，直接启动 PTY

| 桌面程序 | 次数 | 中位数 | P95 | P99 |
| --- | ---: | ---: | ---: | ---: |
| Aether 原版 | 200 | 45.80 | 70.85 | 104.50 |
| Aether 优化版 | 200 | 11.03 | 22.49 | 29.77 |
| Anvil | 200 | 13.15 | 19.43 | 24.52 |
| Ember | 200 | 204.21 | 345.59 | 388.64 |
| Forge | 200 | 13.11 | 24.16 | 28.55 |
| Frost | 200 | 51.40 | 98.16 | 144.91 |

- 五端共用 `jterm_core` 的 `terminal-key-to-pixel.py`。每次启动独立宿主、临时用户目录和 Xvfb。校验窗口 PID、文件哈希和前台 PTY 的实际行列。先等待 120 列 × 40 行稳定。各端字体、窗口像素面积及绘制引擎各异。
- 选中窗口后，XTEST 发送一次 `x` 的按下和释放。前台进程在 raw 模式收到精确字节后，用真彩色转义序列切换色块。观察端用 `XGetImage` 轮询 X11 根窗口，间隔约 0.5 毫秒，首次观察到预期颜色时停止计时。每次间隔 20 毫秒，先预热 5 次，再记录 100 次。
- 第一轮依次为 Forge、Anvil、Aether、Ember、Aether 原版、Frost，第二轮顺序相反。统计合并两轮样本。中位数取中间两项的平均值，P95 和 P99 取排序后相应比例向上取整的名次。
- 这里没有窗口管理器和合成器。GTK 使用 Cairo，Ember 选择 glow，Frost 使用 tiny-skia。限制软件 OpenGL 的并行线程为 2。测量包括客户端事件分发、PTY 往返、绘制及 X11 可读像素，不含物理键盘延迟、刷新扫描和显示器响应。
- 共享主机负载较高，五端测试前一分钟的负载均值为 40 至 49。一次早期试跑因 PTY 几何不匹配中止，修正等待逻辑后重跑整组。此处比较的是两轮完整样本，不能由此推断硬件加速、Wayland 或长时间高吞吐表现。

## Aether 在 jsh 中运行探针

| 显示路径 | 版本 | 次数 | 中位数 | P95 | P99 |
| --- | --- | ---: | ---: | ---: | ---: |
| 关闭合成及帧同步 | 原版 | 300 | 47.75 | 76.81 | 93.09 |
| 关闭合成及帧同步 | 优化版 | 300 | 15.13 | 32.02 | 64.28 |
| JWM 合成及帧同步 | 原版 | 200 | 146.64 | 154.14 | 193.37 |
| JWM 合成及帧同步 | 优化版 | 200 | 87.52 | 170.29 | 229.35 |

这一组由正常的 jsh 启动前台进程，并开启阶段追踪。未合成时按原、新、新、原、原、新顺序运行。JWM 采用 GLX 和 llvmpipe 软件合成，先前一次原版窗口启动超时，没有得到有效记录。重新按原、新、新、原顺序跑完四轮。

JWM 下，优化版两轮从 Canvas 绘制到客户端像素可读的中位数分别为 2.77 和 2.85 毫秒，P95 分别为 59.28 和 101.75 毫秒。客户端像素到根窗口的中位数约为 80 毫秒。阶段追踪涉及不同进程的时钟校准，误差上界随轮次记录。分段分位数不能直接相加。合成环境中的尾延迟仍需改善。

## 空闲占用和命令记录传输

在 JWM 下保持一个本地 jsh 空闲，关闭 Eva，每次测量 20 秒。进程身份在测量前后均一致。累计桌面进程、WebKit Web、WebKit Network 和 jsh 的 CPU ticks，除以系统时钟频率及墙钟时间，结果按单个逻辑 CPU 的百分比表示。Xvfb、窗口管理器及测试驱动均不计入。

| 版本 | 第一轮 | 第二轮 | 平均 |
| --- | ---: | ---: | ---: |
| 原版 | 6.35% | 8.35% | 7.35% |
| 优化版 | 1.75% | 2.35% | 2.05% |

空闲均值下降约 72%。在线状态灯保留静态高亮，避免空闲时持续重绘。普通字符输入只在可信、可取消的 `beforeinput` 与同一按键文本和归属一致时提前交给 PTY。输入法、组合键和不可取消事件保留原来的提交路径。

独立的 Rust 回归用例 `a_refresh_reuses_only_exact_visible_revisions_and_avoids_retransmitting_output` 构造 64 条各含 12 KiB 输出的记录。一条发生变化并移除另一条时，完整快照为 804,187 字节，按序号和版本复用后为 13,053 字节。该数据仅描述序列化体积。

## 连续输出时检查按键和末帧

当本地 PTY 持续输出、前台已经排队等待会话锁时，后台读取线程会在下一次立即读取前短暂让出锁。
没有产生输入的快捷键探测也会把待读取的输出留给后台线程。实际输入、挂起的回复和未完成的写入仍按原顺序处理。

下面的独立回归测试与上表的按键到像素测量口径不同。先准备同目录的
`tauri-terminal-lab` 和 `aether-terminal-host`，并把 `jsh` 加入 PATH。
共享核心的脚本自行启动隔离的 Xvfb 和 D-Bus，需要 Python 3.10+、Pillow、libXtst、
libXi、xdotool、ImageMagick 的 `import` 和 `xset`。

```sh
out=$(mktemp -d)
python3 -B ../jterm_core/scripts/native-pty-burst-smoke.py \
  --output "$out/stream" --stream-lines 131072 --rounds 4 --timeout 90 \
  aether="$PWD/target/release/tauri-terminal-lab"
```

逐轮查看 `$out/stream/aether/trials.jsonl`。先核对 `ok`、`expected_hex` 和
`actual_hex`，再看输出写入期间 PTY 收到的按键数 `arrivals_during_write`。
`key_ms` 从发送物理按键计到原始 PTY 收到相应字节。`total_visible_ms` 从开始输出计到屏幕出现末尾标记。
对比版本时应交替运行，保持相同显示后端、构建配置和负载，并同时检查这两项。

## 复算和复测

在 Aether 根目录执行。以下命令使用 Bash 和 Python 3。复算只需要仓库中的样本。

```sh
python3 - <<'PY'
import json
from collections import defaultdict
from statistics import median, mean

with open("docs/input-samples.json") as f:
    data = json.load(f)
groups = defaultdict(list)
for row in data["samples"]:
    groups[row["case"], row["app"]].extend(row["elapsed_ns"])
for key, xs in groups.items():
    xs.sort()
    percentiles = [xs[(p * len(xs) + 99) // 100 - 1] for p in (95, 99)]
    print(*key, len(xs), *(round(x / 1e6, 2) for x in [median(xs), *percentiles]))
for app in ("aether-old", "aether"):
    runs = [sum(r["ticks"].values()) * 100 / r["elapsed_s"] / r["hz"]
            for r in data["idle"] if r["app"] == app]
    print(app, "idle %", round(mean(runs), 2))
PY
```

复测需要已构建的 release 文件、锁定的共享核心源码、Xvfb、D-Bus、xdotool 和 XTEST。每次用新的输出目录，并在没有其它测试及构建并发运行时按顺序启动。脚本默认用 Cargo 元数据定位核心，也可指定 `--core`。将目标名和路径换成对应程序即可对照。

```sh
scripts/build-release.sh
out="$(mktemp -d)"
app="$PWD/target/release/tauri-terminal-lab"
xvfb-run -a -s '-screen 0 2560x1600x24 -nolisten tcp' dbus-run-session -- \
  python3 -B scripts/test-x11-family-input.py aether "$app" "$out/direct" --samples 100
```

jsh 复测另需 WebKitWebDriver、jwm、jcompaniond 和相邻的 jcompanion 测试目录。以下分别跑一次关闭合成、开启合成、空闲采样。复测时需要按上文顺序交替原版和优化版，每一次都更换输出目录。

```sh
core=../jterm_core
common=(--daemon "$(command -v jcompaniond)" --jwm "$(command -v jwm)"
        --jsh "$(command -v jsh)" --companion-tests ../jcompanion/tests)
timing=(--binary "$app" --samples 100
        --probe "$core/scripts/terminal-performance/terminal-key-to-pixel.py")
display=(xvfb-run -a -s '-screen 0 1600x1080x24 -nolisten tcp' dbus-run-session -- python3 -B)
export XDG_SESSION_ID=aether-x11-qa
"${display[@]}" scripts/test-x11-terminal-stage-timing.py "${common[@]}" "${timing[@]}" \
  --output "$out/plain" --frame-sync off --compositor off
"${display[@]}" scripts/test-x11-terminal-stage-timing.py "${common[@]}" "${timing[@]}" \
  --output "$out/jwm" --client-pixel-stage
"${display[@]}" scripts/test-x11-companion.py "$app" "${common[@]}" \
  --output "$out/idle" --idle-sample 20 --without-eva
```

## 分开测量 JWM 合成和帧反馈

上面的 32.02 和 170.29 毫秒来自同时切换合成和帧反馈的历史记录。旧复测命令还只在后一组多读了客户端像素，无法据此单独量化任一开关的影响。要做新实验，沿用上节的 Bash 变量，在普通 shell 执行以下命令。脚本为每次运行新建 Xvfb 和 D-Bus 会话。

```sh
python3 -B scripts/test-x11-terminal-stage-timing.py "${common[@]}" "${timing[@]}" \
  --jwm-matrix --output "$out/matrix"
```

脚本按「合成关、反馈关」「合成开、反馈关」「合成开、反馈开」的顺序跑一轮，再倒序跑一轮。每轮比较前两种配置估计关闭反馈时的合成开销，比较后两种估计合成开启时帧反馈的影响。各次均使用相同的 jsh、120 × 40 网格和根窗口探针。如需分段追踪客户端像素，加 `--client-pixel-stage` 并更换输出目录，整组都会增加一次客户端读取。

`jwm-input-matrix.json` 保存每次请求、命令行、观测和有效样本的分位数。各子目录的 `display-observed.json` 记录输入前后的 JWM `get_status.compositor_active`、X11 根窗口两个帧反馈原子及所有者标记，并检查客户端同步协议和扩展计数器。开启反馈时必须有客户端支持。证据缺失或矛盾、任一次运行失败、输入哈希、窗口几何或 CPU 亲和性变化都会令整组 `complete=false`，脚本以非零状态退出。启动失败时 `observed` 可能为 `null`，可查同名日志。单次运行可加 `--verify-display` 启用同样的状态核验。

这些检查只能证明采样前后的合成状态、反馈协议公告和客户端能力。每次按键是否收到反馈及物理显示时延仍需另测。以上是实验方法，未新增实机结果。轻量自测可运行 `python3 -B scripts/test-jwm-input-matrix.py`。
