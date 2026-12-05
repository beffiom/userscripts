# dojo: spec

Status: rough draft, not built. Moved out of the Dojo playbook (`~/Documents/Notes/Static/playbooks/playbook.dojo.md`,
§3.11), which stays the source for the method: plans, phases, file formats (Part 3), the Engine Spec and the prompts.
This is only the tool.

## What it is

`bin/dojo` in userscripts, one bash script. It moves text between your files, the clipboard (where Claude's answers
come from and go to), `llm` (for ingesting books) and repeater. No database and nothing in the background. State is
the `~/dojo` git repo laid out as in the playbook §3.1; every command that writes commits.

## Commands

| Command | Does |
|---|---|
| `dojo new PLAN` | create `plans/PLAN/` (sources, dossiers, labs, an empty progress, errata and cards.md) and print the Vet prompt and the ingestion checklist |
| `dojo ingest PLAN BOOK.epub` | pandoc to Markdown + `prompts/clean.sed`, then the Survey, Map (one per topic cluster) and Reduce passes through `llm` (playbook §3.3), into `dossiers/` |
| `dojo resume PLAN` | copy the Resume prompt + `progress.md` + `errata.md` + due packs to the clipboard |
| `dojo save PLAN` | take the save-point block from the clipboard, check it has §3.7's fields, write `progress.md`, commit |
| `dojo persona PLAN` | write the clipboard to `persona.sealed.md` without printing it (it says only how many lines) |
| `dojo lab PLAN PHASE` | save the Lab Kit script from the clipboard to `labs/phase-N/lab.sh`, show it, ask, then run it (in podman when it says so) |
| `dojo submit PLAN PHASE` | bundle `answers.md` and the actual outputs into one block on the clipboard |
| `dojo review [PLAN]` | run the `homework:` line of `progress.md` (`repeater drill plans/PLAN/cards.md --card-limit N`); no plan: every plan's |
| `dojo notes QUERY` / `dojo notes lint` | search every plan's notes / check each note has §3.5's fields |
| `dojo telemetry PLAN` | open a §3.10 report template in nvim, appended to `telemetry/PLAN.md` |
| `dojo status` | one line per plan: track, phase, units estimated vs actual, next due pack, last session |

## Rules

- **Code from the clipboard is never run unseen:** `lab` shows the script and asks before running it.
- **The sealed persona is never printed:** `persona` writes it without echoing; nothing in `dojo` reads it back.
- **Writes are whole** (`.part`, then rename), then committed, so a bad paste can be undone with git.
- `ingest` costs API calls: it says how many passes it will make and asks first.

## Needs

pandoc, wl-paste/wl-copy, git, repeater (installed), podman (installed), `llm` with its Anthropic plugin (install
when first ingesting).

## Won't do

Talk to Claude outside `ingest` (the sessions run in Claude Projects), schedule reviews (repeater does), grade
anything, a TUI, or highlights and book notes (a separate tool: `docs/treasury.md`).

## Size

About 350 lines of bash.
