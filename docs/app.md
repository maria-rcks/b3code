# The app

A native window for a b3 code or T3 Code server, drawn on the graphics card by Blood's own [`ui`](https://github.com/anomalyco/blood/tree/v0.0.22/pkg/ui). One program of 11 MB, without a browser inside. Linux only, and a first version.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="window-dark.png">
  <img src="window-light.png" alt="A thread with tool calls, a list, a table and code, beside the list of projects and threads" width="760">
</picture>

## What it does

It pairs with a link, follows projects and threads live, shows Markdown, code, tables and pictures, streams replies, sends, queues, changes and stops messages, answers approvals and an agent's questions, and connects again after the server restarts. Finished work is folded behind one line and opens to what each step printed, changed or thought. Text can be selected across messages and copied. The message field takes files and pasted pictures, has menus for files, skills and commands, and sets the model, its effort and what the agent may do. A thread can be forked from any answer, taken back to before one of your messages, and merged into the one it came from. The sidebar pins, settles, snoozes, renames and finds threads, and the panel on the right shows the branch, what comes next with git, and the thread's relatives.

It looks like T3 Code's web app: the same sizes, colors and fonts. What the window has no page for yet opens in that web app: settings, projects, scripts, commits and pull requests, the terminal, whole diffs, the file viewer, side chats, replying to a passage, and dictation.

Not yet: files dropped onto the window, as the toolkit gives none on Linux, several servers, and a screen reader's view. Chinese, Japanese and Korean letters need Noto Sans CJK, Droid Sans Fallback or WenQuanYi. Choosing files needs `zenity` or `kdialog`, pasting a picture `xclip` or `wl-clipboard`.

## How fast it is

<!-- numbers -->
Ahead in 7 of 7 tests.

| | b3 code | T3 Code | |
|---|--:|--:|---|
| start, until a short thread is on the screen | 370 ms | 4,587 ms | 12.4x better |
| the same with a thread of 4,250 rows | 785 ms | 5,459 ms | 7.0x better |
| memory, a short thread open | 144 MB | 772 MB | 5.4x better |
| memory, the long thread open; the web app holds its last ten turns | 195 MB | 774 MB | 4.0x better |
| memory, all of the long thread | 195 MB | 1,124 MB | 5.8x better |
| one frame while scrolling the long thread, middle | 14.8 ms | 21.2 ms | 1.4x better |
| one frame while scrolling, slowest twentieth | 18.3 ms | 51.6 ms | 2.8x better |
<!-- /numbers -->

- **Against:** T3 Code's web app at commit `e381aa7c078`, in a window of Chrome 151. T3 Code's desktop app is the same web app in Electron, which was not measured.
- **Fair or not:** the chat, the sidebar and the panel do and show the same. The web app also has the pages that this window opens in it, and part of every difference is that.
- **The machine:** a virtual one with 8 cores and 16 GB, without a graphics card, so the processor drew both. On a computer with one, both draw faster.
- **How:** both on the same b3 code server and the same threads, one after the other, medians of three or five [runs](results/app-2026-12-24.json). Starting counts until the thread's last rows are on the screen, with warm files, by comparing pixels. Memory is that of all processes together. The web app loads the last ten turns of a long thread, this window all of it.

## Build it

It needs Blood 0.0.22 and its sources, clang 19, [wgpu-native](https://github.com/gfx-rs/wgpu-native) v29, and the development packages of Wayland, XCB, xkbcommon, FreeType, HarfBuzz and Fontconfig. [`app/build.sh`](../app/build.sh) says how they are found.

```sh
git clone --branch v0.0.22 https://github.com/anomalyco/blood
app/build.sh path/to/blood        # makes app/out/b3-window and app/out/fonts, which belong together
app/out/b3-window --pair '<the link that t3 serve or t3 pair prints>'
```

`app/link` and `app/state` hold the protocol and the data and do no input or output, `app/wire` is the connection, `app/look` draws, `app/desktop` is the program.
