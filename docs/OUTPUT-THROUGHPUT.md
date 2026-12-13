# 五个终端的彩色文本滚动测试

2026 年 12 月 12 日 UTC。使用同一份共享探针，比较 Aether、升级前的 Aether 与 Anvil、Ember、Forge、Frost。在每个程序的前台 PTY 写入 512 行含 ASCII、红色 SGR、中文和希腊字母的文本，每批 41,472 字节。紧接着发送 `CSI 6 n`，等到读到合法的光标位置响应后停止计时。每次启动先预热一批，再记录 100 批。整个测试共 72 次独立启动，7,200 次计时。

**这个指标测量输出写入到终端返回光标位置的时间。** 它包含 PTY 背压、解析、滚动、回写和调度。收到位置响应时，画面可能尚未显示。键盘到画面的延迟、软件合成和空闲占用见[独立的输入测试](INPUT-LATENCY.md)。

## 结果

| 程序 | 中位耗时 | P95 | P99 | 吞吐量 MiB/s |
| --- | ---: | ---: | ---: | ---: |
| Aether 原版 | 0.75 (0.64–0.84) | 1.13 (0.93–1.43) | 1.28 (1.03–1.71) | 49.51 (44.82–55.94) |
| Aether | 0.66 (0.56–1.19) | 1.08 (0.85–1.71) | 1.38 (0.93–1.89) | 56.22 (32.73–64.17) |
| Anvil | 0.98 (0.86–1.91) | 2.38 (1.55–4.55) | 3.30 (2.43–5.92) | 34.65 (19.69–38.04) |
| Ember | 87.27 (68.26–89.33) | 90.39 (88.37–92.49) | 90.71 (89.00–96.32) | 0.47 (0.45–0.53) |
| Forge | 0.97 (0.74–1.47) | 1.82 (1.08–3.45) | 3.57 (2.54–4.57) | 33.67 (24.61–45.26) |
| Frost | 18.76 (18.56–19.29) | 26.24 (19.23–27.36) | 35.52 (20.58–50.87) | 2.02 (2.00–2.07) |

中位耗时、P95 和 P99 的单位为毫秒。每次启动单独计算这些值和吞吐量。表中先列 12 轮对应统计量的中位数，括号内为 12 轮的最小值与最大值。吞吐量按有效文本字节数除以 100 次计时之和计算，分子不计查询和回复字节。P95 和 P99 采用最近秩，未合并不同轮次的样本。

这一组程序中，Aether 的中位耗时最低，吞吐量最高。与原版比，吞吐量的 12 轮中位数从 49.51 升至 56.22 MiB/s，增幅约 13.5%。同轮配对时，新版在 12 轮中有 9 轮吞吐量更高，配对增幅的中位数为 7.1%。这两种算法分别描述两组样本的中心位置和每一轮的相对变化。

尾部结果并不一致。新版的 P95 中位数略低，但逐轮比较时有 7 轮高于原版，P99 中位数也从 1.28 升至 1.38 毫秒。新版最慢一轮只有 32.73 MiB/s，所有轮次均已保留。测试时前一分钟负载均值为 8.40 至 13.93，不宜把这些数值视为其他主机、GPU 或交互负载下的性能承诺。

## 条件和边界

- 使用隔离的 Xvfb 21.1.12、D-Bus、HOME、XDG 目录和工作区宿主。每次启动单个前台窗口，无窗口管理器、无合成器。X11 屏幕 2560×1600，缩放 1。所有产品请求 DejaVu Sans Mono 14 和 5,000 行回滚。字体回退和渲染路径各不相同，不保证物理像素大小完全相同。
- 由前台程序报告和确认 120 列 × 40 行的实际 PTY 网格。统一用直接启动的测量程序，不加载用户的 shell 配置。关闭 Eva 和本地伙伴。GTK 使用 Cairo，WebKitGTK 2.52.6，Ember 选择 glow，Frost 使用 tiny-skia，OpenGL 采用软件渲染。每个 OpenGL 客户端限制为两个 llvmpipe 线程。
- 每个二进制在 12 轮中两次排在第一位。前六轮顺次轮转，后六轮反向轮转。测量中不触发构建。共享机器上有其他进程运行，负载和频率波动会影响结果。Intel Core Ultra 7 270K Plus，24 个逻辑 CPU，约 30.6 GiB 内存，CPU 调频策略为 `powersave`，Linux 6.17.0-35-generic，Python 3.12.3。
- 仅比较实际测试的 release 可执行文件。Aether 原版来自 `ba0f454`，升级版在增加了可回退的 Unified 布局后构建。独立保存的二进制均核验 SHA-256。运行前核对窗口和桌面 PID，探针在测量前后核对实际可执行文件和进程启动标识。工作树未提交，不以提交号替代二进制身份。
- 使用 `single-process`。样本里的 CPU 时间和每批前后读取的 RSS 仅涉及桌面主进程，尤其不含 WebKit 的子进程。不能据此比较完整应用的内存或 CPU。准备阶段另试过进程树采样，Anvil 在采样时子进程集合发生变化，探针拒绝给出结果。这项失败没有作为零值计入，也没有把两种采样方式混用。

## 复算

[原始计时样本](output-samples.json)记录运行顺序、二进制及探针哈希、窗口大小、前一分钟系统负载、主进程统计和每一批的纳秒值。在 Aether 根目录执行以下命令。

```sh
python3 - <<'PY'
import collections, json, math, statistics
data = json.load(open("docs/output-samples.json"))
groups = collections.defaultdict(list)
for row in data["runs"]:
    t = sorted(row["elapsed_ns"])
    n = len(t)
    assert n == 100 and t[0] > 0
    q = lambda p: t[math.ceil(p*n)-1]/1e6
    groups[row["app"]].append((statistics.median(t)/1e6, q(.95), q(.99),
                               row["bytes"]*n*1e9/sum(t)/2**20))
for app in sorted(groups):
    assert len(groups[app]) == 12
    print(app, *(f"{statistics.median(v):.2f} ({min(v):.2f}–{max(v):.2f})"
                 for v in zip(*groups[app])))
PY
```

## 复测

先准备六个独立的 release 桌面程序。下例使用 Bash，在 Aether 根目录设置 `OLD_AETHER` 指向原版桌面程序。需要 Xvfb、xauth、xdotool、D-Bus 和 Cargo 锁定的共享核心检出。每次测试都创建新目录，保留失败记录。发生超时、进程变化或几何不符时，该次测量无效。

```bash
set -eu
out=$(mktemp -d)
declare -A binaries=(
  [aether]="$PWD/target/release/tauri-terminal-lab"
  [aether-old]="$OLD_AETHER"
  [anvil]="$PWD/../anvil/target/release/anvil"
  [ember]="$PWD/../ember/target/release/ember"
  [forge]="$PWD/../forge/target/release/forge"
  [frost]="$PWD/../frost/target/release/frost"
)
failed=0
for round in {0..11}; do
  apps=(forge aether-old anvil aether frost ember)
  if ((round >= 6)); then apps=(ember frost aether anvil aether-old forge); fi
  for i in {0..5}; do
    name=${apps[(round+i)%6]}
    xvfb-run -a -s '-screen 0 2560x1600x24 -nolisten tcp' dbus-run-session -- \
      python3 -B scripts/test-x11-family-input.py --workload dsr "${name%%-*}" \
      "${binaries[$name]}" "$out/$round-$name" --samples 100 || failed=1
  done
done
printf '结果目录 %s\n' "$out"
test "$failed" = 0
```
