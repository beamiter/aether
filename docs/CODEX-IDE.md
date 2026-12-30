# Local Codex IDE

The Codex IDE button in the left activity bar, directly below terminal search,
opens an independent local `codex app-server` session. The button stays available
when the session sidebar is collapsed and highlights while the panel is open.
Authorize only a trusted local project. Paste its absolute directory in the
native authorization dialog and confirm **Open workspace**, or use **Browse
folders** first. The panel explains before
selection that Codex can write inside that workspace and asks for approval
when required. It uses the installed Codex executable and local login.

The panel lists project conversations, resumes a selected conversation and
starts a new thread on request. Type in **Message Codex** and press **Send**
or Ctrl+Enter after input method composition has finished. An active turn
can be interrupted.
Commands, file operations and tool results appear as collapsed activities.
Assistant prose and user messages remain visible.

Choose the model and reasoning effort while the IDE is idle. The available
levels come from the local Codex server, including `max`, `ultra` and
`persistent` on models that offer them.

Select **Read only**, **Workspace write** (default) or **Full access**
to set permissions starting with the next message. The selection stays in
effect for later messages in this conversation until you change it.
Confirm full access only for trusted work. It allows commands, network
access and edits outside the project without individual prompts. Starting
or resuming another conversation clears full access. The selection does
not change the global configuration or override managed policies.

Press **Ctrl+V** in the composer to attach a screenshot to the current draft.
Review or remove it before sending. Pasted images are sent inline without
saving files in the project. The limit is eight attachments and 8 MiB of
pasted PNG, JPEG, WebP or GIF data per message.

## Follow a turn and review requests

The **Plan** button shows completed steps and the current step. A plus sign
after the total means that the supplied plan ends in an ellipsis. Click
**Plan** or **Thinking** to read the plan and public summary supplied by
Codex. Scroll independently and press Esc to return to the conversation.

For an approval, scroll below the summary to inspect the full request.
Use **Expand approval details** beside **Reject** for a larger read-only
view. With the details focused, Home and End go to the ends of the request
and Ctrl+A selects just those details for copying. **Back** and Esc leave
the decision pending. **Allow once** and **Reject** apply to the displayed
request only. A replacement closes the expanded view and starts at the top.

## Read and search

Open **Questions** to jump directly to a numbered prompt in the loaded
history. The list shows a short preview of each confirmed question, in
conversation order. Use the arrows beside it to move one question at a
time, or press Alt+↑ and Alt+↓ with the conversation focused.
Scroll up or choose a question to pause automatic scrolling. Aether
keeps your place as earlier turns load or the window resizes and shows
**New ↓** when a reply arrives or grows. Choose **Latest ↓** or **New ↓** (Alt+End) to follow
replies again. These navigation actions leave search mode and keep the
draft intact.

Choose **Find** or press Ctrl+F in the panel. Search **All** loaded
messages or narrow the results to **Questions** (confirmed prompts),
**Replies** (including code and plans), **Activities** (including folded
tool output), or **Changes**. Choose **Changes** to search file-change records
and their diff previews while skipping replies and command output.
By default, Find matches literal text without regard to case. The
counter tracks individual occurrences as replies arrive. Enter and
Shift+Enter move forward and back, wrapping at either end. F3 and
Shift+F3 also work.

In the search field, toggle **Aa** (Alt+C) to match case or **Word**
(Alt+W) to match whole words. Both modes apply to the highlighted text
and to required and excluded phrases. Filter names and message types
stay case-insensitive. Switching modes keeps the current occurrence if
it still matches.

With both modes on, `in:reply Cache` finds `new Cache()` and skips
`cache`, `CacheKey` and `Cache_v2`. **Word** treats consecutive Unicode
letters, including Chinese characters, digits, combining marks and
underscores as one word. For example, `编译` matches `（编译）` and skips
`编译器`. Punctuation can also be part of the search, as in `src/`.

Enter `#3` to step through the third question, its replies and activities,
one match per nonempty message. Enter `#3 src/main.rs` to search only that
turn for a path. Use `#last` or `#last failed` to follow the most recent
confirmed question. You can combine any selector with a search scope.

Use `#2..5` for questions 2 through 5, including both endpoints. Try
`#3..last failed` to follow matches from question 3 as new questions arrive.
Both endpoints must be loaded and in ascending order. The numbers follow
the loaded questions and may change when older history loads. Use `##3`,
`##last` or `##2..5` to search for the literal text.

### Reuse a search

Choose **Recent…** in Find and select a search to run it again on the
currently loaded conversation. The list includes the search text, scope,
case, whole-word and Saved settings. For example, a search for
`#last in:reply Cache` follows the latest question, even if another
question has arrived since you searched.

In the search field, press Alt+↑ for older searches and Alt+↓ for newer
ones. Keep pressing Alt+↓ to return to the text, selection and options
you were editing. Changing a recalled search or navigating its results
starts a new search. The unmodified ↑ and ↓ keys still browse results.

Find remembers up to 10 distinct nonempty searches when you move to a
match with Enter, F3, the arrow buttons, Results, a number jump or
**Go to match**. Typing alone does not add a search. Recent searches
stay in memory when you close Find. Switching conversations or projects
or closing the session clears them. Choose **Recent…** and **Clear recent**
to forget them without changing the active search or your bookmarks.

### Bookmark messages in this conversation

While searching, choose **☆** or press Alt+B in Find or on the selected
result to bookmark the current message. **★** marks a saved message in
Results and in the jump preview. Press Alt+B again to remove it. One
bookmark covers all occurrences in the message. Pending prompts cannot
be bookmarked.

Choose **Saved** or press Alt+S to search just the bookmarked messages.
The number beside **Saved** counts all bookmarks in the conversation.
The **#** counter counts matches after applying your query and scope.
For example, use `in:reply Cache` with **Saved** to revisit each mention
of Cache in bookmarked replies.

To browse all bookmarks, clear Find and choose **Saved** with the field
empty. Enter and Shift+Enter move between messages. Ctrl+G opens the
number picker with **First** and **Last**. Use **Results** to see snippets,
or Alt+Enter to stay at a message and leave Find.

To remove several bookmarks, turn on **Saved**, then open **Manage…**
from Results or press Alt+Y. In **Choose**, check messages across pages.
Use **Selected only** to review them together. Select **Unsave…**, check
the count and choose **Remove**. Cancel or press Esc once to keep the
bookmarks and return to your selection. Changing the selection cancels
the confirmation.

Only the checked bookmarks are removed. Other bookmarks, including those
outside your search, stay in place. The conversation, draft and clipboard
are unchanged. Find keeps the current occurrence when possible. If you
remove its bookmark, Find moves to the next saved match or the last one
remaining. Press Alt+S again to leave the filter.

After removing a star or a batch, choose **Restore** or press Alt+U in
Find to restore that removal once. The number beside **Restore** counts
the messages still available, including those outside the current filter.
Re-bookmarking a message or unloading it removes it from that count.
You can close Find and reopen it to restore. A new removal replaces the
previous one. Switching projects or conversations clears the option.

Bookmarks survive clearing Find, streaming replies and loading earlier
turns. They stay in memory for the current conversation. A message loses
its bookmark if it leaves the loaded history. Switching conversations or
projects, or closing the session, clears all bookmarks.

### Narrow a search by message

Put filters after an optional question range, before the text to
highlight. For example, `#2..last in:command,change has:"src/" -has:retry error`
finds each occurrence of `error` in a command or file change that mentions
`src/` and omits `retry`. You can also write `#last 类型：命令，变更 含：编译 -含：重试 错误`.
The dropdown still applies to the filtered messages.

- Use `in:` for a comma-separated list of alternatives. Choose from
  `question`, `reply`, `plan`, `activity`, `command`, `change`, `group` and
  `notice`. Their Chinese names are `问题`, `回复`, `计划`, `活动`, `命令`,
  `变更`, `分组` and `通知`. Questions must be confirmed. Replies include
  plans. Try `in:reply -in:plan` to omit them. Use `in:activity` to cover
  all tools. A grouped activity can mix tools, so `in:command` only
  matches individual command records. Use `in:command,group` to include
  groups as well.
- Repeat `has:` to require several phrases in the **same message**.
  A title and its folded output count as one message. Different phrases
  can match different paragraphs or code blocks. Each individual phrase
  stays within one block. Use quotes for spaces, as in
  `has:"build failed" -has:"retry later" src/main.rs`.
- Without trailing text, each qualifying message has one stop. The
  first required phrase is highlighted, or the first visible word if
  there is no required phrase. For example, `#last in:activity has:failed`
  jumps directly to the first `failed` in each qualifying activity.

Use up to 16 leading filters. Once ordinary text starts, the rest of
the query is one literal phrase. To search for a filter prefix itself,
start with a backslash, as in `\in:reply` or `\-has:retry`.

Choose **Results** or press ↑ or ↓ in the search field to preview up to
20 matching messages at a time. Each snippet highlights the first match
in its message or the current occurrence in the selected message. Press
↑ or ↓ again to move between messages, Page Up or Page Down to skip 20,
or Enter and Shift+Enter in the search field to step through individual
matches. Select a snippet to read it in the conversation and keep the
query. Esc closes the list first, then returns to your previous position.

Click the **#** counter or press Ctrl+G in the search field or on the
selected result to preview a jump. The picker shows both positions in
the current filtered results.

- **Match** counts each occurrence. If the first reply contains three
  hits, number 4 goes to the next matching message.
- **Message** counts each matching message once, in Results order.
  Choose this to skip a long reply or command log with many hits.
  Message 2 in the example starts at match 4. Switching to Message
  previews the first match in the message you were viewing.

Enter a number, including full-width digits such as `１２３`. In the
number field, ↑ and ↓ move the preview one step, and Page Up and Page
Down move it 20 steps. The preview stops at either end. Enter or
**Jump** takes you there. **First** and **Last** immediately jump to
either end in the selected unit. Esc cancels without moving.

In the jump window, choose **Context** or press Alt+X for a longer
excerpt around the highlight. The preview includes the question and
short summaries of the preceding and following messages when they are
loaded in the same turn. These neighbors can be outside the current
search or **Saved** filter. Their text stays out of copied excerpts.
Tool activity shows only its heading when it is a neighbor.

Use ↑ and ↓ in the number field to compare destinations with context.
The conversation stays put until you jump. The preview follows live
edits and clears when the number is invalid. Context starts off each
time you open the window.

The query and **Results** stay open. Each new jump starts in Match mode.
When the conversation updates, the preview and totals follow the latest
results while the number you typed stays in place. If all matches
disappear, the jump window closes.

Choose **Go to match** or press Alt+Enter in the search field to leave
search and keep reading there. The selected activity stays open and new
output waits until you resume following. Pending prompts cannot be jump
targets. Press Esc or **Clear** to return to your previous reading position.
Leaving or clearing search turns off both modes, resets the scope to
**All** and keeps your draft.
Use **Load earlier turns** to search more of the conversation.

### Copy search excerpts

Open **Results** and choose **Copy…** (**Manage…** in Saved), or press Alt+Y in Find or on the
selected result. The preview starts with **Current**, a short excerpt
around the selected occurrence. Choose **This page** for the current
page of up to 20 messages, or **All results** for every matching message
in the current search.

Use **Choose** to pick individual messages across pages, even when the
search has more than 100 results. The selection starts empty on the page
containing the current match. Check messages in any order. The preview
keeps them in conversation order and shows the selected count and size.
In the list, move with ↑ and ↓, press Space to toggle a message, and
use Page Up or Page Down to change pages.

- **Select a range** by checking its first message and Shift-clicking
  the last. You can change pages between clicks. Shift+↑ and Shift+↓
  extend the selection across page boundaries and skip unconfirmed
  messages. If you haven't checked a starting message, these keys
  start from the focused row. Reverse direction to shrink the range.
  Messages checked before the range stay checked. Adding more than
  100 messages in total leaves your selection unchanged.
- **Select page** checks all confirmed messages on the visible page.
  A dash means only some are checked. Clear the checked box to uncheck
  that page alone. If adding the page would exceed 100 messages, nothing
  changes. Choose individual messages instead.
- **Selected only** brings checked messages together across pages.
  Uncheck a message to remove it from the preview. Toggle **Selected only**
  again to return to the page you left. Removing the last message also
  returns you to that page.
- **Clear all** unchecks every page. Closing the dialog or changing
  conversations also clears the selection.

To compare selections, switch from **Choose** to **Current**, **This page**
or **All results**. The number on **Choose** shows how many messages you
checked. **Copy preview** copies only the visible scope's preview.
Return to **Choose** to resume at your previous row and preview position,
including in **Selected only**. You can continue a Shift selection from
the same starting message.

Choose **Bookmark** to add the checked messages from every page to
**Saved** in this conversation. Existing bookmarks stay in place.
You can keep adjusting the selection or use **Clear all** to start
another batch. Neither action removes bookmarks. Bookmarking works
even if the checked excerpts exceed the clipboard size limit.

To revisit them, close the preview and turn on **Saved** with Alt+S.
Clear the search first to browse all saved messages, or keep the query
to see just the matches. Use Alt+B in Find to remove an individual
bookmark.

Each entry shows the question number when available, the message type,
and the occurrence number if there are multiple matches. The selected
message uses its current occurrence. Others use their first match.
Pending prompts and unconfirmed sends are skipped. An excerpt can include
nearby text from the same block, including command output. Check the
preview for anything sensitive.

Only **Copy preview** writes the displayed plain text to the clipboard.
It includes the entire preview, including lines below the scroll area.
If clipboard access fails, select the text in the preview and use the
system copy command. Esc returns to Find without changing the draft.

The preview accepts up to 100 messages and 64 KiB of UTF-8 text.
Uncheck messages or narrow the search to stay within those limits.
If the result count, a visible choice or a selected message changes,
the dialog clears your checks, even while you compare other previews.
Choose **Refresh preview** and select the messages again.

## Find a project conversation

Use **Filter conversations** to match a title or conversation ID. Enter
`@review` to see other conversations marked **Review ·** or `@draft` to
find those marked **Draft ·**. Use `@work` for either marker and `@both`
for conversations with both. You can add a space and search text after
one of these filters. For example, `@review orders` finds saved reviews
with “orders” in the title or ID.

Search ignores case. Double the leading `@` to search for a literal prefix,
as in `@@work`. Longer words such as `@reviewed` already count as ordinary text.
The filter never searches the contents of notes or drafts. Your current
conversation and draft stay open until you choose another conversation or
select **New conversation**.

If the first page fails to load, choose **Retry history** beside the error.
This reloads the current conversation even if it disappeared from the
filtered list. Your filter and draft stay in place. Notes that need
confirmation still require a manual check after the retry.

## Files in this conversation

Choose **Files** to filter project paths from the loaded messages and
activities, ordered by most recent mention. This view uses up to 24
references per message. Each path appears once. If several messages
mention it, use **←** and **→** to select one. The counter starts at 1
for the earliest message. The selection follows the latest mention until
you choose one, then stays on that message as you filter or load history.
If the message leaves the loaded history, the latest mention is selected.
**Show more files** reveals another 40 results. Filtering searches the
whole index without scanning the project or reading files.

Start with `glob:` or `路径：` to filter by filename or project-relative path.
For example, `glob:src/**/*.rs,*.md,!**/vendor/**` finds Rust files under
`src/` and Markdown files anywhere, excluding every `vendor/` tree.
You can also use `路径：*.md，！草稿*`. The filter ignores case.

- Separate up to 16 patterns with commas. A leading `!` excludes a
  pattern even if another pattern includes it. Use `glob:!*.log` to
  start with all files and remove logs.
- A pattern without a slash matches the filename at any depth. Use
  `./*.md` for the root only. Within a name, `*` matches any number of
  characters and `?` matches one Unicode code point. A `**` directory
  matches zero or more levels. A trailing slash includes the whole tree.
- Quote the full list if a path contains spaces. In **With notes**,
  `glob:"my docs/**,!archive.md" retry later` also requires the phrase
  `retry later` in the path or note. Use `\glob:` or `\路径：` to search
  for the prefix literally.

Press ↓ in the filter to focus the first result or ↑ for the last shown.
Use the arrow keys or Page Up and Page Down to browse. Moving down from
the last visible result reveals the next page. On a path, Home and End
move to the first and last shown. Enter activates the focused button.
Use ↑ on the first result to return to the filter.

**Change** marks paths from an explicit file-change record. Grouped
activities may lack this information. A change record does not establish
what is currently on disk. Click the path to request a local preview.
The preview highlights the selected message’s line and column when
available. Close the preview to return to the filtered list. **Go to
message** jumps to the selected mention, opening the activity if necessary.
**Insert path** appends just the relative path to the current draft.
It reads no file contents.

### Trace a change back to its question

In **Files**, choose **Changes by question** to see which files changed
after each confirmed question, newest question first. The numbers match
**Questions**. Each group lists the last recorded change to each path
before the next confirmed question. A path can appear in several groups.
Questions without recorded changes are omitted. Use **Load earlier turns**
if the first changes have no question in the loaded history.

Search by question text or project path. Matching any part of a question,
including text beyond the summary, keeps all its changed files visible.
Otherwise only matching paths appear. Search ignores case and treats runs
of whitespace in the question and query as one space for prompt matches.
Path matches preserve spaces inside file names. This view keeps a separate
query from the other file views. Switching conversations clears both.

Enter `#3` to see only question 3. The same ranges as **Find** work here.
For example, `#2..last src/` filters by path within those questions, even
when the prompt mentions `src/`. A question with no changes still counts
in the numbering, so `#last` can show an empty list. Use `##3` to search
for the literal text `#3`.

Combine a range and a path pattern with `#2..last glob:src/**/*.rs`.
Without a range, `glob:*.rs login flow` matches Rust paths in questions
about the login flow or Rust paths containing that phrase. A prompt
match always respects the path patterns.

When a filter hides some files, choose **Review N matches** to draft a read-only
review of the matching paths in that question across all pages.

Choose **Review all N** to append a read-only review request for the
whole question to your draft. For example, if the filter shows **1 of 6
files**, **Review all 6** includes all six indexed paths, even those on
other pages. The request contains the question number, file count, review
instructions and relative paths. It omits the question text, diffs and
notes. The request asks Codex to avoid edits. It does not change your
permission setting.

This action keeps your existing text, attachments, selections, review
marks and pending approvals. It reads no files and sends nothing. If the
complete request is already in your draft or the combined draft would
exceed 64 KiB, Aether shows a message and leaves the draft unchanged.

Click a question number to read the full prompt or a path to open its
recorded change in the conversation. Press Esc or choose **← Files** to
return to the filtered list. These jumps read no files and keep drafts,
notes, review marks and selections intact. Switch back to **Changes** to
review or annotate the latest changes.

### Track changes as you review

Choose **View change** to open the latest recorded change for that path in
the conversation. This jumps straight to its diff even when a later reply
mentions the file. The mention arrows and any locations selected for a
draft stay where you left them.

Click **Mark reviewed** to check off that file. Click **✓ Reviewed** to
undo. The count covers all distinct changed paths in loaded messages.
**Unreviewed** shows remaining files across questions and combines with
the path filter. Use **Select visible** to prepare a follow-up about those
files. Check **Selected** first if you have earlier selections.

Choose **Next unreviewed · all files** to open the latest recorded diff for
the first unreviewed path. **Next unreviewed** continues in file-list
order and wraps around, including changes outside your filter, selection
and visible page. Moving between files leaves the review marks alone.
Use **Mark reviewed** or **✓ Reviewed** on the review bar to update a mark.
When another file remains, **Mark & next** marks the current file reviewed
and opens the next unreviewed change. On the last file, **Mark reviewed**
finishes the review and leaves the diff open.
Click the relative path to reopen the current diff. If it changes, reopen
it before marking it reviewed. **Back to files** or Escape restores the
list with your filters, selected locations and review notes intact.
For multi-file changes the path on the bar identifies the file you will
mark. Aether scrolls to its section when the recorded diff contains a
unique matching header. Otherwise it opens the full change at the top.

Marks stay in memory while you filter, close and reopen **Files**, or
continue the conversation. A new change, a revised diff or status, or
removal of the change from loaded history clears its mark. A revision to
a shared diff can clear marks for several paths. Marking a file never
grants approval, sends a message or reads the file.

### Add review notes to changed files

Choose **Add note** on a file change and write a question or observation.
**Save note** keeps it in this conversation. **Edit note** lets you revise
or delete it. Each note can span multiple lines and contain up to 2,000
Unicode characters. Save notes for up to 32 files.

During **Next unreviewed**, choose **Add note** or **Edit note** on the
review bar to annotate the displayed path. Saving, deleting or canceling
returns to your place in the diff. Moving to another message ends that
return. The review bar shows the path and note action only. Editing a note
leaves the review mark, draft and selected file locations unchanged.

If the change updates while you write, you can still save your text.
Reopen the changed path and use **Check note** to confirm it before
including it in a draft or copied checklist.

Choose **With notes** to see notes in the order you saved them. In this
view the filter searches both paths and note text, including notes on
changes that are no longer loaded. Only **With notes** searches note text.

**Draft from notes** appends the current notes and their relative paths, including
those hidden by filters, to the message you are composing. Your selections
and notes stay in place. You can edit the draft before sending. If the
combined draft exceeds 64 KiB, its contents stay unchanged.

When a change updates or disappears, **Check note** keeps the original
text available and excludes it from new drafts. Review the latest change
and choose **Confirm note** to include it again. If the change is no
longer loaded, you can still find the note in **With notes**.

### Return to a file review

Look for **Review ·** in the project conversation list. While this workspace
stays open, the panel keeps saved notes and review marks in memory for the
active conversation and up to eight others. Returning to a review makes it
the most recent one. When the cache fills, the least recently used review
is discarded. Save edits before switching. Unfinished notes, file selections
and filters reset when you switch.

On return, Aether checks the latest change for each reviewed path on the
first loaded page. Both versions must be complete and have matching paths,
status, summary and diff. A missing, incomplete, revised or possibly
truncated change loses its mark. Its note stays available under
**Check note**. Loading older
history later still requires you to confirm that note.

Archiving a conversation discards its review. Changing projects, losing
the workspace connection or closing the session clears all reviews. Hide
the panel to keep them. The review cache is never written to disk.

### Copy a review checklist

Choose **Copy review** next to the progress count to copy a Markdown
checklist to the system clipboard. It covers **all indexed changes**,
including those outside the visible page, filter or selection. Each
relative path has a checkbox and its current note, if present. Notes
awaiting confirmation contribute only to the skipped count. Paths and
notes use code formatting so links and images stay literal.

Only the review counts, paths and notes are copied. The action leaves
your draft, selections and review marks alone. **Copy failed** means
the clipboard was unavailable or denied access.

### Review several files together

Choose **Latest changes** to see paths with a file-change record after
the most recent confirmed question in the loaded conversation. Pending
questions do not start a new range. If no confirmed question is loaded,
this view is empty. The filter preserves your selections and lets you
navigate earlier mentions of each matching file.

Use the arrows to choose a location, then **Select** to keep that exact
mention. **Select visible** adds the displayed results in order, up to
32 distinct files. For a focused review, choose **Changes** or filter by
path first. **Selected** shows the saved locations in selection order,
including files hidden by the current filter. Press **Esc** to return to
the filtered list. Click a selected file’s **Selected** button to remove
it, or **Clear** to start over.

**Insert references** adds a list of relative paths with any line and
column numbers to the draft. **Draft review** also asks Codex to check
correctness, regressions and missing tests without editing files. This
wording leaves the permission setting unchanged. Both actions keep your
existing text and attachments. Check the draft before sending it yourself.
If the result exceeds 64 KiB, the draft and selection stay intact.

Closing **Files** or navigating to another mention keeps the selection.
If a saved reference changes or leaves the loaded messages, Aether removes
it. Switching projects or conversations and successfully adding the list
to a draft clear the selection.

## Steer the current turn

When a turn is running, type an additional instruction in **Message
Codex** and choose **Steer turn** to send it to that turn. This action
accepts text only, up to 64 KiB of UTF-8. Remove attachments or keep the
draft for your next turn. The button is unavailable during approvals.
**Ctrl+Enter** and **Cmd+Enter** remain shortcuts for sending a new
message once the current turn ends. Release Enter before starting another
action. Holding Enter in the editor still inserts multiple line breaks.

Your text stays in the editor until Codex confirms that specific
instruction. If you edit the draft or add images while waiting, the
updated draft stays in place. If the instruction is rejected, interrupted
or unconfirmed, check the conversation before trying again. Aether never
retries automatically.

## Compose the next message

**Reuse** adds the text of a question. **Quote** inserts a Markdown
quotation of the reply so far. **Quote code** inserts just one fenced
code block and a blank line for your follow-up. These actions keep your
text and attachments, leave out images from the source message and never
send or run anything. If an insertion would exceed the 64 KiB UTF-8
message limit, your draft stays unchanged.

After you send, you can start writing and attaching images immediately,
even while Codex creates the conversation, streams a reply or waits for
approval. The next message stays in the editor until you send it yourself.
If the earlier message is unconfirmed, Aether restores it to an empty
editor or saves it separately with its images. Use **Switch drafts** to
cycle through them or **Restore draft** when the editor is empty.

**Send unconfirmed** is a local notice. Check the conversation before
resending manually, since Codex may already have received the message.
**Copy text** copies the original message without the reminder or
attachments. It is disabled for an image-only message. Copying leaves your
draft unchanged and never resends the message.

Each conversation keeps its own unsent text and images in memory.
**Draft** marks other conversations with unsent work. **New
conversation** has a separate draft until its first send. **Hide** keeps
these drafts. **Close session** asks before discarding them. Reloading the
page or quitting Aether clears them. Send or clear all drafts for a
conversation before archiving it.

To send an image from the project, choose **Attach image…**, enter its project path, and
choose **Preview**. You can also open an image link from a message.
Review the image, click **Add image to draft**, then enter a message and
press **Send**. Attach up to eight distinct images. Click an attachment to
remove it. Project files require a matching PNG, JPEG, WebP or GIF extension
and an absolute path of at most 2,048 UTF-8 bytes. Other previews remain
view-only. Aether checks the workspace directory and each previewed file's
digest again before sending. Codex app-server then reads the local paths
directly, so keep the files unchanged until the request completes.

## Session and preview boundaries

This session does not use the terminal PTY or the existing task planner.
The client uses the shared `jterm_core::codex_ide` protocol implementation.
The visible panel polls immutable snapshots every 100 ms, transferring
content only when the revision changes. A changed workspace lease rejects
old actions and file previews. When polling reports that the workspace has
changed, the panel stops polling. Use **Next draft** to review read-only
copies of unsent and unconfirmed messages across conversations. Copy the
text you need before closing. Closing the session, reloading the main page or
destroying the application window releases the client and its child process.

Workspace paths from tool events or Markdown can be previewed after an
explicit click. Paths must remain inside the chosen root. The backend pins
a directory file descriptor and walks every component with `openat` and
`O_NOFOLLOW`. Symbolic links, parent traversal, special files and `.git`
metadata are rejected. A preview is limited to 8 MiB, or 2 MiB for UTF-8
text. PNG, JPEG, GIF and WebP are displayed as images. Other text is rendered
literally. The panel never executes file contents or loads URLs from output.
Files outside the workspace remain unavailable even when an activity
contains an absolute path.

The CLI conversation reader remains available separately for inline Codex
terminal sessions. It derives activity groups from terminal text and keeps
the original terminal as the input and approval surface. The Codex IDE panel
uses app-server events directly.
