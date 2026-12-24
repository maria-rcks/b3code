// Writes app/look/icon_data.blood: the Lucide icons the window uses, by name. `--names` prints their files.
//   node tools/app-icons/gen.mjs <T3 Code checkout>
import fs from "node:fs";
import path from "node:path";

const NAMES = {
  SidebarClose: "panel-left-close", SidebarShow: "panel-left", Search: "search", Folder: "folder", Compose: "square-pen", Clock: "clock", Check: "check",
  Done: "circle-check", Machine: "server", Down: "chevron-down", Right: "chevron-right", Left: "arrow-left", Settings: "settings", Pulls: "git-pull-request-arrow",
  Issues: "circle-dot", Usage: "chart-no-axes-column", Details: "square-menu", PanelBottom: "panel-bottom", PanelRight: "panel-right", Files: "folder-closed",
  Plus: "plus", Branch: "git-branch", Publish: "cloud-upload", Changes: "file-diff", Close: "x", Working: "circle-dashed", Waiting: "circle-dot-dashed",
  Question: "message-circle-question-mark", Approval: "shield-question-mark", Failed: "circle-alert", Woke: "alarm-clock", Offline: "unplug", Undo: "undo-2",
  Find: "text-search", NewOnBranch: "message-square-plus", Pin: "pin", Unpin: "pin-off", Rename: "pencil", Refresh: "refresh-cw", Unread: "mail-open", Move: "folder",
  Timer: "timer", Copy: "copy", Archive: "archive", Delete: "trash-2", Thread: "message-square", Hash: "hash", Bug: "bug", Link: "link", LinkTwo: "link-2", NoProject: "message-square-dashed", Restart: "rotate-ccw", Unguarded: "shield-off",
  Up: "arrow-up", ArrowDown: "arrow-down", Pull: "cloud-download", Commit: "git-commit-horizontal", Play: "play", FolderPlus: "folder-plus", FolderGit: "folder-git-2",
  Palette: "palette", Monitor: "monitor", Sun: "sun", Moon: "moon", FileSearch: "file-search", Code: "square-code", ExternalLink: "external-link",
  Lock: "lock", Open: "lock-open", Square: "square", Mic: "mic", Clip: "paperclip", More: "ellipsis", Wrap: "text-wrap", Reply: "reply", Fork: "git-fork",
  // The timeline's rows.
  Terminal: "terminal", File: "file-plus", Globe: "globe", Wrench: "wrench", List: "list-todo", Agent: "bot", Alert: "circle-alert", Stop: "circle-stop", Shield: "shield", Thought: "brain", Eye: "eye", Talk: "message-circle", Hammer: "hammer",
  // Access.
  Shut: "shield-off", Pen: "pen-line", Checked: "shield-check", Raise: "chevron-up",
  // `#full`: the shape is filled.
  Star: "star", Starred: "star#full", Parent: "corner-left-up", Merge: "git-merge", Onward: "arrow-right", Zap: "zap",
};

if (process.argv[3] === "--names") {
  process.stdout.write(JSON.stringify(Object.values(NAMES)));
  process.exit(0);
}

const names = Object.keys(NAMES);
fs.writeFileSync(path.join(import.meta.dirname, "../../app/look/icon_data.blood"), `/// Written by tools/app-icons/gen.mjs from Lucide (ISC). Do not edit.
///
/// Covers [[Lucide]].
namespace look

/// In the order of their letters in the icon font, which tools/app-icons/font.py makes from the same list.
@derive(Copy, Eq, Show)
pub enum Lucide {
${names.map((n) => "    " + n).join("\n")}
}

pub fn Lucide.place(l: Lucide) -> u32 {
    match l {
${names.map((n, i) => `        .${n} => ${i}`).join("\n")}
    }
}
`);
console.log(names.length, "icons");
