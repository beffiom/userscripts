// Shared by the media tools (youtube, podcasts, articles, sports): requests,
// cache, pictures, the subscriptions file, confirmations, the fzf list engine, and startup.
import { Database } from "bun:sqlite";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
export const ROOT = join(import.meta.dir, "..");
export const SELF = realpathSync(Bun.main);
export const HOME = process.env.HOME ?? "";
export const C = { bold: "\x1b[1m", dim: "\x1b[2m", red: "\x1b[31m", green: "\x1b[32m", cyan: "\x1b[36m", reset: "\x1b[0m" };
// Defaults the apps share (an app sets its own name, icon, theme, pictures and marks):
// at most maxRequests requests (and pictures drawn) at once; cached details and pictures older than cacheDays
// are deleted; pageSize entries per page; the list centred, width columns wide plus widthGrowth of every column
// beyond, and margin of the width more on each side (120 columns: list 74, margins 23; 200: 90 and 55; 260: 102 and 79)
export const opts = { name: "media", maxRequests: 12, cacheDays: 30, pictures: true, pageSize: 25,
  width: 70, widthGrowth: 0.3, margin: 0.05, icon: "",
  theme: { accent: "#ff0000", text: "#f1f1f1", muted: "#aaaaaa", surface: "#272727", line: "#3f3f3f" }, marks: { V: "video", A: "audio only" } as Record<string, string> };
export const fg = (hex: string) => `\x1b[38;2;${hex.match(/\w\w/g)!.map((h) => parseInt(h, 16)).join(";")}m`;
export const paint = (k: keyof typeof opts.theme, text: string) => fg(opts.theme[k]) + text + C.reset;
export const die = (msg: string): never => { console.error(`${opts.name}: ${msg}`); process.exit(1); };
export const tilde = (p: string) => (HOME && p.startsWith(HOME) ? "~" + p.slice(HOME.length) : p);
export const uniq = <T>(a: T[]) => [...new Set(a)];
export const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
export const hash = (t: string) => Bun.hash(t).toString(36);
export const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ------------------------------------------------------------------- text ---
export function fit(s: string, cols: number) {  // cut to cols columns, ending in …; one line, no control characters
  // (colours kept: wrap() fits coloured text; any other control code, a feed's &#27;]52 say, would reach the terminal)
  s = s.replace(/\x1b(?!\[[0-9;]*m)|[\x00-\x1a\x1c-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim();
  if (Bun.stringWidth(s) <= cols) return s;
  let out = "";
  for (const ch of s) { if (Bun.stringWidth(out + ch) > cols - 1) break; out += ch; }
  return out + "…";
}
export function human(n: number) {  // 1234567 -> 1.2M
  for (const [d, s] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]] as const) if (n >= d) return `${+(n / d).toFixed(1)}${s}`;
  return n ? String(n) : "";
}
// a name safe in a file name (castman's rules): no control characters or \ / : * ? " < > |, spaces collapsed,
// no dots or spaces at either end, at most 120 characters
export const safeName = (t: string) => [...t.replace(/[\x00-\x1f\\/:*?"<>|]/g, "").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "")]
  .slice(0, 120).join("").trim() || "untitled";
// a file you have, found by its name without the length castman adds ("[2026-07-03] Title (50m).mp3", "(1h 05m)"),
// which a feed changes with its ads: its name without .ext, or ""
export const haveFile = (dir: string, stem: string, ext: string) => {
  const re = new RegExp(`^${escapeRe(stem)}( \\((\\d+h )?\\d+m\\))?\\.${escapeRe(ext)}$`);
  return (existsSync(dir) ? readdirSync(dir) : []).find((f) => re.test(f))?.slice(0, -ext.length - 1) ?? "";
};
export const longDate = (d: string) =>  // 2027-01-01 -> January 1, 2027; 2027-01 -> January 2027; 2027 -> 2027 (as precise as it's known)
  !d ? "date unknown" : d.length === 4 ? d : new Date(`${(d + "-01").slice(0, 10)}T12:00`)
    .toLocaleDateString("en-US", { month: "long", year: "numeric", ...(d.length > 7 && { day: "numeric" }) });

// ------------------------------------------------------------------- feeds ---
// RSS and Atom, read with regular expressions: entities, an element's text (CDATA kept), an attribute, HTML as text
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  hellip: "…", mdash: "—", ndash: "–" };
export const decode = (t: string) => t.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? all);
export const tag = (x: string, name: string) => {  // an element's text
  const r = x.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1] ?? "", cdata = r.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return (cdata ? cdata[1] : decode(r)).trim();
};
export const attr = (x: string, name: string, a: string) => decode(x.match(new RegExp(`<${name}\\s[^>]*?\\b${a}="([^"]*)"`))?.[1] ?? "");
export const plain = (html: string) => decode(html.replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n").replace(/<li[^>]*>/gi, "• ").replace(/<[a-z/!][^>]*>/gi, ""))  // (only tags: "x < y > z" in a decoded title stays)
  .replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();

// --------------------------------------------------------------- slow log ---
// A start or key press slower than SLOW_MS writes one line to cache/<app>/slow.log: when, what, how long (from the
// process's start: Bun's own start included), and where the time went (requests and pictures overlap, so their
// times are summed, not wall time). Read it to see when the apps stall and why.
export const SLOW_MS = 300;
export const spent = { requests: 0, requestMs: 0, pictures: 0, pictureMs: 0, reads: 0, readMs: 0, pruneMs: 0 };
export function slowLog(what: string) {
  const ms = performance.now(), r = Math.round, x = spent;
  if (ms < SLOW_MS || process.env.MEDIA_TEST) return;  // (tests' runs aren't your use)
  try {
    appendFileSync(join(cacheDir(), "slow.log"), `${new Date().toLocaleString("sv")}  ${what}  ${r(ms)} ms: ${x.requests} requests ` +
      `(${r(x.requestMs)} ms), ${x.pictures} pictures drawn (${r(x.pictureMs)} ms), ${x.reads} cache reads (${r(x.readMs)} ms)` +
      `${x.pruneMs ? `, cache pruned (${r(x.pruneMs)} ms)` : ""}\n`);
  } catch {}
}

// --------------------------------------------------------------- requests ---
// At most opts.maxRequests at once (requests and picture drawing), so a big list can't start hundreds of connections or programs.
let active = 0;
const waiting: (() => void)[] = [];
export async function limited<T>(f: () => Promise<T>): Promise<T> {
  while (active >= opts.maxRequests) await new Promise<void>((r) => waiting.push(r));
  active++;
  try { return await f(); } finally { active--; waiting.shift()?.(); }
}
// A request usually answers in ~0.3 s, but now and then one stalls for many
// seconds; so with no answer after a second another copy is sent (3 at most), and the first answer wins.
export const request = (url: string, init: RequestInit = {}) => { spent.requests++; const t0 = performance.now(); return limited(() => new Promise<Response>((resolve, reject) => {
  let started = 0, failed = 0, done = false;
  const headers = { "User-Agent": "Mozilla/5.0", ...(init.headers as Record<string, string>) };
  const finish = (f: () => void) => { if (!done) { done = true; clearInterval(timer); f(); } };
  const attempt = () => {
    if (done || started >= 3) return;
    started++;
    fetch(url, { ...init, headers, signal: AbortSignal.timeout(10000) })
      .then((r) => finish(() => resolve(r)), (e) => (++failed === 3 ? finish(() => reject(e)) : attempt()));
  };
  const timer = setInterval(attempt, 1000);
  attempt();
})).finally(() => { spent.requestMs += performance.now() - t0; }); };
export async function json(url: string, init?: RequestInit) {
  const r = await request(url, init);
  if (!r.ok) throw new Error(`${r.status} from ${url}`);
  return r.json();
}
export function* walk(o: any, key: string): Generator<any> {  // every value under `key`, at any depth
  if (Array.isArray(o)) for (const v of o) yield* walk(v, key);
  else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if (k === key) yield v; yield* walk(v, key); }
}
export const first = (o: any, key: string) => walk(o, key).next().value;
// Your login cookies for a site, from the Firefox profile used last. Its cookie
// file is locked, so it's copied to a private temporary folder, read, and deleted.
const jars: Record<string, Record<string, string>> = {};
export function firefoxCookies(domain: string) {
  if (jars[domain]) return jars[domain];
  const files = ["~/.config/mozilla/firefox", "~/.mozilla/firefox"].map((d) => d.replace("~", HOME)).filter(existsSync)
    .flatMap((d) => readdirSync(d).map((p) => join(d, p, "cookies.sqlite"))).filter(existsSync);
  const src = files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  let rows: { name: string; value: string }[] = [];
  if (src) {
    const tmp = mkdtempSync(join(tmpdir(), "cookies-"));  // private (0700)
    try {
      for (const s of ["", "-wal"]) if (existsSync(src + s)) copyFileSync(src + s, join(tmp, "c.sqlite" + s));
      const db = new Database(join(tmp, "c.sqlite"));
      rows = db.query("SELECT name, value FROM moz_cookies WHERE host IN (?, ?) ORDER BY lastAccessed").all(`.${domain}`, `www.${domain}`) as any;
      db.close();
    } catch { rows = []; } finally { rmSync(tmp, { recursive: true, force: true }); }
  }
  return (jars[domain] = Object.fromEntries(rows.map((r) => [r.name, r.value])));
}

// ------------------------------------------------------------------ cache ---
// userscripts/cache/<tool>/: cache.db (details, pages, drawn pictures) and img/.
export const cacheDir = () => join(ROOT, "cache", opts.name);
let db: Database | undefined;
function store() {
  if (!db) {
    mkdirSync(cacheDir(), { recursive: true });
    db = new Database(join(cacheDir(), "cache.db"));
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, t INTEGER); " +
      "CREATE INDEX IF NOT EXISTS kv_t ON kv (t)");  // (prune finds old entries by it: without, each start read the whole cache)
  }
  return db;
}
const now = () => Math.floor(Date.now() / 1000);
export const cache = {
  get(k: string, maxAge = Infinity): any {
    const t0 = performance.now(), r = store().query("SELECT v, t FROM kv WHERE k = ?").get(k) as { v: string; t: number } | null;
    const v = r && now() - r.t < maxAge ? JSON.parse(r.v) : undefined;
    spent.reads++, spent.readMs += performance.now() - t0;
    return v;
  },
  many(keys: string[]): Map<string, any> {  // several at once, one query (17,000 one by one took ~0.8 s)
    const t0 = performance.now(), out = new Map<string, any>();
    for (const r of store().query("SELECT k, v FROM kv WHERE k IN (SELECT value FROM json_each(?))").all(JSON.stringify(keys)) as { k: string; v: string }[])
      out.set(r.k, JSON.parse(r.v));
    spent.reads++, spent.readMs += performance.now() - t0;
    return out;
  },
  put(k: string, v: unknown) { store().query("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)").run(k, JSON.stringify(v), now()); },
  prune(keep = "") {  // entries and pictures older than opts.cacheDays (keys starting with `keep` stay); once a day: it
    // looks at every picture file (17,000 for youtube: ~70 ms, much more when the disk is cold)
    if (cache.get("pruned", 86400)) return;
    const t0 = performance.now(), old = now() - opts.cacheDays * 86400;
    store().query("DELETE FROM kv WHERE t < ? AND (? = '' OR k NOT LIKE ? || '%')").run(old, keep, keep);
    const img = join(cacheDir(), "img");
    for (const f of existsSync(img) ? readdirSync(img) : []) if (statSync(join(img, f)).mtimeMs / 1000 < old) rmSync(join(img, f));
    cache.put("pruned", 1);
    spent.pruneMs = performance.now() - t0;
  },
};
export async function image(url: string, name: string) {  // a picture file, downloaded once
  const f = join(cacheDir(), "img", name);
  if (url && !existsSync(f)) {
    try { const r = await request(url); if (r.ok) await Bun.write(f, await r.arrayBuffer()); } catch {}
  }
  return existsSync(f) ? f : "";
}

// --------------------------------------------------------------- pictures ---
// Drawn with kitty graphics (kitty, Ghostty) as unicode placeholders: text that fzf
// can show; the image data itself goes straight to the terminal (see show()).
// key: its image data's cache entry (pd:KEY), read only when the terminal hasn't got it: reading every picture's data
// on every key press made each one slower
export type Picture = { key: string; lines: string[] };
const DATA = /\x1b_[^\x1b]*\x1b\\|\x1b[78]|\r/g;
let kitten: boolean | undefined;
export const picturesOn = () =>
  opts.pictures && !process.env.TMUX && /kitty|ghostty/.test(process.env.TERM ?? "") && (kitten ??= !!Bun.which("kitten"));
export async function picture(file: string, cols: number, rows: number): Promise<Picture | undefined> {
  if (!file || !picturesOn()) return;
  const key = `pic2:${file}:${cols}x${rows}`;
  const hit = cache.get(key);
  if (hit) return hit;
  spent.pictures++;
  const t0 = performance.now(), out = await limited(() => new Response(Bun.spawn(["kitten", "icat", "--clear", "--transfer-mode=stream",
    "--unicode-placeholder", "--scale-up", "--stdin=no", `--place=${cols}x${rows}@0x0`, file], { stderr: "ignore" }).stdout).text());
  spent.pictureMs += performance.now() - t0;
  if (!out.trim()) return;
  const lines = out.replace(/\x1b\[\?25[lh]/g, "").replace(/\n+$/, "").split("\n");
  const data = (lines.join("").match(DATA) ?? []).filter((t) => t.startsWith("\x1b_") && !t.slice(0, 30).includes("a=d,")).join("");
  const text = lines.map((l) => l.replace(DATA, ""));
  // a placeholder's colour says which image it is; kitten sets it on the first
  // line only, and each line here gets text beside it, so every line sets it again
  const colour = (text[0].split("\u{10EEEE}")[0].match(/\x1b\[[0-9:;]*m/g) ?? []).join("");
  const pic = { key: String(Bun.hash(data)), lines: text.map((l, i) => (i ? colour + l : l)) };
  cache.put(`pd:${pic.key}`, data);
  cache.put(key, pic);
  return pic;
}

// ---------------------------------------------------- subscriptions file ---
// One per line: genre:::name:::id:::language (# starts a comment)
export type Sub = { genre: string; name: string; id: string; lang: string; line: number };
const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").replace(/\r?\n$/, "").split(/\r?\n/) : []);  // (CRLF too)
// A line like [discover] starts a section: the lines under it are that one's (the ones above it: the file's own, section "")
export const SECTION = /^\s*\[([\w-]+)\]\s*$/;
export const records = (file: string, section = "") => {  // each line's ::: fields, and its number
  let at = "";
  return lines(file).flatMap((l, line) => (SECTION.test(l) ? ((at = l.match(SECTION)![1]), [])
    : at !== section || !l.trim() || l.trimStart().startsWith("#") ? [] : [{ fields: l.split(":::").map((x) => x.trim()), line }]));
};
export const readSubs = (file: string): Sub[] =>
  records(file).map(({ fields: [genre = "", name = "", id = "", lang = ""], line }) => ({ genre, name, id, lang, line }));
// The genres subscriptions can have (youtube, podcasts): A-Z, two columns of 8 in the picker
export const GENRES = ["Cards", "Games", "Health", "History", "Language", "Lifestyle", "Manga", "Music",
  "News & Business", "Philosophy", "Self Development", "Spooky", "Sports", "Technology", "TV & Film", "Video Essays"];
export const genresOf = (field: string) => field.split(",").map((g) => g.trim()).filter(Boolean);
export const inGenres = (field: string, picked: string[] = []) => !picked.length || genresOf(field).some((g) => picked.includes(g));
export const genreTitle = (title: string, picked: string[] = []) => (picked.length ? `${title} › ${picked.join(", ")}` : title);
export const genreArgs = (text: string) => genresOf(text).map((t) => {  // command-line genres (comma-separated; any case, or a start)
  const q = t.toLowerCase();
  return GENRES.find((g) => g.toLowerCase() === q) ?? GENRES.find((g) => g.toLowerCase().startsWith(q))
    ?? die(`"${t}" isn't a genre (${GENRES.join(", ")})`);
});
// Each field's check (its error, "" if fine)
export const need = (what: string) => (x: string) => (x ? "" : `no ${what}`);
export const genreCheck = (x: string) => (!genresOf(x).length ? "no genre" : genresOf(x).filter((g) => !GENRES.includes(g))
  .map((g) => `"${g}" isn't a genre (${GENRES.join(", ")})`).join("; "));
export const urlCheck = (x: string) => (/^https?:\/\/\S+$/.test(x) ? "" : `"${x}" isn't an address (https://…)`);
export const langCheck = (x: string) => (!x || /^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(x) ? "" : `"${x}" isn't a language code (en, fr…)`);
// At startup: every line has min to checks.length fields, each passing its check; else each bad line is shown and the
// program ends (exit 65, bad data)
export function checkSubs(file: string, checks: ((x: string) => string)[], min = checks.length, section = "") {
  const all = lines(file), bad = records(file, section).flatMap(({ fields, line }) => {
    const why = fields.length < min || fields.length > checks.length ? `${fields.length} fields, not ${min === checks.length ? min : `${min}-${checks.length}`} (::: between them)`
      : checks.map((c, i) => c(fields[i] ?? "")).filter(Boolean).join("; ");
    return why ? [`${tilde(file)}:${line + 1}: ${why}\n  ${all[line]}`] : [];
  });
  if (bad.length) { console.error(bad.join("\n")); process.exit(65); }
}
// a new line goes in the file's own part, above the first [section] (its place found by the sort)
export const addLine = (lines: string[], line: string) => {
  const i = lines.findIndex((l) => SECTION.test(l));
  return i < 0 ? [...lines, line] : [...lines.slice(0, i), line, ...lines.slice(i)];
};
// replaced in one step, sorted A-Z by the name (field `name`; a commented-out line by its name too); the comments on top stay;
// each [section] sorted on its own, under its own comments
export function writeSubs(file: string, change: (lines: string[]) => string[], name = 1) {
  const key = (l: string) => (l.replace(/^\s*#/, "").split(":::")[name] ?? "").trim(), out: string[] = [];
  for (const block of change(lines(file)).reduce((bs, l) => (SECTION.test(l) ? bs.push([l]) : bs.at(-1)!.push(l), bs), [[]] as string[][])) {
    const head = block.findIndex((l) => l.trim() && !l.trimStart().startsWith("#") && !SECTION.test(l));
    const body = (head < 0 ? [] : block.slice(head)).filter((l) => l.trim()).sort((a, b) => key(a).localeCompare(key(b), undefined, { sensitivity: "base" }));
    out.push(...(SECTION.test(block[0] ?? "") && out.length && out.at(-1) ? [""] : []), ...(head < 0 ? block : block.slice(0, head)), ...body);
  }
  writeFileSync(file + ".part", out.join("\n") + "\n");
  renameSync(file + ".part", file);
}

// ---------------------------------------------------------- confirmations ---
export const readLine = async () => {  // a typed line; the reader is closed after it, or this run wouldn't end
  const it = console[Symbol.asyncIterator](), r = await it.next();
  await it.return?.();
  return String(r.value ?? "").trim();
};
// Q in a box, a dialog or the reader: the whole app ends (the list, waiting behind it, told through fzf's socket)
// (a box in fzf's execute: fzf isn't listening meanwhile, so the note, which the redraw after it finds, ends it)
export function quitAll(): never {
  const dir = process.env.MEDIA_STATE;  // (none: no list yet, e.g. the picker `articles discover` opens first)
  if (dir) {
    writeFileSync(join(dir, "quit"), "");
    Bun.spawnSync(["curl", "-s", "--max-time", "1", "--unix-socket", join(dir, "fzf.sock"), "-d", "abort", "http://localhost"]);
  }
  process.exit(0);
}
export function pick(label: string, question: string, choices: string[], several = false) {  // a small centred dialog:
  // the choice picked, or ""; several: SPACE marks more (▶), and they come one per line. j/k or arrows move, ESC cancels
  const tall = Math.min(question.split("\n").length + choices.length + 5, rowsCount() - 2);
  // a bold border in the accent colour; ▶ points, ✓ marks; no bar beside the entries. Drawn like the download
  // box, on the screen as it is (inline, left there when done): a full-screen fzf switches screens, which flashes
  writeSync(openSync("/dev/tty", "w"), "\x1b[2J\x1b[H");
  const r = Bun.spawnSync(["fzf", "--height=100%", "--no-clear", "--reverse", "--no-sort", "--border=bold", `--border-label= ${label} `,
    `--color=${colors()},border:${opts.theme.accent},label:${opts.theme.accent}`, "--gutter= ",
    `--margin=${Math.max((rowsCount() - tall) >> 1, 0)},20%`, "--padding=1,2", "--info=hidden", "--pointer=▶", "--marker=✓ ",
    `--header=${question}`, "--header-first", "--no-input", "--bind=j:down,k:up", "--expect=Q", ...(several ? ["--multi", "--bind=space:toggle+down"] : [])],
  { stdin: Buffer.from(choices.join("\n") + "\n"), stderr: "inherit", env: { ...process.env, FZF_DEFAULT_OPTS: "" } });
  const [key, ...picked] = r.stdout.toString().split("\n");
  if (key === "Q") { writeSync(openSync("/dev/tty", "w"), "\x1b[2J"); quitAll(); }
  return picked.join("\n").trim();
}
// Subscribe (4): asked, then its genres (picked in a box); `line` makes its line from them (comma-separated)
export async function subscribe(file: string, name: string, mine: boolean, line: (genres: string) => string, field = 1) {
  if (mine) return void yesNo("Subscribe", `You're already subscribed to ${name}.`);
  if (!yesNo("Subscribe", `Subscribe to ${name}?\nAdds it to ${tilde(file)}`, "Yes, subscribe")) return;
  const gs = await pickGenres(`Genres: ${name}`, `Which genres is ${name}? SPACE marks several, ENTER saves`);
  if (gs?.length) writeSubs(file, (l) => addLine(l, line(gs.join(","))), field);
}
export function unsubscribe(file: string, sub: { name: string; line: number } | undefined, field = 1) {  // 5
  if (sub && yesNo("Unsubscribe", `Unsubscribe from ${sub.name}?\nRemoves it from ${tilde(file)}`, "Yes, unsubscribe"))
    writeSubs(file, (l) => l.filter((_, i) => i !== sub.line), field);
}
// The genre filter key: on the views in `views` (kind -> the view again, for these genres), picked in a box
export const genreKey = (views: Record<string, (genres: string[]) => Promise<View>>): Key => ({
  label: "f genre", dialog: true, when: (v) => v.kind in views, run: async (s) => {
    const v = top(s), gs = await pickGenres("Genre", "Show which genres? SPACE marks several, ENTER shows them", v.genres, true);
    if (!gs) return;
    Object.assign(v, await views[v.kind](gs), { pos: 1 });
    if (!v.ids.length) s.notice = `nothing in ${gs.join(", ")}: f picks again`;
  } });
// The genres in a box, always in the same order, two columns of 8: j/k (arrows) up/down, h/l across, SPACE marks,
// ENTER picks the marked, in the order marked (none: the highlighted one), ESC cancels (undefined); `all`: a picks every genre ([]);
// `list`: other choices than the genres; `one`: ENTER picks the highlighted one, no marking (articles' discover feeds)
export async function pickGenres(title: string, question: string, marked: string[] = [], all = false, list = GENRES, one = false) {
  const GENRES = list, rows = Math.ceil(list.length / 2), width = Math.max(24, ...list.map((g) => g.length + 6));
  const b = box(title, Math.max(60, 2 * width + 6), Math.max(16, rows + 8)), on = new Set(one ? [] : marked);
  let at = Math.max(GENRES.indexOf(marked[0]), 0);
  const cell = (i: number) => (GENRES[i] ? `${i === at ? "▶" : " "} ${on.has(GENRES[i]) ? "✓" : " "} ${GENRES[i]}` : "").padEnd(width);
  return keyLoop(b, () => b.draw([...wrap(question, b.width), "", ...Array.from({ length: rows }, (_, r) => "  " + cell(r) + cell(r + rows))],
    `${one ? "" : "SPACE mark · "}ENTER pick${all ? " · a all genres" : ""} · ESC cancel`), (k) => {
    const r = at % rows, c = at < rows ? 0 : 1;
    if (k === "\r") return { v: on.size ? [...on] : [GENRES[at]] };  // in the order they were marked
    if (["\x1b", "q", "\x03"].includes(k)) return { v: undefined };
    if (all && k === "a") return { v: [] };
    if (k === " " && !one) on.delete(GENRES[at]) || on.add(GENRES[at]);
    const [dr, dc] = ({ j: [1, 0], "\x1b[B": [1, 0], k: [-1, 0], "\x1b[A": [-1, 0], l: [0, 1], "\x1b[C": [0, 1], h: [0, -1], "\x1b[D": [0, -1] } as Record<string, number[]>)[k] ?? [0, 0];
    at = Math.min(Math.min(Math.max(c + dc, 0), 1) * rows + Math.min(Math.max(r + dr, 0), rows - 1), list.length - 1);
  });
}
// A short list in a box (articles' sort): j/k (arrows) move, ENTER picks the highlighted one (its index), ESC cancels
// (undefined); `on`: more keys, each given the highlighted index (e.g. r turns that one round); `rows` is drawn again after each
export async function chooseBox(title: string, question: string, rows: () => string[], at = 0, foot = "ENTER pick · ESC cancel",
  on: Record<string, (i: number) => void> = {}) {
  const b = box(title, 60, rows().length + 8);
  return keyLoop(b, () => b.draw([...wrap(question, b.width), "", ...rows().map((r, i) => `  ${i === at ? "▶" : " "} ${r}`)], foot), (k) => {
    if (k === "\r") return { v: at };
    if (["\x1b", "q", "\x03"].includes(k)) return { v: undefined };
    on[k]?.(at);
    at = Math.min(Math.max(at + (k === "j" || k === "\x1b[B" ? 1 : k === "k" || k === "\x1b[A" ? -1 : 0), 0), rows().length - 1);
  });
}
// A box's keys, raw, one at a time: draw, then each key to `on` (an answer { v } ends it), then draw again
async function keyLoop<T>(b: ReturnType<typeof box>, draw: () => void, on: (k: string) => { v: T } | void): Promise<T | undefined> {
  process.stdin.setRawMode?.(true);
  try {
    draw();
    return await new Promise<T | undefined>((done) => {  // (listened to, not iterated: leaving a for-await closes stdin for good)
      const end = (v?: T) => { process.stdin.off("data", key).off("end", end); done(v); };
      const key = (chunk: Buffer) => { if (String(chunk) === "Q") { b.close(); quitAll(); } const r = on(String(chunk)); if (r) end(r.v); else draw(); };
      process.stdin.on("data", key).on("end", end).resume();
    });
  } finally { process.stdin.setRawMode?.(false); process.stdin.pause(); b.close(); }
}
export const yesNo = (label: string, question: string, yes = "") =>  // true if `yes` is picked (with only OK: a message)
  pick(label, question, [yes ? "No" : "OK", ...(yes ? [yes] : [])]) === yes && !!yes;
const audio = () => "A" in opts.marks;  // marking a video's audio only (`a`): for apps whose opts.marks have it
export const markSummary = (marks: Mark[]) => Object.entries(opts.marks)
  .map(([k, label]) => [marks.filter((m) => m[1] === k).length, label] as const).filter(([n]) => n)
  .map(([n, label]) => (label === "audio only" || n === 1 ? `${n} ${label}` : `${n} ${label}s`)).join(", ");
export function copy(text: string) {  // to the clipboard; false if there's no clipboard program
  const cmd = Bun.which("wl-copy") ? ["wl-copy"] : Bun.which("xclip") ? ["xclip", "-selection", "clipboard"] : null;
  // (its output ignored: wl-copy stays running to hold the clipboard)
  return !!cmd && Bun.spawnSync(cmd, { stdin: Buffer.from(text), stdout: "ignore", stderr: "ignore" }).exitCode === 0;
}
// A centred box (a modal) on the terminal (fzf keeps its own screen meanwhile, and redraws after):
// draw(body, foot) shows body's last lines that fit (rows of them) and foot at the bottom
function box(title: string, wide = 100, tall = 26) {
  const tty = openSync("/dev/tty", "w"), put = (t: string) => writeSync(tty, t), line = fg(opts.theme.line);
  const cols = columns(), rows = rowsCount();
  const w = Math.min(cols - 4, wide), h = Math.min(rows - 2, tall), x = (cols - w) >> 1, y = (rows - h) >> 1;
  const at = (r: number, c: number) => `\x1b[${y + r + 1};${x + c + 1}H`;
  const plain = (t: string) => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  function draw(body: string[], foot: string) {
    let out = "\x1b[?25l" + at(0, 0) + line + "╭─ " + C.reset + paint("accent", fit(title, w - 6)) + line + " " + "─".repeat(Math.max(w - 5 - Bun.stringWidth(fit(title, w - 6)), 0)) + "╮";
    const shown = body.slice(-(h - 4));
    for (let i = 0; i < h - 2; i++) {
      const p = plain(i === h - 3 ? foot : (shown[i] ?? "")).replaceAll("\t", " "), t = Bun.stringWidth(p) > w - 4 ? fit(p, w - 4) : p;  // (spaces kept)
      out += at(i + 1, 0) + line + "│" + C.reset + " " + t + " ".repeat(w - 4 - Bun.stringWidth(t)) + " " + line + "│" + C.reset;
    }
    put(out + at(h - 1, 0) + line + "╰" + "─".repeat(w - 2) + "╯" + C.reset);
  }
  const ask = async (body: string[], q: string) => { draw(body, q); put(at(h - 2, 2 + Bun.stringWidth(q)) + "\x1b[?25h"); return readLine(); };
  put("\x1b[2J");
  return { draw, ask, rows: h - 4, width: w - 4, close: () => put("\x1b[?25h\x1b[2J") };
}
// Jobs in a box: it shows `preview`, asks `choice` first if given (its answer picks the jobs), then asks twice
// (y/N, then `action` typed out); runs `setup` (quietly), then the jobs one by one with their output inside
// the box; at the end, the failed ones and why (j/k scroll the whole log), r runs them again, Enter closes. Returns the jobs that worked.
export type Job = { label: string; cmd: string[]; cwd: string; id?: string };
export type Choice = { question: string; jobs: (answer: string) => Job[] | undefined };
export async function jobsBox(title: string, preview: string[], action: string, summary: string, jobsOrChoice: Job[] | Choice, setup?: string[]) {
  const b = box(title);
  try {
    const jobs = Array.isArray(jobsOrChoice) ? jobsOrChoice : jobsOrChoice.jobs((await b.ask(preview, jobsOrChoice.question)).toLowerCase());
    if (!jobs?.length || (await b.ask(preview, `Proceed with ${action} (${summary})? [y/N] `)).toLowerCase() !== "y"
      || (await b.ask(preview, `FINAL WARNING: type '${action}' to start: `)) !== action) return [];
    const log: string[] = [], done: Job[] = [];
    if (setup) { b.draw(preview, "starting…"); Bun.spawnSync(setup, { stdio: ["ignore", "ignore", "ignore"] }); }
    let todo = jobs, failed: [Job, string[]][] = [];
    for (;;) {
      failed = [];
      for (const [i, j] of todo.entries()) {
        log.push(`→ ${j.label}  (${i + 1} of ${todo.length})`);
        const mine: string[] = [];  // this job's output, for the summary if it fails
        mkdirSync(j.cwd, { recursive: true });
        const p = Bun.spawn(j.cmd, { cwd: j.cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
        const pump = async (stream: ReadableStream<Uint8Array>) => {  // lines into the log; \r (progress) rewrites the last
          let partial = "";
          for await (const chunk of stream) {
            const parts = (partial + new TextDecoder().decode(chunk)).split("\n");
            partial = parts.pop() ?? "";
            const lines = parts.map((l) => l.split("\r").pop() ?? "");
            log.push(...lines); mine.push(...lines);
            b.draw([...log, partial.split("\r").pop() ?? ""], `running ${i + 1} of ${todo.length}…`);
          }
          if (partial) { log.push(partial); mine.push(partial); }
        };
        await Promise.all([pump(p.stdout), pump(p.stderr)]);
        const code = await p.exited;
        log.push(code ? `✗ failed (exit ${code})` : "✓ done", "");
        if (code) failed.push([j, [...mine.filter((l) => /error|fail|unavailable|denied|forbidden|not found/i.test(l)), `exit ${code}`].slice(-3)]);
        else done.push(j);
      }
      // the end: what failed and why, at the bottom of the log (scrolled with j/k); r runs the failed ones again
      const end = [`${done.length} of ${jobs.length} done` + (failed.length ? `, ${failed.length} failed:` : ""),
        ...failed.flatMap(([j, why]) => [`✗ ${j.label}`, ...why.map((w) => `    ${w.trim()}`)])];
      const all = [...log, ...end], foot = paint("muted", (failed.length ? "r retries the failed · " : "") + "j/k scroll · ENTER closes");
      let top = Math.max(all.length - b.rows, 0);
      const again = await keyLoop(b, () => b.draw(all.slice(top, top + b.rows), foot), (k) => {
        if (k === "r" && failed.length) return { v: true };
        if (["\r", "\x1b", "q", "\x03"].includes(k)) return { v: false };
        top = Math.min(Math.max(top + (({ j: 1, "\x1b[B": 1, k: -1, "\x1b[A": -1, " ": b.rows, b: -b.rows, g: -Infinity, G: Infinity } as Record<string, number>)[k] ?? 0), 0),
          Math.max(all.length - b.rows, 0));
      });
      if (!again) break;
      log.push(...end, "", `retrying ${failed.length}…`, "");
      todo = failed.map(([j]) => j);
    }
    return done;
  } finally { b.close(); }
}
// Text in a box (e.g. show notes), wrapped; j/k (arrows) scroll, SPACE/b a page, ENTER, ESC or q close
export async function textBox(title: string, text: string) {
  const b = box(title), lines = text.split("\n").flatMap((l) => wrap(l, b.width));
  let top = 0;
  await keyLoop(b, () => b.draw(lines.slice(top, top + b.rows), paint("muted", lines.length > b.rows
    ? `${top + 1}–${Math.min(top + b.rows, lines.length)} of ${lines.length} · j/k scroll · ENTER closes` : "ENTER closes")), (k) => {
    if (["\r", "\x1b", "q", "\x03"].includes(k)) return { v: 0 };
    top = Math.min(Math.max(top + (({ j: 1, "\x1b[B": 1, k: -1, "\x1b[A": -1, " ": b.rows, "\x1b[6~": b.rows, b: -b.rows, "\x1b[5~": -b.rows,
      g: -Infinity, G: Infinity } as Record<string, number>)[k] ?? 0), 0), Math.max(lines.length - b.rows, 0));
  });
}
export function wrap(t: string, cols: number) {  // a line cut into lines of at most cols columns, at spaces
  const out: string[] = [];
  let cur = "";
  for (const word of t.split(/(?<=\s)/)) {
    if (cur && Bun.stringWidth(cur + word.trimEnd()) > cols) { out.push(cur.trimEnd()); cur = ""; }
    cur += word;
  }
  return [...out, cur.trimEnd()].flatMap((l) => (Bun.stringWidth(l) > cols ? fit(l, cols) : l));
}

// ------------------------------------------------------------ list engine ---
// One fzf for the whole session; each key press runs this tool again (`__key NAME ID POS`), which answers with fzf actions. Screens are a stack of
// views: opening something pushes one, ESC pops it.
export type View = { kind: string; title: string; ids: string[]; page: number; paged?: boolean; more?: boolean; pos?: number; [k: string]: any };
export type Mark = [string, string];  // [id, kind]
export type State = { stack: View[]; marks: Mark[]; sent: string[]; notice?: string; input?: string; filtered?: boolean; at?: string;  // filtered: a filter kept; at: the page shown
  growing?: string };  // the view whose background work runs (its `grow`)
export type Entry = { id: string; pic?: Picture; picCols: number; lines: string[] };
export type Key = {
  label?: string; when?: (v: View) => boolean;  // where the key acts
  hint?: (v: View) => boolean;                   // where its label shows (default: where it acts)
  dialog?: boolean;                              // run needs the screen (a yes/no dialog)
  top?: boolean;                                 // after it, the list from its first row (e.g. sorted again)
  ask?: [icon: string, label: string];           // first an input box (fzf's own); ENTER runs it with the text as s.input
  run: (s: State, id: string) => Promise<View | void> };
export type App = {
  entries: (v: View, ids: string[], s: State) => Promise<Entry[]>;
  markable: (v: View) => boolean;           // SPACE/TAB / a mark
  read?: (s: State, id: string) => Promise<void>;  // ENTER on a markable list, or a `readable` one (it has the screen, like a dialog)
  readable?: (v: View) => boolean;
  // h/l (←/→) on a list without pages (e.g. days): true redraws from the top, "read" reads the highlighted one
  side?: (v: View, dir: -1 | 1) => Promise<boolean | "read" | void>;
  open?: (v: View, id: string) => Promise<View | void>;  // ENTER on other lists
  page?: (v: View, s: State) => string[] | undefined;    // a whole screen instead (e.g. a dashboard), centred
  more?: (v: View) => Promise<void>;        // load more ids (paged lists)
  // a view with `grow` (a name) has background work while it's open: grow runs it (tick: redraw the list, at most every
  // 2 s; still(): it's still open), refresh brings the view up to date (from the cache) before a redraw
  grow?: (v: View, tick: () => Promise<void>, still: () => boolean) => Promise<void | boolean>;
  refresh?: (v: View) => Promise<void>;
  keys: Record<string, Key>;                // fzf key name -> key
};
const stateFile = () => join(process.env.MEDIA_STATE ?? "", "state.json");
const load = (): State => JSON.parse(readFileSync(stateFile(), "utf8"));
const save = (s: State) => { writeFileSync(stateFile() + ".part", JSON.stringify(s)); renameSync(stateFile() + ".part", stateFile()); };  // (read meanwhile by the background)
const top = (s: State) => s.stack[s.stack.length - 1];
// the list is opts.width columns wide plus opts.widthGrowth of every column beyond, centred: the wider the terminal, the bigger the margins
const margin = (cols: number) => Math.max((cols - Math.min(cols, Math.round(opts.width + (cols - opts.width) * opts.widthGrowth))) >> 1, 0) + Math.round(cols * opts.margin);
// the terminal's size (fzf's FZF_COLUMNS/FZF_LINES are its own window, inside the margins)
let size: number[] | undefined;
const term = () => size ??= (() => {
  try { const [r, c] = Bun.spawnSync(["stty", "size"], { stdin: Bun.file("/dev/tty") }).stdout.toString().split(" ").map(Number); if (r && c) return [r, c]; } catch {}
  return [process.stderr.rows || 24, process.stderr.columns || 100];
})();
const columns = () => term()[1];
export const textWidth = (picCols: number) => columns() - 2 * margin(columns()) - 4 - (picturesOn() ? picCols + 2 : 0);
const shown = (v: View) => (v.paged ? v.ids.slice(v.page * opts.pageSize, (v.page + 1) * opts.pageSize) : v.ids);
const rowsCount = () => term()[0];
function header(app: App, s: State) {  // the title (with the tool's icon) and where you are, over a line; or a whole page
  const v = top(s), page = app.page?.(v, s);
  if (page) {  // centred in the window
    const w = Math.max(...page.map((l) => Bun.stringWidth(l))), left = " ".repeat(Math.max((textWidth(0) + 4 - w) >> 1, 0));
    return [...Array(Math.max((rowsCount() - page.length - 6) >> 1, 0)).fill(""), ...page.map((l) => left + l)].join("\n");
  }
  const info: string[] = [];
  if (v.paged) info.push(`page ${v.page + 1} of ${Math.max(1, Math.ceil(v.ids.length / opts.pageSize))}${v.more ? "+" : ""}`);
  if (s.marks.length) info.push(`marked: ${markSummary(s.marks)}`);
  if (s.notice) info.push(s.notice), delete s.notice;  // shown once
  return `${paint("accent", opts.icon)}  ${C.bold}${v.title}${C.reset}` + (info.length ? "   " + paint("muted", info.join(" · ")) : "")
    + "\n" + paint("line", "─".repeat(textWidth(0) + 2));
}
function footer(app: App, s: State) {  // the keys, at the bottom: the key bright (theme.keys, else the text colour), what it does muted
  const v = top(s);
  if (app.page?.(v, s)) return "";  // the page shows its own keys
  const keys = app.markable(v) ? [`SPACE/TAB ${opts.marks.V}`, ...(audio() ? ["a audio"] : [])] : [app.readable?.(v) ? "↵ read" : "↵ open"];
  keys.push("1 marks", ...Object.values(app.keys).filter((k) => k.label && (k.hint ?? k.when ?? (() => true))(v)).map((k) => k.label!));
  keys.push(...(v.paged ? ["h/l pages"] : v.side ? [`h/l ${v.side}`] : []), "/ filter", ...(s.filtered ? ["esc clear filter"] : s.stack.length > 1 ? ["esc back"] : []), "Q quit");
  const lines = [""], width = textWidth(0);  // as many lines as they need
  for (const k of keys) {
    const [key, ...what] = k.split(" "), item = `${C.bold}${fg((opts.theme as { keys?: string }).keys ?? opts.theme.text)}${key}${C.reset} ${paint("muted", what.join(" "))}`;
    const line = lines[lines.length - 1];
    if (line && Bun.stringWidth(line + "   " + item) > width) lines.push(item);
    else lines[lines.length - 1] = line ? line + "   " + item : item;
  }
  return lines.join("\n");
}
async function render(app: App, s: State) {  // the list's entries, and the pictures the terminal hasn't got
  const entries = await app.entries(top(s), shown(top(s)), s);
  let pics = "";
  for (const e of entries) {
    const key = e.pic?.key;
    if (key && !s.sent.includes(key)) { pics += cache.get(`pd:${key}`) ?? ""; s.sent.push(key); }
  }
  const rows = entries.map((e) => e.id + "\t" + Array.from({ length: Math.max(e.lines.length, e.pic?.lines.length ?? 0) },
    (_, i) => (e.pic ? (e.pic.lines[i] ?? " ".repeat(e.picCols)) + C.reset + "  " : "") + (e.lines[i] ?? "")).join("\n") + "\0");
  return { rows: rows.join(""), pics };
}
// ESC first notes whether the input box was open (for onKey), then empties it: fzf clears only while it's
// shown, so it's shown for that, all before anything is redrawn
const escFirst = (dir: string) => `execute-silent(echo "$FZF_INPUT_STATE" > ${quote(join(dir, "input"))})+show-input+clear-query+hide-input+`;
const footerAction = (app: App, s: State) => `change-footer~${footer(app, s).replaceAll("~", "")}~`;
async function show(app: App, s: State, pos: number, also = "") {  // the answer to a key press: redraw (then `also`)
  // a kept filter is this page's: another page (opened, back, h/l, a day, genres) starts unfiltered
  const v = top(s), here = [s.stack.length, v.kind, v.page, v.day, v.genres].join("|"), left = s.filtered && s.at !== here;
  if (left) delete s.filtered;
  s.at = here;
  if (left) also = "clear-query+" + also;
  const { rows, pics } = await render(app, s);
  const head = header(app, s);  // (before saving: a notice shows once)
  saveAndGrow(s);
  const f = join(process.env.MEDIA_STATE ?? "", "rows");
  writeFileSync(f, rows);
  if (pics) writeFileSync("/dev/tty", pics);
  prefetch(s);
  // wait: the new list is in before the header changes (or the old one shows under the new page for a moment)
  process.stdout.write(`reload-sync(cat ${quote(f)})+wait+${also}pos(${Math.max(pos, 1)})+change-footer~${footer(app, s).replaceAll("~", "")}~+change-header:${head}`);
}
// Background work (App.grow): a run of this tool started when its view opens, ending when it's left (or reopened)
function saveAndGrow(s: State) {
  const g = top(s).grow, start = g !== s.growing;
  s.growing = g;
  save(s);
  if (start && g) Bun.spawn([SELF, "__grow"], { stdio: ["ignore", "ignore", "ignore"], env: process.env }).unref();  // (env: Bun passes on its starting one otherwise, without MEDIA_STATE)
}
async function grow(app: App) {
  const key = load().growing, v = top(load()), dir = process.env.MEDIA_STATE ?? "";
  const still = () => { try { return load().growing === key; } catch { return false; } };  // (no state: the app has ended)
  let last = 0;
  const tick = async (now = false) => {  // the list redrawn: fzf told through its socket
    if (!now && Date.now() - last < 2000) return;
    last = Date.now();
    await fetch("http://localhost", { unix: join(dir, "fzf.sock"), method: "POST", body: `transform(${self()} __key refresh {1} $FZF_POS {q})` } as RequestInit).catch(() => {});
  };
  // (false from grow: nothing changed, so no redraw: one costs ~0.5 s on Latest and holds up the keys meanwhile)
  if (key && v.grow === key && app.grow && (await app.grow(v, () => tick(), still)) !== false && still()) await tick(true);
}
// On a paged list, a background run of this tool loads the next page (details, thumbnails, pictures) into the cache meanwhile, so → shows it at once.
const prefetch = (s: State) => top(s).paged && Bun.spawn([SELF, "__prefetch"], { stdio: ["ignore", "ignore", "ignore"], env: process.env }).unref();
async function warmNext(app: App) {
  const s = load(), v = { ...top(s), ids: [...top(s).ids], page: top(s).page + 1 };
  while (v.ids.length < (v.page + 1) * opts.pageSize && v.more && app.more) await app.more(v);
  await app.entries(v, shown(v), s);
}
// the keys that act in normal mode (and type while filtering)
const normal = (app: App) => ["j", "k", "g", "G", "h", "l", "i", "/", "space", ...(audio() ? ["a"] : []), "1", "Q", ...Object.keys(app.keys).filter((k) => k.length === 1)].join(",");
const self = () => quote(SELF);
const reading = (id: string) => `execute(${self()} __dialog __read ${quote(id)})`;
const action = (app: App, k: string) => {  // what fzf runs for key k
  // ({q} only so fzf runs them on an empty list too: with just {1} it skips them when nothing is highlighted)
  const def = app.keys[k], key = (name: string) => `transform(${self()} __key ${name} {1} $FZF_POS {q})`;
  if (def?.dialog) return `execute(${self()} __dialog ${k} {1} {q})+${key("redraw")}`;
  if (def?.ask) return `${opening(app)}+disable-search+clear-query+change-prompt(${def.ask[0]}  )+change-ghost(${def.ask[1]})+change-input-label( ${def.ask[1]} )`;
  return key(k);
};
// the input box: shown with the normal-mode keys typing again; closing it (ESC) undoes that,
// and after a search box (typing doesn't filter then) also empties it
const opening = (app: App) => `show-input+unbind(${normal(app)})`;
const closing = (app: App, asked: boolean) => (asked ? "clear-query+enable-search+" : "") + `hide-input+rebind(${normal(app)})`;


export async function onKey(app: App, name: string, id: string, posText: string) {
  const s = load(), v = top(s), pos = Number(posText) || 1;
  let to = pos;
  const push = (nv: View) => { v.pos = pos; s.stack.push(nv); to = 1; };
  if (name === "tab" || name === "space" || (name === "a" && audio())) {
    if (!app.markable(v) || !id) return show(app, s, pos);
    const kind = name === "a" ? "A" : "V", i = s.marks.findIndex((m) => m[0] === id);
    if (i >= 0 && s.marks[i][1] === kind) s.marks.splice(i, 1);
    else if (i >= 0) s.marks[i][1] = kind;
    else s.marks.push([id, kind]);
    to = pos + 1;
  } else if (name === "refresh") {
    await app.refresh?.(v);
  } else if (name === "1") {
    if (v.kind === "marks") { s.stack.pop(); to = top(s).pos ?? 1; }
    else push({ kind: "marks", title: "Marks", ids: s.marks.map((m) => m[0]), page: 0 });
  } else if (name === "esc") {  // (the box is already emptied and hidden: ESC's binding does that first, see escFirst)
    const input = readFileSync(join(process.env.MEDIA_STATE ?? "", "input"), "utf8").trim(), wasFiltered = s.filtered;  // enabled: filtering; disabled: a search box
    delete s.filtered;
    if (input && input !== "hidden") { save(s); return process.stdout.write(`${closing(app, input === "disabled")}+${footerAction(app, s)}`); }
    if (wasFiltered) { save(s); return process.stdout.write(footerAction(app, s)); }  // a kept filter: cleared, nothing more
    if (s.stack.length === 1) return process.stdout.write("abort");
    s.stack.pop();
    to = top(s).pos ?? 1;
  } else if (name === "enter" && process.env.FZF_INPUT_STATE === "enabled") {  // the filter box: closed, its filter kept
    s.filtered = !!process.env.FZF_QUERY;
    save(s);
    return process.stdout.write(`${closing(app, false)}+${footerAction(app, s)}`);
  } else if (name === "enter" && process.env.FZF_INPUT_STATE === "disabled") {  // a search box: keep the text, close it
    const k = Object.keys(app.keys).find((k) => ` ${app.keys[k].ask?.[1]} ` === process.env.FZF_INPUT_LABEL);
    s.input = (process.env.FZF_QUERY ?? "").trim();  // (its text stays, not filtering: fzf won't empty it alongside a reload), then search
    save(s);
    return process.stdout.write(closing(app, false) + (s.input && k ? `+transform(${self()} __key ask:${k} {1} $FZF_POS)` : ""));
  } else if (name.startsWith("ask:")) {
    const r = await app.keys[name.slice(4)]?.run(s, id);
    delete s.input;
    if (r) push(r);
  } else if (name === "enter") {
    if (app.markable(v) || app.readable?.(v)) return void (app.read && id && process.stdout.write(reading(id)));
    const nv = id && (await app.open?.(v, id));
    if (nv) push(nv);
  } else if (["l", "h", "right", "left"].includes(name)) {
    if (!v.paged) {
      const r = await app.side?.(v, name === "h" || name === "left" ? -1 : 1);
      if (r === "read") return void (app.read && id && process.stdout.write(reading(id)));
      if (!r) return;
    } else if (name === "h" || name === "left") v.page = Math.max(v.page - 1, 0);
    else {
      while (v.ids.length < (v.page + 2) * opts.pageSize && v.more && app.more) await app.more(v);
      if ((v.page + 1) * opts.pageSize < v.ids.length) v.page++;
    }
    to = 1;
  } else if (app.keys[name] && (app.keys[name].when ?? (() => true))(v)) {
    const r = await app.keys[name].run(s, id);
    delete s.input;
    if (r) push(r);
    else if (app.keys[name].top) to = 1;
  }
  await show(app, s, to);
}
export async function callback(app: App, args: string[]) {  // __key NAME ID POS, __dialog NAME ID, __prefetch
  const [cmd, name, id = "", pos = "1"] = args;
  if (cmd === "__key" && existsSync(join(process.env.MEDIA_STATE ?? "", "quit"))) return void process.stdout.write("abort");  // (Q in a box)
  try {
    if (cmd === "__prefetch") await warmNext(app);
    else if (cmd === "__grow") await grow(app);
    else if (cmd === "__dialog") {  // (its changes to the state are kept, e.g. downloads unmarked; a list it gives, opened)
      const k = name === "__read" ? { run: app.read! } : app.keys[name], s = load();
      if (k && (k.when ?? (() => true))(top(s))) { const r = await k.run(s, id); if (r) s.stack.push(r); save(s); }
    }
    else await onKey(app, name, id, pos);
    if (cmd === "__key") slowLog(`key ${name} on ${top(load()).kind}`);  // (not dialogs: they wait for you; not background runs)
  } catch (e) {
    if (cmd === "__key") process.stdout.write(`change-header:${opts.name}: ${e instanceof Error ? e.message : e}`);
    else if (cmd === "__dialog") await yesNo("Error", `${e instanceof Error ? e.message : e}`);  // (else it just closes)
  }
}
const colors = () => {  // fzf in the tool's colours
  const t = opts.theme;
  return `fg:${t.text},fg+:${t.text},bg+:${t.surface},hl:${t.accent},hl+:${t.accent},pointer:${t.accent},marker:${t.accent},` +
    `prompt:${t.accent},query:${t.text},info:${t.muted},header:${t.text},footer:${t.muted},spinner:${t.accent},` +
    `border:${t.line},separator:${t.line},gap-line:${t.line},header-border:${t.line},footer-border:${t.line},gutter:-1`;
};

// ---------------------------------------------------------------- startup ---
export const view = (kind: string, title: string, ids: string[], extra = {}): View => ({ kind, title, ids, page: 0, ...extra });
export const home = () => view("home", "Home", []), onHome = (v: View) => v.kind === "home";
export const homeKey: Key = { label: "H home", hint: (v) => !onHome(v), run: async (s) => { s.stack.length = 0; return home(); } };
// The dashboard: the wordmark (its lines coloured already), a greeting, and the menu [key, label, what it shows]
export function dashboard(logo: string[], menu: string[][]) {  // (the hour only here: the clock's first use costs ~10 ms)
  const hour = new Date().getHours(), { bold, reset } = C;
  // (the descriptions one width in every app, so the menu sits in the same place in each)
  const items = [...menu, ["Q", "Quit", ""]].map(([k, label, what]) => `${bold}${paint("accent", k)}${reset}      ${bold}${label.padEnd(16)}${reset}${paint("muted", fit(what, 26).padEnd(26))}`);
  const w = Math.max(...items.map((l) => Bun.stringWidth(l))), mid = (t: string) => " ".repeat(Math.max((w - Bun.stringWidth(t)) >> 1, 0)) + t;
  return [...logo.map(mid), "", mid(paint("muted", hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening")), "", "", ...items.flatMap((l) => [l, ""])];
}
// The command line: a key press in the app (__…) or -h is handled here; else the command (subs: subscriptions), checked
// against `commands` (null: any), with the programs it needs; the cache pruned (keys starting with `keep` stay)
export async function start(app: App, usage: string, commands: string[] | null, needs = ["fzf"], keep = "h:") {
  const [cmd = "", ...rest] = process.argv.slice(2), command = cmd === "subs" ? "subscriptions" : cmd;
  if (cmd.startsWith("__") || ["-h", "--help", "help"].includes(cmd)) {
    if (cmd.startsWith("__")) await callback(app, [cmd, ...rest]); else console.log(usage);
    await new Promise((r) => process.stdout.write("", r));  // (written out before exiting)
    process.exit(0);
  }
  if (commands && !commands.includes(command)) die(`unknown command '${cmd}' (${opts.name} -h lists them)`);
  for (const p of needs) if (!Bun.which(p)) die(`${p} isn't installed`);
  cache.prune(keep);
  return { cmd, command, rest, arg: rest.join(" ").trim() };
}
// The first view (Loading… while it comes, unless it's the dashboard), then the app; `none`: why nothing was found
export async function launch(app: App, first: () => View | Promise<View>, quiet = false, none = "", startKey = "") {
  if (!quiet) console.error("Loading…");
  const v = await first();
  if (!v.ids.length && !onHome(v)) die(`nothing found${none}`);
  await run(app, v, startKey);
}
export async function run(app: App, first: View, startKey = "") {  // the app, until Q (or ESC on the first list); startKey: pressed at once
  const dir = mkdtempSync(join(tmpdir(), `${opts.name}-`));
  process.env.MEDIA_STATE = dir;
  try {
    const s: State = { stack: [first], marks: [], sent: [] };
    const { rows, pics } = await render(app, s);
    slowLog(`start: ${first.kind}`);
    writeSync(openSync("/dev/tty", "w"), "\x1b[H\x1b[2J");  // a clear screen first (fzf is inline: the prompt and "Loading…" would stay above it)
    saveAndGrow(s);
    writeFileSync(join(dir, "pics"), pics);
    prefetch(s);
    // vim-like: normal mode (j/k move, h/l pages, single keys act); / or i starts typing a filter (the keys type then), ESC goes back to normal mode
    const binds = ["tab", "space", ...(audio() ? ["a"] : []), "1", "h", "l", "esc", "enter", "left", "right", ...Object.keys(app.keys)].map((k) => `${k}:${k === "esc" ? escFirst(dir) : ""}${action(app, k)}`);
    const filter = `${opening(app)}+clear-query+enable-search+change-prompt(/ )+change-ghost(filter this list)+change-input-label( Filter )`;
    // gg: a second g within a second goes to the top (the first's time kept in a file); G: the bottom
    const gg = `g:transform:f=${quote(join(dir, "g"))}; n=$(date +%s%3N); `
      + `if [ -f "$f" ] && [ $((n - $(cat "$f"))) -lt 1000 ]; then rm -f "$f"; echo first; else echo $n > "$f"; fi`;
    binds.push("Q:abort", "j:down", "k:up", gg, "G:last", `i:${filter}`, `/:${filter}`);
    // fzf inline (not quite full height): a full-screen fzf switches to the shell's screen for every box or
    // picker, which flashes; inline, those get a blank screen of their own and the list stays where it is
    Bun.spawnSync(["fzf", "--height=99%", "--ansi", "--exact", "--reverse", "--no-sort", "--sync", "--read0", "--delimiter=\t", "--with-nth=2..",
      "--no-input", "--info=inline-right", `--margin=1,${margin(columns())}`, "--gap=1", "--gap-line=┈",
      "--pointer=▌", "--gutter= ", "--highlight-line", "--prompt=/ ", `--header=${header(app, s)}`,
      `--footer=${footer(app, s)}`, "--footer-border=top", `--color=${colors()}`,
      "--input-border=rounded", `--listen-unsafe=${join(dir, "fzf.sock")}`,  // (a private folder: the background's redraws)
      "--bind", `start:execute-silent(cat ${quote(join(dir, "pics"))} > /dev/tty)${startKey ? "+" + action(app, startKey) : ""}`, ...binds.flatMap((b) => ["--bind", b])],
    { stdin: Buffer.from(rows), stderr: "inherit", env: { ...process.env, FZF_DEFAULT_OPTS: "", SHELL: "/bin/bash" } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
