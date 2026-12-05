// bun test: the parsers and writers against hostile input (QA_AGENT.md): ::: lines, subscription writes, sports'
// competitor matching, YouTube's channel page and RSS feeds (real ones recorded in fixtures/, then broken on
// purpose), and the 4-line list cards. Offline; temporary folders and a cache of its own.
//
// If one fails: the test's name says what broke; the table row in the message shows the input. Fix the code, not
// the row, unless the row's expectation was wrong (say why in a comment beside it). A recorded fixture failing while
// its mutations pass means the recording itself is odd: record it again (fixtures/README notes how).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as m from "../lib/media.ts";
import * as yt from "../lib/youtube.ts";

const tmp = mkdtempSync(join(tmpdir(), "parsers-test-")), file = (name: string, text: string) => (writeFileSync(join(tmp, name), text), join(tmp, name));
process.env.SPORTS_SUBSCRIPTIONS = file("sports.txt",
  "Soccer:::La Liga:::@LaLiga:::HIGHLIGHTS|!Women:::{Barcelona, Barça, FC Barcelona},Real Madrid,{Atlético, Atlético de Madrid}:::es\n");
const sports = await import("../bin/sports"), articles = await import("../bin/articles");  // (imported: their startup doesn't run)
Object.assign(m.opts, { name: `test-parsers-${process.pid}`, pictures: false });  // (the apps set their own name: the real caches)
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); rmSync(m.cacheDir(), { recursive: true, force: true }); });

// --------------------------------------------------------------------------------------------- ::: lines ---
// FAILS → a subscription line is misread: a feed, channel or team silently dropped or split wrong. records() in lib/media.ts.
test.each([
  ["plain", "a:::b:::c", ["a", "b", "c"]],
  ["colons inside a field", "Title: Part 2:::https://x.com/a:b", ["Title: Part 2", "https://x.com/a:b"]],
  ["a double colon is not a separator", "a::b:::c", ["a::b", "c"]],
  ["an empty field in the middle", "a::::::c", ["a", "", "c"]],
  ["a trailing separator", "a:::b:::", ["a", "b", ""]],
  ["spaces and tabs around fields", "  a \t:::\t b  ", ["a", "b"]],
  ["CRLF line ending", "a:::b\r", ["a", "b"]],
  ["braces and commas stay in their field", "x:::{Barça, FC Barcelona},Real Madrid", ["x", "{Barça, FC Barcelona},Real Madrid"]],
])("::: line: %s", (_, line, fields) => {
  expect(m.records(file("rec.txt", `${line}\n`))[0].fields).toEqual(fields);
});

test("comments, blank lines and [sections] are not records; CRLF files read like LF", () => {
  const f = file("mixed.txt", "# top\r\n\r\n  # indented\r\na:::1\r\n   \r\n[discover]\r\nb:::2\r\n");
  expect(m.records(f).map((r) => r.fields)).toEqual([["a", "1"]]);
  expect(m.records(f, "discover").map((r) => r.fields)).toEqual([["b", "2"]]);
});

// --------------------------------------------------------------------------------------- writing safely ---
// FAILS → a subscription file can be emptied, half-written or mis-sorted. writeSubs/addLine in lib/media.ts.
describe("writeSubs", () => {
  test("a change that fails leaves the file exactly as it was, with no .part left behind", () => {
    const f = file("subs.txt", "# mine\nb:::B\na:::A\n"), before = readFileSync(f, "utf8");
    expect(() => m.writeSubs(f, () => { throw new Error("boom"); }, 0)).toThrow("boom");
    expect(readFileSync(f, "utf8")).toBe(before);
    expect(existsSync(`${f}.part`)).toBe(false);
  });
  test("a CRLF file comes back LF, sorted, comments kept, nothing lost", () => {
    const f = file("crlf.txt", "# mine\r\nb:::B\r\na:::A\r\n");
    m.writeSubs(f, (l) => m.addLine(l, "c:::C"), 0);
    expect(readFileSync(f, "utf8")).toBe("# mine\na:::A\nb:::B\nc:::C\n");
  });
  test("removing the last line of a part keeps the next [section] intact", () => {
    const f = file("sect.txt", "a:::A\n\n[discover]\nz:::Z\n");
    m.writeSubs(f, (l) => l.filter((x) => x !== "a:::A"), 0);
    expect(m.records(f, "discover").map((r) => r.fields[0])).toEqual(["z"]);
  });
});

// ------------------------------------------------------------------------------------- sports: matching ---
// FAILS → sports lists the wrong highlights for a team (or misses them). matches()/leagues() in bin/sports; the
// competitors' {aliases} are parsed in leagues(); norm() makes matching ignore case, accents and punctuation.
const [liga] = sports.leagues();
test.each([
  ["an alias in braces, shown by its longest name", "HIGHLIGHTS | Barça vs Sevilla", ["FC Barcelona"]],
  ["any case, no accents", "highlights | barca v. sevilla", ["FC Barcelona"]],
  ["both sides named", "HIGHLIGHTS | Real Madrid vs Atlético de Madrid", ["Real Madrid", "Atlético de Madrid"]],
  ["a score as the separator", "HIGHLIGHTS | Real Madrid 2-1 Getafe", ["Real Madrid"]],
  ["part of a word is not the team (Madridista)", "HIGHLIGHTS | Real Madridista fans vs Getafe", undefined],
  ["not a matchup (a compilation)", "HIGHLIGHTS | Barça's best goals of 2026", undefined],
  ["without the title filter", "Barça vs Sevilla", undefined],
  ["a !word in the title", "HIGHLIGHTS | Barça vs Sevilla (Women)", undefined],
  ["a team the league doesn't list", "HIGHLIGHTS | Valencia vs Sevilla", undefined],
])("sports: %s", (_, title, who) => {
  expect(sports.matches(liga, title)).toEqual(who);
});

// ---------------------------------------------------------------------------------- YouTube's channel page ---
// FAILS → wrong or missing dates, views or lengths in Latest and channel pages, or no older pages. uploadsFrom and
// toUpload in lib/youtube.ts. The recording (fixtures/innertube_browse.json) is More Perfect Union's videos tab,
// with the "Fundraiser" badge rows that once broke the dates.
const page = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/innertube_browse.json"), "utf8"));
const lockups = () => structuredClone(page).richGridRenderer.contents as any[];
const firstVideo = (c: any[]) => c.find((x) => x.richItemRenderer).richItemRenderer.content.lockupViewModel;
test("the recorded page: every video has an id, title, age, views and length; the next page's token is found", () => {
  const r = yt.uploadsFrom(page);
  expect(r.items.length).toBe(5);
  for (const u of r.items) expect(u.id).toMatch(/^[\w-]{11}$/), expect(u.title).toBeTruthy(), expect(u.age).toBeGreaterThan(0),
    expect(u.views).toBeGreaterThan(0), expect(u.seconds).toBeGreaterThan(0);
  expect(r.token).toBeTruthy();
});
test.each([
  ["metadata rows missing (a members-only video)", (l: any) => delete l.metadata.lockupMetadataViewModel.metadata, { age: 0, views: 0 }],
  ["the length badge missing", (l: any) => delete l.contentImage, { seconds: 0 }],
  ["an emoji and quotes in the title", (l: any) => (l.metadata.lockupMetadataViewModel.title.content = `"Wow" 🔥 $(rm -rf ~) 'x'`),
    { title: `"Wow" 🔥 $(rm -rf ~) 'x'` }],
])("a changed video: %s", (_, change, expected) => {
  const c = lockups(), l = firstVideo(c);
  change(l);
  expect(yt.toUpload(l)).toMatchObject(expected);
});
test("live and upcoming videos (no age, no length) are left out, not dated 'now'", () => {
  const c = lockups(), l = firstVideo(c);
  delete l.contentImage, (l.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows = [
    { metadataParts: [{ text: { content: "1.2K watching" } }] }]);
  expect(yt.uploadsFrom({ richGridRenderer: { contents: c } }).items.map((u) => u.id)).not.toContain(l.contentId);
});
test("an empty or unexpected page gives no videos and no token, without throwing", () => {
  for (const d of [{}, { richGridRenderer: { contents: [] } }, { onResponseReceivedActions: [{ appendContinuationItemsAction: {} }] }])
    expect(yt.uploadsFrom(d)).toEqual({ ids: [], token: undefined, items: [] });
});

// ------------------------------------------------------------------------------------------- RSS feeds ---
// FAILS → articles lists wrong titles, links or dates, or none. parseFeed in bin/articles (m.tag, m.attr, m.decode
// in lib/media.ts). The recording (fixtures/substack_rss.xml) is a Substack feed, three posts.
const sub = { name: "Alex Danco", title: "Alex Danco's Newsletter", url: "https://danco.substack.com/feed", line: 0 };
const rss = (entry: string) => `<rss><channel><item>${entry}</item></channel></rss>`;
test("the recorded feed: three posts with titles, https links and their dates", () => {
  const items = articles.parseFeed(readFileSync(join(import.meta.dir, "../fixtures/substack_rss.xml"), "utf8"), sub);
  expect(items.length).toBe(3);
  for (const i of items) expect(i.title).toBeTruthy(), expect(i.url).toMatch(/^https:\/\/danco\.substack\.com\/p\//), expect(i.date).toMatch(/^\d{4}-\d\d-\d\d$/);
  expect(items[0].date).toBe("2026-02-25");
});
test.each([
  ["no date anywhere: date unknown, not today", rss("<title>T</title><link>https://a.com/x</link>"), { date: "", t: 0 }],
  ["a relative link: made absolute from the feed", rss("<title>T</title><link>/posts/x</link>"), { url: "https://danco.substack.com/posts/x" }],
  ["entities in the title", rss("<title>Tom &amp; Jerry&#8217;s</title><link>https://a.com/x</link>"), { title: "Tom & Jerry’s" }],
  ["< and > in a title aren't taken for a tag", rss("<title>Why x &lt; y but y &gt; z</title><link>https://a.com/x</link>"), { title: "Why x < y but y > z" }],
  ["CDATA title", rss("<title><![CDATA[A <i>b</i> & c]]></title><link>https://a.com/x</link>"), { title: "A b & c" }],
  ["Atom: the alternate link", `<feed><entry><title>T</title><link rel="alternate" href="https://a.com/y"/><updated>2025-01-02T00:00:00Z</updated></entry></feed>`,
    { url: "https://a.com/y", date: "2025-01-02" }],
  ["JSON Feed", JSON.stringify({ items: [{ url: "https://a.com/z", title: "J", date_published: "2024-05-06T10:00:00Z" }] }), { url: "https://a.com/z", date: "2024-05-06" }],
])("a feed: %s", (_, xml, expected) => {
  expect(articles.parseFeed(xml, sub)[0]).toMatchObject(expected);
});
test("a feed with no link in a post drops that post; broken XML or JSON gives none, without throwing", () => {
  expect(articles.parseFeed(rss("<title>No link</title>"), sub)).toEqual([]);
  for (const bad of ["", "<rss><item><title>x", "{not json", "%PDF-1.4"]) expect(articles.parseFeed(bad, sub)).toEqual([]);
});

// ------------------------------------------------------------------------------------- the list's cards ---
// FAILS → a title breaks the list: a card with too many lines (rows drift), or text that reaches the terminal as
// control codes. fit() in lib/media.ts, videoEntries in lib/youtube.ts.
test.each([
  ["newlines and tabs", "Line one\nline two\tand three"],
  ["an escape sequence (a terminal's clipboard write)", "Title \x1b]52;c;cm0gLXJm\x07 end"],
  ["colour codes", "\x1b[31mRed\x1b[0m title"],
  ["shell text", "$(rm -rf ~) `reboot` 'quoted' \"double\""],
])("a card stays 4 lines and plain: %s", async (_, title) => {
  m.cache.put("v:hostile0001", { id: "hostile0001", title, channel: `Chan\nnel ${title}`, channelId: "UCx", date: "2026-01-02", views: 1234, seconds: 600 });
  const [e] = await yt.videoEntries(["hostile0001"], { stack: [], marks: [], sent: [] }, { picture: async () => "" });
  expect(e.lines.length).toBe(4);
  const text = e.lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");  // (our own colours taken out)
  expect(text).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
  expect(e.lines.join("")).not.toContain("\n");
});

// FAILS → an age-restricted video's card loses its red 18+ (you'd try a download yt-dlp can't do) or grows a line.
// videoEntries in lib/youtube.ts (the flag comes from the player's playabilityStatus: video() there).
test("an age-restricted video's card says 18+ before its title, still 4 lines", async () => {
  m.cache.put("v:agegated001", { id: "agegated001", title: "A long title that has to be cut to fit the card's width", channel: "C",
    channelId: "UCx", date: "2026-01-02", views: 1, seconds: 60, adult: true });
  const [e] = await yt.videoEntries(["agegated001"], { stack: [], marks: [], sent: [] }, { picture: async () => "" });
  expect(e.lines.length).toBe(4);
  expect(e.lines[0]).toContain(`${m.C.red}${m.C.bold}18+`);
  expect(Bun.stringWidth(e.lines[0].replace(/\x1b\[[0-9;]*m/g, ""))).toBeLessThanOrEqual(m.textWidth(14));  // (14: THUMB_COLS in lib/youtube.ts)
});
