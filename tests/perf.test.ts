// PERF=1 bun test: how long the key actions take on your real caches, as a key press does them: a fresh helper
// process (Bun's start included) given a list's saved state, timed until it answers fzf. Five runs each; the average
// and the slowest are printed. Skipped without PERF=1 (it depends on this machine and its caches, read only).
// Pictures are off (TERM=dumb: nothing is drawn on your terminal), so a page's pictures (~20 ms) aren't counted.
//
// If one fails: run it again with the machine idle (a refresh or a build running doubles these). Still over budget:
// cache/<app>/slow.log shows where the time goes for the same actions in real use (requests, pictures, cache reads);
// compare with the numbers printed here. A budget is about twice what it took on 2026-12-05: raise it only on purpose.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as m from "../lib/media.ts";

const perf = test.skipIf(!process.env.PERF), dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// times `key` on the view, `runs` times (after one run that builds the view from the cache)
function keyPress(app: string, v: object, key: string, runs = 5) {
  const dir = mkdtempSync(join(tmpdir(), `perf-${app}-`)), grow = (v as { grow?: string }).grow;
  dirs.push(dir);
  writeFileSync(join(dir, "state.json"), JSON.stringify({ stack: [v], marks: [], sent: [], growing: grow }));  // (growing: no background run)
  const press = (k: string) => {
    const t0 = performance.now(), r = Bun.spawnSync([join(m.ROOT, "bin", app), "__key", k, "", "1", ""],
      { env: { ...process.env, MEDIA_STATE: dir, TERM: "dumb", MEDIA_TEST: "1" }, stdout: "pipe", stderr: "pipe" });
    expect(r.stdout.toString()).toContain("reload-sync");  // (it answered with a list, not an error)
    return performance.now() - t0;
  };
  press("refresh");
  const ms = Array.from({ length: runs }, () => press(key)), avg = ms.reduce((a, b) => a + b) / runs, worst = Math.max(...ms);
  console.log(`${app.padEnd(9)} ${key.padEnd(8)} average ${avg.toFixed(0).padStart(4)} ms, slowest ${worst.toFixed(0).padStart(4)} ms`);
  return avg;
}

// FAILS → every key press in Latest is slow (it redraws the page: 25 videos' details from the cache, the header).
perf("youtube Latest: a key press that redraws the page", () => {
  expect(keyPress("youtube", { kind: "latest", title: "Latest", ids: [], page: 0, paged: true, genres: [], grow: "latest:" }, "redraw")).toBeLessThan(400);
}, 60000);

// FAILS → opening Latest and its redraw after the feeds refresh are slow (every subscription's list read and sorted:
// listed() and times() in lib/youtube.ts; the exact dates in one query, cache.many).
perf("youtube Latest: the whole list rebuilt from the cache (199 channels, ~146,000 videos)", () => {
  expect(keyPress("youtube", { kind: "latest", title: "Latest", ids: [], page: 0, paged: true, genres: [], grow: "latest:" }, "refresh")).toBeLessThan(1000);
}, 60000);

// FAILS → turning pages in Latest is slow (the next page's details, or a page wait on the cache).
perf("youtube Latest: the next page", () => {
  expect(keyPress("youtube", { kind: "latest", title: "Latest", ids: [], page: 0, paged: true, genres: [], grow: "latest:" }, "l")).toBeLessThan(500);
}, 60000);

// FAILS → a feed's page in articles is slow (its articles ordered, and which are saved: the address at the top of
// every saved file read, sourcesIn in bin/articles).
perf("articles: a feed with many saved articles (Raptitude)", () => {
  expect(keyPress("articles", { kind: "feed", title: "", ids: [], page: 0, url: "https://www.raptitude.com/feed/", grow: "feed:https://www.raptitude.com/feed/",
    blog: "Raptitude", sort: "date", rev: false }, "redraw")).toBeLessThan(500);
}, 60000);
