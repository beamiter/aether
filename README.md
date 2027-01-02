# Aether

Aether is an experimental Linux terminal built with Tauri 2 and the shared Rust
`jterm_engine`. Rust owns ANSI parsing, screen state and input encoding; the
WebView renders validated frames on Canvas. There is no xterm.js or JavaScript
ANSI parser. **This is not a daily-use terminal.**

[工作区使用说明与四端对齐范围](docs/WORKSPACE-PARITY.md) · [五端输入时延与空闲开销](docs/INPUT-LATENCY.md) · [五端彩色文本滚动测试](docs/OUTPUT-THROUGHPUT.md)

## Shared core

The three Cargo workspaces pin their shared crates, including `jterm_media`,
to the same Git revision. A sibling checkout of `../jterm_core` supplies the
optional sender scripts and media test fixtures shown below.
`jterm_runtime` owns the local PTY, direct child and
output drain. Its `jterm_engine::terminal::Terminal` owns parsing, screen
state, input encoding, history and immutable frames. The session host supplies
each frame stream's epoch. Run `python3 scripts/check-core-pin.py` to verify
that every shared package in the manifests and lockfiles uses that Git commit.
[Core upgrade verification](docs/CORE-UPGRADE.md)

Local Shell and jsh tabs and new sessions on the SSH helper use
`TERM=jterm-256color`. The shared entry specifies the supported cursor and
screen controls, 256-color palette, function keys and bracketed paste.
The Debian package installs the compiled entry under `/usr/share/terminfo`.
The standalone binaries also supply the same entry to ncurses through the
child environment. The real Vim PTY check uses this profile for editing,
Unicode text, resizing and returning from the alternate screen.

## Mirror a live tab across terminals

Use the Linux five-terminal phone service or run `jwm-remote terminal session serve`
in a separate window. Add `--allow-input` if you intend to grant editing.

Right-click a writable, non-private local tab and choose **Share to Pool / Manage…**. Check the selected pane and choose view, propose or edit.
Editing grants command execution under the source account. For editing,
choose `3`, type `edit` to confirm and press Enter to accept the default name.
Choose **5** in the management tab to open any missing mirrors in Frost,
Ember, Anvil and Forge. Click **Ember** for a new Ember window. You can also
use the arrow keys and Enter or type an app name.
Keep the source tab open. In an existing window, right-click a terminal tab
and choose **Probe Session Pool…**. Select one session or click **m** to
select several, then **o** to open separate windows. Each receives its own input.
With a paired device, choose **v** for viewing or **w** for control on the
source and confirm. Use **x** to withdraw the publication and keep the local share.

Check the top bar before typing. Ctrl+O shows members and shortcuts.
In an editable mirror, press Tab on that page to block input from this
window while keeping proposals available. Esc returns to the mirror.
Ctrl+T reserves or releases shared input. Ctrl+G toggles the proposal board.
Ctrl+Q detaches the current mirror. Use **Share to Pool / Manage…** on the
source tab again to invite a relay guest or stop sharing while keeping the
original tab open.

With an updated `jwm-remote`, **Ctrl+F** searches the current output locally.
Use ↑ and ↓ to select matching lines, PgUp for older history and Esc to return.
Current source panes accept modified arrows such as Shift+Left. To pause
input from all mirrors and agents, select **p** in the management tab.
Use **u** and confirm with `edit` to resume. Check the restored mirror and
press Ctrl+G before typing. **+** adds time to the same live share.

### Open the other four terminals from a shell

Run these commands one at a time in another shell on the same graphical
desktop under the same account. Match the app, PID and pane number in the
list. Replace `PANE_ID` with that pane's ID and `SESSION_ID` with the session
ID printed by `share`. Skip the second line for an existing share.

```bash
jwm-remote terminal session list
jwm-remote terminal session share PANE_ID --role edit --minutes 120
jwm-remote terminal session open SESSION_ID
jwm-remote terminal session status SESSION_ID
```

With one Aether share, `jwm-remote terminal session open aether` skips
online display names. Names are self-reported. Use `--to ember` for another
Ember or `--to all` for four new windows. Check that the mirrors follow
live output and [verify connected members](https://github.com/beamiter/jwm/blob/master/README.md#open-the-other-four-terminals-from-the-command-line).

## Terminal session synchronization

On a fresh launch, Aether opens a local PTY. When jsh is on the application's
PATH and no explicit shell is saved, the initial view is **Unified**. Otherwise
Aether opens the configured shell. A saved layout takes precedence and is
offered for explicit restoration. **Settings → On startup** controls launch behavior. Select **Welcome** for
the session chooser. **New tab · Ctrl+Shift+T** chooses Shell, Block, Unified or
Chat independently for the shortcut and **+** button. **Follow startup** keeps
the previous behavior. The default action falls back to Shell when jsh
is unavailable. A new tab never submits a command from a previous session.

While the first plain local Shell is opening, the focused terminal can keep
up to 64 directly typed printable ASCII characters for two seconds. It sends
them once the original shell confirms its identity. Press Enter only after
the shell opens. An early Enter, shortcut, paste, composition, focus change
or timeout discards the whole prefix. Click the terminal and retype the
command if prompted. This does not apply to safe mode, `-e`, restored sessions,
SSH, private panes or additional tabs.

Use the top-right menu on the welcome screen to change the wallpaper.
**Winter** opens by default. Move the pointer through the falling snow to
scatter the flakes. **Christmas** adds lights and a walking reindeer.
**Aura** follows the pointer with a soft glow. Try **Rain** for a city
through wet glass, **Aurora** for northern lights, **Sakura** for falling
blossoms, **Ocean** for a school of fish or **Meteors** for shooting stars.
**Daylight** follows the computer's local clock through dawn, daytime,
sunset and night, updating the sky every minute. **Dunes** layers terracotta
sand beneath a warm sunset, **Fireflies** lights a moonlit forest and
**Orbit** places a ringed planet above a quiet starfield. The twelve scenes
share the same welcome and workspace controls.

Hover or focus a scene to preview the background. Arrow keys browse the
grid, Home and End jump to its edges, and Enter or a click applies the
choice. Escape or closing the menu restores the saved background.

By default, the same scene stays behind **Block**, **Chat**, **Unified** and
**Shell** with softer lighting. Clear **Keep background** to limit the scene
to the welcome screen. You can also switch scenes under **Settings →
Wallpaper** and toggle **Keep wallpaper in terminal sessions** there, even
if the welcome screen is disabled. Animation slows during typing and terminal
output. After 12 seconds without input, it uses fewer frames even if commands
are still printing. Moving the pointer restores the interactive rate.
Animation pauses when the window loses focus or a modal dialog opens.
Clear **Animate wallpaper** in Settings to keep the welcome and workspace
scenes still. **Toggle wallpaper animation** in the command palette does the
same, also searchable as `切换壁纸动画` or `壁纸动画`. To assign a shortcut,
bind `wallpaper:motion` in **Keyboard shortcuts**. The preference is saved
independently of the scene and visibility, with animation enabled by default.
Resuming preserves the animation phase and respects reduced-motion settings.
Daylight's local clock still updates once per minute while the window is active.
At dawn and dusk, the reflections of the sun and moon fade in and out
on opposite sides of the lake.

In the command palette (`Ctrl+Shift+P`), type `wallpaper:` or `壁纸：` to
list all 12 scenes with their English and Chinese names, theme symbols and
current choice. Type a name after the prefix to filter, such as `wallpaper:aur`
or `壁纸：极光`. Parts inside names work too, such as `wallpaper:ora` or
`壁纸：花`. Exact names also work on their own, including `RAIN`, `雨夜`
and `雨幕`. Choosing a scene saves it and shows the workspace wallpaper while
retaining the animation preference. Escape leaves the previous choice intact.
An unknown name inside the wallpaper scope has no executable result.

Use `wallpaper:show` / **Show wallpaper** (`显示壁纸`) or `wallpaper:hide` /
**Hide wallpaper** (`隐藏壁纸`) to set visibility explicitly. Repeating either
action preserves its state, scene and motion preference. The current scene
remains marked in the palette even while hidden.

The command palette also offers **Copy current directory**, **Toggle workspace
wallpaper**, **Next wallpaper** and **Previous wallpaper**, even when the welcome
screen is skipped. The wallpaper commands save the choice, and cycling enables
the workspace background. Search for `复制当前目录`, `切换壁纸`, `下一张壁纸` or
`上一张壁纸`. These actions have no default keybindings. Copy current directory
reads the active non-private local shell's current directory at activation.
Remote shell directories remain unavailable through this action.

Aether remembers both choices independently of the terminal palette and
startup view. The desktop's reduced-motion preference keeps the scene still.
The terminal grid shows the wallpaper only where the background matches the
palette's default RGB, including explicit colors with that exact value.
This also applies to fullscreen alternate-screen applications such as Codex
CLI. Their colored backgrounds, selection and cursor remain visible. Turning
off **Keep background** restores opaque default backgrounds on both screens.

For a single tab, open the command palette (`Ctrl+Shift+P`) or the sidebar
**New session** menu and choose **New Shell tab**, **New Block tab**,
**New Unified tab** or **New Chat tab**. These actions leave the running
session and both preferences intact. Shell uses your configured shell.
The three explicit jsh actions are disabled in safe mode or without jsh.

You can type your first line while a new local jsh finishes starting.
Aether waits for the editor to enter raw mode before forwarding keys or
the **Send line** action. Startup scripts that read the terminal can still
receive input after five seconds. See [input routing](docs/INPUT-EDIT-ROUTING.md).

Try `aether --mode unified` for one continuous transcript, or
`aether --ide ./project` to open a project directly in the Vim9 workbench.
Switch views from the header to keep using the same shell and working directory.
Saved groups record Unified as a preference on the local view ID. The previous
grouped release can open those views in Block and retain their geometry.
Switching back to the new version restores Unified for matching views.

The left rail opens the workspace, Files, the live terminal, API conversations,
search, Remote Desktop, Vim9 and Notebook. Drag either sidebar separator, or
focus it and use the arrow keys. Press Enter or double-click to reset its
width. Narrow windows use an overlay that leaves the saved width intact.
Ctrl+wheel over a terminal adjusts its font. Over the surrounding interface it
adjusts the UI size independently.

The active writable PTY follows the pane size by default. To set a fixed
size, open **Session controls**, enter the rows and columns, and choose **Apply size**.
Inactive local-only panes keep their PTY size until they take focus. With
**Fit terminal to pane** enabled, writable PTYs in a mixed split follow their
visible pane sizes. Restored read-only SSH panes keep their remote geometry.

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+T` / `Ctrl+Shift+W` | Open a local shell / close the active shell |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous workspace tab |
| `Ctrl+PageDown` / `Ctrl+PageUp` | Next / previous workspace tab |
| `Ctrl+Alt+P` | Switch to the last used workspace tab |
| `Ctrl+Alt+PageDown` / `Ctrl+Alt+PageUp` | Next / previous pane in the current tab |
| `Ctrl+Shift+Alt+P` | Return to the last used pane in the current tab |
| `Ctrl+Shift+L` | Find a terminal tab or pane |
| `Ctrl+Shift+Alt+L` | Focus the terminal filter in the sidebar |
| `Ctrl+1`–`Ctrl+8` / `Ctrl+9` | Select a numbered terminal tab / the last tab |
| `Ctrl+Shift+E` / `Ctrl+Shift+D` | Split left/right / top/bottom |
| `Ctrl+Shift+X` | Swap the active pane with the next visible pane |
| `Ctrl+Alt` + arrow or H/J/K/L | Focus a pane in the requested direction |
| `Ctrl+Shift+Z` / `Ctrl+Shift+Enter` | Maximize or restore a pane |
| `Ctrl+Shift+Alt` + arrow | Move the nearest divider on the requested side |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Increase / decrease / reset terminal font size |
| `Ctrl+Alt+=` / `Ctrl+Alt+-` | Increase / decrease native window opacity |
| `Ctrl+Shift+F` | Search retained history in the active local or compatible SSH shell |
| `Up` / `Down` in history search | Recall a query and its matching options or restore the original draft |
| `Ctrl+Shift+C` | Copy selected text or a contiguous range of command, output and visible terminal regions |
| `Ctrl+Alt+R` | Find and replace in a frozen selection, then copy or insert for editing |
| `Ctrl+Shift+P` | Open the searchable command palette |
| `Ctrl+\` / `Ctrl+Alt+B` | Toggle the sidebar / its Terminals list |
| `Ctrl+Shift+O` / `Ctrl+Shift+R` | Open Settings / reload keyboard shortcuts |
| `Ctrl+Shift+S` / `Ctrl+Alt+I` | Remote hosts / Vim9 Workbench |
| `Ctrl+Shift+Alt+A` / `Ctrl+Shift+Alt+T` | Toggle API chat / open the task queue |
| `Ctrl+Alt+G` | Review Shell Agent suggestions in local jsh |
| `Ctrl+Shift+Alt+G` | Find CLI agent sessions |
| `Ctrl+Shift+H` / `Ctrl+Shift+M` | Command history / workflows at a writable jsh prompt |
| `Ctrl+Shift+G` / `Ctrl+Alt+F` | Find in completed commands and output |
| `Alt+Up` / `Alt+Down` in command search | Recall queries with their scope and filters, keeping plain arrows for hits |
| `Ctrl+Shift+Alt+F` | Search across non-private local jsh panes |
| `Alt+Shift+F` | Filter lines in one captured output |
| `Ctrl+Shift+Space` | Quick Select paths, links, IDs and other values for copying |
| `Ctrl+Up` / `Ctrl+Down` | Select adjacent commands at an idle integrated prompt |
| `Ctrl+Enter` on a selected heading | Review one live command in a native dialog before running it again |
| `Ctrl+Shift+N` / `Ctrl+Shift+A` | Jump to the oldest retained command / select all visible commands |
| `Ctrl+Shift+Alt+C` | Copy the output of one selected command |
| `Ctrl+Shift+Q` / `Ctrl+Alt+Z` | Ask about the selected command / fold or expand selected outputs |
| `Ctrl+Alt+E` / `Ctrl+Alt+X` | Review a failure in chat / review a suggested correction |
| `Ctrl+Shift+K` | Review clearing the current transcript, with Undo available |

In **Find tab** (`Ctrl+Shift+L`), choose **Panes** to search individual
terminals across all tabs. With one split tab, the picker opens in **Panes**.
Use the arrow keys to highlight a result. `Tab` moves focus directly to
that result and `Enter` activates it. If the selected terminal closes or
becomes unavailable, choose again with ↑, ↓ or Tab before pressing Enter.
`Ctrl+Tab` switches between **Tabs** and **Panes** while keeping the query.
The picker keeps the same terminal highlighted where possible, then looks
for a match in the same tab. Scroll to read other results without losing
your place when a title changes. If a long title is cut off, hover over it
to see the full public title. Duplicate numbers stay visible.
`Ctrl+F` selects the query for editing. The command palette
also offers **Find terminal pane** (`session:find_pane` in shortcut settings).

Try `is:split -is:active` in **Panes** to find another pane in a split.
Each result uses that pane's own title, directory, type and mode. Pinned
and marked flags belong to its tab. Private panes hide their titles,
directories, modes and shell numbers. Switching preserves the split layout.

Use the up and down arrows or `Ctrl+P` and `Ctrl+N` to cycle through available
results. Use `Page Up` and `Page Down` to move a page at a time. Press Enter
to switch. In the search field, `Ctrl+Home` and `Ctrl+End` select the first
or last available result while plain `Home` and `End` move the text cursor.
With a result focused, plain `Home` and `End` also select the first or last
available result.

Combine tab filters with words or quoted phrases. For example,
`type:local mode:unified -is:current` finds other local Unified tabs.
Use commas for alternatives within a filter, spaces to combine filters
and a leading minus sign to exclude matches.

| Filter | Accepted values |
|---|---|
| `type:` | `local`, `ssh`, `docker`, `remote` |
| `mode:` | `shell`, `block`, `unified`, `chat` for local tabs |
| `is:` | `pinned`, `marked`, `split`, `private`, `active` (also `current`), `available`, `unavailable` |
| `panes:` | Parent tab's pane count, e.g. `2`, `2+` or `2-4` |
| `title:` | Search the displayed title for the rest of the query, including spaces and literal filter names, e.g. `title:Build is:split` or `标题：is:split` |
| `dir:` | Exact visible local directory, case sensitive, e.g. `dir:"/work/Client A"` |

Chinese filters work too. Try `类型：本地、SSH 状态：置顶`, `模式：统一` or
`目录：「/项目 甲」`. Use `"type:ssh"` to find the literal phrase in a label.

Use `is:private` or `状态：私密` (also `状态：隐藏标题`) to find tabs with
hidden title details. `-is:private` finds the remaining tabs. The filter uses
the title privacy setting, so a visible title containing “Private” is ordinary
text. Private titles, directories, modes and shell numbers stay concealed.

`panes:2+ -is:active` finds another tab with at least two panes. `窗格数：2-4`
matches the closed range from two to four. Counts belong to the candidate's
whole tab, including panes hidden by maximization, in both Tabs and Panes.
Use decimal positive integers from 1 to 4294967295, a trailing `+` for at
least, or a `-` between range endpoints. A leading minus excludes the range.
Repeated conditions take their intersection. Invalid conditions or queries
over 512 UTF-16 units leave no switchable results. Returning focus to the
window revalidates results before enabling selection.

The sidebar's **Filter tabs** field accepts the same filters. Press
`Ctrl+Shift+Alt+L` to reveal it and select the query. Use ↑ / ↓ or
`Ctrl+P` / `Ctrl+N` to highlight an available row in the expanded sections,
then press Enter to switch. `Page Up` and `Page Down` move one visible page.
`Ctrl+Home` and `Ctrl+End` jump to the first and last available rows.
Escape clears the filter. With the field empty, Escape returns focus to
the workspace. Remap the shortcut with `ui:filter_tabs`.

In the sidebar tab list, press ↑ or ↓ to move focus, Page Up or Page Down
to move a page, or Home or End to jump to either end. Press Enter to
switch, Esc to return to the active shell, or Tab to reach the next
control after the list.

A tab row represents its selected pane. To find a background pane without
expanding **Local panes**, choose **Search all panes** or press `Ctrl+Enter`.
This opens **Panes** with the sidebar query, even when no sidebar row matches.

The palette matches command names, shortcuts and visible tab titles. Use
`>` for actions, `#` for tabs, `@` for command history, `:` for workflows,
`?` for conversations, `/` for entries in the current Files folder,
`!` for workspace command search and `=` to draft a Shell Agent request.
Opening a draft leaves it unsent. Full-width prefixes such as `＃` and `？`
also work. Use `Ctrl+Tab` or `Ctrl+Shift+Tab` to change the scope without
retyping. From the search field, press Tab to focus the scope buttons.
Browse them with ← / → and press Enter to choose a scope. Press Tab twice
from the search field to jump directly to the highlighted result. Press `Ctrl+F`
from a result to select just the search text, keeping the prefix. Press
Enter to open the selected search. History and workflows still require an
explicit insertion and a separate Enter at the shell.

In **@ History**, a trailing space is part of the search. For example,
type `@ git` followed by a space to look for `git status` without matching
`git-lfs`. If a search exceeds the palette limit, press `Ctrl+F` and type
a shorter query. The palette keeps Enter inactive until the query fits.

In **# Tabs**, try `# is:split -is:current`, `# panes:2+` or
`# dir:"/work/Client A"`. The tab picker’s filters work here too. Plain text
also matches visible tab details and title abbreviations. Use `title:` to
search a literal title that contains a filter name. Press `F5` to refresh
the list without losing the query. A focused result stays on the same tab
and pane when possible. If it disappears or reconnects, choose a result
again before pressing Enter. Hidden titles, directories, shell numbers
and presentation modes stay private.

### Shortcut overrides

In **Shortcuts**, choose **Find by key** and press a combination to see
its current action. Escape cancels key lookup. Filter by **Bound**,
**Unbound** or **Changed** to check overrides and see the original defaults.
Use ↑ and ↓ or `Ctrl+P` and `Ctrl+N` to browse results. Press `Page Up` or
`Page Down` to move by the visible list height and `Ctrl+F` to edit the filter.

Choose **Configure** or press Enter on a result. Pick an active or default
key, or choose **Record key** and press a new combination. The preview
identifies any action that would lose the key. Check **Unbind** to remove
an active binding. If that binding changes during a reload, select a key
again before copying. Press Esc to stop recording. From the editor, Esc
returns to the same action in the filtered list. Tab and Shift+Tab cycle
through the dialog controls.

**Copy entry** copies one TOML line. Paste it into your configuration file,
replacing any existing entry for the same key, including alternate spellings.
The dialog leaves the file untouched.

Use **Shortcuts** to see the current bindings and their action names. Add
overrides to `$XDG_CONFIG_HOME/aether/keybindings.toml` (usually
`~/.config/aether/keybindings.toml`) using entries such as
`"ctrl+alt+t" = "session:new"`. Use `"none"` to unbind a shortcut. Aether
reloads edits while running and keeps the previous bindings if the file cannot
be read or parsed. Shortcut chords use the same aliases as the other terminals.
The dialog, `--check-config`, `--doctor` and backup recovery validate action
names and reserve Ctrl+V, Ctrl+Shift+V, Super+V and Shift+Insert for paste.
In the terminal, Ctrl+V pastes text without line breaks directly. For text
with line breaks, check the preview and escaped original first. A line break
can execute a command. Press `Tab` to read from the first line, then `Tab`
again to inspect the escaped original. It shows hidden formatting and
nonstandard spaces as escapes such as `\u00a0`. Press `Esc` to cancel.
For one plain command followed by a single CR, LF or CRLF, **Paste without
newline** drops just that ending and keeps the spaces. This option is
unavailable for tabs and hidden formatting. **Send original** keeps all
line breaks. The terminal handles bracketed paste at delivery.

For images, local applications receive Ctrl+V so they can
read the desktop clipboard. In a recognized fullscreen Codex session over
SSH, the shortcut uploads a clipboard image to the connected host.
Ctrl+Alt+V stays available to terminal applications. Vim keeps plain Ctrl+V
for block selection inside the workbench. Invalid entries
are skipped during live reload. A backup with any invalid entry is rejected.
The following action names also work in existing family configurations.

| Aether action | Accepted aliases |
| --- | --- |
| `session:new_shell` | `new_shell_tab` |
| `session:new_block` | `new_block_tab` |
| `session:new_unified` | `new_unified_tab` |
| `session:new_chat` | `new_chat_tab` |
| `ui:command_palette` | `toggle_command_palette`, `open_palette` |
| `agent:toggle` | `open_agent` |
| `remote:hosts` | `show_remote_picker` |
| `workspace:api` | `toggle_ai_panel`, `open_ai_panel` |
| `history:open` | `history_palette`, `open_history_palette` |
| `workflow:open` | `workflows_palette`, `open_workflows` |
| `block:collapse_selected` | `collapse_selected_blocks` |
| `block:expand_selected` | `expand_selected_blocks` |

### Tab and pane actions

At an empty shell prompt, press `Ctrl+D` to send EOF. If the shell exits
within five seconds, Aether closes its pane after the final output arrives.
Closing the last pane removes the tab and selects a neighboring tab if one
is available. Programs such as `cat` can consume EOF and return to the
shell without closing the pane. Pinned panes and tabs stay open, as do
sessions that require a close review.

Drag a tab to reorder its pinned or unpinned group. To move a pane, drag
its handle over another tab and pause briefly to preview that tab’s panes.
Drop at an edge to split. Escape cancels the gesture. Previewing a tab
leaves focus and PTY ownership in place. A tab with hidden title details
cannot be merged into a public tab. Automatic splits skip named, marked and
pinned tabs. A public split also skips panes with hidden title details.
Use **Tab to split** to choose a specific tab.

Press `Ctrl+Alt+P` to alternate between the two most recently used workspace
tabs, even after pinning or reordering them. Aether skips closed or unavailable
tabs and returns to the last focused pane in each split. The visit order stays
in memory for this window. Remap **Switch to last used tab** with the
`session:recent` action.

Within a split, `Ctrl+Alt+PageDown` and `Ctrl+Alt+PageUp` cycle through
available panes in layout order, wrapping at either end. `Ctrl+Shift+Alt+P`
switches back to the last pane you used in this tab. These shortcuts skip
unavailable panes and leave other tabs alone. Remap them with `pane:next`,
`pane:prev` and `pane:recent` in **Keyboard shortcuts**.

**Find tab** searches local names and SSH destinations in one list. The
command palette also offers **Equalize pane sizes** for every divider in the
visible split. Swapping panes keeps input with the same terminal.

Rename, pin, mark or move a workspace tab from any of its panes. The tab name
and flags stay with the group through restore. Use **Close tab** or **Close
marked tabs** to close full groups. The command palette also offers **Close
other tabs** and **Close tabs to the right**. Pinned tabs and panes are
protected. One running-work review covers the selected groups, and Cancel
keeps their panes, marks and drafts. The review lists each selected pane,
its source and whether its work needs review. For long lists, use Shift+Tab
from **Cancel** to focus the list and the arrow keys to scroll through it.

On Linux, local panes share a process scan at each stage of the review.
Aether verifies each pane separately and repeats the checks before closing.
An incomplete scan stops the group review. If it times out, wait for system
load to settle and start the close action again. Aether never reuses the
previous approval. If the work changes before the group passes review, all
panes stay open. If a pane starts a new job while others are closing, the
final check can keep that pane open for review.
If only some panes close, the status line reports how many closures were
confirmed. If the connection to an SSH host was lost, verify the affected
remote session before retrying. Select a remaining pane if its view did not
resume.

If **Close tab** cannot verify the active shell's work, keyboard focus returns
to that shell unless you have already focused another control. Closing a mixed
group requires a current `aether-terminal-host` that can verify remote work
immediately before close.

Use **Hide title details** to mask a workspace tab's identifying labels in
the strip, picker, pane headings and close review. A tab's context menu can
also change privacy while it is parked. The setting survives both restore
and WebView handoff. **Show title details** reveals the stored labels.

**Session** contains connection, detach, geometry and diagnostic controls.
**Recover output snapshot** resynchronizes the current view. **Detach view**
leaves the shell running for **Reconnect view**, which restores the output in
read-only mode. Reloading the desktop page also leaves the local shell running.

**Clipboard** controls OSC 52 reads and writes for programs in local and
built-in SSH terminals. Each direction and terminal type has a separate
opt-in that starts disabled. Permission applies to the active writable
terminal in the focused native window. Switching views, blur, recovery and
document replacement retire pending clipboard access. Writes reject spoofing
characters and payloads above 100 KiB. Reads return valid UTF-8 and cap the
encoded reply at 4 MiB. A denied read returns an empty reply. Built-in SSH needs
a current terminal owner and SSH helper. Native X11 and Wayland checks cover
exact clipboard bytes, focus changes and inactive terminals.

Use **+** on the terminal toolbar or the **New session** menu to open a second local shell. Select the
tabs under **Terminals** in the sidebar to return to each shell's output, draft, and working process.
A custom name takes priority over the shell’s OSC title, then the current directory.
A tab that was parked with idle, healthy input can write again after its current snapshot is
acknowledged. Switching does not submit drafts or repeat pending input. Closing
the active shell leaves any surviving tab available for selection. **Detach
view** and **Reconnect view** still provide an explicit read-only path.

Use the local pane actions to rename, mark, pin, duplicate or move a local
pane. Pinning places it before the unpinned panes and protects it from ordinary
close. Duplication opens a fresh PTY with the same shell, presentation and observed
working directory. Newly created split panes inherit the focused shell’s
directory through a pinned native directory descriptor.

Closing a terminal with running or unverified work asks for confirmation.
**Cancel** keeps the shell, its draft, and the current layout. Plain shells
without prompt integration can require confirmation after input. Closing the
window checks all retained local PTYs, including parked tabs. SSH PTYs remain
with their remote owner when the window closes.

**Split focused pane** or the split shortcuts divide the focused leaf along
either axis. A local window can contain up to eight live PTYs. Use the balance
control to resize the focused split, and **Maximize pane** to temporarily give
the focused terminal the whole layout. Click another pane or use
**Ctrl+Alt+Arrow** to transfer keyboard focus. Closing a pane collapses its
split and retains the remaining shells.

Press `Ctrl+Alt+M` or open **Pane → Pane map** to number the visible panes.
Press a number or click a pane to focus it. Hold Shift while choosing a
number, or choose **Swap** and click a target, to exchange positions while
keeping the active shell and draft. Arrow keys move between available
panes. A narrow split uses a numbered list, where ↑ and ↓ follow list
order. Home and End jump to the first and last available panes. Press
Enter to confirm or Esc to cancel. You can rebind `pane:map` in
Keyboard shortcuts.

Choose **Pane → Move pane to new tab** to give the active local or SSH pane
its own tab. The same shell keeps keyboard focus and its unsent draft. The
other panes stay together in the original tab, which retains its name and
mark. Both tabs keep the original pin and title privacy settings. Restore a
maximized split first. To assign a shortcut, use `pane:move_to_tab`.

Open **Pane** in a split tab to arrange its panes. Choose **Grid** to
balance them across rows, **Columns** for equal widths or **Rows** for
equal heights. **Main left** gives the active pane 60% of the width and
stacks the others on the right. **Main top** gives it 60% of the height
and places the others side by side below it.

Choose **Previous** to switch back to the arrangement you had before
applying a preset, including the divider positions. Choose it again to
switch between the two layouts. Each tab keeps its own previous layout
while it contains the same panes. Restarting Aether clears **Previous**
but keeps the current layout available for restore. If a pane is maximized,
choose **Restore split** or press `Ctrl+Shift+Z` before changing layouts.

Each workspace tab owns its own split, divider ratios and last focused pane.
Switch workspace tabs from **Terminals** in the sidebar or **Find tab**. The retained pane
controls let you select a particular shell directly. The **+** button and
`Ctrl+Shift+T` open a new local workspace tab from either a local or SSH pane.
**Duplicate tab** opens a fresh local shell and copies the current tab's name
and title privacy. Both actions use the default local directory when invoked
from SSH. Adding a pane from another tab moves that pane and leaves the other
tab's remaining split available.

To place a running local or SSH tab in the split, select it under **Tab to
split** and choose **Add tab as pane** along the desired axis. Select a pane
heading or use directional focus to send keyboard input to that PTY. Mixed
splits use a current `aether-terminal-host` on the SSH host.

Drag a tab onto an edge of a visible pane to add it to that split, or drag a
pane heading back to the sidebar list. The shell and its pending draft follow the
move. Releasing over the middle of a pane cancels the drag.

After restarting Aether, **Restore shell tabs** opens fresh local PTYs and restores
tab order, the active tab, each shell type and Terminal Chat preference, each
tab's independently observed working directory, and the saved split tree and
proportions. Saved directories are checked before opening the first PTY. A
missing directory leaves the previous checkpoint available and reports the
restore error. Older layouts without directory metadata retain their startup
default. **Split** also offers a simple two-pane
layout. **Single pane** parks the peers while their shells continue to run.

Local pane headings show the working directory and the Git branch and dirty
state when available. **Notifications** controls the minimum duration for
completion alerts from jsh commands in inactive panes or unfocused windows.
Enter 1 to 86,400 seconds, with up to three decimal places.
Saving the same settings preserves timers for running commands. If Aether
cannot save the preferences locally, the dialog reports that the change
applies to this window only.

Open **Git changes** from the branch button to review local changes.
Press `Ctrl+F` and enter path fragments separated by spaces. Filter the
loaded paths by group, including untracked files and conflicts. For example,
`is:staged status:M,A ext:rs,ts -dir:vendor` finds modified or added Rust
and TypeScript files in the index outside the top-level vendor directory.
Use `dir:"src/Client A"` for a subtree or `dir:.` for files at the root.
Directories are case-sensitive and relative to the repository root.

Combine up to 16 field filters with case-insensitive path fragments.
Prefix exclusions with `-`. Quote phrases and literal filenames such as
`"-notes"` or `"is:staged"`. Use `is:` with staged, unstaged, untracked or
conflict. Use `status:` for Git codes `M`, `A`, `D`, `T`, `U` or `?`.
Extensions can include multiple parts, such as `ext:d.ts`.
Use the arrows, Page Up and Page Down to browse. `Ctrl+Home` and `Ctrl+End`
reach the first and last files. Press Enter to open a diff. Filtering keeps
the current preview in place. `F5` refreshes Git and preserves the filters.

Press `F3` to find literal text in the displayed diff. Search all lines,
additions or deletions, and use **Aa** to match case. `F3` and `Shift+F3`
step through up to 4,096 matches. The query follows the file you select
until you close the search or leave Git review. `F7` and `Shift+F7` jump
between change blocks. Very long lines scroll horizontally even with
**Wrap** on.

Press `Ctrl+G` to browse changes in the open diff. Enter `42` or `+42` for a
new line, `-42` for an old line, or `#2` for the second change block. Type
text to find the first matching heading or edited line in each block.
Use the arrows or Page Up and Page Down to select, Enter to jump, or Esc
to return without moving. Typing an address only searches displayed rows.
If a nearby line is missing, choose **Load ±… lines** to reload this
diff with more context and jump to the line. Lines beyond the preview
limits may still be unavailable.

Use **Context** to choose just the edits or 3, 10, 30 or 100 unchanged
lines on each side. This works for staged and unstaged changes and for
comparisons with local main. The setting follows the selected files until
Git review closes. Changing it keeps the filters and looks for the current
line or search match in the updated preview.

Press `F6` or choose **Side-by-side changes** to align deletions on the
left and additions on the right. Unchanged lines appear once. Switching
views keeps the current search match and uses the same loaded diff.
Similar lines are paired within each change, with large groups paired in
order. On supported WebViews, stronger shading marks the edited part of
each pair (up to 2,048 ranges, on lines up to 2,048 UTF-16 units).
Press `F6` again to return to the unified diff.

For a remote PTY, run `aether-terminal-host serve` on the Linux host and use
**Open SSH shell** with an OpenSSH host alias or `user@host`. The same terminal
view displays local and SSH cell updates. After an SSH interruption, **Recover
output snapshot** can reconnect to the current shell.
[Session identity and wire contract](docs/TERMINAL-SEMANTIC-SESSION.md)

Rust reuses the preceding immutable capture when the revision is unchanged
and shares the cell storage of unchanged rows across stable layouts. Canvas
updates changed rows and the rows affected by cursor movement when row edges
align to backing pixels. On the active text grid, fractional edges can align
in groups of two, four or eight rows. With a 19 px row at 125% scale, a
single-line edit repaints the affected columns across a 95-pixel band of
four rows. At other scales, a fully transparent blank row above or below
the edit can stop the repaint on that side of the active wallpaper grid.
An underline, cursor or colored background disqualifies that row. Without
a safe boundary, painting continues to the edge of the canvas. Fractional
row layouts with images or painted selections still use a full repaint.
Moving the window between display scales also refreshes idle split panes
and inline scrollback.

The active canvas can also copy scrolling rows when the row height is a
whole number of device pixels but the column width is fractional. For
example, 10 × 20 cells become 12.5 × 25 pixels at 125% scale. It repairs
cursor and curved underline pixels on whole glyph boundaries. On the v9
binary channel, Rust packs simple rows with up to six style runs directly
when their palette fits. The encoder counts runs while checking styles
so it can reserve space once, including for wide characters. The lead
and continuation cells retain their own styling. This also handles
multi-character grapheme clusters such as accented letters and joined
emoji. The first pass records the last wide or clustered cell, so the
encoder can skip a second width check on the remaining narrow text. Hyperlinks, images and colored underlines use the general path.
For rows with many different colors, such as truecolor gradients, Rust
can write simple cells straight to the v9 binary buffer. It retains
the original text budget even when only a changed span is sent. The JSON
writer checks each fragment against the frame's byte limit. It writes
single-digit widths and palette indices directly. Copying ignores untouched
padding, including erased backgrounds, and retains written spaces, links
and decorated blanks.

For one-row scrolls at 1×, the default opaque terminal can shift its
canvas directly and paint over the exposed row. Other surfaces keep the
bounded copy path. At 1× or 2×, the active grid can reuse glyphs already drawn
into its cache. It looks up tile positions directly and can draw adjacent
wide and narrow characters together. Across consecutive full rows, the
default canvas can draw unfamiliar glyphs directly and reuse the cached
plain text around them. Each row needs at least three cache hits per miss,
with at most 16 misses across the update. At 1×, if a new glyph appears
beside styled text, the canvas can draw the styled glyphs in place and
count them toward the same limit. Fully cached rows still use the cache.
Small surfaces keep the full-line fallback when new glyphs appear.

Edits on the active text grid can also mix cached plain text with new
glyphs. At 1×, edited spans may be separated by unchanged rows or by
unchanged text on the same row. A few bold or underlined characters can
draw directly while adjacent plain text stays cached. Each styled glyph
counts as a cache miss. Short spans such as counters draw directly
without affecting cache reuse for longer spans. At 2×, mixing new and
cached glyphs requires consecutive rows with one continuous span per row.
Each cached span needs at least 16 cells and three cache hits per miss.
The update can cover at most 511 cells with up to 16 misses across cached spans.
To keep antialiasing consistent in WebKit, the glyph atlas and canvas must
each exceed 16,384 physical pixels when mixing the two drawing methods.
At 1× this size check also applies to fully cached edits.

The local desktop receives frames and shell status through a Tauri Channel.
Rust advances the PTY independently and keeps one delivery in flight until
the view acknowledges it. The live canvas displays direct Kitty RGB, RGBA
and PNG, SIXEL, and inline OSC 1337 files from the local PTY. Color emoji
use the system color font (on Linux, install Noto Color Emoji) and retain the
engine's grapheme boundaries and physical column advances.

The v9 binary desktop Channel plays GIF, APNG, WebP and short video clips,
including VP8 WebM and IVF. On Linux, H.264, AV1 and audio tracks require
ffmpeg and ffprobe. The default tool directory is `/usr/bin`. Set
`JTERM_MEDIA_FFMPEG_DIR` before launch for another trusted absolute directory.
Audio-only files display a waveform. Set
`JTERM_MEDIA_HWACCEL` to `auto`, `vaapi`, `cuda`, `qsv` or `off` before launch.
If a device cannot decode a clip, the decoder retries in software.
Audio is opt-in with `JTERM_MEDIA_AUDIO=1` and ffplay. The bridge starts
playback on foreground acknowledgement. Detached tabs and passive previews
cannot start audio.

The Channel admits up to 32 images with 4 MiB of poster pixels per frame.
Additional composited animation pixels share a 32 MiB limit, with at most
256 frames per clip. Canvas times playback locally, skipping missed frames.
History, JSON recovery and older protocol versions display the poster. Run
`python3 scripts/test-media-canvas.py` with Chromium, Python Playwright and
the FFmpeg tools installed for a PTY-to-Canvas pixel check and an SDL audio
capture using the sibling core fixtures. For the complete Linux desktop app,
build `src-tauri` and run
`python3 ../jterm_core/scripts/native-media-smoke.py src-tauri/target/debug/tauri-terminal-lab --out /tmp/aether-evidence`.

For a longer video, run the following inside an active local desktop shell
from this repository's root. The sender requires FFmpeg and Python 3.

```sh
python3 ../jterm_core/scripts/stream_media.py --width 32 /path/to/video.mp4
python3 ../jterm_core/scripts/stream_media.py --av1 --width 32 /path/to/video.webm
```

The JTS sender transcodes to a paced H.264 or AV1 stream, with optional Opus
audio. Only the foreground, acknowledged view can consume a live stream. It
negotiates playback once per placement with one IPC request in flight.

- A WebView with MediaSource, a compatible fragmented MP4 codec and
  requestVideoFrameCallback can receive compressed video. FFmpeg copies
  the video track from Matroska into short MP4 fragments without decoding.
  The WebView plays a muted, local blob and draws the video into the terminal
  canvas at presentation time. If WebKit decodes pictures without firing
  frame callbacks, the visible view samples the playback clock until the
  callbacks resume. It also checks for new decoded pictures when the
  browser exposes a frame count. This avoids per-frame RGBA IPC. Browser,
  driver and codec support determine hardware acceleration and any copies
  during canvas composition. A compressed path alone does not prove GPU
  zero-copy. Up to four remuxers use two queued 32 KiB chunks each. The
  WebView throttles input above two seconds of queued video and periodically
  evicts old ranges. A stale owner times out after ten seconds.
- Streams with sound enabled and an audio track always use the shared
  FFmpeg and ffplay player to preserve the audio clock. Unsupported codecs
  or WebViews and `JTERM_MEDIA_HWACCEL=off` use this same CPU video path.
  Unchanged samples cost a 16-byte status reply. Changed frames cross IPC
  as copied RGBA8. WebCodecs can transfer the response buffer into a
  VideoFrame. Other engines reuse an ImageData-backed canvas.

A compressed stream has one reader. If decoding fails after negotiation,
restart the sender with the host's `JTERM_MEDIA_HWACCEL=off` setting.

On Linux, Aether requests software compositing for the main WebKit view
only on an unambiguous local X11 display with no visible GPU. This avoids
compiling GPU shaders on the CPU during the first paint. On that path Aether
also uses the shared native video decoder for silent playback. WebKit can
advertise MediaSource support without delivering frames to the canvas.
Audio still requires `JTERM_MEDIA_AUDIO=1`. Wayland, remote sessions, explicit
renderer or driver options and inconclusive device checks retain WebKit's
policy and normal codec negotiation. The terminal does not inject renderer
flags into child shells.

Terminal switching revokes the stream's audio lease, and hidden surfaces stop
requesting frames. A paused or slow terminal can overrun the bounded decoder
queue. In that case restart the sender. History and passive panes have the
stream placeholder only.

For an isolated Canvas comparison, use
`python3 scripts/bench-media-canvas.py --baseline /path/to/previous/web`.
The Chromium check alternates both builds on identical compositor inputs,
compares full-frame pixels and measures drawing plus synchronous readback.
It also tests the WebCodecs transfer and the ImageData fallback. For a full
PTY-to-window check with audio, add `--stream 34` to the native smoke command.

To exercise the v9 bridge and the direct Chromium VideoFrame path together,
run the following from this directory. This muted test starts a local PTY,
streams a 34-second H.264 fixture at 12 fps, checks all 33 color changes in
Canvas and verifies that the last displayed frame is number 408. Playwright
transports the test packets in place of Tauri IPC. Late frames can be skipped.

```sh
cargo build --locked --manifest-path bridge/Cargo.toml --example stream_frame
python3 scripts/test-stream-canvas.py --seconds 34
python3 scripts/test-stream-canvas.py --seconds 34 --compressed
python3 scripts/test-stream-canvas.py --seconds 6 --compressed --av1
```

The compressed checks require MediaSource playback in Chromium and reject
raw RGBA replies. They report binary response bytes including status trailers
before the Playwright test transport. The AV1 fixture uses 128×72 pixels,
the H.264 fixture 96×54. These are functional checks, separate from the
canvas readback benchmark and from the full Tauri audio test.

Images move with their rows and reconnect with the retained shell.
**Recover output snapshot** can
replace an invalid Channel frame or resume compatibility polling after a
transport stall. SSH terminal sessions use polling over the existing relay.

Local terminal applications can request mouse clicks, dragging and wheel
reports. Hold **Shift** to select text or scroll the Aether view while the
application has mouse tracking enabled. The reports target the active,
painted terminal grid.

Resizing changes the local PTY geometry immediately. Aether continues to
process output and input while holding the last complete frame through a
short repaint burst. It publishes once output is quiet or the one-second
hold limit is reached.

Open **History** to read the active shell's archive. The grid displays
retained styles and images at the current terminal width. With the grid
focused, press `Page Up` or `Page Down` to read one screen at a time.
Each step overlaps one row and continues across snapshots, even while the
shell prints more output. If a read is pending, Aether remembers up to
eight more key presses. The last visible snapshot stays still at its end.

Select cells in the grid or use the text field to copy its snapshot.
While selecting text or viewing a search match, paging stays inside the
current snapshot.
Use **First rows** or **Latest rows** to jump across a long log. With the
archive grid or text focused, press `Alt+PageUp` or `Alt+PageDown`.
Each jump gets the current end of the archive and keeps it still for
reading as more output arrives. Jump again to see newly archived rows.
Jumping ends navigation through the current search results and keeps the
query in its field. **Back to terminal** returns to the live screen.

When you switch local tabs, Aether remembers which archived row you
were reading. You can change the terminal font or split the workspace
in another tab. On return, History locates the same source row at the
new width and scales the partial row and column offsets with the font.
If that source has left scrollback, use **Refresh** to read the retained
rows.

Press `Ctrl+Shift+F` in the terminal to search inside the active pane.
Reopening Find selects the previous query so you can type a replacement.
The query and results appear above the archive tools. If session controls
would cover the query in a narrow pane, Aether dismisses the overlay.
**Find in terminal history** searches the active shell and selects the match.
To look up text you see in the archive, select one line or part of a line
and press `Ctrl+F` or click **Use selection**. The text fills the search
field as a literal, keeping **Match case** and clearing **Whole word**
and **Regular expression**. Press Enter to search. If the
current match is still selected, `Ctrl+F` returns to the original query
and keeps its regular expression and navigation position. **Use selection**
can still turn that match into a new literal query.

To see what happened around a short match, click **Show context** or press
`Alt+Enter` on the selected result. Aether opens the surrounding archive
at the current terminal width and keeps the original occurrence highlighted,
even when the same message appears several times. Select and copy the nearby
lines or continue through the same search with F3 and Shift+F3. This action
requires a projected archive. If a match cannot fit in one page, the
original result stays visible.

SSH search and verified archive selection require a current `aether-terminal-host`
relay. New SSH sessions on that helper retain up to 10,000 rows within the
engine's byte budget. Older helpers continue to provide text snapshots.
**Match case** defaults on. Turn it off for Unicode case-insensitive matching,
or enable **Regular expression** for pattern matching. **Whole word** requires
a Unicode word boundary on both sides, just like completed-command search.
For example, searching for `task` skips `task_1`. Combining marks belong to
the preceding word. A soft wrap inside a word does not split it.
In the query field, `Ctrl+I`, `Ctrl+R` and `Ctrl+W` toggle case, regex and
whole-word matching respectively. Press Enter to apply the options. The up
and down arrows recall them along with each query. Whole-word search needs a
current helper and owner on SSH.

Queries accept up to
128 UTF-8 bytes. Pattern search captures the retained rows within an
8 MiB text budget and searches the complete captured text, including soft wraps
and patterns crossing history windows. If a logical line spans more than 128
physical rows, use literal search. Invalid patterns or captures and matches
exceeding resource limits show an error. Pattern matching runs in a cancellable
worker with a 250 ms scan budget and a 65,536-match cache limit. **Older match**
and **Newer match** navigate the same immutable search source from cached offsets.
For wrapped output, Aether reuses the captured text when the selected rows
have the same copy boundaries. If cutting the page can change trailing
spaces, the terminal engine supplies that page separately.
If navigation reaches the match or text limit, the current result stays
available to copy. Retrying reports the limit again without skipping the
next result. Narrow the query to continue.
Enter or F3 moves older, while Shift+Enter or Shift+F3 moves newer inside the
open history panel. After the first match, you can tap these keys while
the next result loads. Aether keeps up to eight more steps in order and
ignores automatic key repeats. Choose **Cancel** or close the panel to
stop navigation. If nothing matched, press Enter or F3 again to search newly
archived output with the same query and options.
For long logs, choose **Oldest** or press `Ctrl+End` from the result to
find the earliest occurrence. Aether keeps the current selection on screen
until it reaches the end of the search. Choose **Newest** or press
`Ctrl+Home` to return to match 1. Both jumps stay in the original search
even if more output arrives. The query field keeps its normal cursor keys.
Jumps require an up-to-date helper and terminal owner on SSH.
The status shows the selected position and known match
count, with `+` while older rows remain unsearched. Reaching the oldest match
establishes the exact total. **Find** starts a fresh search, and **Cancel** stops
between batches of history rows or matches. For sparse literal searches
the terminal can scan up to eight 64-row windows in one request. It checks
a 4 ms budget between windows to keep other work responsive. Navigation
retains shared immutable text with an 8 MiB text limit and a 65,536-match
limit. Exceeding either shows an error.
When several matches share a page, Aether can reuse up to 256 KiB of encoded
page data within the same 8 MiB budget. On an unchanged page F3 sends only
the new match location and selection details back to the view. New output,
a theme change or switching to a different page can require another full
transfer. Older SSH helpers continue sending full pages. New search text
takes priority over the cached page.

With jsh installed on the application's PATH, **New session → jsh with blocks**
starts an integrated local shell. **Block** shows completed commands with
their reported exit status, directory, source, and bounded plain-text output.
Right-click a card header or choose **Actions** to copy its command or output.
**Insert command at shell prompt** inserts the selected retained revision
into the active jsh line for editing. If you used Enter to insert it,
release the key and press it again to run the command.
A foreground program or a retired record cannot receive
the insertion. **Back to live terminal** returns keyboard
focus to the same PTY. Aether keeps up to **64 completed records** per
observed shell. The live cache has a 1 MiB budget for serialized records.
Each command retains up to **256 KiB** of parsed UTF-8 output. Long blocks
open at the end so the final result is visible. Scroll up inside a block to
read earlier lines. If the output exceeds the limit, a notice identifies
the retained tail. Copy, filter and search use that text. Try `Ctrl+Shift+F`
for earlier lines still in terminal history. Opt-in checkpoints keep the
newest eight records that fit within 2 MiB per pane.

**Unified** uses the outer transcript scroll for long text. Its timeline
shows failures, slow commands and bookmarks. Click to navigate or drag to
select a range. Select two text outputs to compare them in execution order.
On the timeline, use Page Up or Page Down to move ten commands toward
older or newer entries. Hold Shift to extend a selection.
Use the command filter for failures, bookmarks or commands observed running
for at least one second. A duration is available only when Aether saw both
ends of the command. Interrupted and suspended jobs retain their numeric
result and have separate labels.

Press `Alt+Shift+F` to keep or invert matching lines in a single output.
Case, whole words, regular expressions and up to ten lines of context are
supported. Turn on **Line numbers** to see positions in the retained output,
starting at 1. A colon marks lines kept by the filter and a dash marks
context. **Copy lines** rechecks the source positions and copies the original
text without these prefixes. Changing the filter during that check cancels
the pending copy. Escape restores the full text. Reopen the same card's
filter to resume the last committed query.

With a nonempty filter, `F3` and `Shift+F3` step through kept lines in
either direction, skipping context and wrapping at the ends. Use `Ctrl+Home`
and `Ctrl+End` to jump to the first and last kept lines. You can start
moving while the filter runs. Press `Ctrl+F` inside the filter to select
the query for editing. With **Invert** on, navigation visits the lines
that did not match. The current line stays selected
when you adjust context or line numbers. Choose **Go to line** or press
`Alt+Enter` to verify and select that exact line in the original output.

In command search, press `Ctrl+P` to inspect a frozen preview.
Use `F3` or `Shift+F3` to step between occurrences and `Home` or `End`
to jump to the first or last match. Each command and its output form
separate groups. With multiple groups, `Page Up` and `Page Down` jump to
the first match in the previous or next group. Press `Enter` in the
preview text to show the current match in history.

Workspace search returns one match per record, up to 200 hits. Choosing a
match rechecks its pane and revision before selecting text.

Use `Ctrl+L` to narrow those returned hits without running another search.
For example, `pane:Build cmd:"cargo test" is:failed time:>=1.5s` finds slow
failures in panes whose names contain Build. Plain terms match pane and
command labels ignoring case. Command labels cover up to 160 UTF-8 bytes of
the first nonblank line. Use the main search (`Ctrl+F`) for the rest of the
command or its output, or to narrow a search that reached the result limit.

Combine up to 16 filters. Quote phrases and prefix a filter with `-` to
exclude it. Try `exit:1,2,-9`, `is:interrupted,suspended` or `-is:unknown`.
Durations support `ms`, `s`, `m` and `h` with `<`, `<=`, `=`, `>=` or `>`.
Press `Ctrl+↑` or `Ctrl+↓` to move between panes with matching results.

Open the command palette with `Ctrl+Shift+P` and type `查找文本` (Find),
`跨块搜索` (cross-block search), `命令历史` (command history) or `快速提取`
(Quick Select). Press `Enter` to run the highlighted command. Use `左右分屏`
for side-by-side panes and `上下分屏` for stacked panes. Complete phrases
also match with spaces, including full-width spaces as in `左右　分屏`.

Use `↓` or `Ctrl+N` to focus the first result. Move through the list with
`↑` / `↓` or `Ctrl+P` / `Ctrl+N`. Unavailable commands explain why they
cannot run. Press `↑` on the first row to return to the search field.
`Page Up` and `Page Down` move by the visible list height. Use `Ctrl+Home`
or `Ctrl+End` to reach either end from the search field. Plain `Home` and
`End` still move the text cursor there.

Press `Ctrl+Shift+Space` to open **Quick Select**. You can also press
`Ctrl+Shift+P`, search for `Quick Select` and press `Enter`. The picker lists
up to 128 distinct values from visible terminal text and eligible recent output. Filter with the
keyboard and press Enter to copy, Alt+1 through Alt+9 to choose a visible
item, or Ctrl+Enter to copy the filtered list. It sends nothing to the shell.
The list stays fixed as new text arrives. Press `F5` to refresh this pane,
keep the filter and select the first match. Refresh clears old results.
Finish or cancel any input-method composition before copying or refreshing.
If you start a new search while a copy is pending, the picker stays open
and reports the previous copy’s outcome alongside the new results.
The search field keeps focus after a refresh. Use ↑ / ↓ or `Ctrl+P` /
`Ctrl+N` to move one item at a time. `Page Up` and `Page Down` move by
the visible list height, including wrapped rows. `Ctrl+Home` and `Ctrl+End`
select the first and last result. Plain `Home` and `End` move the cursor.
If a value overflows the details area, press Tab to reach it and use
Home or End to read the beginning or end. If the pane is temporarily
unavailable, press `F5` to retry.

To collect several values, click their checkboxes, Shift+click a row or
press `Insert` on the highlighted result. **Mark shown** (`Ctrl+Shift+A`)
adds all matching values to the current marks. Press `Ctrl+F` to select the
filter and try another search. For example, mark `type:path ext:rs`, then
mark `type:url` to collect both sets.

Press `Ctrl+M` or choose **Show marked** to review the entire collection.
`Ctrl+M` again or **Back to filters** restores the previous type, search
text and highlighted item if still present. Editing the filters during
review starts a new search. Use `is:marked` or `is:unmarked` to filter
directly, including `状态：已标记` and `状态：未标记` in Chinese.
With marks, `Ctrl+Enter` copies just those values as lines
and `Shift+Enter` copies them as JSON, both in snapshot order. Both actions
pause while any marks are hidden. Plain Enter still copies only the highlighted
value. **Clear marks**, refresh and closing the picker discard all marks.

Use **Directories** (`Alt+D`) to copy the distinct explicit parent folders of
the marked files when present, otherwise the filtered files, in snapshot order. Roots such as `/` and `C:\` keep their trailing
separator. A bare sibling filename has no explicit parent. Original spelling,
including case and separators, is preserved. Hidden marks keep the batch
unavailable until you review them, just like Paths and Names.

Use **Paths** (`Ctrl+Shift+Enter`) to copy paths without validated line and
column numbers or **Names** (`Alt+N`) to copy just the file names. Both
actions use the marked values when present and otherwise the filtered list.
They skip non-paths, remove exact duplicates in snapshot order and preserve
the original case, spaces and separators. If any marks are hidden or there
is nothing to copy, the clipboard stays unchanged.

Use **Args** (`Alt+A`) to copy that same distinct path set as space-separated
POSIX shell arguments. Each path is single-quoted, including spaces, dollar
signs and backticks. Embedded single quotes become `'"'"'`. The result has no
trailing newline and is only copied. It never inserts or executes a command.
This format targets POSIX shells such as Bash and Zsh. Add the target command's
`--` option separator yourself when appropriate, especially for paths beginning
with `-`. A configured `Alt+A` binding takes precedence, and the button remains
available. Queries over 2,048 UTF-16 units block batch exports in full, including
pasted queries with a valid prefix and an exclusion beyond the limit.

Use space-separated keywords in any order. For example, `type:path src .rs`
matches paths containing both `src` and `.rs`. Exact types are `path`, `url`,
`address`, `hash` and `uuid`. Line anchors such as `lib.rs#L7-L9` and visible
`sandbox:/mnt/data/…` paths are copied as displayed.
Use `type:path,url src` or `类型：路径，网址 src` to find paths and URLs containing
`src`. Prefix a type list with `-` to exclude it, e.g. `-type:address,hash`.
Chinese labels are `路径`, `网址` (or `链接`), `地址`, `哈希` and `标识符` (UUID).

Use `scheme:https,ssh` to select URLs by protocol and `host:*.example.org`
to select subdomains. Include the root with `host:example.org,*.example.org`.
Try `host:[::1]:8080` for one IPv6 endpoint, or `port:443,8000-8090 -port:8081`
for a group of explicit ports. Equivalent Chinese filters include
`协议：https 主机：*.example.org 端口：443`. A port in a path, line number
or query string cannot match. Aether never infers a default port or
performs a DNS lookup. Use quotes to search for a literal such as `"port:443"`.
Use `,`, `，` or `、` without spaces inside a list. Separate terms must all
match. An empty or unknown type displays `Invalid type` and disables copying.

Use `source:grid` or `来源：屏幕` for the displayed grid and `source:history`
or `来源：历史` for items from completed command output. If a value occurs
in both, the grid copy wins. For example, `source:history ext:rs line:8`
finds Rust locations covering line 8 in older output. Use `-source:history`
to exclude older output. An empty or unknown source disables copying.

History is available for the current local jsh session. Quick Select checks
up to 32 recent commands, skipping restored or truncated captures and rows
marked as concealed. In heavily styled output the engine masks concealed
bytes before dropping style metadata. Plain shells and alternate-screen applications supply
only the displayed grid. Refreshing rereads the same terminal.

A displayed path such as `“./monthly report.pdf”` stays in one piece. Use
`type:path "monthly report"` to match that sequence, including the space.
Quoted phrases search only the value you would copy, ignoring case. Use
double quotes, `“”`, `「」` or `『』` and separate terms with spaces. Empty or
unfinished phrases display `Invalid phrase` and disable copying.

Use `has:space` or `有：空格` for paths with spaces. `has:absolute` or
`有：绝对路径` matches Unix absolute paths, rooted Windows drive paths and
UNC shares. Combine them as `has:absolute has:space ext:rs`, or use
`type:path -has:space` to omit paths with spaces. The checks use only the
displayed spelling. They never expand `~` or access the filesystem.

Use `has:line`, `has:column` or `has:parent` to keep items with a valid source
line, explicit source column, or explicit local parent directory. The aliases
`有：行号`, `有：行`, `有：列号`, `有：列` and `有：父目录` work too. `has:col`
is an alias for `has:column`. Prefix a clause with `-` to
exclude it. Repeated clauses are combined with AND. URLs may supply source
lines and columns, while parent directories apply to local paths. Quote a
whole term such as `"has:line"` to search for that literal text.

Use `parent:src` for files directly in `src` or `tree:src -tree:src/build ext:rs`
for Rust files anywhere below it except the build tree. The aliases `父目录：`
and `目录树：` also accept quoted paths. The complete parent is matched
case-insensitively. `src`, `./src` and `/src` are distinct. Filtering never
resolves a path on disk or changes the spelling copied to the clipboard.

Use `ext:rs,md` or `后缀：rs、md` to filter paths and URLs by filename.
For example, `type:path ext:rs -ext:test.rs` excludes files ending in
`.test.rs`. An initial dot is optional. Compound extensions such as `tar.gz`
work, and `.env` alone has no extension. The filter skips source locations
and URL queries and fragments. Copying keeps the original text intact.
You can also use `扩展名` for `ext`. Empty list entries and wildcards such
as `*.rs` disable copying until corrected.

For compiler output such as `Program.cs(8,3): error`, filter by
`name:program.cs` or `ext:cs` to copy `Program.cs(8,3)` with its coordinates.
A bare filename needs a colon after the position to distinguish it from
an ordinary function call. Drive paths such as `C:/src/Main.cpp(42)` and
UNC paths such as `\\server\share\Main.cpp` also work. At the start of a
diagnostic line, `C:\My Project\Main.cpp(42): error` can contain spaces.
Elsewhere, quote the entire path when it contains spaces.

Quick Select keeps spaces in stack traces. For `File "/work/my app/main.py", line 14`,
use `ext:py line:14` to copy `/work/my app/main.py:14`. For
`at parse (/work/a b.ts:14:2)`, use `line:14 col:2` to copy `/work/a b.ts:14:2`.
It also recognizes Rust source arrows, Java frames, .NET source lines,
Go trace locations and quoted compiler paths. A keycap such as `*️⃣`
in a filename is literal. Only a plain `*` acts as a wildcard.

For a search result such as `src/lib.rs:8:2:let value = 1;`, Quick Select
offers `src/lib.rs:8:2` and scans the rest of the line separately. This
also works with `rg -n` output without a column. The location must start
the line with an unquoted path containing a directory and an extension.
For `net/config.ini:16:192.0.2.7:8080`, use `line:16` to select the file
location or `type:address` to select the address with its port.

Use `line:8` or `行号：8` to find `src/lib.rs:8:2`, `Program.cs(8,3)` and
file links whose anchor spans line 8, such as `README.md#L7-L12`.
Try `ext:rs line:7,12-20 -line:15` to select Rust locations on line 7
or lines 12 through 20 and exclude any span that covers line 15.
Use `col:3,5-8`, `column:3` or `列号：3` to filter explicit columns.
For a span such as `#L7C8-L9C3`, `line:9 col:3` matches, while
`line:9 col:4` does not. Local paths like `./main.rs:7-12` and links
ending in `#L7-12` can match a line range without supplying a column.
Only positive positions count. Ports and URL query values are ignored.
Incomplete or reversed filter ranges disable copying.

With no marks, press `Shift+Enter` or choose **Copy JSON** to copy all filtered values
as a JSON array of strings in display order. Even a single match keeps
its brackets, for example `["./src/main.rs:7:2"]`. Empty results and
invalid filters leave the clipboard unchanged.

Use `name:main.rs` or `文件名：main.rs` to match the complete filename,
ignoring case. For example, this finds `src/Main.RS:7:2` and keeps the
line and column when you copy it. An asterisk matches zero or more
characters. Try `ext:rs -name:*.test.*` to exclude test files, or
`name:"annual report*.pdf"` for names with spaces. Match the displayed
spelling of escaped spaces. For example, `name:"report\ final.rs"` matches
`./dir/report\ final.rs:14:4` and `name:"report final.rs"` matches the
unescaped spelling. An empty pattern,
unpaired quotes, directory separators or `?` disable copying. To search
for the literal text `name:main.rs`, type `"name:main.rs"`.

Adjacent Markdown links appear as separate entries. For example, when the
terminal displays `[source](./src/file name.rs#L1-L2)`, type `type:path file`,
select the entry and press `Enter` to copy `./src/file name.rs#L1-L2`.
[Shell integration contract](SHELL-INTEGRATION-CONTRACT.md)

**Ask about command** opens a fresh API conversation with a preview. Review the
command and exit code, optionally check **Include output**, then write a question
or use the suggested one. Sending takes a separate action. Aether masks likely
secrets and limits the output preview to 8 KiB. Check the preview for sensitive
text before sharing. The attachment omits the working directory field. The
command or output may still contain paths. Aether verifies the retained local
record again at Send. Restored commands and disabled output capture are excluded.

The attachment applies to one request. The shared draft stores the question.
Switching conversations, detaching or reloading the window drops the attachment.
Replies can still quote the supplied text. Conversations that already have saved
terminal context show it separately for review. A change to that context during
submission pauses the send so you can check it again.

**Find in completed commands** (`Ctrl+Shift+G`) searches retained commands and
their captured output. Matching is case-insensitive by default. Use **Match
case**, **Regex**, **Whole word**, or the command/output scope to refine it.
**Failed** and **Bookmarked** can be combined with those options. An empty
query browses the records in the selected scope. Each occurrence has its own
result. Use the line and column to distinguish occurrences within one
output. Select a row or use `F3` and `Shift+F3` to open the matching record
and bring the selected text into view, including in wrapped output.

In the query field, Up and Down cycle through results without moving keyboard
focus. `Page Up` and `Page Down` move by the height of the result list.
Paging and `F3` or `Shift+F3` stop at the ends. You can press these keys
while a search runs. Aether opens the final match once the results arrive.
Editing the query or leaving the field cancels those pending moves.

Use `Tab` to visit the current result and its bookmark. From either button,
use the arrows or paging keys to move down the same column, or `Home` and
`End` to jump to its first and last buttons. Press `Ctrl+F` from a result or
the text it opened to return to the query and select it. `Ctrl+U` clears
the query and keeps your filters. `Ctrl+Shift+U` resets both.

Press `F5` to refresh completed commands. Aether keeps the selected row
visible on refresh and when you reopen the search. Refreshing the list
leaves any text you selected in the output alone.

With an input method, search waits until you commit the text. After a broad
search, rapid edits can share one scan. The previous results disappear as
soon as the query changes. Press `Enter` to search immediately. **Reset
search** clears the query and search options.

Use `Ctrl+Shift+Alt+F` to search across non-private local jsh panes.
Each result shows a snippet for the first match in that record.
In the search field, use `Ctrl+P` and `Ctrl+N` to move one result at a
time, `Page Up` and `Page Down` to move by the visible list height, and
`Ctrl+Home` and `Ctrl+End` to reach the first and last results.
With matches in multiple panes, use the arrows beside the pane counter or
`Ctrl+↑` and `Ctrl+↓` to cycle through the first result in each matching
pane. This leaves the search scope unchanged. Press Enter to open the
selected command. `F5` refreshes the results and keeps the selected command
when its original revision is still present. If that revision disappears,
use ↑ or ↓ to choose another result before pressing Enter. In the `Ctrl+L`
filter field, Escape clears a nonempty filter first. Press Escape again to
close the search.

You can start navigating as soon as you type. The first movement key
starts the search immediately. Aether applies up to 200 pending moves
to the results in the current field, including pane and page jumps.
Changing fields, editing a filter or starting IME composition cancels
the previous moves. Wait for a visible match before pressing Enter.
An earlier Enter cannot switch panes when the search finishes.

Choose a pane from **All panes** to give that pane the full search budget.
This runs a new search even if the previous results reached the limit.
If the selected pane closes or becomes private, choose another pane or
**All panes** to resume.

Bookmark a command on its card or directly from a result. `Ctrl+Shift+B`
toggles the bookmark on the selected result. **Bookmarked only**
shows saved cards from the current shell in both the command panel and Terminal
Chat. A bookmark follows its live PTY until its command leaves the bounded
history or the shell closes.

The command navigation controls work in all integrated presentations. Use
`Ctrl+Shift+[` / `Ctrl+Shift+]` for older and newer completed commands,
`Ctrl+Shift+,` / `Ctrl+Shift+.` for failed commands, or `Ctrl+,` / `Ctrl+.` to
cycle through bookmarks. `Ctrl+Shift+Up` / `Ctrl+Shift+Down` moves to the top
or bottom of the current block. Shift-click a card or use Shift with the
arrow keys on a card to select a range. **Select all** selects the visible
retained records for the existing output and export actions.

Use **Review selected commands** or `Ctrl+Shift+I` to review a batch in
chronological order. Enter on the current card also opens the review. Copy
preserves the complete selection. **Insert first command · not run** places
the first command at a fresh jsh prompt for editing. The review keeps Insert
disabled when the shell prompt or its draft is unavailable. Enter inside the
review leaves the shell untouched.

For a single selected live command, choose **Run again…** or press
`Ctrl+Enter` on its heading. A native dialog shows the exact line and
defaults to **Cancel**. **Run once** uses the current shell directory and
environment. Changed input, recovered records and multiline commands cannot
be submitted this way. Typing text on a single highlighted heading returns
to the prompt and keeps the first character.

The header switches the current local PTY between **Shell**, **Block**,
**Unified** and **Chat**. Block uses compact cards, Unified uses continuous
output and Chat places commands and responses on separate lines. Each uses
the live terminal editor. At a ready
jsh prompt, **Send command** presses Enter in
the existing shell editor. Foreground programs keep receiving keyboard input
through the same terminal. Fullscreen programs occupy the pane, and ordinary
shells retain the live terminal. The selected presentation follows the local
tab while its PTY remains open.

New integrated desktop jsh sessions set `pager.branch=false` in Git's
environment so `git branch` leaves a colored, copyable listing in the
transcript. This overrides the branch pager in Git configuration files for
that shell without editing the files. Aether skips this default when it
inherits `GIT_PAGER` or Git environment configuration. Other commands such
as `git log` keep their usual pager. Use `git --paginate branch` to page a
long list or `git --no-pager branch` to print it in an existing shell.

In **Block** and **Chat**, scroll up inside the latest command's long output
to read it. The toolbar shows **History** even if the command list is at the
bottom. Choose **Live** or press **Ctrl+End** at the prompt to see the last
line. Earlier commands keep their own reading positions.

Switch panes and return to resume reading the same retained command. If the
pane width changed, Aether finds the visible text at its new line breaks.
A new command in the background leaves the earlier output in view.

In Block, Unified and Chat, **Live** returns to the running command's cursor. When a
local Linux jsh reports a foreground process that Aether can verify, the
running bar shows its name, elapsed time and a **Stop** button. Stop rechecks
the terminal and foreground process before sending one Ctrl+C through the PTY.
The program may handle or ignore the interrupt. The button is unavailable for
SSH, fullscreen programs and jobs without a verified foreground identity.

At a writable jsh prompt, open **Workflows** or press **Ctrl+Shift+M** in the
terminal. Aether loads TOML and YAML from the shared workflow format. It reads
the user configuration directory's `aether/workflows` first, then directories
in `AETHER_WORKFLOW_DIR`, followed by the user and system data directories'
`aether/workflows`. The first workflow with a given name wins. Search by name,
description, or tag. Tab visits just the selected workflow in the list
or sidebar. Use ↑ and ↓ to change the selection, `Page Up` and `Page Down`
to move by the visible height, and `Ctrl+F` to return to search. Press Enter
in the search field to preview a workflow. Release Enter before the next step.
Fill in its arguments and press Enter in an argument field or choose **Insert at
cursor** to put the rendered line into the original jsh editor. Review the line
there and press Enter to run it.

In the preview, press Esc or choose **Back to workflows** to return to
the selected row. Aether keeps the most recent argument draft in this
picker, up to 65,536 UTF-16 code units across all fields. Reopen the same
workflow to resume editing. In the list, Esc dismisses the setup instructions
if open, then closes the picker on the next press.
**Reset arguments** restores its defaults. Closing the picker, reloading
the library or inserting the command clears the draft.

The Debian package and desktop installer include the six shared YAML examples.
`scripts/install.sh` preserves existing example files and skips examples with
`--no-desktop`. A binary launched from its original Cargo build directory also
looks in this checkout's `scripts/workflows` as a final fallback. For custom
install locations outside the XDG data path, point `AETHER_WORKFLOW_DIR` at
the installed workflow folder. **Add workflows** shows your configuration
folder. **Reload** rescans files and retains the current search.

### Local ASCII companion

To use the offline companion, open **Settings → Local companion and Shared Eva**,
clear **Shared Eva on startup**, save and restart Aether. **Local ASCII companion**
is selected by default. Clear it too to disable both companions.

One window-local companion uses spare space beside or below the welcome card,
then below the transcript. When space is tight or in Shell view, it appears
as a compact glyph in the status bar. The glyph stays in place when a Git
review hint appears or **Send line** waits for the shell to accept input.
At window widths of 370 px or less, the status bar hides the glyph.
You can still press `Ctrl+Shift+P` in a local terminal and choose
**Inspect ASCII companion** from the command palette.

Ordinary typing and short clicks on terminal output hold the current
pose still. Dragging or holding the mouse button down moves the companion
out of the way. It normally waits 250 ms for space to settle before
expanding. After a command it waits 700 ms.
If another command starts just as the companion returns, it waits up to
1.8 seconds between commands to avoid flickering. It steps aside for text
selection, input method composition, full-screen applications, private
tabs and remote sessions.

If the desktop launcher forces Shared Eva on, run `EVA_COMPANION_MODE=off aether`
to use the local companion for that launch. Reinstalling with
`scripts/install.sh --no-shared-eva` removes the launcher override.

Hovering changes the glyph color and keeps the background transparent.
With motion enabled, the companion may also change expression. Click it
for a pose explanation, a greeting or a rotating offline story.
You can also focus the companion and press Enter. Holding Enter triggers
one action. Escape closes the inspector and returns focus to the terminal.
**Automatic** follows the system motion preference. **Full**, **Calm**
and **Static** override it. Optional break reminders count only foreground
time with recent input, wait for a quiet moment after 45 minutes, and can be
snoozed for 20 minutes. Settings persist. The conversation and life state stay
in memory for this window. No terminal output is stored or sent to a service.

### Eva Companion

On Linux, Aether defaults to Shared Eva, like Anvil, Ember, Forge and Frost.
The graphical session needs a running `jcompaniond` for Eva to appear.
Shared mode keeps the local companion hidden even when the daemon disconnects.
Change **Shared Eva on startup** in Settings, save and restart Aether to switch.
An explicit `EVA_COMPANION_MODE` takes precedence over
the saved choice. Use `shared` to enable it and `off` to disable it for
the launch. Safe mode always disables both companions.
Use `scripts/install.sh --shared-eva` to force Shared Eva in the desktop
launcher. Reinstalling preserves this override, and `--no-shared-eva`
restores the saved startup choice.

Eva roams through empty space in the active local terminal, including the
space below completed commands. Eva stays clear of the file preview and
avoids highlighted cells, even blank ones. On light terminal themes,
Eva uses darker characters while keeping the background transparent.
The overlay lets clicks through and takes no terminal rows. Ordinary typing
keeps Eva visible while space permits. Eva steps aside during input method
composition, selection, scrolling, full-screen programs and when the pointer
approaches, then resumes near the previous position. Command feedback
appears on the **Ask Eva** tooltip. The coordinator receives the outcome
and an opaque command ID.

Under **Ask Eva → Eva in this window**, clear **Show Eva** to hide the
character or turn on **Follow mouse** to walk beside the pointer in free
space. **Expand Eva** uses the 40 × 22 character when the window is at least
760 × 640 and there is room in the terminal. Eva shrinks to 16 × 6 or 9 × 4
as space decreases, then hides when no portrait fits or the window is
narrower than 480 logical pixels. The work card remains available.
With Static or reduced motion, Eva stays still or follows the pointer directly.

Open **Ask Eva** in the toolbar or the command palette. You can start typing
while the work card refreshes. The card keeps a draft for each conversation.
While a message is being sent, you can keep editing the draft. Pressing Enter
again during that time won't send a duplicate. To include local
terminal text, select it on the active canvas and choose **Review selected
terminal text**. Eva displays the exact UTF-8 text read by Rust. **Send and
analyze** applies your choice to share it once or for this conversation when
the coordinator supports that option. The same card provides memory review
and local task watches. Approved repair suggestions open the existing native
task composer, where you can choose a repository and save a task draft.

The card docks beside the terminal when there is room for 80 columns.
Otherwise it covers the terminal and keeps the navigation rail accessible.
**Shift+Enter** inserts a newline. Change the send shortcut to **Ctrl+Enter**
under **Conversation and memory** to use **Enter** for newlines.

With a supporting coordinator, Eva can show `RUN`, `REVIEW?`, `FAIL`
or a brief `OK`. Dots indicate activity. The rain stops after a failure
while the marker stays visible until the task or context changes.
Older coordinators keep ordinary poses.

Open **Shared appearance** in **Ask Eva** to choose one of eight skins and
Full, Calm or Static motion. **Use current** resets the local selection.
**Apply to all terminals** saves the choice with the shared coordinator.
The summary updates on confirmation. Applying a choice exits night mode
and leaves Quiet unchanged. Your message draft stays in the editor.

Choose one of ten full-window ASCII scenes in the Eva work card. Try
**Paper plane** or **Rain shelter** with the current skin. Press **Esc** to
return early. Small windows use a compact
layout. Enabling reduced motion during playback holds the current pose until
the scene ends. Playing a scene stays local and sends no message or terminal input.

The memory panel also supports an explicit confidence assessment when the
coordinator negotiates `MemoryConfidenceV1`. View the entry, enter an integer
from 0 to 1000 and optionally a positive whole number of half-life days, then
request its confidence review. Leave both fields empty to clear the assessment.
The review includes the exact memory body, revision, source and assessment.
Approve that displayed change separately. The source details show the original
assessment and the coordinator's decayed value when available.

Under **Conversation and memory**, use **Choose Workspace project** to
associate this pane with a saved Mission that links to a verified local task
run. After a project change, earlier commands remain in their original scopes.
If both windows have an eligible scope, the same section can issue a one-time
code to continue the conversation. **Connection and usage** shows available
model roles, the cloud mode, the local budget and the cost limit before a paid
connection test.

When the coordinator supports conversation compaction, Eva can carry bounded
excerpts from older exchanges alongside recent complete exchanges. The card
shows the compacted count and the original turn IDs under **Earlier exchanges
used for this reply**. Conversation controls and selection revocation also
clear the corresponding displayed sources.

In a saved native task's **Shared context**, choose **Review with Eva** while
the pane is bound to that task's Workspace project. The coordinator must
support `WorkspaceContextV1`. Review the saved fields and materials, including
their sources and excerpt coverage, then enter a question and choose **Send
reviewed materials**. A change to the saved packet, source, or project
membership requires a fresh review. The materials are shared for that request
only.

For the latest failed command in the current local terminal, choose **Review
failed command output** while the pane is bound to its Mission. Eva's review
shows the redacted log excerpt and its source. Enter a question and choose
**Send reviewed materials** to ask Eva about the failure without copying the
log. A changed command, directory or Mission requires a fresh review.

For an earlier failure still retained in the current local terminal, open its
command card and choose **Analyze failure with Eva**. You can also enter an
execution ID from `jsh context search` in Eva and choose **Review failed execution**.
Both actions open the redacted log in the same Workspace review. The command
must belong to the current terminal attachment and its verified Mission
directory. **Send reviewed materials** checks the same record again before
sharing it for one question.

For a failure whose original terminal has closed, use the review reference
printed by `jsh context search` when the shared journal has captured its
output. Open a local terminal in the same Mission, paste the reference into
Eva, and choose **Review failed execution**. The coordinator receives the
archived excerpt after you review it and choose **Send reviewed materials**.

With a project selected, open **Project plans** to author and save named tasks,
roles and dependencies. Enter a goal and choose **Draft with Eva** to preview
a proposed dependency graph. **Load draft** adds the reviewed tasks to the
authoring form for editing. Choose **Save** to store the graph.

**Review plan** shows dependency readiness and any
available execution evidence. Select a ready node and a current Eva task
suggestion, review the proposed work, then choose **Bind suggestion**. After
the coordinator confirms the binding, choose **Approve task for this node**
to receive the draft in **Needs your attention**. The task composer and queue
provide the separate save and start controls. Retiring a settled plan requires
a current review and explicit confirmation.

To continue a plan from another connected pane in the same project, open
**Transfer plan control** on both panes. Copy the receiving pane's address into
the controlling pane, review the plan, and create a transfer code. Claim that
code from the receiving pane. The plan retains the original execution and
verification receipts.

The native plan replay uses matched binaries in a private display. It runs the
Aether task through explicit launch and verification, then checks that the
receiving pane keeps the task and its receipt, sees the next node ready, and
does not launch the test Provider again. Set the paths to the exact build and
run the replay once per receiver. [Native plan replay](scripts/test-eva-plan-execution.py)

```sh
python3 -B scripts/test-eva-plan-execution.py \
  --binary "$AETHER_BIN" --daemon "$JCOMPANIOND_BIN" --wm "$JWM_BIN" --jsh "$JSH_BIN" \
  --core-source "$JTERM_CORE_SOURCE" --coordinator-source "$JCOMPANION_SOURCE" \
  --receiver-app frost --receiver-binary "$FROST_BIN" --output "$NEW_RECEIPT_DIR"
```

The other receiver names are `anvil`, `ember` and `forge`. For Anvil or Forge,
also pass `--gtk-plan-editor` with the matched Forge source's
`scripts/gtk-plan-editor.py`.

Eva requires `wp_presentation` on Wayland or extended `_NET_WM_FRAME_TIMINGS`
from a compositing window manager such as JWM on X11. Aether waits for
presentation feedback before requesting a shared body. Closing a window that
owns one waits for the cleared frame's feedback and the daemon's acceptance.

## SSH terminals, files and read-only Workspace

### Remote hosts

Open **Remote hosts** with **Ctrl+Shift+S**, from Settings or from the sidebar
**+** menu. Press `Ctrl+F` to search by name, address, login or session.
Combine words with the SSH, Docker, Files compatibility or issue filter.
Use Up and Down or `Ctrl+P` and `Ctrl+N` to move between available hosts.
Page Up and Page Down move by the visible list height, including wrapped rows.
`Ctrl+Home` and `Ctrl+End` jump to the first and last available hosts.
Enter in the search field chooses the first available result. Release Enter
before confirming a remote shell. **Quick SSH** opens the one-off form.
In **Add host**, enter the login and port separately from the host.
Keep passwords out of profiles.
Configure authentication in OpenSSH.

- **SSH · Aether helper** is the default for new profiles. It needs a known
  host key, noninteractive authentication and the helper on the remote PATH.
  A nonstandard port stays with the saved session as `ssh://user@host:port`.
  Editing or deleting a profile leaves existing tabs and saved sessions alone.
- **SSH · Remote shell** and **Docker · Remote shell** start interactive
  `ssh -t` or `docker exec -it` in a new tab after review. Enter an executable
  name or path without arguments. Only jsh accepts a session ID. Deployment
  defaults to off. **Incognito** uses a temporary home and starts with
  `--norc` so your local `~/.jshrc` stays on this machine. **Persist** uses
  the remote account's home and can cache the binary there. Deployment
  failure stops the connection. Review the destination and optional local
  executable before choosing **Deploy and connect**. Automatic selection
  can download a jsh release. An explicit artifact must be a regular
  executable ELF file. Symlinks are rejected.
- **Files** stages the host for a separate project. Choose a directory and
  open it explicitly. Custom SSH options beyond a port and Docker user
  overrides cannot be transferred to Files.

Remote shell tabs do not have helper recovery, local shell integration, local
folder access or OSC 52 clipboard grants. While one is open Aether keeps the
previous complete layout checkpoint. It resumes saving after these tabs close.

Profiles live in `$XDG_CONFIG_HOME/aether/remote-hosts.toml` (normally
`~/.config/aether/remote-hosts.toml`). Safe mode disables this library.
The first 128 profiles are available to connect, with up to 256 shown for
cleanup. Copy individual `[[remote_hosts]]` tables from other terminals.
Omitting `connection` selects remote shell mode. For example,

```toml
[[remote_hosts]]
name = "Build"
host = "build.example.org"
user = "dev"
connection = "aether"
ssh_args = ["-p", "2222"]

[[remote_hosts]]
name = "Development"
host = "dev-box"
docker = true
remote_shell = "/bin/sh"
```

The editor keeps comments and unknown fields. Use **Reload** after an external
edit. Extra SSH arguments use one line per argv element. Supported options
are `-4`, `-6`, `-C`, `-i` with an absolute path, and `-o` with
`IdentitiesOnly=yes`, `StrictHostKeyChecking=yes`, `BatchMode=yes` or
`ForwardAgent=no`. Aether clears inherited `JSH_REMOTE_SSH_ARGS` for these
tabs. Use a host alias for other OpenSSH settings or an identity path with
spaces when deploying. Bind
`"F7" = "connect_remote_1"` in keybindings.toml to select the first profile.
Actions through `connect_remote_9` follow file order, including after deletion.

### SSH session recovery

Choose **Connect over SSH**, enter an OpenSSH alias and select **Open SSH shell**. After
restarting Aether, choose **Saved SSH shells** and **Reconnect view-only** to
see the existing shell when its remote owner still has the PTY. **Forget
saved shell** removes the local listing. **Close shell** in the connected
view closes the remote PTY. The restart workflow requires a current
`aether-terminal-host` on the SSH host.

Use **New SSH tab** from an active local or SSH shell to open another host in
the same window. Select an SSH tab or **Local shells** to return to its live
PTY and draft. A reactivated SSH view confirms the new output snapshot before
its writable input resumes. **Close shell** closes the selected PTY.

If recovery replaces the WebView after an SSH input connection is interrupted,
Aether uses a one-use native handoff. It restores the retained workspace tabs,
split ratios and focus without starting another shell. A confirmed writer
handoff restores drafts to their own panes. Parked local and SSH panes resume
their prior input eligibility when explicitly selected. Missing panes are
dropped from the live layout, and the last complete saved checkpoint is kept.

After restarting Aether, **Restore workspace** reopens the saved local layout,
including mixed splits, and reconnects saved SSH tabs in view-only mode. An
unavailable SSH shell is shown as disconnected. The prior checkpoint remains
available after an incomplete restore.

Open **Tools → Files** to manage projects over Local, SSH or Docker. Choose
**Local** and select a folder in the native picker. The local file service
runs with your desktop user's permissions and keeps operations inside the
chosen project. Preview, rename, delete and copy or cut work across local and
remote projects. **Terminal here** opens a new local shell in the folder
currently shown in the panel.
**Go to terminal directory** shows the active local or built-in SSH shell's
working directory. **Follow terminal directory** tracks directory and pane
changes while Files is open. Manual navigation pauses follow. When a shell
moves outside the chosen project, Files opens a terminal directory and keeps
the original project available. SSH following uses the directory opened by the
current terminal owner and requires a current `aether-terminal-host`.
While Files has focus, **F5** refreshes and **Alt+Left/Right/Up/Home** navigates.

For **SSH**, enter a known OpenSSH host and an absolute Linux project directory.
Install `aether-terminal-host` on that host's PATH. Aether starts
`aether-terminal-host files` on an independent SSH connection and holds the
chosen directory open until **Close SSH project**. Browse directories, preview
UTF-8 text up to 256 KiB, and transfer files up to 512 MiB with a current
helper. The progress control shows bytes transferred and lets you cancel
before the final save begins. Aether checks for cancellation after each
chunk, including between progress updates. Each transfer has a 15-minute
limit. Downloads go into the configured Downloads folder. Uploads and streamed downloads
preserve existing destinations. The browser skips symlinks. A preview labels
the host, path and SHA-256.
Downloading a previewed file requires the same bytes. Preview again to select
a changed version. Reopening the same revision keeps your search, jump and
scroll position. If the read fails, the previous snapshot and its download
check remain in effect.
Linux virtual files that report a zero size use a snapshot capped at 1 MiB.

Choose **Preview text** or press Enter on a file. With focus in the preview,
press `Ctrl+F` to find text in the current snapshot. Use **Aa** to match
case or **Whole word** for complete words. The first match appears as you
type. Press `F3` or `Shift+F3` to move through up to 4,096 matches.
Press `Ctrl+G` and enter a line or a position such as `12:5`. Lines and
columns start at 1, and each Unicode code point counts as one column.
Escape in Find clears the query and returns to your last jump. Searching
and jumping work locally even for SSH and Docker snapshots.
Press Escape in the line number box to return to the text, then Escape
in the text to focus the selected file. The preview keeps its scroll
position and download version. Press Escape in the list to return to the terminal.

Use **Back**, **Forward**, **Project root**, or the absolute path field to move
within the project. Outside the preview, press `Ctrl+F` to filter the current page
by name. You can start typing the filter while a refresh is in progress.
File actions stay disabled until the new listing arrives.
Down or Up moves to the list and keeps any selection. With nothing
selected, Down chooses the first match and Up chooses the last. Switching
projects or following the terminal to a different folder leaves the list
unselected. Choose the upload file and enter any new name again if the
destination changes. Show just files or folders, toggle hidden
entries, or sort by name with numbers in natural order. **Folders first**
sorts each group by name. Each open project keeps its own filters and order.
Use Ctrl or Shift with the entry list to select multiple items.
**Copy paths** copies the selected absolute paths.

Use **Add project** to open another location and **Open projects** to switch
between them. Aether keeps up to eight projects open. **Copy** or **Cut** can
capture entries in one project and **Paste** can transfer them to another host
or container. The byte total grows as each entry starts. Aether verifies the
checksum before publishing the copy. For a cut, it then verifies the source
before deleting it. Canceling stops the remaining work and keeps published
copies. If you cancel between publication and deletion, the status message
confirms that the original was preserved. Check the destination before
retrying. Entries that haven't moved stay on the Files clipboard.

**Upload folder** opens the native local folder chooser. **Download folder**
saves the selected remote tree to Downloads. Folder transfers preserve empty
directories, ordinary modes, modification times, regular-file hard links and
safe relative symbolic links, with a 512 MiB content limit. Absolute or
escaping link targets, device nodes, FIFOs and sockets are refused. Updating
the helper enables folder transfers.

Select **Docker** as the location for a running container, enter its name or
ID, and choose an absolute directory. Aether starts its packaged helper
temporarily using the container's configured user. This supports matching-CPU
Linux containers with `/bin/sh`, `mktemp`, `head` and `chmod`. Development
builds can set `AETHER_DOCKER_FILES_HELPER` to the absolute path of the static
helper produced by `scripts/build-release.sh`.

With a current helper, create empty files, rename entries, and copy or cut
selected files and directories to another folder in the same project.
Names can contain up to 255 UTF-8 bytes, including any spaces at either end.
Files uses escapes for hard-to-see characters such as leading spaces
(`\u0020`) and zero-width spaces (`\u200b`). Filtering, **Copy paths** and
renaming use the actual names. **Delete** opens a review with each selected
name on a separate line. Folder deletion includes the contents. Focus starts
on **Cancel**. Press Tab to review the list and use the arrow keys to scroll.
Copy preserves symbolic links inside a directory as links and supports up to
512 MiB per selected entry. Existing destinations are preserved. A batch
reports per-item failures and keeps failed cut entries available for retry.
The original helper retains browsing, preview, folder creation and 1 MiB
file transfers. A v3 helper retains 512 MiB regular-file streaming. Folder
transfers require a v4 helper at each participating location.

In **Remote Workspace (read-only)**, enter the SSH alias, the absolute path to the
remote Workspace-capable executable, and its expected host ID. Obtain the ID
on that host with `tauri-terminal-lab --jterm-workspace-host-id` when using
Aether as the executable. Browse catalog pages, search all conversations or
one selected conversation, and open an exact evidence revision. If the host
replaces a result, run the search again to select the new revision.
If a reply is lost, **Retry status** checks the current view without repeating
the connection, search or read. If the previous connection is still open,
disconnect it before switching hosts. **Disconnect Workspace** clears
displayed evidence immediately. If confirmation is lost, use it again to
verify the original connection has closed.
[Native Files and SSH acceptance](docs/NATIVE-LOCAL-WEBKIT-SMOKE.md#local-and-ssh-files-and-remote-workspace)

## Shell Agent

At a fresh local jsh prompt, press **Ctrl+Alt+G** or choose **Pane → Shell
Agent**. Choose a provider as for [API chat](#agent-workspace).
Opening the panel sends nothing. Type a task and choose **Send** or press
**Ctrl+Enter**. Enter alone adds a line. Each request shares the conversation
with the configured provider, including your feedback and earlier proposals.
Working directories, terminal output and local edits stay local by default.

**Copy** copies the draft. **Reject and ask again** requests a revision.
**Insert for review** pastes one editable line at the original prompt.
Press Enter in the terminal to run it. **Review & run…** opens a native
dialog for the exact edited draft. Cancel is the default. A warning may
require an extra acknowledgement before **Run once** is available. If
the prompt received input, start a fresh line with Ctrl+C and request
a new proposal. Safe mode, hidden tab details and remote shells disable
the panel.

Reopen the panel after running a proposed line. Aether links the exit
status only when the next captured command matches that exact draft and
prompt. Choose **Preview output**, read the filtered excerpt (up to 4 KiB),
and explicitly enable it for **one** follow-up to share it. Check for
sensitive data before sending. The excerpt is excluded from automatic
history and retries. The provider may quote it in a reply.

Tasks stay with their live local PTYs. Switching panes cancels pending
work and parks the task. Unsent edits stay out of parked tasks. Use
**Saved tasks → Save for later** for explicit cross-restart storage. Up to
eight private local files in `$XDG_STATE_HOME/aether/shell-agent` contain
the messages, provider notes and original proposals. Saving starts an
empty task.

In **Saved tasks**, search the displayed titles or filter by turns left,
turn limit reached or partial history. Enter focuses a result. Press Tab
to reach its actions. Escape cancels a pending removal, clears filters,
then closes the list. Resuming moves a saved conversation into an empty task and
consumes the saved file. Old approvals, output attachments and prompt
leases never transfer. Review prior suggestions as text or request a new
one. **Stop** and closing the panel cancel pending requests. **Retry** is
explicit. Set `AETHER_AGENT_MAX_TURNS` from 1 to 100 to adjust the default
budget of 20 model turns.

## Agent Workspace

Click **Codex** beside the project selector to show just Codex CLI conversations.
You can also press `Ctrl+Shift+P`, search for `codex cli`, and choose **Show Codex CLI conversations**
to focus sidebar search. This keeps your current project, search and activity filters.
Click **Codex** again to restore the previous type. Filtering never starts or resumes a session.
To assign a custom shortcut, use `workspace:codex`.

To start a new CLI from a writable local terminal, press `Ctrl+Shift+P` and
choose **Open Codex CLI in new tab** or **Open agy CLI in new tab**. Both use
the live local directory and the executable on Aether’s PATH. No prompt,
selection or draft is sent. They are unavailable for remote or private tabs
and in safe mode. The actions are `agent:launch:codex` and `agent:launch:agy`.
Restoring a layout does not run either command again.

To continue a conversation, search for `resume codex` or `resume agy`.
**Resume Codex CLI in new tab** runs `codex resume --last`. **Resume agy CLI in new tab**
runs `agy --continue`. The provider selects the latest eligible conversation from
the current local directory and may request sign-in. Neither command sends a draft.
You can bind `agent:resume:codex` and `agent:resume:agy` in keyboard shortcuts.

In a narrow window an alternate-screen program can use the space normally
occupied by the sidebar. The sidebar toggle still opens a temporary drawer.
Returning to the main screen or widening the window restores your preference.

The sidebar lists CLI conversations, API chats and native tasks from the
shared local host. Filter by project, type, archive, pin, activity or a query
such as `provider:codex`. Press `Enter` in search to open the first available
match, or `↓` to browse the list. `Page Up` and `Page Down` move by the
visible list height within the current set of 32 entries. The sidebar sends
search text to the host after the input method commits it.

Open the row menu to rename, pin, archive or restore an entry. The menu
protects attached views and running sessions from archiving.
Clicking a CLI row resumes its terminal. Use `Ctrl+]` in the workspace input
to detach. **Files** on the rail opens the active local directory when no
project is open and the pane allows directory display.

Open **Tools → Agent Workspace** to list the CLI conversations in the shared local
session host. The catalog identifies each provider history by its original
profile and session ID. Select a conversation and choose **Attach terminal**
to resume it or take over its running terminal after the other view detaches.
**Detach terminal** releases the input lease while the host keeps the provider
running. Reopening Aether can attach to that same provider later.
For a running terminal, **Attach terminal** uses the exact runtime observed
in the catalog. Refresh the catalog if that instance has exited or changed.

In **Project working set**, select the local host or a verified Remote Workspace
host, enter its absolute project root and choose **Review project working set**.
Press `Ctrl+F` to combine words from the title, type, state and paths with the
type and state menus. Filtering searches only the reviewed snapshot. The host
returns up to 64 activities and marks an incomplete snapshot.
Down or Enter in the filter focuses the first match. Up focuses the last.
Use the arrow keys or `Ctrl+N` and `Ctrl+P` to move between matches, Page Up
and Page Down to move by a screen, and Tab to reach the actions. Expand
**Activity identity** to inspect conversation and runtime identifiers.

Each running terminal offers **View terminal screen** and **Continue terminal
here**. Press Escape in a read-only preview to return to its button.
Filtering out that activity also closes the preview. Detach the original
writer before continuing the same terminal in **Agent Workspace**. The
host verifies the selected runtime and project again on attachment. Use
**Detach terminal** to release the lease. Changing the reviewed root or host
also releases a terminal continued from that project.

In an Aether SSH shell, run `jterm-sessiond --jterm-live-sessions` on the host,
then `jterm-sessiond --jterm-reattach RUNTIME_EPOCH` to continue the listed live
provider terminal there. Close the shell view or press **Ctrl+]** to release
that lease. For a readable list add `--table`. To choose without copying an
epoch, run `jterm-sessiond --jterm-reattach --pick` in an interactive shell.
Enter a number or press **Esc** to cancel. Aether and the four native
frontends also accept these flags locally. A session that has restarted
or acquired another writer cannot be selected from a stale menu.

Add `--filter "codex release"` to either the list or picker command to
find a specific session. Each word must appear in its provider, title
or runtime epoch. The filter ignores case and never reads terminal output.
For example, `aether --jterm-reattach --pick --filter "codex release"`
numbers the matching detached sessions from 1. Enter a number to confirm
even when there is only one match.

Use **Remove from Workspace** on an idle local CLI conversation to review and
remove its catalog entry and indexed evidence. The original transcript belongs
to the CLI provider.
The Session Host publishes the viewport and encodes input against the live
terminal modes. It also answers supported terminal queries between attachments.
Use **Ctrl+V**, **Ctrl+Shift+V** or **Shift+Insert** to paste text into the terminal input.
Multiline clipboard text opens a review before it can be sent.
[Native Workspace validation](docs/NATIVE-LOCAL-WEBKIT-SMOKE.md)

**API conversations** uses the same Workspace host for saved multi-line
drafts, streaming replies and paginated conversation history. Local drafts
save automatically. **Save draft** commits edits immediately. A conflicting
draft is kept for review. **Send message** or `Ctrl+Enter` submits the
acknowledged draft and the host continues the request while Aether is closed.
Reopen the conversation to see its stream or completed reply. **Cancel
request** is available to the view holding the request's control lease.

With at least 980 pixels available in the workspace, API conversations open
beside the terminal by default. Use the panel header to expand or dock the
same editor. Drag the divider to set its width independently of the session
inspector. A narrow window temporarily overlays the dock on the terminal.
On startup with Agent Workspace enabled and room for the dock, Aether
restores an open panel and preselects the previous conversation if it is on
the first page. Open it explicitly to reconnect. Hiding the panel keeps the
draft and active conversation attached until you detach or switch.

Use **Copy message** to copy a saved turn or **Copy code** for individual
fenced snippets (up to eight per message). In a conversation, `Ctrl+F`
searches up to 4,096 individual matches on the current page, including
repeats within a message. Use **Aa** for case-sensitive matches and **Whole
word** to skip partial words. F3 and Shift+F3 move between matches. In Find,
Enter and Shift+Enter also move between matches. `Ctrl+Home` and `Ctrl+End`
jump to the first and last match, and Escape closes Find.
After a failed, interrupted
or cancelled request, **Review retry** brings the question back to the
composer without replacing a different draft. Review it and send explicitly.
One-time command attachments are omitted on retry.

**Settings → AI provider** selects the destination for new requests from
API chat, Shell Agent and opted-in corrections. AI starts disabled. Drafts,
previous conversations and local corrections remain available. Saving sends
nothing. Check the destination before sending an existing conversation,
since a follow-up can include earlier messages.

- For local Ollama or an OpenAI-compatible server, select the model and
  port on 127.0.0.1. Desktop loopback profiles never attach an API key.
- For OpenAI or Anthropic, select an owner-only file containing one key
  for that service. Desktop cloud profiles use their standard endpoints.
  The native dialog also accepts an absolute path on minimal desktops.
  The private file at `$XDG_CONFIG_HOME/aether/ai.json` stores the path
  and preferences. Key contents stay out of the webview and settings file.
- Saving applies to the current process and new launches. Other open
  windows keep their original destination. Select **Disabled** to remove
  the profile's key reference and stop new requests. This leaves the
  original file and requests already in progress alone.

An explicit `AETHER_AI_PROVIDER` at launch takes precedence. Use this
mode for custom remote endpoints. The shared family loader handles
`AETHER_AI_MODEL`, `AETHER_AI_BASE_URL`, `AETHER_AI_MAX_TOKENS`,
`AETHER_AI_TEMPERATURE` and provider credentials, including
`AETHER_AI_API_KEY_FILE`. Unset the provider override and restart to edit
the desktop profile. Safe mode disables both sources.

**Native tasks** starts a Codex task from an explicit goal and a committed
local Git repository. The shared worktree service creates an isolated
checkout, and the Workspace host owns the provider runtime. Aether displays
the provider's output and pending review evidence.
The current native approval policy allows the controlling view to decline a
request. File reviews include the operation and any move destination. If the
task changes while a decision is waiting, review the updated task before
acting again. Editing a goal, repository, title, verification settings or a
follow-up clears the corresponding sharing confirmation.
Closing the view lets a later attachment recover the same pending
request. When a task you control reaches a review point, enter a follow-up,
confirm sharing, and choose **Send follow-up** to continue the same running
Agent. **Finish native session** releases an idle provider, and **Inspect result**
reads the worktree diff and validation status from the shared host.
Add a verification command when authoring a task to run that exact one-line
command in the worktree with `/bin/sh`. The command is included in the task brief
shared with Codex. **Run verification** starts a separate
host-owned execution after the provider stops. Its output is available after
reopening Aether. **Accept verified work** becomes available after inspecting
the passing result. A worktree change invalidates the evidence and requires
another verification run before acceptance.
For an authored task without a verification command, inspect the finished
worktree and choose **Accept reviewed work**. The host checks that the worktree
still matches the inspected version. If it changed, inspect the updated diff
before accepting.

Open **Task context** on a selected native task to save its handoff goal,
completed work, remaining work, constraints or a note in the shared Workspace.
**Preview Codex handoff** assembles the current saved revision. **Open new
task draft** uses that preview to populate the existing task form. Review
the draft, confirm sharing, and start it to create a separate task and
worktree. If another window changes the context, reload to see its saved
revision and preview again.

**Missions** creates a delivery plan from the selected native task's exact
worktree, baseline and run. Give the plan an acceptance goal and repository
target, then inspect local Git and validation evidence through the shared
Workspace host. A current clean inspection can freeze the observed candidate.
Saved inspections reopen as historical observations. Inspect again to verify
the current candidate and its delivery gates.
If you change tasks while drafting, **Use this draft for selected task**
transfers the draft to the new task. Check its worktree and run first.
Open a selected plan before saving or freezing it. Switching plans or
editing a plan clears its inspection. If creation is unconfirmed, refresh
Missions and check the saved plans before trying again.

Use **Tools** to search the shared evidence index and open a particular saved
record and revision. A search can cover the workspace or the selected native
task. The index includes completed validation output and reports its current
coverage. If a hit changed since search, run the query again for its current
revision. **Selected native task only** keeps its scope if the task becomes
unavailable. Reopen the task or clear the filter to search the workspace.

In **Search evidence** and **Remote Workspace**, use Up or Down in the search
box to focus results. Page Up and Page Down move through the visible list.
Enter opens the selected revision. In a record, `Ctrl+F` searches its saved
text locally, with **Aa**, **Whole word**, F3 and Shift+F3. `Ctrl+G` jumps
to a line or a position such as `12:5`. Columns count Unicode code points
from one. Escape in Find clears the query and returns to the text. Escape
from the text or **Back to results** returns to the original result.

**Save task draft** records the exact authored task and managed worktree
before provider launch. Open **Task queue** to save its dependency plan.
The host checks that dependencies have been accepted and the saved
worktree still matches. A ready draft starts only after you confirm sharing
and choose **Start queued task**. The queue and draft survive reopening.
Use **Task queue** to filter by status and search across tasks and dependencies.
Press `Enter` in search to open the first available match. Use `↑` / `↓`
or `Ctrl+P` / `Ctrl+N` to browse available tasks and `Enter` to open the
focused task. Use `Page Up` / `Page Down` to move a screen at a time or
`Ctrl+Home` / `Ctrl+End` to jump to the first or last available task.
`Esc` returns to search, where another `Esc` clears the filters.
**Show current task** clears the filters and returns focus to the selected
task. Filtering dependency options preserves your selections. Review
saved, added and removed dependencies, use **Remove** or **Restore** on
individual items, or choose **Reset changes** to undo unsaved edits.
**Save queue plan**
commits the changes. Editing a plan clears launch confirmation.

### Workspace in a browser

On a workstation with a running Workspace host, use Node.js 22 and a
`jterm-sessiond` build that supports `--jterm-browser-catalog`. Pass the
absolute binary path and the running host's existing state directory. If the
host uses a custom `TMPDIR`, start the gateway with the same value.

```sh
node scripts/serve-browser-workspace.mjs \
  --sessiond "$SESSIOND" --state-dir "$WORKSPACE_STATE_DIR" --port 48721
```

Open the printed loopback URL and enter the one-time code from the gateway's
terminal. The code expires after ten minutes and the browser session after one
hour. To get another code, restart the gateway. The browser shows up to 50
catalog entries with their titles, kinds, providers, states and update times.

From a second computer with SSH access to the workstation, forward the same
loopback port to preserve the browser origin.

```sh
ssh -N -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=yes \
  -L 127.0.0.1:48721:127.0.0.1:48721 workstation
```

Open `http://127.0.0.1:48721/` on the second computer and enter the code from
the workstation's gateway terminal.

To share one project's working set, use a current `jterm-sessiond` build with
the project browser modes and set the project's absolute root on the host.

```sh
node scripts/serve-browser-workspace.mjs \
  --sessiond "$SESSIOND" --state-dir "$WORKSPACE_STATE_DIR" --port 48721 \
  --project-root "$PROJECT_ROOT"
```

Pair the browser and choose **Review project**. The page shows activity from
that project. Detach the original writer and use **Continue terminal** on an
existing running terminal to resume its screen and input. Use **Detach** before
choosing another terminal. Review the project again if its working set changes.

Add `--project-native` to that command to let the paired browser continue a
running Agent from the same project. In the reviewed working set, choose
**Continue Agent** after the current controller releases it. The Agent has its
own browser grant. Review the current task before declining a pending request
or confirming a follow-up. **Detach Agent** releases the controller while the
task continues on the host.

Use **Review request** to inspect a pending command's working directory or a
file change's recorded patch and rename destination. Review details are scoped
to the current native attachment and task revision. The review shows when
redaction or display limits remove details. Complete recorded details include
a receipt digest.

To recover a saved Mission in the browser, use a Workspace host and
`jterm-sessiond` build with Mission browser support. Configure the gateway
with the Mission's saved `mission:…` ID.

```sh
node scripts/serve-browser-workspace.mjs \
  --sessiond "$SESSIOND" --state-dir "$WORKSPACE_STATE_DIR" --port 48721 \
  --mission-id "$MISSION_ID"
```

Pair the browser and choose **Review Mission** to see its current revision,
registered repositories and activity. Continue a running terminal after
its previous writer has detached. Add `--project-native` to share the
running Agent tasks explicitly linked to that Mission. Use the same Mission
ID after a gateway restart, pair with the new code and review again.
Changing the Mission requires a new review before continuing an activity.

To continue an Eva conversation in the paired browser, run the gateway from
the desktop session that runs Eva, with the saved Mission ID and the absolute
path to the Aether executable. Both Aether and the running Eva coordinator
must support browser conversation continuation.

```sh
node scripts/serve-browser-workspace.mjs \
  --sessiond "$SESSIOND" --state-dir "$WORKSPACE_STATE_DIR" --port 48721 \
  --mission-id "$MISSION_ID" --eva "$AETHER"
```

Pair the browser and connect Eva. On the desktop, use the same saved Mission
with no active task and choose **Continue in another window**. Import the code
into an empty browser conversation. The code expires after five minutes and
can be used once. After import, the browser can show the transferred dialogue
and ask the next question through the workstation's existing Eva provider.
Changing the saved Mission invalidates the current browser attachment.

To move the working conversation back to your desktop, choose **Create
desktop transfer code** in the browser. Keep the browser connected and import
the one-use code into an empty Eva conversation for the same saved Mission,
with no active task. **Revoke transfer code** invalidates an unused code.

After a reload or short connection loss, use **Connect Eva** in the same tab
within two minutes of the last request. Recovery resumes the existing
conversation on the running gateway and keeps prior imports and questions
from being sent again. **Disconnect Eva** and signing out release the
attachment. Restarting the gateway ends its recoverable conversations.

To continue a specific running CLI terminal in the browser, list the current
runtime epochs on the workstation.

```sh
JTERM_WORKSPACE_STATE_DIR="$WORKSPACE_STATE_DIR" "$SESSIOND" --jterm-live-sessions
```

Use a `jterm-sessiond` build with terminal relay support for the running host
and the gateway. Restart the gateway with `--terminal-epoch "$RUNTIME_EPOCH"`
for the selected terminal. Pair the browser using the new code. Detach the
current terminal view, then choose **Attach terminal** in the browser. One view holds the input
lease at a time. **Detach terminal** releases it immediately. After a lost
browser connection, the gateway releases it after eight seconds without
terminal requests. The Workspace host keeps the provider running.

To continue a running native Agent, list the native runtime epochs on the
workstation with the same Workspace host build used by the gateway.

```sh
JTERM_WORKSPACE_STATE_DIR="$WORKSPACE_STATE_DIR" "$SESSIOND" --jterm-live-native
node scripts/serve-browser-workspace.mjs \
  --sessiond "$SESSIOND" --state-dir "$WORKSPACE_STATE_DIR" --port 48721 \
  --native-epoch "$RUNTIME_EPOCH"
```

Pair the browser, release the current native view, and choose **Attach Agent**.
The browser shows the project, branch, provider output and pending review
requests from the running Agent. Choose **Decline request** to decline the
current request. When the Agent is ready, review the current state, enter a
follow-up and confirm sharing before sending. **Detach Agent** or signing out
releases control and the Agent keeps running on the workstation. An idle
browser lease expires after eight seconds without native requests.

To check pairing, reload and sign-out with a private Workspace and headless
Chrome, run `node scripts/test-browser-workspace-integration.mjs --sessiond
"$SESSIOND"`. Pass `--chrome` with an absolute path if Chrome is installed
outside `/usr/bin/google-chrome`. Pass `--long-state` to check a Workspace
whose socket lives in a custom temporary directory.

To check a running PTY with a private Workspace, a synthetic provider and
headless Chrome, run the browser reconnect test.

```sh
python3 scripts/test-browser-terminal-reconnect.py \
  --sessiond "$SESSIOND" --aether-root "$PWD" --output "$NEW_RECEIPT_DIR"
```

To check native Agent review and follow-up across a browser handoff, use the
native reconnect test with headless Chrome and the local Codex fixture.

```sh
python3 scripts/test-browser-native-reconnect.py \
  --sessiond "$SESSIOND" --aether-root "$PWD" --output "$NEW_RECEIPT_DIR"
```

## Control terminal tabs from a phone

On Linux, use a build of `jwm-remote` with the `terminal` subcommand. On
trusted Wi-Fi, run the following command as the same user, scan the QR code
and enter the eight-digit PIN. The first view is read-only.

```bash
jwm-remote terminal serve --apps aether --allow-lan
```

In read-only mode, tap the magnifier to freeze and search the current
screen. Close search to resume live output. With input enabled, the phone
counts UTF-8 bytes and lets you pin navigation keys from the keyboard menu.
Check the target again before enabling input after a reconnect.

Add `--allow-input` and confirm the exact tab on the phone to write to its
PTY. This can run commands as the shell owner. Healthy local tabs that
retained write permission when parked also work in the background. Explicit
detach, read-only recovery and the separate SSH workspace do not grant
phone input. Ctrl+C stops the service. Start sensitive instances with
`JTERM_REMOTE=off aether`. See the [multi-machine relay guide](https://github.com/beamiter/jwm/blob/HEAD/docs/terminal-remote.zh-CN.md).

## JWM remote desktop

With `jwm-remote` installed on PATH, open **Remote Desktop** and enter the
host address. Connections start in view-only mode. The X11 viewer accepts
keyboard and pointer control when enabled explicitly and granted by the host.
The Wayland viewer supports an explicitly granted one-shot keyboard and
pointer lease per authorized window. Releasing it keeps the viewer open in
read-only mode. Use **Source** to switch among the host's authorized sources.
In a managed Wayland session with several authorized windows, a switch releases
the current lease first. Once the new window has presented, **Request Input**
can activate its unused grant. **Release Input** releases the X11 grab or the
Wayland lease. **Disconnect** closes the viewer.

Select **Modifier clicks and dragging** with Wayland control for host-approved
compound gestures. Aether shows when a presented frame is ready to start a drag.

When Aether runs on X11 and **Viewer** is set to **X11**, its native video pane
uses the GTK XEmbed socket. Use a `jwm-remote` build that has
`session --x11-parent-window`. The **Terminal** tab hides the pane and releases
its input grab while keeping the connection open. Other display and viewer
combinations use a separate native viewer window. The WebView receives control
state and performance metrics. Closing Aether ends the connection. Recent
hosts and results are held for the current window session.
[GtkSocket reference](https://docs.gtk.org/gtk3/class.Socket.html)

To check the X11 pane with private displays, run
`python3 scripts/test-remote-desktop-x11.py PATH_TO_AETHER PATH_TO_JWM_REMOTE`.
The check uses Xvfb, Metacity, xdotool, xwininfo, xprop, xsetroot, wmctrl,
ImageMagick and Python Pillow.

## Terminal appearance

Open **Appearance** to choose the terminal font family and size. **Save settings**
applies the font to the live grid, retained commands, plain or styled output and
filtered output immediately. **Interface size** controls labels and buttons
separately. Block, Unified and Chat reuse the terminal foreground, background,
selection and ANSI palette. Changing the theme recolors retained ANSI indices
while explicit RGB output keeps its original colors.

Double-click a path such as `src/main.rs:42`, a URL or a command option to
select the complete token. In `⚙️配置.toml`, double-click the filename to select
`配置.toml` or the icon to select just `⚙️`. On the live grid, hold the second
press and drag in either direction to extend by whole words. Soft wraps preserve the
token. Use Shift to select locally while an application owns the mouse.
Alt-drag keeps rectangular selection. In the live terminal and its inline
scrollback, copying a selection substitutes spaces for characters hidden
by the application's conceal attribute. **Snapshot visible text** also
omits concealed characters in the terminal and Workspace. The separate
history panel retains the original text.

Press `Ctrl+Shift+P`, search for `codex ide` and choose **Show Codex IDE** to
select a local project or return to your draft. Bind `codex_ide:show` for
direct access. Search for `codex cli` to browse CLI conversations instead.

In [Codex IDE](docs/CODEX-IDE.md), open **Questions** to jump to a prompt
or press `Ctrl+F` to search the loaded conversation.
Try `#2..5 error` to search questions 2 through 5 and their responses.
Use `#2..last in:command,change has:"src/" -has:retry error` to find
`error` in commands and file changes that mention `src/` and omit `retry`.
Add `group` to the type list to include grouped tool activity. You can
also use `类型：命令，变更 含：编译 -含：重试 错误`. Select **Results** or press
↓ to browse highlighted snippets, 20 messages per page. Use ↑ and ↓ to
move between messages or Enter in the search field to step through each
match. Esc closes the list first. Press Alt+Enter in the search field to
keep reading at the match or Esc to return to your previous position.

Choose **Recent…** in Find to reuse up to ten searches from this
conversation, including their filters. In the search field, press
`Alt+↑` to go back and `Alt+↓` to go forward to your unfinished input.
Moving to a match saves the search in memory. **Clear recent** removes
the list. Switching conversations or projects also clears it.

After confirming an input method candidate, press `Ctrl+Z` to undo the edit
in Find or `Ctrl+Shift+Z` to redo it. Switching conversations closes Find.
Press `Ctrl+F` to search the new conversation with a fresh editor.
See [Fcitx5 keyboard tests](docs/codex-find-fcitx5.md).

In Find, press `Ctrl+G` or click the **#** counter. Choose **Match** to
count every occurrence or **Message** to count each matching message once.
If the first reply has three hits, message 2 starts at match 4. Type a
number or preview with ↑ and ↓. Page Up and Page Down move 20 at a time.
Press Enter to jump or Esc to stay where you are.

Choose **Context** or press `Alt+X` in the jump window to see more of
the match, the original question and nearby messages from the same
turn. Neighbors can fall outside the search filters. Only the matching
message contributes to the excerpt when you copy it.

Press Alt+B to bookmark the current message. Use **Saved** or Alt+S to
filter the search to bookmarked messages. Clear the search and choose
**Saved** to browse them all. Bookmarks stay in memory while their messages
remain loaded in this conversation. Switching projects or conversations
clears them.

Press Alt+Y in Find or choose **Copy…** in Results to preview excerpts
from the current message, this page or all matching messages. Use **Choose**
to pick individual messages across pages. **Select page** checks the
confirmed messages on this page or clears just this page when all are
checked. **Selected only** brings your choices together for review.
Choose **Bookmark** to add checked messages from every page to **Saved**.
This keeps existing bookmarks and leaves the clipboard untouched, even
when the excerpts exceed the copy limit. After closing the dialog, press
Alt+S to search the saved messages in this conversation.

To remove several bookmarks, open **Manage…** in the **Saved** results
or press Alt+Y. In **Choose**, check the messages across pages and select
**Unsave…**. Review the count and choose **Remove**, or press Esc to keep
the bookmarks. Your messages, draft and clipboard stay unchanged.
Choose **Restore** or press `Alt+U` in Find to undo the last single or
batch removal. The count includes only messages still loaded in this
conversation that you have not already bookmarked again.

Switch to **Current**, **This page** or **All results** to compare previews.
**Choose (N)** shows how many messages you kept. Select it to return to
your previous row and reading position. Closing the dialog clears the checks.
Move with ↑ and ↓, toggle with Space and change pages with Page Up or
Page Down. Check the first message and Shift-click the last to select
a range across pages. Shift+↑ and Shift+↓ extend or shrink the range
while keeping earlier individual choices. The preview follows conversation
order and skips unconfirmed input. **Copy preview** copies
exactly the text shown, up to 100 messages and 64 KiB. If the selection
becomes stale, refresh and review the excerpts again before copying.

Use **Files** to filter project paths mentioned in this conversation,
preview a file or find its last mention.
In **Files → Changes by question**, `#3..last src/` shows matching paths
from question 3 through the latest loaded question.
Try `#2..last glob:src/**/*.rs,!**/vendor/**` to find Rust files below
`src/` from question 2 onward, excluding vendor trees. In **Files**, use
`路径：*.md，！草稿*` to exclude Markdown drafts whose names start with
`草稿`. These filters use the loaded conversation index. Use ↑ and ↓ or
Page Up and Page Down to browse, then press Enter to open a result.
Open a path in **Changes by question** to read its recorded change and
press Esc to return.
**Review all N** adds a read-only review request for the entire question’s
indexed paths to your draft, including paths hidden by a filter.
In **Changes**, use **Mark & next** to review files in sequence.
**Reuse**, **Quote** and **Quote code** add a question, reply
or single code block to your draft. You can start drafting during a reply
or approval. Each conversation keeps its own text and project images in
memory. Only an explicit send submits a message.

For fullscreen Codex CLI and other applications using mouse reporting,
Aether sends one wheel event per recognized WebKitGTK mouse notch. Touchpad
gestures keep accumulating fractional rows using the terminal cell height.
On Wayland, Aether converts WebKitGTK finger deltas back to logical pixels.
Reversing direction, typing, starting composition or pressing the mouse
button cancels queued finger movement. In local terminal Vim, the input
method follows the visible cursor on the alternate screen, including
when composing after Chinese characters.

In local fullscreen Codex CLI, drag to select and copy as usual. Selection
highlighting covers both columns of a Chinese character. In a recognized
fullscreen Codex session over SSH, Aether copies the visible text to the
local clipboard when you release the left mouse button. A single click still
goes to Codex. With a selection, Ctrl+C or Enter copies and Esc clears it.
Without a selection, Ctrl+C reaches the foreground program. Ctrl+V pastes
into the focused terminal, with review for multiline text. No OSC 52 grant
is needed. For older SSH hosts, hold Shift while dragging and press Ctrl+Shift+C.

When you drag across a terminal Vim split, Aether pairs the button
release with the original press even if Vim repaints several times.
The selection ends at the current pointer position, and you can click
another pane immediately.

In a local fullscreen Codex CLI session, left-click an image in a reply or
its sidebar preview to open it in your default image viewer. Ctrl+click
copies the image to the clipboard. Existing links keep their Ctrl+click
action. Both operations preserve the pixels Codex sent, which may have a
lower resolution than the original. Copying images uses `xclip` on X11
and `wl-copy` on Wayland.

Press `Ctrl+Shift+V` or `Shift+Insert` to paste text or attach a screenshot.
Press `Shift+Enter` to start another line without submitting the draft.
These shortcuts were verified with Codex CLI 0.179.0.

To attach a local screenshot over SSH, press **Ctrl+V** in the fullscreen
Codex prompt. Check for `[Image #1]` before submitting. This works with
Codex CLI 0.180.0 without remote X11. Aether reads pure PNG, JPEG, WebP
or GIF offers up to 8 MiB using `xclip` or `wl-paste`. It needs a shared
SSH connection or noninteractive login to an already trusted host. Images
remain in a private `/tmp/jterm-codex-<random>/` directory on the host
until you or the system remove them. Managed SSH views also need the
updated remote `aether-terminal-host` to identify the Codex screen.

Codex CLI can treat very fast typing as a paste and keep an immediate
Return in the draft. Check that the draft is complete and still unsent
before submitting. For a session with a fast keyboard or automated input,
run `codex -c disable_paste_burst=true`. This turns off paste detection by
timing for just that invocation. Keep the default when pasting multiple
lines, since an unmarked newline could submit a partial message.

In fullscreen Codex CLI, click an image link in a reply to preview it.
In local fullscreen Codex CLI 0.180.0, press `Ctrl+X` then `t` for **Open in
sidebar**. Select a file under **Files** and press `Enter` to preview it.
To edit a source or text file, press `e` directly in the file list or in
the focused preview. Aether opens the original file in Vim9 with your
`~/.vimrc` and plugins only if it can verify the path. Use `:wq` to save
and quit or `:q` to close an unchanged file. Both return you to the same
conversation and preview.

With a preview open, press `Ctrl+X` then `s` to focus the sidebar, or `Ctrl+X` then `z` to zoom
or restore the pane. Switch images with `←` / `→`. Press Esc in the preview
to close it, or `Ctrl+X` then `c` to return to the main composer.

In Codex CLI 0.179.0, enter `/agents` in the composer to open Command Center.
In local fullscreen Codex, scroll over Command Center, the conversation
or the file preview. Aether moves only the pane with a verified change
in scroll position. Dividers and neighboring panes remain fixed. During a
resize, tab change or ambiguous redraw, Aether shows the current CLI frame
directly.

In a local foreground Codex CLI session, hover over a visible
`sandbox:/mnt/data/…` path to see the hand cursor and file hint. Click
the path to preview the image, report, spreadsheet or ZIP archive in the
native sidebar. Select **Open in default app** to open the original file.
No Ctrl key is needed. Dragging selects
text without opening the file. The file
must exist under the local `/mnt/data` directory. Remote sessions and
symlinks leading outside this directory cannot trigger this action.

In a local fullscreen Codex session, click a file link and press `Ctrl+X`
then `s` to focus the preview. Look for `c copy path` and `p show path` in
the footer. Press `Ctrl+X` then `z` to enlarge the pane. At 20–24 columns,
Codex CLI 0.179.0 shows just `esc close` and `c copy path …` on separate
lines in the enlarged view. The shortcuts below still work there. Widen
narrower windows first. Versions without a path view, including
0.172.0-alpha.2, keep their native key handling.

**原生侧栏预览**　在本机 Codex CLI 的文件预览中按 `o`，或双击标签文件名。
也可以直接单击回复里的 `sandbox:/mnt/data/…` 文件。Aether 会在右侧显示
GTK 预览，原会话保持打开。在图片或 PDF 页按 `Ctrl++`、`Ctrl+-` 或按住 Ctrl 滚动滚轮，
可按档缩放预览快照（5% 至 400%）。按 `Ctrl+1` 查看 **1:1** 快照，
点击百分比或按 `Ctrl+0` 恢复适应窗口。双击图片可放大查看，按住左键拖动可以平移，
再次双击恢复适应窗口。按住 Ctrl 滚动滚轮时，预览尽量保留鼠标指向的位置。
阅读长图时按 `Ctrl+2` 或点击 **Fit**，图片会随侧栏宽度缩放，可上下滚动阅读。
点击 **Width** 或按 `Ctrl+0` 回到整页。按 `R` 向右旋转 90°，按 `Shift+R` 向左旋转 90°。
翻到下一张图时保留缩放模式和角度，
原文件保持不变。在文本页用 **Wrap** 切换自动换行。
聚焦预览后，可以用箭头按钮或 `Alt+PageUp`、`Alt+PageDown` 翻页，用 `Alt+Home`、
`Alt+End` 跳到首页或末页。页数显示后，连续翻页会从最新目标页继续计数。
首次读取时也可以按 `Ctrl+J`，输入页码后按回车，预览会在取得页数后校验并跳转。
在文本页按 `Ctrl+G`，输入 `12` 或 `12:5`，按回车跳到当前页第 12 行或该行第 5 列。
行列从 1 开始，按 Unicode 码点计列，自动换行不影响行号。
按 `Ctrl+L` 或点击 **Lines** 显示行号。单击行号选中整行，按住 Shift 单击另一行号可扩选。
按 `Ctrl+C` 只复制正文。
按 `Ctrl+F` 从光标处查找，按 `F3` 或 `Shift+F3` 跳到下一处或上一处。
查找栏内按 `Ctrl+I` 切换大小写匹配，按 `Ctrl+B` 切换整词匹配。
按 `Ctrl+R` 重新读取文件。若文件缩短，原页码已超出范围，预览会自动回到第一页。
按 `Esc` 返回终端。若查找栏或行列跳转栏已打开，第一次 `Esc` 会先收起该栏。

点击 **Open in default app** 或按 `Ctrl+O`，即可用系统默认应用打开原文件。
即使预览失败，也可以尝试打开。如果系统未能打开文件，侧栏会显示错误提示。
[支持的格式、可选依赖和限制](docs/codex-native-preview.md)。

KRA、KRZ 和 ORA 优先显示合并图。Sketch、ODG、OTG、FCStd 和 3MF 可查看内嵌缩略图。CBZ 按文件名中的数字顺序翻图，末尾保留文件清单。

CSV、TSV、TAB、PSV、XLSX、ODS 和 SQLite 每页最多显示 200 条记录并重复表头。宽表每 16 列一页，后续列组重复首列方便对照，翻完所有列再看下一批记录。工作簿和数据库按连续页码切换到下一张表。按 `Ctrl+J` 可直接跳到指定页。文本预览中按 `Ctrl+F` 可查找当前页，按 `Enter` 或 `Shift+Enter` 切换匹配项。

侧栏还可以用翻页键切换 OBJ、STL 和 ASCII PLY 的四个视角，或在 GPX、KML 和 GeoJSON 的离线图形与原文之间切换。NPY、NPZ 可查看数组形状、类型和数值样本，ICS、IFB 与 vCard 文件按日程或联系人翻页。

**Native sidebar** — Press `o` or double-click the tab filename for an
in-window preview. On an image or PDF page, use `Ctrl++`, `Ctrl+-` or
Ctrl and the mouse wheel to zoom the preview snapshot from 5% to 400%.
Press `Ctrl+1` for **1:1** snapshot pixels. Click the percentage or press
`Ctrl+0` to fit the panel. Double-click an area to zoom in, drag to pan
and double-click again to fit. Ctrl and the mouse wheel zoom around
the pointer. For tall pages, press `Ctrl+2` or click **Fit** to match
the sidebar width and scroll vertically. Click **Width** or press
`Ctrl+0` to see the whole page again. Press `R` to rotate right by 90°
or `Shift+R` to rotate left. The next image keeps your zoom mode and rotation. The file stays unchanged.
On text pages, use **Wrap** to wrap long lines.
With the preview focused, use the arrow buttons or `Alt+PageUp` and `Alt+PageDown`
to change pages. Press `Alt+Home` or `Alt+End` for the first or last page.
Press `Ctrl+J` to select the page number, type the destination and press Enter.
On a text page, press `Ctrl+G`, enter a line or a position such as `12:5`
and press Enter. Lines and columns start at 1 on each page. Each Unicode
code point counts as one column. Wrapping leaves line numbers unchanged.
Toggle **Lines** with `Ctrl+L`. Click a number to select its entire line,
then Shift-click another to extend the selection. Press `Ctrl+C` to copy
the selected text without the line numbers.
Use `Ctrl+F` to find text from the cursor and `F3` or `Shift+F3` to cycle
through matches on the page. While Find is open, toggle **Match case**
with `Ctrl+I` and **Whole word** with `Ctrl+B`. Search starts case-sensitive.
`Ctrl+R` reloads the file. If the current page no longer exists, the preview
returns to the first page. `Esc` dismisses the active search or line entry
first, then returns to the terminal.

Click **Open in default app** or press `Ctrl+O` to open the original file in
the system application, even if previewing failed. The sidebar reports any
launch error returned by the desktop.

**HTML preview** — In the focused source pane, press `o` or double-click
the tab filename to render a local `.html`, `.htm` or `.xhtml` in a separate
WebKitGTK window. Opening the source pane alone does not run scripts.
Press `Ctrl+R` or `F5` to reload. `Esc` closes Find first, then the window.
`Ctrl+W` closes the window directly. The original Codex session and source stay open.

**Find** — Press `Ctrl+F` to search rendered text. `F3` or `Enter` moves to the
next match. Hold `Shift` to move back. While Find is open, combine **Aa**
(`Ctrl+I`) to match case and **Ab…** (`Ctrl+B`) to match word starts.
With word starts enabled, `alpha` matches `alphabet` and skips `xalpha`.
Shorten an overlong paste if you see `Max 1024 chars`.

The counter updates as you step through results, including text added by
scripts. Live reload keeps your query and options without jumping to the
first match. Press `F3` to resume a closed search. Moving to a different
document clears the query and options.

**Zoom** — Use the title bar or `Ctrl++`, `Ctrl+=` and `Ctrl+-` to zoom between
30% and 300%. Click the percentage or press `Ctrl+0` to reset. The keypad
also works. Reload keeps the current zoom.

**Live** is on by default. Saving the page or a loaded local asset reloads the
preview. Nearby saves are combined and wait for the current load to finish.
If the visible section has a stable HTML `id`, the viewer tries to keep it at the
same screen position even when content above it changes. Otherwise it restores
the scroll offset. Older WebKit versions use their built-in scroll restoration.

When an editor moves the page aside, Live keeps the last rendered copy.
If you reload during the gap, you can still edit the query and options.
The updated search runs when the page returns. Previously loaded stylesheets
and scripts can also recover later when the same page requests them again.
Live watches up to 128 files per page, including files awaiting a replacement.

Reloading runs scripts again and may reset form inputs. Click **Live** or press
`Ctrl+Shift+R` to pause or resume updates. Use `Alt+Left` and `Alt+Right` to
navigate between local pages. The header shows the current file, while **Open in browser**
always opens the original file.

The preview runs JavaScript and loads supported local resources from the
page directory and its subdirectories (no symlinks, up to 64 MiB per file).
For sites using a CDN or assets outside that tree, choose **Open in browser**
or press `Ctrl+O` to open the original file in your browser. The Linux
viewer uses `/usr/bin/python3` and the optional packages `python3-gi`,
`gir1.2-gtk-3.0` and `gir1.2-webkit2-4.1` (Debian/Ubuntu). If the viewer
cannot start, the terminal tries the default browser followed by `xdg-open`.

| Action | Result |
| --- | --- |
| `h` | Cycle through four short guides for files, excerpts, tools and navigation. Press again within eight seconds to advance. |
| `o` or double-click the tab filename | Preview HTML in WebKit. Preview other files in the native GTK sidebar, with **Open in default app** available. |
| `e` | Edit source in Vim9, including HTML, TSX and SVG. Other media still use the desktop viewer. |
| Double-click a visible line number | Edit that line in Vim9. A single click keeps its normal behavior. |
| `f` | Show the containing folder. |
| `y` | Copy a Markdown link with the full path and detected lines, such as `[app.rs:42-45](/work/app.rs#L42-L45)`. |
| `x` | Copy a fenced Markdown quote with a source link, line range and language tag. |
| `r` | Copy just the source, preserving indentation and joining soft wraps. |
| `a` | Add the visible excerpt and show the count. Leave the clipboard unchanged. |
| `i` | Verify the collection and show the count or the first invalid position. |
| `l` (lowercase L) | Copy only the Markdown links with paths and line ranges, one per line. |
| `w` | Copy all links and code blocks in collection order. |
| `0` | Copy merged Markdown with filenames and line numbers, omitting parent directories. |
| `1`–`8` | Copy just that excerpt in collection order, omitting parent directories. Other stale excerpts do not block it. |
| `9` | Merge adjacent or overlapping excerpts in place to free slots. Leave the clipboard unchanged. |
| `n` | Relocate shifted excerpts in their original files without copying. |
| `g` | Recheck and remove all changed or unreadable excerpts, keeping the others in order. |
| `u` / `z` | Remove the current last excerpt or clear all excerpts. This does not undo a merge. |
| `v` | Open the file with the searchable `:VimrcActions` palette. |
| `t` / `s` | Reveal the file in SimpleTree or search project files with SimpleFinderFiles. |
| `b` / `d` | Show SimpleGit blame or compare the current file with HEAD. |

The five plugin shortcuts edit source like `e`. They use your `~/.vimrc` and
fall back to the file when a command is absent. Git views need a tracked file.
Vim starts at the highlighted line and temporarily marks the visible range
until you enter Insert mode or leave the buffer. With no highlight it uses
the first visible line after scrolling. If Codex marks a specific character,
Vim goes to that column after checking the source. In a narrow pane without
line numbers, scroll until `↑` appears beside the first row. Even if that
line occurs elsewhere, `e` and `y` use the following rows to locate it.
A final wrap marked `↓` can help identify the first line. If the match is
uncertain, Vim restores its usual position and `y` copies only the file link.

`x` and `r` use the visible highlighted code. With no highlight, copying
starts at the first visible line number. A narrow pane without numbers
can use the surrounding lines to identify a repeated highlight. Only the
highlighted lines are copied. With neither cue, show at least two nonblank
rows that uniquely match the source. At the top they must match the
beginning of the file. After scrolling, look for ↑ beside the first row
and start on a complete, nonblank line. If that row could be part of a
wrapped line, widen the pane to show line numbers before using `x`, `r` or `a`.
Copying checks local UTF-8 files up to 1 MiB and allows up to 256 screen rows and 64 KiB
of code. An incomplete final line, changed text or a symlink in place of
the file leaves the clipboard unchanged.

**Collect across files.** Press `a` in an implementation, switch to a test
file and press `a` again. Use `l` to point Codex to both locations, or `w`
to include the code. Both formats contain absolute paths. Review them
before sharing. Each addition uses the same code as `x`. Different ranges
of one file stay separate. Adding the same range again updates it in place.
Keep up to eight excerpts and 64 KiB including links, fences and separators.

**Quick sequences.** While the preview is focused, press `a` then `0` to
collect and copy. Press `a`, `z`, `l` to collect, clear, then try copying
links. The empty collection leaves the clipboard unchanged. Aether keeps
input in attachment order while the file path appears and the original
preview returns. Search and chat keep their text input. Changing the
active session can cancel a pending request. An editor or desktop viewer
opens only after the original focused reader returns from the path view.

**Remove overlap.** Collect lines 8–10 and 10–12, then press `0` to copy
lines 8–12 once. Press `2` to copy the original second selection. The merged
export groups files by first appearance and sorts ranges by line number.
It joins overlapping and adjacent ranges and keeps gaps between blocks.
File numbers distinguish matching filenames. After `g`, the remaining
slots are numbered consecutively. The numeric shortcuts omit directory
names from headings. Check the filenames and source text before sharing.

**Free up slots.** Press `9` to combine lines 8–10 and 10–12 into a single
slot for lines 8–12. Each group keeps its earliest position. Remaining
slots are renumbered. Gaps stay separate. If a source is stale or the
result exceeds 256 lines per group or 64 KiB total, all slots stay intact.
After merging, `u` drops the last slot. To keep separate slots, use `0`.

`0`, `l` and `w` check every range before copying. If a range has changed
or cannot be read, the clipboard stays untouched. Press `i` to check again
after restoring a file, or use `a` on the refreshed range to update it.
If an insertion shifted lines 42–45 to 43–46, press `n` before copying.
Each stale excerpt needs one unique, complete, nonblank block of matching
lines in its original file. If any lookup fails or two ranges collide,
all references stay unchanged. The clipboard stays untouched.
To keep just the verified excerpts, press `g` before copying. This also
drops temporarily unavailable excerpts from the in-memory collection.
It leaves files and the clipboard untouched. Each terminal and foreground
Codex process has its own collection.

Quit with `:q` or save and quit with `:wq` to return to the same Codex session.
Close all Vim splits with `:qa` after saving. Codex CLI 0.179.0 refreshes the
preview on save. Actions that need the current path briefly open the path
view. Checking, pruning and copying the collection leave the preview in
place. Only `y`, `x`, `r`, `l`, `w` and `0`–`8` write to the clipboard. Nothing is
pasted or sent automatically.
Safe mode disables this integration.

When Codex runs inline, scroll up or press Page Up to read retained output.
Drag directly on the history, double-click a word, or hold Alt and drag
to select a rectangle. Ctrl+Shift+C copies the selected text and keeps
the reader open. Changing pages clears the selection. Page Down or **Live**
returns to the running program. Codex's alternate screen keeps its own
scrolling and mouse behavior.

For one inline session, run `codex --no-alt-screen`. To request inline
history for new local sessions, start Aether with
`JTERM_AGENT_SCROLLBACK=1 aether`. This adds the option once for `codex`
found on the interactive shell's PATH and for direct launches such as
`JTERM_AGENT_SCROLLBACK=1 aether -e codex resume --last`. Arguments after
`--` remain prompt text. Leave the variable unset or set it to `0` to keep
Codex's screen preference. Safe mode, SSH, managed Workspace sessions and
the Codex IDE app-server use their existing launch settings.

For a local [Antigravity CLI](https://antigravity.google/docs/cli/reference/)
conversation, run `agy`. Use `agy --continue` (or `agy -c`) for the last
conversation and `agy --resume <ID>` or `agy --conversation <ID>` for a
specific one. When signed out, agy 1.6.4 opens its login picker. Move with
the arrow keys or press Ctrl+C twice to exit.
Once output reaches scrollback, use the wheel or
Page Up and Page Down to read it. You can select and copy text in this view.
Mouse reporting, the alternate screen and `agy agentview --needs-you` keep their native
controls. Print mode (`-p`, `--print`, `--prompt`), `--hub`, management
commands, SSH and safe mode skip this reader. Start Aether with
`JTERM_AGENT_SCROLLBACK=0` to turn it off.

When reading inline Codex or agy output, switch local tabs or panes and
come back to the same line, even if more output has arrived. Resizing the
terminal keeps that line in view. Each shell remembers its own position in
memory. Switching or resizing clears the selection. Type or click **Live**
to follow the program again. If the line has left scrollback, Aether
returns to live output.

Choose an absolute
shell executable path to use it for new local terminals, or leave the path
blank for the default shell. Scrollback capacity accepts 0–65,536 rows and
applies to new local terminals. A shared byte budget can limit actual retention.
The defaults are an 18 px monospace font, the automatic shell, and 1,024 rows.

**Window opacity** uses native GTK and accepts 5–100%. It defaults to 100%.
Drag the slider to preview the percentage and release it to save. Arrow keys
adjust the value in 2.5 percentage point steps. If a save fails, the slider
returns to the last confirmed value unless you have already moved it again.
Opacity changes preserve unsaved theme and terminal edits.
Transparency requires a compositing
manager on X11. Aether reports the backend limitation in **Appearance** when
the current native surface cannot apply it.

## Command line

The installed `aether` executable supports native launch options and headless diagnostics.

```bash
aether --help
aether --version
aether --mode chat --no-restore
aether --mode unified
aether --ide ~/project
aether --ide -- ./src/main.rs
aether --terminal ~/project
aether --title 'Build' -d ~/project -e /usr/bin/make
aether --doctor --json
aether --config ~/.config/aether/custom-keys.toml --init-config
aether --check-config ~/.config/aether/custom-keys.toml --json
aether --safe-mode
aether --restore-config-backup
aether --shell-integration bash
aether --generate-completion bash
```

`-d` / `--working-directory` opens the initial interactive shell in the requested
directory.

`-e` / `--execute` passes the remaining arguments directly to the initial terminal process. Its working directory comes from `-d` / `--working-directory`, and arguments retain their boundaries. Opening another tab or reloading the WebView keeps the existing command process. `--mode shell` starts the configured plain shell, even when the startup preference uses jsh. `--mode block` opens an integrated jsh session with the command reader visible, and completed commands appear as cards as they finish. `--mode unified` opens the continuous transcript. `--mode chat` opens its prompt and transcript presentation. `--title`, `--fullscreen` and `--maximized` configure the native window.

Use `aether --terminal [--] [DIRECTORY]` on its own to start a plain shell in
the current or selected directory. For this window, new default tabs use Shell,
startup skips the saved layout and automatic Agent Workspace, and local shells
keep interactive Vim in the terminal (`JTERM_VIM9_AUTO_GUI=0`). The window
still uses your preferences and shortcuts. You can explicitly open a Vim9
workbench or a jsh tab. A normal launch uses your saved startup and Vim choices
again. Use `aether --terminal -- -project` for a directory beginning with `-`.

Local desktop shells advertise JVide title support with
`JTERM_JVIDE_TUI=title-v1`. In a plain shell, run `jvide --tui file`.
The active tab shows the local filename and a `[+]` for pending edits.
While JVide owns the alternate screen, the terminal toolbar and the
desktop window switcher also show that label, for example
`Aether · JVide [+] · cart.py`. The toolbar keeps the beginning of each name
visible so you can tell files of the same type apart. It can shorten
`checkout_report.py` to `check….py` or, with less space, `che…`.
When space is tight, the toolbar drops the JVide prefix or shows Git as
an icon. An underline highlights unsaved changes.
Hover over the filename to see the full public title, the meaning of its
marker and the shell directory. Screen readers get the filename and status
in words. Very narrow toolbars hide the label to keep controls accessible.
Switching tabs or leaving the editor clears the
window label. A manual tab or group name and **Hide title details**
take priority. An explicit `--title` keeps the native window title fixed.
Safe mode, remote sessions, the native IDE and explicit commands do not
offer this integration. Title text is for display only. It never selects
a directory or starts a process. To disable all JVide title updates,
set `let g:jvide_terminal_title = 0` in `~/.vimrc.before` and restart Vim.

When you start `aether --terminal` from tmux, screen, Zellij or an
editor terminal, the new local shell clears inherited markers for the outer PTY.
JVide can then follow the new window's title and colors. SSH sessions,
explicit child settings and commands keep their own environment.

In JVide's file bar, click **终端** then **内嵌** or press `Space vT s`
to open a local embedded shell.
The title changes to `JVide [SH]` or, when a file eligible for title
display has unsaved changes, `JVide [SH*]`.
Neither title includes a filename, directory or command. A narrow toolbar
keeps the shell marker and any star visible as it drops the JVide prefix.
The tooltip and screen reader label explain the marker.
Press `F8` to hide the shell and restore the editor title.
Set `let g:jvide_terminal_title_shell = 0` in `~/.vimrc.before` to hide
both shell markers.

After a build or test run, click **导入报错** in the embedded shell's
title bar to import diagnostics. In the results bar, click **原终端** or
press `s` to resume the shell. Press `F8` to return to the same list row.
Click **刷新** to reread the output or **清除** to clear the list. From the editor,
use `Space vj` to resume the shell behind the quickfix list, `Space vg`
to refresh its results or `Space vx` to clear them. For the current
window's location list, use `Space vJ`, `Space vG` or `Space vX`.
Clearing a list keeps earlier entries in Vim's history. Use `:QFHistory`
or `:LLHistory` to revisit them. Refresh reads the shell's scrollback,
which can still contain earlier errors.

While editing a file, JVide shows just its name and one status marker. `[+]` means
this file has unsaved edits. When the current file is clean, `[*]` signals
unsaved edits in another public local file. If neither marker applies,
`JVide [RO] · main.rs` means Vim has set `readonly` or `nomodifiable`.
In `~/.vimrc.before`, use `let g:jvide_terminal_title_readonly = 0` to hide
`[RO]` or `let g:jvide_terminal_title_others = 0` to hide the star in every marker.

`JVide [E] · main.rs` indicates a terminal error in the current file.
`[W]` indicates a warning. JVide checks imported terminal diagnostics in
the active quickfix list and the current window’s location list. Errors
take priority over warnings. The title never includes diagnostic text.

Editing keeps the diagnostic visible. `[E+]` and `[W+]` indicate unsaved
edits in this file, while `[E*]` and `[W*]` indicate edits in another file.
The toolbar uses color for severity and an underline for unsaved edits.
It can shorten the marker to `E+` or `W*` and keeps the edit symbol when only
one character fits. The tooltip and screen reader label explain both.
Set `let g:jvide_terminal_title_diagnostics = 0` in `~/.vimrc.before`
to hide the diagnostic letter and keep the edit symbol.

Aether checks automatic JVide titles before displaying them. For a dotfile,
a credential such as `id_ed25519` or a key such as `client.pem`, the label
shows only `JVide`. A path, hidden formatting character or filename longer
than 48 Unicode characters in the received title also hides the name and
status marker. This filter leaves other programs' titles and manual names alone.

At shell startup Aether sets `JTERM_JVIDE_BACKGROUND` to `light` or `dark`
from the pane's effective background, using the terminal's own color scheme
report. JVide uses this as its initial background in a direct local shell.
With the default Spacemacs theme and a Vim that supports `v:termosc`
and `TermResponseAll`, JVide checks the pane background through OSC 11
at startup and whenever focus returns. After changing the Aether theme,
switch away and back. On older Vim versions, open a new shell for the
updated startup hint.
To keep your own setting, put `let g:vimrc_background = 'dark'` or
`let g:vimrc_background = 'light'` in `~/.vimrc.before`.

From a local file in JVide, press `Space vt` to open an Aether shell at
the project root. Use `Space vT` (`:JVideTerminals`) to choose a host.
`Tab` switches between the project root and the file's directory.
`Enter` opens a new host window. Press `s` to open a local shell inside
the current Vim session, then use `F8` to hide or restore that shell.
`Esc` dismisses the chooser and returns to the file.

To exercise the PTY, background hint, title parser and focus events, put Vim 9.1+
on PATH and run from the Aether checkout

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml jvide_title
JVIDE_ROOT="$(cd ../JVide && pwd)" cargo test --locked --manifest-path bridge/Cargo.toml \
  --lib live::tests::jvide -- --include-ignored
```

With Sway, wtype, grim and a D-Bus session available, run the desktop
check on a private Wayland display. It uses an isolated home directory
and opens a real Aether window.

```sh
cargo build --locked --manifest-path src-tauri/Cargo.toml
VIM9_TEST_VIM="$(command -v vim)" python3 ../JVide/test/terminal_native.py aether \
  --binary "$PWD/src-tauri/target/debug/tauri-terminal-lab" --wayland \
  --terminal --terminal-light --output "$PWD/target/jvide-light-$$"
```

`--no-restore` hides the saved-layout offer for this launch and preserves the previous layout on disk. An explicit command launch also enables this behavior.

`--safe-mode` starts a fresh plain shell with default settings and private temporary configuration and WebKit storage. `--restore-config-backup` validates a `keybindings.toml.bak` alongside the effective config, restores it atomically, and preserves an existing config under a `.before-restore-…` name.

`AETHER_STARTUP=welcome|terminal|block|unified|chat` overrides the new-terminal
preference for one launch. Explicit launch arguments take precedence.
`AETHER_AGENT_WORKSPACE=0` disables the automatic sidebar catalog for this
launch. Safe mode always disables this catalog. Manual tools remain available.

`--shell-integration` and `--generate-completion` print scripts for Bash, Zsh, Fish, or PowerShell. Review and source the output in the chosen shell to enable it.

The keybindings configuration defaults to `$XDG_CONFIG_HOME/aether/keybindings.toml`, with `~/.config/aether/keybindings.toml` as the usual path. `--config PATH` and `AETHER_CONFIG` select an alternate file for this process, including the Shortcuts panel and hot reload. `--config-path` prints that effective path. `--print-default-config` prints example TOML, and `--init-config` creates it without replacing an existing file. `--check-config` uses the same syntax, type and shortcut-chord validation as the app. Invalid configuration checks return exit code 1, and invalid command-line arguments return 2.

`--doctor` reports keybindings diagnostics and the available shell, jsh, Git, desktop notification helper and display environment. `--doctor --json` works without opening a graphical window.

## Build and check

Use Linux, Python 3.11+, Node 24 and the Rust toolchain specified in
[rust-toolchain.toml](rust-toolchain.toml). Install the official distribution
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). The CI workflow
uses Ubuntu 24.04 packages for GTK3, WebKitGTK 4.1, librsvg, libxdo, OpenSSL and Vim.
It never disables the WebKit sandbox.

```sh
python3 scripts/check-core-pin.py
npm ci --ignore-scripts
npm test
for crate in session bridge src-tauri; do
  cargo fmt --manifest-path "$crate/Cargo.toml" --check
  cargo test --locked --manifest-path "$crate/Cargo.toml"
  cargo clippy --locked --manifest-path "$crate/Cargo.toml" --all-targets -- -D warnings
done
cargo run --locked --manifest-path session/Cargo.toml --example real_vim -- /usr/bin/vim
cargo build --locked --manifest-path src-tauri/Cargo.toml
# On a desktop with normally installed WebKit subprocesses and a working display:
npm run tauri -- dev
```

To exercise the real agy 1.6.4 login picker, install Bubblewrap on Linux
with user namespaces enabled. The optional test starts the bridge and CLI
with a temporary home and no external network. It checks the continue,
resume and Agent View entry points, arrow keys, resizing and return to the
primary screen. It stops before sign-in or loading saved conversations.

```sh
AGY_TEST_BIN="$(command -v agy)" cargo test --locked --manifest-path bridge/Cargo.toml --test agy_pty -- --ignored
```

There are three independent Cargo manifests, not a root Cargo workspace.
`src-tauri` depends on `../bridge`, bridge on `../session`, and Tauri embeds
`../web`. Internal crate/package identifiers remain those of the imported lab;
they are not additional terminal engines.

### User install

Install and launch Aether after setting up Rust and the system libraries above.

```sh
./scripts/install.sh
~/.local/bin/aether
```

The installer builds the desktop and SSH helper with their locked Cargo
dependencies and puts `aether` and `aether-terminal-host` in `~/.local/bin`.
Run `npm ci --ignore-scripts` before building from source. The release build
bundles the desktop's startup modules using the locked esbuild version.
It registers an **Aether Terminal** desktop entry and icon. Use
`--no-desktop` for a binary-only install, `--prefix` or `--bin-dir` for a
custom location, or `--dry-run` to preview the commands. For a prebuilt
pair, pass `--binary PATH` with `aether-terminal-host` beside that binary
or specify the helper with `--host-binary PATH`.

On desktops that display launcher actions, right-click the icon to open a
fresh window, Unified terminal, terminal Chat or safe mode. The fresh-window
and integrated-view actions preserve the saved layout. Unified and terminal
Chat require jsh. The user installer preserves the Shared Eva preference
across upgrades and applies it to the launcher actions.

### Debian candidate package

On a Debian or Ubuntu build host with the same prerequisites, build the desktop
and SSH host from the same checkout. The package installs the `aether` command,
its `tauri-terminal-lab` desktop executable, `aether-terminal-host`, a terminal
description, example workflows and the Aether Terminal desktop entry.

```sh
npm ci --ignore-scripts
export CARGO_TARGET_DIR="$PWD/target"
scripts/build-release.sh
scripts/package-linux-deb.sh "$CARGO_TARGET_DIR/release/tauri-terminal-lab" \
  "$CARGO_TARGET_DIR/release/aether-terminal-host" ./target/packages
```

To rehearse an upgrade, package two distinct builds. Pass a higher package
version as the fourth argument for the candidate. With `fakeroot` installed,
run `python3 -B scripts/test-linux-deb.py OLD.deb CANDIDATE.deb`. It uses a
private package root and checks that Workspace can reopen the pre-upgrade backup
with the previous binary. Keep the previous package and a pre-upgrade backup
together when preparing a rollback.

## What validation covers

[Linux CI](https://github.com/beamiter/aether/actions/workflows/ci.yml) runs on
pushes to master, pull requests and manual dispatch. Check the run for the exact
commit; this link alone is not a claim that a particular commit passed.

- Node tests use mocked DOM/Canvas calls and IPC to exercise frame validation,
  input safety locks, paste review, history and recovery admission.
- Rust session/bridge tests cover parsing, bounded state, real Linux PTYs,
  epochs, frame ACK/recovery and direct-child lifecycle behavior.
- Tauri tests use the actual command registrations and a **mock window runtime**
  connected to real PTYs. They do not test the WebKit IPC transport.
- The Vim smoke drives actual Vim through a PTY and checks screen transitions,
  edits, resize, exact saved content and primary-screen restoration. Chinese
  committed text is tested; a platform IME is not.
- The Linux build job links a debug desktop executable without launching it.
- The separate [native WebKitGTK smoke workflow](https://github.com/beamiter/aether/actions/workflows/native-webkit.yml)
  launches the built Aether app under X11/Xvfb and drives it with WebDriver.
  The [run at f5ccee2](https://github.com/beamiter/aether/actions/runs/44991481517/job/137113278722)
  verified two real local shells, distinct output and Canvas colors, explicit
  read-only reconnection, isolated drafts and reaping of both direct children.
  [Smoke setup and scope](docs/NATIVE-LOCAL-WEBKIT-SMOKE.md)

This native smoke does not test physical mouse input, compositor screenshots,
Wayland, platform IME or native clipboard behavior. Process ownership covers
only the direct shell, not descendant containment. Local Shell and the Vim
smoke use the shared `jterm-256color` profile. Unsupported sequences and
Unicode shaping limitations remain explicit. See [lifecycle policy](LIFECYCLE-POLICY.md) and
[session contracts](session/README.md).

## Command history

At a writable jsh prompt, open **Command history** or press `Ctrl+Shift+H`.
Completed live commands save metadata to `$XDG_STATE_HOME/aether/history.jsonl`
(normally `~/.local/state/aether/history.jsonl`). This index contains the exact
command, reported directory, exit status and observed completion time.
Command output stays in the separate opt-in output checkpoints.
Restored command cards never enter the metadata index again.

The picker reads up to 2,000 records from the last 4 MiB in the background.
Search commands or directories. The search field rejects queries longer
than 4,096 UTF-16 units. Choose an exact path from **Directory**.
The list shows repeated or trailing spaces as `\u0020` so you can tell
similar directories apart. Copying keeps the original path.
The current directory and your existing selection stay at the top after a
reload. Other paths appear under **Recorded directories** with the most recent first.
Press `Ctrl+D` to toggle the current directory,
`Ctrl+O` to cycle outcomes and `Ctrl+U` to keep the newest matching occurrence
per command and directory. `Ctrl+F` selects the query for editing.
Use `Ctrl+N`, `Ctrl+P`, Page Up, Page Down or `Ctrl+Home` and `Ctrl+End`
in history or workflow results. In command history, Tab visits the selected
command and its **Preview** button. Use ↑ or ↓ to move between commands
while keeping the same action focused. Open **Filter tips** for examples
and press Esc to collapse them.

Combine fuzzy text with up to 16 filters. For example,
`cmd:git dir:"/work/Client A" -exit:0` finds Git commands with a nonzero
exit code in directories containing that path. Command fragments ignore
case. Directory fragments are case-sensitive. Quote values containing
spaces. A leading `-` excludes a filter. Use `exit:1,2,-9` to match any of
those codes, or `is:failed,interrupted` for either outcome. Other outcomes
are `succeeded` and `suspended`. Filters run before **Unique**. Begin a
query with `-- ` to search filter-like text with the usual fuzzy matching.

Use `within:24h older:30m` for commands completed in the last day but more
than 30 minutes ago. Units accept positive whole `m`, `h`, `d` values, or
`分钟`, `小时`, `天`. Chinese aliases include `近：24小时 早于：30分钟`.
Multiple clauses intersect. The cutoff itself belongs to `within`. The
picker fixes its clock when opened and keeps it through Reload. Records
with missing or future completion times do not match age clauses. Time
clauses do not accept a leading minus. Malformed clauses suspend copying
and insertion.

Use **Copy directory** or `Alt+D` to copy the highlighted execution's exact
absolute working directory, either from the list or its preview. A private
current tab, unavailable directory, changed source or unfinished IME input
keeps this action unavailable. Copying leaves the history picker open.

History shows up to 100 matches per page. Page Up and Page Down move by
the visible list height on that page. Use **Previous page** and
**Next page** or `Alt+PageUp` and `Alt+PageDown` to browse the loaded
records. Changing a filter or reloading returns to the first page.

You can type a query and start browsing while history loads. The picker
remembers up to 100 in-page moves and `F4` presses, then focuses the
chosen match once the results arrive. Editing the query, changing a
filter, starting IME composition or leaving the search field cancels
those keys. Press Enter after the results appear to insert a command.

Choose **Preview** or press `F4` to read the complete recorded command and
directory. Use `Ctrl+P` and `Ctrl+N` to preview other results on this page.
**Copy command** (`Ctrl+Shift+C`) copies only the command, preserving
spaces and leaving the prompt untouched. Press `Esc` or `F4` to return to
the selected row, or `Ctrl+F` to edit the search. If you opened the record
with **Preview**, you return to that button and Enter previews it again.

Activate a command or choose **Insert selected**.
The exact native record is inserted into the original live shell prompt for
review. Press Enter in the shell to execute it. Changing panes or prompts closes
the picker. If you start another search before insertion finishes, the picker
keeps your new query. You can still preview and copy results. Choose
**Reload history** before inserting another command. Reload also retries
failed reads while preserving filters.
The bounded recent tail and any skipped completion windows show diagnostics.

## Appearance

Open **Appearance** to select **Aether Default**, a shared built-in theme, or a
custom theme from `$XDG_CONFIG_HOME/aether/themes` (normally
`~/.config/aether/themes`). Custom files use the shared theme TOML format.
**Refresh themes** reloads the available files. Selecting a theme previews
the prompt, ANSI swatches and default foreground/background contrast.

**Customize…** opens a private copy of that palette. Edit the foreground,
background, cursor and 16 ANSI colors with the swatches or six-digit hex
fields. Use the arrow keys on the numbered swatches and press Enter to
edit a color. The editor shows text and cursor contrast against the
background. Low contrast is a warning and leaves your colors unchanged.
Restore one color or use **Reset colors** to recover the starting palette.
Until you close the editor, **Undo** (`Ctrl+Z`) and **Redo** (`Ctrl+Shift+Z`
or `Ctrl+Y`) cover the last 64 color edits, including resets and unfinished hex values.
In **Theme name**, the shortcuts edit the name instead.

Finish composing text with your input method before saving a copy or settings.
**Save copy** creates a new TOML file and leaves the theme in preview.
If the name already exists, your edits and undo history stay available.
Change the name and retry. Safe mode disables creation.
**Apply theme** adapts the interface for light or dark colors, updates every
retained local terminal and saves the selection in `aether/appearance.json`
in the user configuration directory. New local shells inherit the selection.

While **Appearance** stays open, applying or refreshing themes preserves
unsaved terminal and companion preferences. Untouched fields can update.
**Save settings** saves the current preferences and leaves the previewed theme
unapplied. Save again for edits made while waiting.
Reopening **Appearance** starts from saved settings and the applied theme.

The optional shell-to-Vim bridge and companion preferences have a private
`aether/workbench.json` file. This keeps the original terminal preferences
readable by releases that predate these options. If that optional file cannot
be read, Aether disables the bridge and both companion preferences for
that load and keeps its basic terminal settings.
Applications' OSC palette overrides keep their own values until reset.
Aether Default restores the original terminal palette and application colors.

## History

Aether was imported from the v19 terminal laboratory checkpoint. Historical counts,
environment failures and archive-only log references are retained in
[lab history](docs/LAB-HISTORY.md), [validation history](VALIDATION.md), and
[import notes](PUBLISHING.md). They do not override the current pin, build commands,
CI result or acceptance limits above. The old Library archive is not the maintained
source; this repository is.

## Local notebooks

In **Notebook**, choose a UTF-8 `.jtnb.md` file up to 1 MiB, then click
**Open notebook**. Aether shows the chosen source snapshot and its SHA-256.
Opening, closing, and reopening the file never run its cells. Reopen the file
to read changes on disk.

With focus in the notebook, press `Ctrl+F` to find literal text in the
snapshot. Search all source, just code cells or just runnable cells.
Choose **Case** to match case or **Word** to match whole words. Letters,
numbers, combining marks and underscores count as word characters.
The location shows the line within the matching text section or code cell.

Use `F3` and `Shift+F3` to cycle through up to 4,096 matches. With focus
in the search field, `Page Up` and `Page Down` jump to the first match
in the previous or next matching section or cell. `Ctrl+Home` and
`Ctrl+End` jump to the first and last matches. Press `Esc` to clear the
query. With a blank query, navigation steps through cells in the chosen
scope. Navigation never runs a cell.
**Latest output** and **Back to cell** connect the latest run to its source.

Each supported shell fence has **Run cell** and **Stop cell** controls.
Unlabelled and `shell` fences use `/bin/sh`. The panel shows the latest run,
including stdout and stderr separately, a combined 256 KiB output limit, and
the process exit or stop status. Stopping preserves collected output and
terminates the cell's owned process group. Other fences stay readable.

**Copy stdout** and **Copy stderr** copy the exact text captured when
you click. If more output arrives while the clipboard write is pending,
the confirmation tells you. Empty streams and streams containing a NUL
character have their copy button disabled.

Cells run as the local user in a new temporary working directory for each
opened notebook. Relative paths refer to that directory. The file picker
supplies only the selected bytes and basename.
[Native Notebook check](docs/NATIVE-LOCAL-WEBKIT-SMOKE.md)

## Correct a failed command

Use `Ctrl+Alt+X` at a local jsh prompt to review a selected failure or the
latest visible failure. Corrections are opt-in. The local resolver runs first.
Using a configured AI provider as a fallback requires a separate choice to
share the failed command, folder and output. This choice expires when you
close the review or change providers. Edit the suggestion and press
Enter to insert it at the prompt. **Review and run once…** opens a native
dialog with Cancel selected. A confirmed submission rechecks the exact
record, directory, prompt and input revision. No correction runs on arrival.

## Find and replace in a selection

Select terminal text, a range in History, or a command and its output.
Press `Ctrl+Alt+R` or choose **Replace…** in the region toolbar. The two
columns show a frozen original and the proposed result. Toggle case,
whole-word, regex or replace-all matching. In regex mode use `$1`,
`$name` or `$$` for a literal dollar sign. Use `F3` and `Shift+F3` to step
through highlighted changes. With up to 200 matches, **Skip change**
(`Alt+S`) keeps the original text at the current match. Press it again to
include the change, or choose **Include all** to restore every change.
Editing either field or changing a matching option clears these choices.
For larger results, the preview highlights the first 200 changes and
applies the entire result. Narrow the search to review changes individually.

`Ctrl+Enter` copies the result. **Insert for editing** pastes one visible
line of at most 16 KiB at the original clean local jsh prompt and leaves
submission to you. Multiline or remote selections are copy-only. Originals
stay unchanged. The selection and result each have a 256 KiB UTF-8 limit.
An over-limit expansion fails in full.

## Frozen command output

Choose **Compare** on a selected command to see changes from the nearest
earlier run of the identical command in the same known folder. The palette
action **Compare command output** explains a missing or filtered capture.
Select two retained cards to compare a specific pair in terminal order.
Expand the exit statuses to check command and folder, provenance, observed
duration when available, and content revision. **Copy report** includes
that context and comparison limits. **Copy comparison** copies the diff.

With focus in the comparison, press `F7` or `Shift+F7` to jump between
groups of changed lines. **Both outputs** lines up the two captures at
the selected change. Line numbers start at 1 in each retained capture.
A dash means that side has no lines in the change. Navigation covers the
displayed part of a clipped comparison and leaves copies and exports intact.

Press `Ctrl+F` in the comparison to find literal text in the current view.
Use `F3` / `Shift+F3` or `Enter` / `Shift+Enter` in the search field to
cycle through matches. **Both outputs** searches the earlier capture
first and then the later one, with a separate limit of 4,096 matches per
capture. Switching views applies the same query to the new view. Search
is case-insensitive and keeps its position separate from `F7` navigation.
Press `Esc` in the search field to clear it and focus the output.

In a local **jsh with Blocks** session, open **Command blocks**, select two
completed commands under **Before** and **After**, and click **Compare
captured outputs**. The comparison retains both record IDs, content revisions,
and the attachment that supplied them. Later terminal output and command
retention changes leave this review intact.

Use **Export Markdown** or **Export JSON** to download the frozen review.
Each export includes both captured records and the comparison. Commands whose
output used live-screen operations or exceeded the capture limit remain in
the block list without a comparison option.

Use **Selected command records** to check individual records and save
them as Markdown or JSON. Both formats preserve command order and capture
status. The files are saved under `$XDG_DATA_HOME/aether/exports/`, normally
`~/.local/share/aether/exports/`. The command palette can open the review or
export the current selection directly.

In **Selected command records**, **Filter full command text** searches
the entire command, including text beyond the short label. Type a literal
phrase in any letter case. The label shows the first match in context.
Press Enter or ↓ to focus the first available match, then Space to select it.
Press Esc in the field to clear the filter. Checked records stay visible
and count toward the batch even when they fall outside the results.

**Select matches** checks all retained commands matching the phrase and
the current timeline filter. A dash means some are already checked.
Unchecking the box clears only the matches. You can repeat this with
another phrase to build one batch. The timeline's **Select all** still
uses the timeline filter alone. If adding the matches would exceed 64
commands, the selection stays unchanged.

The same selection supports **Collapse selected output** and **Expand selected
output**. These change only the retained cards in the current pane; captured
output and shell input stay intact. If some selected records are no longer
retained, review them and use **Uncheck unavailable** to keep the remaining
selection. Export stays disabled until all selected records are available.

Select commands and press Delete on a selected card, or choose **Remove
selected commands**. Review the list before confirming. **Clear completed
blocks** removes the current pane's completed cards while
keeping terminal scrollback and command recall. **Undo clear** restores the
most recent removal or clear and retains newer completions up to the normal card limit.
When completed output persistence is enabled, the resulting card list is
saved at once. The undo action is available for the lifetime of that pane.

## Vim9 Workbench

Use `aether --ide [--] [PROJECT_OR_FILE]` as a standalone launch form.
A directory starts project search. A file opens directly, including a new
file in an existing directory. With no path, the project is the current
directory. Reloading the WebView reconnects the active editor.
**Open project…** also opens a directory in a running Aether window.

Choose **Open local file in Vim9** and select a file in the native Linux
chooser. The workbench uses a dedicated Vim 9 PTY and paints Vim's authenticated
buffer frames over the editor area. The terminal supplies Vim's prompt and
status rows. **Show live terminal** switches to that same Vim session, and
unsupported or disconnected buffer rendering switches there automatically.

Type in the editor, then choose **Save in Vim** to write through Vim to the
chosen file. **Quit Vim** asks Vim to close normally, so modified buffers
still use Vim's own save rules. **Close workbench** releases the view after the
PTY exits. **Project tools** lets you browse folders, jump to
`path:line:byte-column`, or type `>command` to use Vim's palette. Search
fills Vim's quickfix list. A build shows its output and exit status and can
be stopped while running. The Canvas paints Vim's completion menu and
supported plugin popups in Vim's stacking order. Vim handles selection and
dismissal. Unsupported frames switch to the live terminal.

Trackpad pixels move the text and its indentation guides together in Normal
and Insert modes. WebKit's momentum events follow the displayed row height,
including at fractional scale. When those events stop, even a partial row
stays in place. Reversing direction or reaching the file boundary retires
unused motion.
Short Normal-mode keyboard scrolls and cursor moves settle in about 64 ms.
The arrow keys and `hjkl` continue from the visible fractional position.
At Vim's scroll margin the text can move while the caret stays on the same
screen row. Typing, composition and large jumps use Vim's position immediately.
Reduced motion disables easing and keeps direct pixel input.

During Chinese input, the typing field follows the insertion point. Near
the right edge, the underlined preedit shifts left within its split to
keep the grid still. Losing focus clears unconfirmed text.

Pressing on a moving line holds that image for selection. Dragging beyond
the top or bottom of a split extends a characterwise Visual selection through
the extra rows Vim supplies. Hold at the edge to keep going. The drag stays
in the split where it started and stops at the file boundary.

On an interactive completion menu, click a candidate to select it, scroll
through the choices and double-click to accept. The scrollbar accepts wheel
input. Clicking the documentation or the covered editor never selects the
text underneath. Older display-only menus still use Vim's keyboard controls.

With the Simple vimrc integration, a **Simple** bar shows cached Git and
language-service status. Its shortcuts open Vim's own **Quick Open**,
**Actions**, **Problems**, **Windows** and **Changes** views when advertised
by the current buffer. Select **Simple** to browse the native command list.
Inside **Project tools**, choose a group such as **Git** or **Code** to see
its status and narrow the list. You can also type `>simplegit diff` or
`>simplecc` in the picker. Browsing these groups only reads cached state.
Hover over a disabled command for its reason.

With Vimrc v15, press **Ctrl+Shift+P** in the editor. Try `%test` to
switch to another named local buffer or `=warning` to jump to a diagnostic
in the current file. Aether shows up to eight matches from Vim's latest
snapshot. A **[+]** marks unsaved changes. Use **↑** / **↓** or **Ctrl+P** /
**Ctrl+N** to select a result. **Page Up** and **Page Down** move by the
visible list height. **Ctrl+Home** and **Ctrl+End** jump to the first and
last available entries. Press **Enter** or click a result to open it.
**Ctrl+O** in Vim returns to the previous location.

If you press **Enter** before matches appear, review the results and
press it again to confirm. A changed target becomes unavailable in place.
Edit the query to refresh, or choose **Open Vim picker** on the last row
to continue in Vim with the same filter. A bare `%` or `=` goes straight
to the corresponding picker. Direct matches require a local session and
the relevant Simple action.

For document symbols, type `@main`.
Press **Enter** to open Vim's document symbols with `main` already filled
in. The same picker accepts `#name` for workspace symbols, `!text` for
project text and `=warning` for problems. Use `~` for windows, `%` for
buffers, `^` for TODOs, `,` for recent edits, `;` for task output and `*`
for related files. A prefix alone opens the corresponding picker. The
available pickers depend on the installed Simple plugins.

When Vimrc advertises extended queries, six more filters appear in the empty
picker. Try `]main` to compare a Git ref, `$fix` to filter commits, `+TODO`
to search changed files, `&warning` for quickfix entries, `'config` for
recent files or `?format` for key bindings. Older configurations keep those
prefixes available for filenames.

With the matching JVide bridge, Quick Open accepts `[` to search the current
file's diagnostics, tests, Git changes and symbols. Try `[test login`, `[git`,
`[symbol` or `[error`. `@name` also offers direct symbol results. Enter on a
result moves Vim's cursor, and the final row opens the full Vim picker. The
`>inspector` action opens JVide's file sidebar. Results retain their source
identity and become unavailable when the source or provider changes. The
bridge advertises these entries only when JVide supplies the matching hooks.

Quick Open also shows actions for the selected result. In a trusted
project with a test runner configured, type `[test discount` and press
**Ctrl+R** to run just that test while keeping your cursor in place.
Reopen Quick Open with `[failed` and press **Ctrl+B** to debug that pytest
case, **Ctrl+E** to visit its failure or **Ctrl+L** to open its log.
Use **Ctrl+D** on a Git hunk to inspect the diff. On a diagnostic,
**Ctrl+F** previews a fix and **Ctrl+K** requests code actions.
Only available actions have buttons. **Enter** still jumps to the result.
Set `g:vimrc_native_file_actions = 0` in Vim to keep only jumps and previews.

With the matching JVide preview capability, press **Ctrl+Enter** on a
current-file or symbol result to inspect the exact item without moving the
source cursor. **Space vf** in Vim opens the same picker. **Esc** returns,
**Ctrl+V** splits, and **Ctrl+D** previews a selected Git hunk. For a trusted
project, **Ctrl+T** selects a session runner. **Ctrl+R** runs only the selected
test, **Ctrl+E** visits its failure and **Ctrl+L** opens that run's log.

With JVide's Python adapter installed (`jvide --setup-debug`), use
`>debug` in Quick Open or **Space db** to toggle a breakpoint and
**Space df** to launch the saved Python file. **Ctrl+B** in a focused
pytest preview debugs just that case. A current failure stops at its
reported line. Press **i** to step into a function, **n** for the next
line, **s** for the stack or **x** to stop. **Esc** hides the panel and
**Space dv** reopens it. Only launch code in trusted local projects.

The picker binds each command to the source and debugger state that was
visible when the result appeared. Reopen a stale picker after stepping.


With Vimrc v17, choose **Tests** on the Simple bar or type `>tests` in the
picker. You can run the nearest test, run a file or project, repeat the
last test, inspect results or move to the next or previous failure. Choose
an action to run it. The button appears when Vim advertises a test action.
Hover over an unavailable action in the picker to see what it requires.

To find a specific failure, choose **Quickfix** or type `&failed`. Quick
Open shows up to eight matches across files from the current Vim quickfix
list. Try a path, message, severity or location. Select a row and press
**Enter** to jump. Aether disables stale matches when the list changes.
Edit the query to refresh or choose **Open Vim picker** to search the full
list. The native filter uses up to 64 local results from the open project
within a 64 KiB budget. The **Quickfix** button appears when local results
are available. A bare `&` and sessions with only the Vimrc v16 picker
continue in Vim.

These prefixes apply when Vim advertises direct queries. For a literal
filename, type `./@main`. File locations such as `src/lib.rs:42:8`,
`:42` and `>command` still work. Enter up to 256 characters including
the prefix. Vim receives the query as text, including bars and quotes.

Aether checks the Vim session, window, buffer, edit revision, line and byte
column before sending a Simple action. If the source changes, choose again
from the updated view. With ordinary Vim, the Simple bar stays hidden and
the file picker and built-in commands remain available.

Inside the editor, use Ctrl+Shift+P for the project picker, Ctrl+Shift+G
to jump, Ctrl+Shift+F for project search, Ctrl+S to save, F5 to run the
visible build command, and F8 or Shift+F8 for diagnostics. Vim's embedded
terminal always receives both function keys. With **Project tools** closed,
SimpleTerminal can claim F8 to toggle a terminal and Shift+F8 to create one.
Open **Project tools** in a regular buffer to use those keys for diagnostics.
Choose **Save all & build** to write first. The buffer picker rechecks
the file and buffer number. A click on either half of a wide character
targets the same character. Scroll gestures operate on Vim's view.

For new interactive local shells, enable **Open interactive vim in Vim9
Workbench** in Settings. Supported file opens wait for the real Vim exit
status. Unsupported invocations such as `vim --version` continue in the
terminal. Safe mode, remote launches and explicit `--execute` commands
are excluded. The option starts off.

## Experimental local source preview

Use the file switcher to move between files in the selected folder.
When you switch several times during a read, the preview opens your
last choice. **Back** and **Forward** restore reading positions for up to
40 visits. Selecting a new folder or file clears that history.

In **Outline**, use arrow keys or `Page Up` and `Page Down` to browse
headings and declarations. `Home` and `End` take you to either end.
Press Enter to jump or Escape to return to the toolbar. In Markdown
reading mode, choosing a rendered heading keeps you in reading mode.
For long documents, the reader displays the remaining text as source
once it reaches its formatting limit. Choosing a heading in that part
opens the corresponding source line. The font size controls work in
both views.

Drag the left edge to resize the preview. With the divider focused,
use the left and right arrows to adjust the width, holding Shift for a
larger step. Use Home and End for the limits. Press Enter or double-click
the divider to reset the width. Escape during a drag cancels that resize.

Press `Ctrl+F` to select the current query without losing your reading
position. Press `Ctrl+G` in the preview and enter a line or a position such as
`12:3` or `12：3`. Columns start at 1 and count Unicode code points in the
displayed line. A tab counts as one. Find starts from your jump and
clearing the search returns to it. Manual jumps leave the original terminal
reference and its byte column for Vim unchanged.

Use `F3` and `Shift+F3` to move between search results in a source preview.
In Markdown reading mode these keys return to the source to show the match.
If any line exceeds 32,768 UTF-16 code units, **Long lines · wrap off**
indicates that the preview scrolls horizontally. Opening a regular file
restores your Wrap preference. Very dense runs of more than 4,096 syntax
tokens on one line use plain text. The original text and search hits remain
available.

Choose a trusted local directory in the page to authorize a browser `File` snapshot
(up to 2048 files total, checked before iterating the FileList). For larger projects,
use **Select one source file** to select the desired file directly without
enumerating its directory. Single-file mode supports manual preview only: its
basename does not establish a project-relative path and is only available through
the file picker. Selection replaces previous access; Clear removes both modes.
The folder limit remains unchanged, including unsupported file types. Select a
smaller subtree if terminal-relative matching is needed. Ctrl-click an exact visible
relative name such as `src/App.tsx` or `README.md` in the local terminal's main
screen to select it in the sidebar. Keep Ctrl pressed until you release
the mouse. Aether skips paths and line numbers containing concealed
characters. If the file or location under the pointer changes during
the click, click again on the new reference.
Confirm **Preview selected local file** to read it. The confirmation lets you
check which local snapshot the terminal reference points to. Hold Ctrl over an
explicit terminal hyperlink (OSC 8) to underline it and inspect its destination.
Ctrl-click opens the link if its destination stays the same through the
click. Concealed cells have no link hint or click action. Underlines
printed by the terminal program remain visible.
Files may also be selected directly from the local dropdown. Positive decimal location suffixes such
as `src/App.tsx:12` and `src/App.tsx:12:3` also select that same file; each
number must fit a nonzero 32-bit unsigned integer without leading zeroes. Clicking the suffix works too.
With a text preview open, **Open verified local file in Vim9…** opens a
separate native chooser. Choose the matching local file to start Vim. Aether
checks the selected name and raw-byte SHA-256 before launch. For a folder
snapshot it also checks the selected folder name and relative path, and passes
the confirmed line and byte column to Vim. Close an existing Vim workbench
before opening another file this way.
A literal numeric-colon filename in the selected snapshot (for example
`a.md:12`) takes priority over interpreting `:12` as a location for `a.md`.
Only one or two numeric colon suffixes on the final filename are admitted;
schemes, drive prefixes, colon-bearing directories and other colon forms remain
rejected. Supported text extensions may carry these literal suffixes. An unreadable
or disappeared literal file produces an error, never a read of its unsuffixed
sibling. Image names with literal colon suffixes remain unsupported.
Sentence-ending ASCII/Chinese punctuation is accepted only when the full
punctuation run ends at whitespace, a supported quote/bracket, or the row end.
For example, `README.md,` and `README.md:12。` resolve, but
`README.md.js` and `README.md,backup` do not partially resolve.
Literal punctuation in filenames is not stripped. If multiple authorized names
could explain the clicked reference (such as `README.md` and `README.md,`),
the click is rejected rather than guessed. Unsupported extensions participate
in this ambiguity check but cannot be previewed: `README.md,` is not an
enabled source extension, while `notes,draft.md` is. Clicking prose punctuation alone does
not select a file. Chinese quote/bracket wrappers are supported; unspaced
punctuation followed by more prose remains conservatively unmatched.

Only selected files are accessible, with a 256 KiB UTF-8 text bound.
Static PNG and single-scan baseline JPEG are also previewable, capped at 2 MiB
encoded bytes, 4096 pixels per side and 4 megapixels. Container admission runs
before native decoding; PNG uses a strict chunk allowlist (no animation,
compressed text/ICC or EXIF metadata), and JPEG rejects progressive/multiscan,
EXIF/ICC/multipicture extensions and concatenated images. Some otherwise valid
images are deliberately unsupported. PNG/JPEG extensions must match their magic.
Only one file read or decode may be pending at a time, including across close or
source changes. Late bitmaps are discarded and closed; canvas content is cleared
on dismissal. A WebView without createImageBitmap fails closed. These are byte,
dimension and concurrency limits, not a hard codec CPU timeout or replacement
for the browser's native decoder security. The native WebKit desktop journey
checks file-input preview, PNG sizing and scrolling, baseline JPEG pixels and
canvas clearing. This does not cover the desktop file chooser or other codecs.
Markdown,
TSX, HTML and SVG are displayed as literal source via `textContent`, never rendered
as HTML, executed, or opened with a shell. Closing, clearing/replacing the folder,
and newer requests invalidate pending reads; session changes invalidate terminal
candidates. There is no arbitrary filesystem path reader or shell command helper.
The directory chooser's snapshot is not live disk data; choose it again to refresh.

Terminal path matching in this local picker accepts visible, unwrapped relative
names in the selected folder. SSH project browsing has its own source and file
controls in **Files**.
Node tests cover container admission and the actual controller with a model DOM, mocked decoder and File objects; native
WebKit directory chooser, physical Ctrl-click and screen-reader acceptance remain
unverified. A browser without directory selection fails closed instead of guessing
a root. Shared-core candidate parsing is a follow-up, not an API this slice assumes.


Local fullscreen Codex CLI uses a 64 ms wheel transition and shortens it for repeated input and changes in direction. The composer and unchanged header stay in place. Wide CJK cells and their rendition participate in row matching. Input, selection, tab changes, resizing and ambiguous redraws return directly to the current terminal frame. While the wheel gesture is active, Aether reuses up to three canvases for the two source frames and the next snapshot. It sends no additional PTY input. Remote sessions and other fullscreen programs keep their existing rendering.
