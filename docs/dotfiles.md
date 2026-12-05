# Technical Specification: dot-sync v4

## 1. Overview & Purpose

A self-contained, single-file Bash CLI utility (`dotfiles`) for backing up,
restoring, auditing, reverting, and self-testing user dotfiles and configuration
directories on Linux using `rsync`.

- **`backup` mirrors** (`rsync --delete`): `BACKUP_ROOT` becomes an exact copy
  of the synced paths in `$HOME`, so files removed from `~` are removed from
  the backup.
- **`restore` is additive** (no `--delete`): files from the backup are added to
  or overwrite files in `~`, but nothing in `~` is ever deleted. Files created
  in `~` since the last backup survive a restore.

`dotfiles` replaces the chezmoi-based `dotfiles` script. It lives in
`~/.config/userscripts/bin/dotfiles` alongside the other userscripts (see §8 for
migration).

### Dependencies (all required)

| Command                      | Package (Arch / Debian·Ubuntu / Void / Fedora) | Notes |
|------------------------------|------------------------------------------------|-------|
| `bash` ≥ 4.4                 | `bash`                                         | `mapfile`, associative arrays, empty arrays under `set -u` |
| `rsync` ≥ 3.2.3              | `rsync`                                        | `--mkpath` |
| `awk`                        | `gawk`                                         | Any POSIX awk works (gawk, mawk, busybox) |
| `diff`                       | `diffutils`                                    | |
| `find`                       | `findutils`                                    | |
| `flock`                      | `util-linux`                                   | Run locking |
| `mktemp`, `date`, `mv`, `rm`, `rmdir`, `mkdir`, `chmod`, `du`, `sort`, `cat`, `env`, `ln`, `sleep` | `coreutils` | |
| `fzf`                        | `fzf`                                          | History browser |
| `bat` (or `batcat`)          | `bat`                                          | Debian/Ubuntu install the binary as `batcat`; both names are accepted |

There are **no optional dependencies and no fallbacks**. Install commands:

```text
Arch:           sudo pacman -S --needed bash rsync gawk diffutils findutils util-linux coreutils fzf bat
Debian/Ubuntu:  sudo apt install bash rsync gawk diffutils findutils util-linux coreutils fzf bat
Void:           sudo xbps-install -S bash rsync gawk diffutils findutils util-linux coreutils fzf bat
Fedora:         sudo dnf install bash rsync gawk diffutils findutils util-linux coreutils fzf bat
```

---

## 2. Guardrails & Safety Constraints

- **Strict Execution Mode:** Begin with `#!/usr/bin/env bash`,
  `set -Eeuo pipefail`, and `IFS=$'\n\t'`. `-E` (errtrace) is required so the
  `ERR` trap fires inside functions.
- **Dependency Gate:** Every subcommand except `-h`/`--help` first checks all
  dependencies in §1 (including the `bash` and `rsync` minimum versions). If
  any are missing, print every missing command in one list, followed by the
  four install lines, and `exit 1`:
  ```text
  dot-sync: required dependencies are not installed: fzf, bat
  Install them with:
    Arch:           sudo pacman -S --needed ...
    ...
  ```
- **Pre-Flight Test Gate (`--test`):**
  - `dot-sync backup --test` / `dot-sync restore --test` run the full self-test
    suite first and abort (`exit 1`) on any failure before touching live paths.
  - Without `--test`, prompt immediately:
    ```text
    It's always recommended to run <backup|restore> with --test. Would you still like to continue [y/N]?
    ```
    Abort (`exit 0`) unless input is `y` or `Y`.
- **No Implicit Destructive Execution:** `backup`, `restore`, and `revert` must
  display the formatted dry-run preview and pass two distinct interactive
  confirmations (§5C) before modifying any files.
- **Non-Interactive Safety:** If stdin is not a terminal or a prompt reads EOF,
  treat it as "no" and abort (`exit 0`).
- **Path Validation (abort with `exit 1` on any failure):**
  - `BACKUP_ROOT` and `HISTORY_DIR` must not be empty, `/`, or `$HOME`.
  - `BACKUP_ROOT` and `HISTORY_DIR` must not be equal or nested in each other,
    and neither may lie inside (or contain) any `$HOME/<DOTFILE_PATHS entry>`.
    Compare canonical paths: create the directories first (`mkdir -p`,
    mode `700`), then resolve with the `cd -P … && pwd -P` builtins.
  - Every `DOTFILE_PATHS` entry must be relative, non-empty, free of `..`
    components, and must not duplicate or nest inside another entry.
  - Normalize paths by stripping trailing slashes; append a single trailing `/`
    only when the source is a directory (`[[ -d ]]`), never for single files
    such as `.bashrc`.
- **Private Storage:** `BACKUP_ROOT` and `HISTORY_DIR` are created with mode
  `700`; history snapshots contain copies of dotfiles that may include tokens.
- **Restore Never Deletes:** `restore` must never pass `--delete` (or any
  other `--delete*`/`--remove-source-files` flag) to `rsync`.
- **Exclusion Preservation:** Never pass `--delete-excluded` to `rsync`.
  Excluded files/directories on the destination remain untouched.
- **Run Locking:** Only one changing run may proceed at a time (§5H).
- **rsync Failure Is a Hard Error:** A failed or interrupted live run is
  automatically rolled back and recorded as failed in history (§5E). The one
  exception is rsync exit code `24` (source files vanished mid-transfer, common
  for files apps are actively writing), which is only a warning.
- **Signal & Error Traps:** Trap `ERR` to report failing line number, command,
  and exit code to `stderr`; trap `INT`/`TERM` during the live phase to trigger
  the automatic rollback; trap `EXIT` inside test runs to guarantee cleanup of
  temporary sandboxes.

---

## 3. User-Defined Configuration (Top of Script)

Only safe, user-customizable paths and rules belong in this block. Logic-bound
constants (the 99-entry history limit, exit codes) are hardcoded in the
implementation.

```bash
# 1. Storage & History Locations
#    BACKUP_ROOT mirrors $HOME's layout: $HOME/.config/nvim is backed up to
#    $BACKUP_ROOT/.config/nvim.
BACKUP_ROOT="$HOME/Backups/dotfiles"
HISTORY_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/dot-sync/history"

# 2. Paths to back up, relative to $HOME (files or directories).
#    Only these paths are ever read, written, or deleted.
DOTFILE_PATHS=(
  ".config/calibre"
  ".config/foot"
  ".config/fish"
  ".config/ghostty"
  ".config/kanshi"
  ".config/mako"
  ".config/mango"
  ".config/mangobar"
  ".config/mpv"
  ".config/qutebrowser"
  ".config/userscripts"
  ".config/vicinae"
  ".local/share/vicinae/extensions"
  ".config/void-cfg"
  ".config/vifm"
  ".config/nvim"
  ".config/zathura"
)

# 3. Exclusions (never copied in either direction; never deleted on the destination)
EXCLUDE_PATTERNS=(
  "*.log"
  "*.tmp"
  "*.swp"
  "*.bak"
  "*.sqlite*"
  "*.db"
  "Cache/"
  "GPUCache/"
  "Code Cache/"
  "__pycache__/"
  "node_modules/"
  ".git/"
)

# 4. Optional post-restore permission overrides ("relative/path:::octal_mode").
#    rsync already preserves each file's permissions, so this is normally empty.
#    Each rule applies to that exact path only (not recursively), in order.
PERMISSION_RULES=(
  # ".ssh:::700"
  # ".ssh/config:::600"
)
```

---

## 4. Anti-Features (Explicitly Out of Scope)

- **No Multi-OS / Templating Logic:** No host detection, Jinja/Go templating, or
  conditional config rendering.
- **No Secret Management:** No GPG, age, or password manager CLI integration
  (handled externally via KeePassXC).
- **No Symlink Farms:** Files in `$HOME` remain real files and directories.
  Symlinks that already exist inside synced paths are copied as symlinks, not
  followed.
- **No Automatic Git Operations:** No `git commit` or `git push` calls.
- **No Confirmation Bypass Flags (`--force` / `-y`):** Never bypass the
  double-confirmation safety gates.
- **No Fallback UIs:** `fzf` and `bat` are hard dependencies.

---

## 5. Section-by-Section Script Procedure

### Section A: Header, Traps, Logging & Dependency Check

- Set `#!/usr/bin/env bash`, `set -Eeuo pipefail`, and `IFS=$'\n\t'`.
- Register `on_error()` on `ERR`, printing line number, failing command, and
  exit status to `stderr`.
- Define TTY-aware logging functions: `log_info`, `log_warn`, `log_error`,
  `log_success`, `log_header` (colors only when stdout is a terminal).
- `check_dependencies`: detect each command once via `command -v`; resolve
  `BAT_CMD` to `bat` or `batcat`; verify `BASH_VERSINFO[0] >= 4` and parse
  `rsync --version` for ≥ 3.2.3. Report all failures together (§2).

### Section B: `awk` Itemized Output Formatter (`format_rsync_preview`)

Input is one stream containing the `--itemize-changes` output of every pair,
each pair's block preceded by a marker line `@@PAIR <root>\t<prefix>`
(`<root>` is `home` or `backup`: the side being changed; `<prefix>` is the
`DOTFILE_PATHS` entry for directories, or its parent for single files). A
single `awk` pass produces:

1. **Human preview (stdout)**, grouped under a per-pair header showing the
   direction explicitly, e.g. `── .config/nvim   ~/.config/nvim → ~/Backups/dotfiles/.config/nvim`.
   Itemize code layout is `YXcstpoguax` (`Y` = update type, `X` = file type):
   | rsync line                                   | Badge       | Color  |
   |----------------------------------------------|-------------|--------|
   | `*deleting <path>`                           | `[DELETE]`  | red    |
   | `>f+++++++++` / `cL+++++++++`                | `[NEW]`     | green  |
   | `cd+++++++++`                                | `[MKDIR]`   | cyan   |
   | file with `c` or `s` flag set                | `[MODIFY]`  | yellow |
   | file/dir with only `p` set (e.g. `.f...p.....`) | `[PERMS]` | blue   |
   | file with only `t`/`o`/`g`/`a`/`x`/`p` flags | `[META]`    | magenta |
   | directory with only `t` (e.g. `.d..t......`) | *(hidden)*  | —      |
   Paths are printed relative to the root (e.g. `.config/nvim/init.lua`).
   Footer: `Summary: X new, Y modified, Z deleted, W dir/meta/perm updates.`
2. **Machine list** (written to the file given by `-v machine=FILE`): one
   `<ACTION>\t<root>\t<path>` line per visible item, used for snapshots,
   `created.list`, `changes.diff`, and the in-sync check.

Hidden lines never count toward the summary; if every line is hidden, the run
is "Already in sync."

### Section C: Double-Confirmation Engine (`confirm_execution <action> <summary>`)

1. **Prompt 1:** `"Review the preview above. Proceed with <action> (<summary>)? [y/N]: "`
   — the summary includes the side being changed and, for `backup` and
   `revert`, the deletion count (e.g. `5 deletions in ~/Backups/dotfiles`). Abort (`exit 0`) if not `y`/`Y`.
2. **Prompt 2:** `"FINAL WARNING: Type '<action>' to execute live changes: "` —
   abort (`exit 0`) unless input matches `<action>` (`backup`, `restore`, or
   `revert`) verbatim.

### Section D: History Storage, Rolling 01–99 Rotation & Reference Rewriting

- **Directory Naming Format:** `<NN>_<YYYY-MM-DD>_<HH-MM-SS>_<action>`
  - `<NN>` is a zero-padded 2-digit integer (`01` through `99`; the ceiling is
    hardcoded, not a user variable).
  - `<action>` is `backup`, `restore`, or `revert`.
  - Example: `01_2026-11-24_14-05-09_backup`
- **Contents of Each History Entry Directory:**
  - `meta`: `key=value` lines: `action`, `started`, `status`
    (`running` | `ok` | `failed-rolled-back` | `failed-rollback-incomplete`),
    `root_home` and `root_backup` (the absolute roots this entry changed, so
    reverts keep working if `BACKUP_ROOT` is later changed), `exit_reason`
    when failed, and `warnings` when rsync exit 24 occurred. `status=running`
    is written before the live phase; an entry still `running` later was
    killed mid-run and shows as `[INTERRUPTED]` in `history`.
  - `changes.list`: The formatted change report. Failed runs begin with a
    `STATUS: FAILED …` header (§5E). `revert` entries begin with a
    `Reverted Entries:` header listing the target entry names.
  - `changes.diff`: Unified diff captured before applying changes, produced
    per changed file from the machine list with
    `diff -uN --label a/<root>/<path> --label b/<root>/<path>` (exit status 1
    means "differences found" and is not an error; only status ≥ 2 aborts).
    Because it is driven by the machine list, excluded files never appear.
  - `snapshot/<root>/<path>`: Exact pre-sync copies of every destination
    path that is deleted, modified, or has metadata/permission changes.
    Deleted directories are copied once, recursively (`full`); directories
    with only metadata/permission changes are copied without their contents
    (`shallow`, `rsync -d`), so restoring them never touches files a later
    run changed. Copies are made with `rsync -a` (restores add `-I`), which
    preserves symlinks, modes and times and can overwrite read-only files.
  - `snapshot.list`: `<root>\t<path>\t<full|shallow>` for every snapshot copy.
  - `created.list`: `<root>\t<path>` lines for every path newly created
    (`[NEW]`, `[MKDIR]`), so `revert` knows to delete them.
  - `reverted_refs.list` (`revert` entries only): Original entry names
    referenced by this revert, one per line.
- **Rolling 99 Rotation & ID Shift Logic (`allocate_next_history_dir`):**
  1. Collect sorted existing entries matching `[0-9][0-9]_*` in `$HISTORY_DIR`.
  2. If count `< 99`: next ID is `printf "%02d" $((10#$last_id + 1))`.
  3. If count `== 99`:
     - Remove `01_*` (`rm -rf`).
     - Loop `i` from 2 to 99: rename `printf "%02d_%s" "$i" "$suffix"` →
       `printf "%02d_%s" "$((i - 1))" "$suffix"` (`suffix="${entry#??_}"`).
     - **Update Existing revert References** in every `reverted_refs.list` and
       the matching `changes.list` header:
       - A reference to `01_<suffix>` becomes `01_<suffix> [PURGED]`.
       - A reference to `<NN>_<suffix>` with `02 <= NN <= 99` is decremented
         to `<NN-1>_<suffix>`.
       - References already marked `[PURGED]` are never changed again.
     - Assign ID `99` to the new entry.

### Section E: Subcommands `backup` and `restore` (`run_sync <direction> [with_test]`)

1. Acquire the run lock (§5H).
2. If `--test` was passed, invoke `run_tests` (exit on any failure). Otherwise,
   show the `--test` recommendation prompt.
3. Validate configuration and paths (§2). A `DOTFILE_PATHS` entry missing on
   the source side is skipped with a `log_warn`; its destination copy is
   never deleted because of it.
4. Build the rsync flag array: `-a --checksum --mkpath --itemize-changes <excludes>`
   (`--checksum` makes `[MODIFY]` mean "content differs" and `[META]` mean
   "same content, different time/owner/permissions"),
   plus `--delete` **only when direction is `backup`**. Dry run: per pair,
   emit the `@@PAIR` marker followed by `rsync <flags> --dry-run SRC DST`;
   pipe the whole stream through `format_rsync_preview`. If nothing visible
   changes, print `"Already in sync."` and `exit 0` (no history entry).
5. `confirm_execution "$direction" "<summary>"`.
6. Allocate the history entry, write `meta` (`status=ok`), snapshot affected
   destination paths, and write `created.list`, `changes.diff`, `changes.list`.
7. Live run: `rsync <flags> SRC DST` per pair, capturing the exit status with `rc=0; rsync … || rc=$?` so a
   failure is caught rather than tripping `set -e`. `INT`/`TERM` during this
   phase count as a failure.
   - **Exit code `24` (vanished source files) is a warning, not a failure:**
     `log_warn` the pair and the vanished paths (rsync's `file has vanished:`
     lines on stderr), continue with the remaining pairs, keep `status=ok`,
     add `warnings=<count>` to `meta`, and append a
     `WARNING: <n> source file(s) vanished during transfer: …` section to
     `changes.list`. The run exits `0`.
8. **On any other rsync failure or interruption:** stop processing remaining pairs
   and roll back automatically using this entry's own `snapshot/` and
   `created.list` (same procedure as §5F step 6; missing created paths are
   tolerated). Then:
   - Set `status=failed-rolled-back` and `exit_reason` in `meta`, and prepend
     `STATUS: FAILED — rsync exited <code> on <pair>; all changes were automatically undone.`
     to `changes.list`.
   - If the rollback itself fails: `status=failed-rollback-incomplete`, header
     `STATUS: FAILED — automatic undo was incomplete; inspect this entry with 'dot-sync history'.`
   - Print the same message via `log_error` and `exit 1`.
9. If direction is `restore` and all pairs succeeded, apply `PERMISSION_RULES`
   in order, splitting each rule via `${rule%%:::*}` and `${rule##*:::}`;
   `chmod` the exact path only.

### Section F: Subcommand `history` (`fzf` + `bat` Browser & Stacked `revert`)

1. List all `[0-9][0-9]_*` entries in `$HISTORY_DIR`, newest first. Exit
   cleanly with `"No history yet."` if none exist.
2. Feed fzf tab-delimited lines `<dir_name>\t<display>` with
   `--delimiter '\t' --with-nth 2`, so bindings receive the real directory name
   as `{1}` without reconstructing it. `<display>` replaces underscores with
   spaces (`${dir_name//_/ }`) and appends `[FAILED]` or `[FAILED: UNDO INCOMPLETE]`
   from `meta`.
3. Launch `fzf --multi --ansi` with `SHELL` set to the bash executable (fzf
   runs bindings with `$SHELL`, which may be fish). Bindings call back into the
   script rather than inlining shell code:
   - **Header (`--header`):** `<count>/99 entries · <total size> · Tab: select · Enter: revert · Ctrl-D: diff · Ctrl-L: changes`,
     plus `Oldest entry is dropped and IDs renumber after 99 runs.`
     Total size comes from `du -sk "$HISTORY_DIR"`, formatted in Bash arithmetic.
   - **Preview Window:** `dot-sync __show list {1}` → `changes.list` via
     `$BAT_CMD --color=always --style=plain`.
   - `ctrl-d`: `execute(dot-sync __show diff {1})` → `changes.diff` in
     `$BAT_CMD --paging=always` (exiting `bat` returns to `fzf`).
   - `ctrl-l`: `execute(dot-sync __show list {1})` with paging.
   - `ctrl-r` / `enter`: Accept the selected entries and proceed to `revert`.
   - `__show` is an internal subcommand, omitted from `--help`.
4. Entries with `status=failed-rolled-back` have nothing to undo: if selected,
   skip them with a `log_warn`.
5. **Stacked `revert` Procedure:**
   1. Acquire the run lock (§5H).
   2. Sort selected entries in reverse chronological order (highest ID first).
   3. Build and display a combined preview, every line prefixed with its root
      (`home:` / `backup:`) so it is clear which side changes:
      - `[RESTORE]` each path in the entries' `snapshot/`.
      - `[REMOVE]` each path in their `created.list`.
      - `[CONFLICT]` any of those paths that a **later, unselected** entry also
        snapshotted or created for the same root (reverting will overwrite
        that later change). Conflicts are shown, not blocked.
      - The exact entry names being reverted.
   4. `confirm_execution "revert" "<summary>"`.
   5. Record a new `revert` history entry capturing the current state of every
      path about to change (`snapshot/`, `created.list` for paths that will be
      recreated, `changes.diff`, `reverted_refs.list`, `changes.list`).
   6. For each selected entry, newest first:
      - Delete the paths in `created.list`, deepest first; remove a directory
        only if it is empty after its children are processed.
      - Copy `snapshot/<root>/…` back over the matching root (parents first).
   7. A failure during revert is handled like §5E step 8 for the new revert
      entry (roll back to its pre-revert snapshot, mark failed, `exit 1`).
   8. Revert entries can themselves be reverted.
   9. **Post-revert notice (printed, not a prompt):** if any reverted change
      was on the `backup` root, finish with a `log_warn` block:
      ```text
      Note: this revert changed your backup folder (<BACKUP_ROOT>), not the
      files on this machine. Your files in ~ are unchanged.
      To apply the reverted state to this machine, run: dot-sync restore
      ```
      If every reverted change was on the `home` root, print nothing extra.

### Section G: Subcommand `test` (Self-Contained Verification Suite)

Test-only hooks, honored only when `DOT_SYNC_IN_TEST=1`:
`DOT_SYNC_TEST_CONFIG=<file>` is sourced after the configuration block (sandbox
paths), `DOT_SYNC_FAKE_SUITE=fail` makes a nested `--test` report failure, and
non-terminal stdin is allowed to answer prompts. The internal subcommand
`__revert <entry>...` runs the revert procedure without `fzf`.

Creates a sandbox (`TEST_TMP=$(mktemp -d)`) with `trap 'rm -rf "$TEST_TMP"' EXIT`,
isolates `HOME`, `BACKUP_ROOT`, and `HISTORY_DIR` inside it, and sets
`DOT_SYNC_IN_TEST=1` so a nested `--test` invocation skips re-running the
suite. **The suite never reads or writes the real `$HOME`, backup, or history.**
Interactive prompts are exercised by piping answers on stdin.

1. **Unit Tests:**
   - `PERMISSION_RULES` parsing (`path:::mode`) and underscore-to-space display
     mapping.
   - `format_rsync_preview`: deletions, additions, modifications, `[PERMS]`,
     `[META]`, hidden directory-timestamp lines, the footer, and the machine
     list.
   - Path normalization for directories vs. single files.
   - `01–99` ID formatting, rollover shift (`02` → `01`), reference
     decrementing, `[PURGED]` marking, and already-purged references staying
     unchanged.
2. **Guardrail & Integration Tests:**
   - Rejection of unsafe `BACKUP_ROOT`/`HISTORY_DIR` (`/`, `$HOME`, empty,
     overlapping each other or a synced path) and of invalid `DOTFILE_PATHS`.
   - Missing-dependency reporting (simulated via a restricted `PATH`).
   - `--test` pre-flight behavior on `backup --test` and `restore --test`,
     non-`--test` prompt enforcement, and EOF-on-stdin aborting.
   - Live backup + exclusion preservation (`Cache/` and `*.sqlite*` untouched
     during `rsync --delete`); excluded files absent from `changes.diff`.
   - Live restore is additive: a file present only in `~` survives, and the
     restore dry run contains no `[DELETE]` lines.
   - Live restore preserving file modes and applying a `PERMISSION_RULES`
     entry. Modes are asserted portably with
     `[[ -n $(find "$path" -prune -perm 0755) ]]` (POSIX `find -perm` exact
     match) instead of the GNU-only `stat -c '%a'`.
   - Simulated rsync exit `24` (wrapper): run completes, `status=ok`,
     `warnings=` in `meta`, warning section in `changes.list`, exit status 0.
   - Post-revert notice printed after reverting a `backup` entry and absent
     after reverting a `restore`-only selection.
   - Simulated rsync failure (a failing `rsync` wrapper first in `PATH`):
     files restored to their pre-run state, `meta` shows
     `failed-rolled-back`, exit status 1.
   - Locking: while a background process holds the lock, `backup` exits 1
     with the "already in progress" message and changes nothing.
   - Multi-step stacked revert across two sequential runs: exact restoration
     of baseline files, deepest-first removal of created paths, `[CONFLICT]`
     detection, and a revert history entry referencing both IDs.

### Section H: Run Locking

- Lock file: `$HISTORY_DIR/.lock`, opened on FD 9 and taken with
  `flock -n 9` by `backup`, `restore`, and the revert step of `history`
  (browsing alone does not lock). After acquiring, write
  `<pid>\t<action>\t<start time>` into the lock file.
- If the lock is held, read that line and exit 1 without changing anything:
  ```text
  dot-sync: another run is already in progress (PID 1234, backup, started 2026-12-02 14:05:09).
  This run was not started. Try again after it finishes.
  ```
- The kernel releases a `flock` lock when its process exits or crashes, so a
  stale lock file never blocks future runs and never needs manual deletion.

---

## 6. Shell Engineering & Performance Standards

- **Built-ins Over External Subprocesses:** Use Bash parameter expansion
  (`${var%%:::*}`, `${var##*:::}`, `${var//_/ }`), `[[ ... ]]`, and
  `$(( ... ))` inside loops. Never spawn `sed`, `cut`, `tr`, or `awk` per line.
  (Per-file `diff` and `cp` calls are inherent to the work and allowed.)
- **Single-Pass Stream Processing:** Reserve `awk` for full-stream parsing
  (`format_rsync_preview`). Use only POSIX awk features so gawk, mawk, and
  busybox awk all work.
- **Zero-Subshell File Reading:** Use `while IFS= read -r line; do ... done < "$file"`
  and `mapfile -t` instead of `cat file | while ...`.
- **Safe Quoting & Arrays:** Double-quote all expansions (`"$var"`,
  `"${arr[@]}"`), declare function variables `local`, and pass command flags via
  arrays.
- **Portability:** Use only flags common to GNU, BSD, and busybox tools:
  `rsync` for copies (not `cp -a`/`--parents`), `find -prune -perm` (not `stat -c`),
  `du -sk` (not `du -h`), `date +%Y-%m-%d_%H-%M-%S`, and `cd -P`/`pwd -P` (not
  `realpath -m`/`readlink -f`). Detect each dependency once via `command -v`.
- **Exit Codes:** `0` = success, nothing to do, or the user declined a prompt;
  `1` = error, failed test, failed run, missing dependency, or lock held;
  `2` = usage error (unknown subcommand or flag).

---

## 7. CLI Interface Summary

Unknown subcommands or flags (anything other than those below, and `--test`
only on `backup`/`restore`) print the usage text to `stderr` and `exit 2`.

```text
Usage: dot-sync <subcommand> [--test]

Subcommands:
  backup [--test]   Preview, then mirror DOTFILE_PATHS from ~ to BACKUP_ROOT
  restore [--test]  Preview, then copy DOTFILE_PATHS from BACKUP_ROOT to ~
                    (adds and overwrites; never deletes anything in ~)
  history           Browse past runs; select one or more to revert them
                    (Tab: select, Enter: revert, Ctrl-D: diff, Ctrl-L: changes)
  test              Check that dot-sync itself works correctly on this system.
                    Builds a throwaway fake home, backup and history folder in
                    a temporary directory, runs real backups, restores, reverts
                    and safety checks against them, prints PASS/FAIL for each,
                    then deletes everything it made. It never reads or changes
                    your real files, backup or history, and is not a preview of
                    your next backup (backup/restore already show one).
                    backup --test / restore --test run it first and stop if
                    anything fails.
  -h, --help        Show this help message

Notes:
  - backup is a mirror: files you delete from ~ are deleted from the backup.
  - restore only adds and overwrites: it never deletes from ~, so a file you
    deleted from the backup is NOT removed from ~ by a restore (remove it
    by hand).
  - Files matching EXCLUDE_PATTERNS are never copied and never deleted.
  - .git/ directories are excluded: restored repos have no git history;
    use their remotes.
  - Every run asks for two confirmations. Runs with nothing to change create no
    history entry. The last 99 runs are kept; when the oldest is dropped,
    entry numbers shift down by one (the timestamp stays the same).
  - Configuration (paths, exclusions) is at the top of this script.
    Back it up before replacing the script with a newer version.
  - dot-sync copies files as-is and does not filter secrets. If you commit
    BACKUP_ROOT to git, add your secrets (tokens, keys, credentials) to its
    .gitignore yourself.
  - Reverting a backup run changes BACKUP_ROOT only; run 'dot-sync restore'
    afterwards to apply that state to this machine.

Configuration:
  BACKUP_ROOT   <value>
  HISTORY_DIR   <value>

Dependencies (all required):
  bash>=4.4 rsync>=3.2.3 awk diff find flock coreutils fzf bat
  Arch:           sudo pacman -S --needed bash rsync gawk diffutils findutils util-linux coreutils fzf bat
  Debian/Ubuntu:  sudo apt install bash rsync gawk diffutils findutils util-linux coreutils fzf bat
  Void:           sudo xbps-install -S bash rsync gawk diffutils findutils util-linux coreutils fzf bat
  Fedora:         sudo dnf install bash rsync gawk diffutils findutils util-linux coreutils fzf bat
```

`-h`/`--help` works even when dependencies are missing, and marks each missing
one with `(missing)`.

---

## 8. Migration from chezmoi / `dotfiles`

1. Install `dotfiles` into `~/.config/userscripts/`.
2. Run `dot-sync test`, then `dot-sync backup --test` to populate
   `BACKUP_ROOT` from the live files.
3. Leave the chezmoi source directory (`~/.local/share/chezmoi`) untouched; the
   user deletes it manually once satisfied.
4. Delete the `dotfiles` script.

---

## 9. Behaviors That May Surprise a New User

The help text (§7) and preview output must make each of these obvious:

| Surprise | How dot-sync addresses it |
|----------|---------------------------|
| `backup` deletes files from the backup that are no longer in `~` | Per-pair `source → destination` headers, red `[DELETE]` lines, and the deletion count in the first confirmation prompt |
| `restore` never deletes, so files removed from the backup linger in `~` | Stated in `--help` notes; `restore` is additive by design so it can't destroy newer local files |
| Excluded files are never copied *and* never deleted | Stated in `--help` notes |
| Restored repos lack `.git/` | Stated in `--help` notes |
| History IDs change after 99 runs | Stated in the history header and `--help`; the timestamp is the stable identifier |
| Reverting a `backup` changes the backup folder, not `~` | Every revert preview line is prefixed `home:` or `backup:`, and a post-revert notice tells the user to run `dot-sync restore` to apply it to this machine |
| Reverting an old run can overwrite later changes | `[CONFLICT]` lines in the revert preview |
| `dot-sync test` might sound like a dry run of real data | `--help` states it runs in a sandbox and never touches real files |
| "Already in sync" leaves no history entry | Stated in `--help` notes |
| History contains copies of dotfiles (possibly secrets) | Created with mode `700`; deleting `HISTORY_DIR` is safe and only loses undo |
| Committing `BACKUP_ROOT` to git can leak secrets | `--help` reminds the user to `.gitignore` secrets; dot-sync never filters them |
| An app rewrote a file mid-backup (rsync code 24) | Warning only; the vanished files are listed and recorded in history |
| A crashed run might leave a lock behind | `flock` is released by the kernel; no manual cleanup is ever needed |
| Debian/Ubuntu's `bat` is named `batcat` | Detected automatically |
| Multi-select in fzf isn't discoverable | Key hints in the fzf header |
| Config lives in the script and is lost when the script is replaced | Stated in `--help` notes |
