// LIVE=1 bun test: does YouTube still send what the apps read? Three requests (a channel's video list, its feed,
// one video's details) to More Perfect Union, whose list once broke the dates (a "Fundraiser" badge row). Skipped
// without LIVE=1, so plain `bun test` stays offline. A cache of its own (cache/test-*/, deleted after).
//
// If one fails: run it again first (YouTube or the network may just be down: then every check fails, often with
// a timeout). Failing again with the network fine means YouTube changed what it sends; the comment above each test
// says where to look. Save the page it got (the curl in media.test.ts), make the offline test there fail on the new
// shape first, then fix the code, and only then this.
import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import * as m from "../lib/media.ts";
import * as yt from "../lib/youtube.ts";

m.opts.name = `test-live-${process.pid}`;
afterAll(() => rmSync(m.cacheDir(), { recursive: true, force: true }));
const live = test.skipIf(!process.env.LIVE), CHANNEL = "UCehBVAPy-bxmnbNARF-_tvA";  // More Perfect Union
const share = <T>(xs: T[], ok: (x: T) => boolean) => xs.filter(ok).length / xs.length;

// FAILS → Latest and channel pages: wrong dates or order (age), no views, no lengths, or no older pages (token).
// - no videos at all: the list moved (uploads: richGridRenderer / lockupViewModel / contentType), or VIDEOS_TAB.
// - few ages or views: the metadata rows changed shape or wording (toUpload, age, count).
// - no lengths: the length badge moved (toUpload's walk of contentImage).
// - no token: the "more" item at the end of the list changed (continuationItemRenderer).
// A few videos without views are normal (YouTube hides some counts), so it asks for most, not all.
live("YouTube's channel list still gives each video an id, title, age, views and length", async () => {
  const page = await yt.uploads(CHANNEL);
  expect(page.items.length).toBeGreaterThanOrEqual(20);
  expect(share(page.items, (u) => /^[\w-]{11}$/.test(u.id) && !!u.title)).toBe(1);
  expect(share(page.items, (u) => u.age > 0)).toBeGreaterThanOrEqual(0.9);
  expect(share(page.items, (u) => u.views > 0)).toBeGreaterThanOrEqual(0.8);
  expect(share(page.items, (u) => u.seconds > 0)).toBeGreaterThanOrEqual(0.9);
  expect(page.token).toBeTruthy();
}, 30000);

// FAILS → Latest's newest videos lose their exact times (feed) or every channel page its exact dates (details).
// - feed empty: the address (rss: feeds/videos.xml?playlist_id=UULF…) or its <yt:videoId>/<published> tags changed.
// - feed times wrong (not recent, not newest first): <published> means something else now.
// - details without a date: the player answer changed (video: microformat publishDate/uploadDate), and the
//   fallback (next: dateText) didn't catch it either.
// - feed and details disagree by more than a day: one of the two is reading another field than the upload date.
live("YouTube's feed and a video's details still give exact dates", async () => {
  const feed = await yt.rss(CHANNEL), now = Date.now() / 1000;
  expect(feed.length).toBeGreaterThanOrEqual(10);
  expect(share(feed, ([id, t]) => /^[\w-]{11}$/.test(id) && t > now - 2 * 365 * 86400 && t <= now + 86400)).toBe(1);
  expect(feed.map(([, t]) => t)).toEqual(feed.map(([, t]) => t).sort((a, b) => b - a));
  const [id, t] = feed[0], v = (await yt.videos([id]))[id];
  expect(v.date).toMatch(/^\d{4}-\d\d-\d\d$/);
  expect(Math.abs(Date.parse(`${v.date}T12:00:00Z`) / 1000 - t)).toBeLessThanOrEqual(1.5 * 86400);
}, 30000);
