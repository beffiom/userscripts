# userscripts: hard rules

Personal scripts (`bin/`), a media suite (Bun apps `bin/youtube`, `bin/podcasts`, `bin/articles`, `bin/sports` on `lib/media.ts` and `lib/youtube.ts`; the Go reader `src/readmd`), and `dotfiles/`. README.md documents every tool.

## Never
- Add a dependency: no npm packages, Go modules or new system binaries (Bun built-ins, fzf, yt-dlp, mpv, curl, the Go stdlib and readmd's existing modules only).
- Touch `dotfiles/`, `~/.config/beets`, or the music library and its database.
- Kill or interrupt media players. Add a "play" option to any app.
- Tie anything to one init system (systemd or otherwise).
- Run heavy tests (whole-feed fetches, big downloads, long loops) without asking: keep tests small and bounded.

## Always
- User state lives in flat files in `data/` (`:::`-delimited, `#` comments, `[section]`s): written whole to a `.part` file, then renamed; subscription files sorted on every write. The SQLite cache (`cache/<app>/cache.db`) holds only what can be fetched again.
- Writing actions (delete, unsubscribe, overwrite): show what changes, then ask twice (y/N, then type the command's name).
- Each app is one file with its settings at the top; shared code goes in `lib/`. No abstraction with one user.
- Media suite ≤ 5,000 lines total (`wc -l bin/{youtube,podcasts,articles,sports} lib/*.ts src/readmd/main.go`).
- Lists: one centred column, 4-line cards, vim keys. Q quits an app from anywhere.
- Update README.md with every tool change.
- Keep `docs/` (specs for tools not written yet) and the apt/pacman install lines.

## Tests
- `bun test`: offline, fixtures in `fixtures/` (how to re-record them: fixtures/README.md). `LIVE=1 bun test`: does YouTube still send what we read. `PERF=1 bun test`: key actions timed on the real caches.
- `cd src/readmd && go test .` (and `-bench . -benchtime 200x`). Build: `GOFLAGS=-mod=mod GOPROXY=off go build -trimpath -ldflags="-s -w" -o ../../bin/readmd .`
- Test files ≤ 250 lines, table-driven; each test has a comment saying what breaks when it fails and where to look.
- Slow key presses in real use (> 300 ms) are logged to `cache/<app>/slow.log`.
