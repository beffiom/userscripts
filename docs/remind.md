# Architectural Specification: Remind System

This specification defines a modular, atomic, and minimalist reminder system designed for the Linux desktop (specifically targeting Mangowm, Mangobar, and Vicinae). The system prioritizes human-readable data (TSV) and atomic file operations to ensure concurrency safety.

---

## 1. System Overview
The system consists of two primary binaries and a unified configuration:
1.  **`remind`**: A multi-call CLI for administration, user interaction, and configuration generation.
2.  **`remind-daemon`**: A background process responsible for escalation logic (notifications, terminal modals) based on the state of the task queue.

## 2. Configuration (`~/.config/reminders/config`)
All components must source this file to ensure environment consistency.

| Variable | Description |
| :--- | :--- |
| `DB_PATH` | Path to the `queue.tsv` data file. |
| `BROWSER` | Command string for opening URLs (e.g., `brave-origin --new-window`). |
| `DEFAULT_TERMINAL` | Terminal emulator executable used for spawning modal prompts. |
| `SERVICE_MANAGER` | Target manager (`runit` or `systemd`). |
| `LOCK_FILE` | Path to the daemon lock file (`/tmp/remind-check.lock`). |
| `MANGOBAR_SCRIPT` | Path to the script used by the bar for status reporting. |

## 3. Data Specification (`queue.tsv`)
The system uses a Tab-Separated Values file. No external parsing libraries (e.g., `jq`) are permitted.

| Column | Name | Format |
| :--- | :--- | :--- |
| 1 | `ID` | Unix Epoch + Nanosecond suffix (13-digit string). |
| 2 | `DUE_EPOCH` | Unix Epoch integer. |
| 3 | `TITLE` | UTF-8 String (No tabs). |
| 4 | `URL` | URI string. |
| 5 | `STATUS` | {`pending`, `done`, `deleted`}. |

---

## 4. `remind` CLI Specification
The main entry point utilizes subcommands for modular functionality.

### Subcommands
*   **`add`**: Accepts `<title>`, `<when>`, and optional `<url>`. Calculates `DUE_EPOCH` and appends a new row to `queue.tsv` using an atomic write pattern.
*   **`menu`**: Launches `vicinae` in interactive mode.
    *   **Display Logic**:
        *   Due/Overdue: Mark in red.
        *   Pending (Future): Mark in blue.
        *   History: List all `done` items as the primary sub-menu.
    *   **Action Logic**: Allows "Mark as Done," "Delete to Trash," "Edit Details," "Change Time," or "Open in Browser."
*   **`generate`**:
    *   `--service-file`: Based on `SERVICE_MANAGER`, outputs a pre-configured unit file (`.service` or `run`) to the user-specific directory.
    *   `--mangobar-script`: Outputs a script that determines the "due" count. If `COUNT > 0`, output a clickable status pill that executes `remind menu` and restarts the bar.
*   **`empty-trash`**: Permanent cleanup of all rows where `STATUS` is `deleted`.

### `--help` / `-h` behavior
Must explicitly display documentation on how to register the daemon with the configured `SERVICE_MANAGER`.

---

## 5. `remind-daemon` Specification
The daemon runs as a persistent background process.

### Operational Logic
1.  **Concurrency Locking**: Every cycle must attempt to acquire a `flock` on `LOCK_FILE`. If held, terminate immediately to prevent race conditions.
2.  **Monitoring Loop**: Every 60 seconds:
    *   Parse `queue.tsv` to identify `pending` items where `DUE_EPOCH <= NOW`.
    *   Trigger Mako (critical, persistent) with action buttons (`done`, `open`, `snooze`).
3.  **Escalation Logic**:
    *   If a task is `overdue > 1800` seconds and no terminal modal window exists for that ID, trigger a floating terminal modal using `DEFAULT_TERMINAL`.
    *   Modal must execute a local sub-shell, providing interactive prompt for `[d]one / [o]pen / [s]nooze`.

---

## 6. Atomic Transaction Protocol
To ensure data integrity, all modifications to `queue.tsv` must follow the "Write-Swap" pattern:
1.  **Read** the source file.
2.  **Transform** (e.g., set `STATUS=done` via `awk`).
3.  **Write** output to a temporary file (`mktemp`) on the same filesystem.
4.  **Rename** (`mv`) temporary file to `queue.tsv` (atomicity guarantee).

---

## 7. Integration Hooks
*   **Vicinae**: Acting as the front-end, `remind menu` serves as the bridge between user intent and data state.
*   **Browser**: All `open` commands must inject the current entry's `URL` into the `BROWSER` variable command string.
*   **Bar Refresh**: On status changes, the system should trigger a bar refresh via `pkill mangobar; setsid mangobar`.
