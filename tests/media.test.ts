// bun test (in this folder): the parsing and file writing that has broken before or loses data when it does.
// Offline: temporary folders, and a cache of its own (cache/test-*/, deleted after).
//
// If one fails: these use no network, so YouTube or a feed changing can't fail them; a failure means our code
// changed. Look first at the last edit to the function the test names, and run just that test while fixing it:
// bun test -t "<a word from its name>". Don't change a test's expected result to make it pass unless the behaviour
// it describes is really meant to change (then say so in the README too).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as m from "../lib/media.ts";
import * as yt from "../lib/youtube.ts";

m.opts.name = `test-${process.pid}`;
const tmp = mkdtempSync(join(tmpdir(), "media-test-"));
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); rmSync(m.cacheDir(), { recursive: true, force: true }); });

// a video as YouTube's channel list gives it; rows: its metadata rows, in YouTube's order
const lockup = (id: string, rows: object[]) => ({ contentId: id, contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
  contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBadgeViewModel: { text: "17:57" } }] } },
  metadata: { lockupMetadataViewModel: { title: { content: `Video ${id}` }, metadata: { contentMetadataViewModel: { metadataRows: rows } } } } });
const parts = (...t: string[]) => ({ metadataParts: t.map((content) => ({ text: { content } })) });

// FAILS → Latest and channel pages get wrong dates (videos with no age take the time the list was fetched and jump
// to the top of Latest, as More Perfect Union's did). Function: toUpload in lib/youtube.ts.
// - age wrong: check age() still matches "2 days ago" for hl "en" (it builds its patterns from Intl.RelativeTimeFormat).
// - views wrong: check count() ("637K views").
// - both 0: toUpload no longer finds the metadataParts, i.e. it's reading rows by position again.
// - seconds wrong: the length badge ("17:57") on the picture isn't found under contentImage.
// If YouTube really changed its layout (the app shows wrong dates but this passes), save a channel's page:
//   curl -s 'https://www.youtube.com/youtubei/v1/browse' -H 'Content-Type: application/json' -o page.json -d '{"context":
//   {"client":{"clientName":"WEB","clientVersion":"2.20251201.00.00","hl":"en"}},"browseId":"UC…","params":"EgZ2aWRlb3PyBgQKAjoA"}'
// look at a lockupViewModel in it, change lockup() below to that shape first, see this fail, then fix toUpload.
test("a video's views and age are read wherever its row is (a Fundraiser badge row after it)", () => {
  const u = yt.toUpload(lockup("a", [parts("637K views", "2 days ago"), { badges: [{ badgeViewModel: { badgeText: "Fundraiser" } }] }]));
  expect(u).toEqual({ id: "a", title: "Video a", age: 2 * 86400, views: 637000, seconds: 17 * 60 + 57 });
  expect(yt.toUpload(lockup("b", [parts("1 month ago")])).age).toBe(2592000);  // no views: the age still read
});

// FAILS → subscribing or unsubscribing could put a line in the wrong section or mis-sort your subscription files
// (data/youtube.txt, podcasts.txt, articles.txt). Don't subscribe from the apps until it passes again.
// Functions: addLine and writeSubs in lib/media.ts.
// - "Mid" under [discover]: addLine isn't inserting above the first [section].
// - order wrong inside a part: the sort key (the `name` field index) or the per-section split in writeSubs.
// - comment or blank line lost: writeSubs' split of a block into its head (comments) and body.
// Your files are untouched by this test (it writes to a temporary folder), but check the real ones with git diff data/.
test("a subscription is added above the [sections], each part sorted on its own, comments on top kept", () => {
  const f = join(tmp, "subs.txt");
  writeFileSync(f, "# my feeds\nZed:::b\nAlpha:::a\n\n[discover]\nOnly:::x\nAlso:::y\n");
  m.writeSubs(f, (l) => m.addLine(l, "Mid:::c"), 0);
  expect(readFileSync(f, "utf8")).toBe("# my feeds\nAlpha:::a\nMid:::c\nZed:::b\n\n[discover]\nAlso:::y\nOnly:::x\n");
});

// FAILS → podcasts downloads an episode you already have again (when the feed's length changed), or skips one
// you don't have. Function: haveFile in lib/media.ts (podcasts' named() uses it).
// - "Part 2" matched: the pattern no longer ends right after the optional " (length)", so a longer title matches.
// - "(1h 05m)" not found: the length part of the pattern lost the "\d+h " hours form (castman's format, length() in
//   bin/podcasts); if podcasts' length format changed, change both together.
// - mp4 found for mp3: the extension isn't part of the pattern any more.
test("an episode you have is found whatever length its name gives", () => {
  const dir = join(tmp, "Show");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  for (const f of ["[2026-07-03] The Internet (50m).mp3", "[2026-07-04] Long One (1h 05m).mp3", "[2026-07-05] Plain.mp3", "[2026-07-03] The Internet, Part 2 (40m).mp3"])
    writeFileSync(join(dir, f), "");
  expect(m.haveFile(dir, "[2026-07-03] The Internet", "mp3")).toBe("[2026-07-03] The Internet (50m)");  // (not Part 2)
  expect(m.haveFile(dir, "[2026-07-04] Long One", "mp3")).toBe("[2026-07-04] Long One (1h 05m)");
  expect(m.haveFile(dir, "[2026-07-05] Plain", "mp3")).toBe("[2026-07-05] Plain");
  expect(m.haveFile(dir, "[2026-07-03] The Internet", "mp4")).toBe("");  // another kind: not had
});

// FAILS → a busy channel's cached video list is thrown away when it posts more than ~30 videos between visits: its
// older videos vanish from Latest and the next refresh fetches the whole list again. Function: listing in lib/youtube.ts.
// - got [A, B, C]: the loop that fetches the next pages until a known video is gone or stops early.
// - D missing or C twice: the pages are joined without dropping repeats, or cut at the wrong place.
// - E, F missing: the new videos replaced the old list instead of being put above it.
// - it hangs or reaches the network: the cache keys changed (up4:<channel>:<hl>:<hash of the page token>); keep the
//   ones put here in step with uploads().
test("more than a page of new videos joins the list kept, not replacing it", async () => {
  const cid = "UCtest", up = (id: string) => ({ id, title: id, age: 3600, views: 1, seconds: 60 });
  m.cache.put(`all:${cid}`, { items: ["E", "F"].map((id, i) => ({ id, title: id, t: 1000 - i, views: 1, seconds: 60 })), done: true });
  m.cache.put(`up4:${cid}:en:`, { ids: [], items: ["A", "B", "C"].map(up), token: "t1" });               // the newest page: all new
  m.cache.put(`up4:${cid}:en:${Bun.hash("t1")}`, { ids: [], items: ["C", "D", "E"].map(up), token: "t2" });  // the next: reaches E
  await yt.listing(cid);
  expect(yt.listedIds(cid)).toEqual(["A", "B", "C", "D", "E", "F"]);
});
