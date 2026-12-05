// YouTube's own API (InnerTube) and RSS, and the video lists and downloads: shared by youtube and sports.
import * as m from "./media.ts";
import { cache, first, firefoxCookies, json, request, uniq, walk } from "./media.ts";
// cookies: "firefox" signs video details in with your Firefox login (read each run, never stored), so bot checks pass; "": none
// exact: how many of a channel's newest videos get details (exact date) and pictures; the rest show as listed
export const config = { cookies: process.env.YOUTUBE_COOKIES ?? "firefox", feedMinutes: 10, exact: 100 };
export type Video = { id: string; title: string; channel: string; channelId: string; date: string; views: number; seconds: number;
  adult?: boolean };  // adult: age-restricted (yt-dlp can't get it without a signed-in account)
export type Channel = { id: string; name: string; handle: string; subs: string; videos: string; avatar: string };
const client = (clientName: string, clientVersion: string, hl = "en") => ({ client: { clientName, clientVersion, hl, gl: "US" } });
const WEB = client("WEB", "2.20251201.00.00"), MWEB = client("MWEB", "2.20251201.01.00");
const VIDEOS_ONLY = "EgIQAQ==", CHANNELS_ONLY = "EgIQAg==", VIDEOS_TAB = "EgZ2aWRlb3PyBgQKAjoA";
function login() {  // your Firefox login, signed the way YouTube's website signs it
  const c = config.cookies === "firefox" ? firefoxCookies("youtube.com") : {};
  const sid = c.SAPISID || c["__Secure-3PAPISID"];
  if (!sid) return {};
  const origin = "https://www.youtube.com", ts = Math.floor(Date.now() / 1000);
  const hash = new Bun.CryptoHasher("sha1").update(`${ts} ${sid} ${origin}`).digest("hex");
  // (not YouTube's ST- page-state cookies: they pile up in Firefox, ~100 KB, and the request is refused, 413)
  return { Cookie: Object.entries(c).filter(([k]) => !k.startsWith("ST-")).map(([k, v]) => `${k}=${v}`).join("; "), Authorization: `SAPISIDHASH ${ts}_${hash}`,
    "X-Origin": origin, Origin: origin, "X-Goog-AuthUser": "0" };
}
// signed: only the video details (the requests YouTube bot-checks), so your searches don't go into your YouTube history
const api = (endpoint: string, body: object, context = WEB, signed = false) =>
  json(`https://www.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, { method: "POST",
    headers: { "Content-Type": "application/json", ...(signed ? login() : {}) }, body: JSON.stringify({ context, ...body }) });
const text = (o: any): string => o?.simpleText ?? (o?.runs ?? []).map((r: any) => r.text).join("");
const videoIds = (o: any): string[] => uniq([
  ...[...walk(o, "lockupViewModel")].filter((l) => String(l.contentType).endsWith("VIDEO")).map((l) => l.contentId),
  ...[...walk(o, "videoRenderer"), ...walk(o, "videoWithContextRenderer")].map((v) => v.videoId)].filter(Boolean));
export const searchVideos = async (q: string, n: number) => videoIds(await api("search", { query: q, params: VIDEOS_ONLY }, MWEB)).slice(0, n);
export const searchChannels = async (q: string, n: number): Promise<string[]> =>
  uniq([...walk(await api("search", { query: q, params: CHANNELS_ONLY }), "channelRenderer")].map((c) => c.channelId).filter(Boolean)).slice(0, n);
export async function related(id: string) {  // the "up next" list: one request, however many it has
  const d = await api("next", { videoId: id });
  return videoIds(first(d, "secondaryResults") ?? d).filter((v) => v !== id);
}
export type Upload = { id: string; title: string; age: number; views: number; seconds: number };  // age: seconds, roughly ("3 days ago")
const AGO: Record<string, number> = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };
const said = new Map<string, [RegExp, number][]>();  // "3 days ago", "hace 3 días"…: in hl, as Intl writes it
const age = (t: string, hl: string) => {
  if (!said.has(hl)) said.set(hl, Object.entries(AGO).flatMap(([unit, s]) => [1, 2].map((n): [RegExp, number] =>
    [new RegExp(new Intl.RelativeTimeFormat(hl).format(-n, unit as Intl.RelativeTimeFormatUnit).split(String(n)).map(m.escapeRe).join("(\\d+)")), s])));
  for (const [re, s] of said.get(hl)!) { const x = t.match(re); if (x) return +x[1] * s; }
  return 0;
};
export const ago = (t: number) => {  // about 3 weeks ago
  const s = Math.max(Date.now() / 1000 - t, 1), [unit, n] = Object.entries(AGO).findLast(([, n]) => s >= n)!;
  return "about " + new Intl.RelativeTimeFormat("en").format(-Math.floor(s / n), unit as Intl.RelativeTimeFormatUnit);
};
const count = (t: string) => {  // "4.7M views" -> 4700000
  const x = t.replace(/,/g, "").match(/([\d.]+)\s*([KMB]?)\s*views?/i);
  return x ? Math.round(+x[1] * ({ K: 1e3, M: 1e6, B: 1e9 }[x[2].toUpperCase()] ?? 1)) : 0;
};
// One video of a channel's list (a lockupViewModel). Views and age are found by what they say, wherever they are
// (YouTube adds rows, e.g. a "Fundraiser" badge); the length is the badge on the picture, 27:51
export function toUpload(l: any, hl = "en"): Upload {
  const md = l.metadata?.lockupMetadataViewModel, parts: string[] = (md?.metadata?.contentMetadataViewModel?.metadataRows ?? [])
    .flatMap((r: any) => r.metadataParts ?? []).map((p: any) => String(p.text?.content ?? ""));
  const length = [...walk(l.contentImage, "text")].find((t) => /^\d+(:\d\d)+$/.test(String(t))) ?? "";
  return { id: l.contentId, title: md?.title?.content ?? "", age: parts.map((t) => age(t, hl)).find(Boolean) ?? 0, views: parts.map(count).find(Boolean) ?? 0,
    seconds: String(length).split(":").reduce((a: number, b: string) => a * 60 + +b, 0) };
}
export function uploadsFrom(d: any, hl = "en") {  // a page of a channel's videos (first or next), as YouTube sends it
  const items = first(d, "richGridRenderer")?.contents ?? first(d, "appendContinuationItemsAction")?.continuationItems ?? [];
  return { ids: videoIds(items) as string[], token: first(items.at(-1)?.continuationItemRenderer, "token") as string | undefined,
    // (no age and no length: live now or upcoming, not uploads yet; they'd take the time the list was fetched)
    items: [...walk(items, "lockupViewModel")].filter((l) => String(l.contentType).endsWith("VIDEO")).map((l) => toUpload(l, hl)).filter((u) => u.age || u.seconds) };
}
export async function uploads(cid: string, token?: string, hl = "en") {  // a channel's videos, ~30 at a time, newest first (kept 10 minutes);
  const key = `up4:${cid}:${hl}:${token ? Bun.hash(token) : ""}`, hit = cache.get(key, 600);
  if (hit) return hit as { ids: string[]; items: Upload[]; token?: string };
  // titles in hl (YouTube translates the others: ask in the channel's own language for its original titles)
  const r = uploadsFrom(await api("browse", token ? { continuation: token } : { browseId: cid, params: VIDEOS_TAB }, client("WEB", WEB.client.clientVersion, hl)), hl);
  cache.put(key, r);
  return r;
}
// A channel's whole list of uploads, newest first (t: roughly when, from "3 weeks ago"), kept. Each page needs the one
// before (its token), so they come one at a time; `page` runs after each and stops it by returning false. Later
// visits fetch the newest page and add what's above the videos already listed.
export type Listed = { id: string; title: string; t: number; views: number; seconds: number };
type Listing = { items: Listed[]; token?: string; done?: boolean };
export const listed = (cid: string): Listed[] => cache.get(`all:${cid}`)?.items ?? [];
export const listedIds = (cid: string) => listed(cid).map((x) => x.id);
// [id, time] of every video known from a channel (for Latest): the listed ones (rough, "3 weeks ago"), the exact day
// where its details are kept (the newest config.exact), the 15 newest' exact times from its feed
export async function times(cid: string, stale = false) {
  const l = listed(cid), details = cache.many(l.slice(0, config.exact).map((x) => `v:${x.id}`));
  return [...new Map([...l.map((x): [string, number] => {
    const day = details.get(`v:${x.id}`)?.date;
    return [x.id, day ? Date.parse(`${day}T12:00:00Z`) / 1000 : x.t];
  }), ...await rss(cid, stale)])];
}
export async function listing(cid: string, page?: () => Promise<boolean>) {
  const k = `all:${cid}`, old: Listing = cache.get(k) ?? { items: [] }, now = Date.now() / 1000;
  const add = (items: Listed[], us: Upload[]) => {
    const seen = new Set(items.map((x) => x.id));
    return [...items, ...us.filter((u) => !seen.has(u.id)).map((u) => ({ id: u.id, title: u.title, t: u.age ? now - u.age : Infinity, views: u.views, seconds: u.seconds }))];
  };
  // newest first, so none is newer than the one above it (those with no age, e.g. members-only, get its time)
  const order = (l: Listing): Listing => ({ ...l, items: l.items.map((x, i, a) => (i && x.t > a[i - 1].t ? (x.t = a[i - 1].t, x) : (x.t === Infinity ? (x.t = now, x) : x))) });
  const top = await uploads(cid).catch(() => undefined);
  if (!top) return;
  // the new ones down to the first already listed (more than a page since the last visit: the next pages too), put
  // above the list; nothing listed yet, or none of it found (its whole list fetched again): the newest page
  const known = new Set(old.items.map((x) => x.id));
  let fresh = top.items, token = top.token, cut = fresh.findIndex((u) => known.has(u.id));
  while (cut < 0 && known.size && token) {
    const r = await uploads(cid, token).catch(() => undefined);
    if (!r) return;  // (unreachable now: the list kept as it was)
    fresh = [...new Map([...fresh, ...r.items].map((u) => [u.id, u])).values()];
    token = r.token, cut = fresh.findIndex((u) => known.has(u.id));
  }
  let l: Listing = cut < 0 ? { items: add([], fresh), token, done: !token } : { ...old, items: [...add([], fresh.slice(0, cut)), ...old.items] };
  cache.put(k, (l = order(l)));
  while (page && !l.done) {
    const r = await uploads(cid, l.token).catch(() => undefined);
    if (!r) break;
    cache.put(k, (l = order({ items: add(l.items, r.items), token: r.token, done: !r.token })));
    if (!(await page())) break;
  }
}
// A channel list shows these as listed (a rough date, no picture): past the first config.exact, and past the first
// page until the background has their details
export function rough(v: m.View) {
  const out = new Map<string, Listed>();
  if (v.cid) listed(v.cid).forEach((x, i) => { if (i >= config.exact || (i >= m.opts.pageSize && !kept(x.id))) out.set(x.id, x); });
  return out;
}
// refresh: every channel's whole list and its newest config.exact's details (and pictures), 3 channels at a time; a
// channel listed before only gets what's new. Progress on stderr; stopped any time, what's done is kept
export async function refreshChannels(chans: { id: string; name: string }[], pictures: boolean) {
  let n = 0;
  for (let i = 0; i < chans.length; i += 3) await Promise.all(chans.slice(i, i + 3).map(async (c) => {
    await growChannel(c.id, pictures, async () => {}, () => true);
    console.error(`[${++n}/${chans.length}] ${c.name}: ${listed(c.id).length} videos`);
  }));
}
// In the background: the rest of a channel's list, then its first config.exact videos' details (and pictures),
// `tick` after each step (the list redrawn), while `still()`
export async function growChannel(cid: string, pictures: boolean, tick: () => Promise<void>, still: () => boolean) {
  await listing(cid, async () => { await tick(); return still(); });
  const todo = listedIds(cid).slice(0, config.exact).filter((id) => !kept(id));
  for (let i = 0; i < todo.length && still(); i += 10) {
    await Promise.all(todo.slice(i, i + 10).map(async (id) => {  // (the picture first: a video with details has its picture)
      if (pictures && m.picturesOn()) await m.picture(await thumbnail(id), THUMB_COLS, ROWS);
      await videos([id]);
    }));
    await tick();
  }
}
// Details, with the exact upload date: from the player (signed in, else signed out), else from
// the watch page; cached, so each video is asked about once.
const kept = (id: string): Video | undefined => { const v = cache.get(`v:${id}`); return v && "seconds" in v ? v : undefined; };  // (older ones lack the length)
export async function videos(ids: string[]) {
  const out: Record<string, Video> = {};
  await Promise.all(ids.map(async (id) => { out[id] = kept(id) ?? (await video(id)); }));
  return out;
}
async function video(id: string): Promise<Video> {
  let v: Video | undefined;
  for (const signed of [true, false]) if (!v) try {
    const d = await api("player", { videoId: id }, WEB, signed);
    const vd = d.videoDetails ?? {}, mf = d.microformat?.playerMicroformatRenderer ?? {}, date = (mf.publishDate ?? mf.uploadDate ?? "").slice(0, 10);
    const adult = d.playabilityStatus?.status === "LOGIN_REQUIRED" && /\bage\b/i.test(d.playabilityStatus?.reason ?? "");  // "Sign in to confirm your age"
    if (date) v = { id, title: vd.title ?? text(mf.title), channel: vd.author ?? "", channelId: vd.channelId ?? "", date, views: +(vd.viewCount ?? 0),
      seconds: +(vd.lengthSeconds ?? 0), ...(adult && { adult }) };
  } catch {}
  if (!v) try {
    const d = await api("next", { videoId: id }, WEB, true);
    const p = first(d, "videoPrimaryInfoRenderer") ?? {}, owner = first(d, "videoOwnerRenderer") ?? {};
    const day = new Date(text(p.dateText).match(/[A-Z][a-z]{2} \d{1,2}, \d{4}/)?.[0] ?? "");  // "Premiered Sep 23, 2023"
    if (+day) v = { id, title: text(p.title), channel: text(owner.title), channelId: first(owner, "browseId") ?? "",
      date: day.toLocaleDateString("sv"), views: +text(first(p, "videoViewCountRenderer")?.viewCount).replace(/\D/g, ""), seconds: 0 };
  } catch {}
  if (v) cache.put(`v:${id}`, v);
  return v ?? { id, title: `(details unavailable: ${id})`, channel: "", channelId: "", date: "", views: 0, seconds: 0 };
}
export async function description(id: string): Promise<string> {  // a video's description; cached
  const hit = cache.get(`d:${id}`);
  if (hit !== undefined) return hit;
  const d = await api("player", { videoId: id }, WEB, true).catch(() => ({})), t = d.videoDetails?.shortDescription;
  if (typeof t === "string") cache.put(`d:${id}`, t);
  return t ?? "";
}
export async function channel(id: string): Promise<Channel> {  // name, @handle, counts, picture; cached
  const hit = cache.get(`c:${id}`);
  if (hit) return hit;
  try {
    const d = await api("browse", { browseId: id }), md = d.metadata?.channelMetadataRenderer ?? {}, hdr = JSON.stringify(d.header ?? {});
    const grab = (re: RegExp) => hdr.match(re)?.[1] ?? "";
    const c = { id, name: md.title ?? id, subs: grab(/"content":"([^"]*?) subscribers?"/), videos: grab(/"content":"([^"]*?) videos?"/),
      handle: decodeURIComponent(md.vanityChannelUrl ?? "").match(/\/(@[^/]+)$/)?.[1] ?? grab(/"content":"(@[^"\s]+)"/),
      avatar: (md.avatar?.thumbnails?.[0]?.url ?? "").replace(/=s\d+/, "=s128") };
    cache.put(`c:${id}`, c);
    return c;
  } catch { return { id, name: id, handle: "", subs: "", videos: "", avatar: "" }; }
}
export async function resolve(handle: string): Promise<string> {  // @handle -> channel id (kept)
  if (handle.startsWith("UC")) return handle;
  const hit = cache.get(`h:${handle}`);
  if (hit) return hit;
  let url: string | undefined = `https://www.youtube.com/${handle}`;
  for (let i = 0; i < 2 && url; i++) {  // older handles point to a legacy address first
    const d = await api("navigation/resolve_url", { url }).catch(() => ({}));
    const cid = [...walk(d, "browseId")].find((b) => String(b).startsWith("UC"));
    if (cid) { cache.put(`h:${handle}`, cid); return cid; }
    url = first(d, "urlEndpoint")?.url;
  }
  return "";
}
// A channel's 15 newest regular videos (no shorts or live streams), [id, time]
export async function rss(cid: string, stale = false): Promise<[string, number][]> {  // stale: the cached one, however old
  const hit = cache.get(`rss:${cid}`, stale ? Infinity : config.feedMinutes * 60);
  if (hit) return hit;
  const r = await request(`https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${cid.slice(2)}`).catch(() => undefined);
  if (!r || (!r.ok && r.status !== 404)) return [];  // unreachable now: not cached
  const items = r.ok ? [...(await r.text()).matchAll(/<yt:videoId>([\w-]+)<\/yt:videoId>[\s\S]*?<published>([^<]+)</g)]
    .map((m) => [m[1], Date.parse(m[2]) / 1000] as [string, number]) : [];
  cache.put(`rss:${cid}`, items);
  return items;
}

// ------------------------------------------------------------ video lists ---
// 4-line entries: thumbnail, title (▶/♪ when marked), a line under it (the channel by default), exact date, views
const ROWS = 4, THUMB_COLS = 14;
type Look = { title?: (x: Video, cols: number) => string; under?: (x: Video) => string; length?: boolean;  // length: beside the views
  picture?: (id: string) => Promise<string>;  // the thumbnail file to show ("": none)
  rough?: Map<string, Listed> };              // these as listed: no details asked for, a rough date, no picture
export async function videoEntries(ids: string[], s: m.State, look: Look = {}): Promise<m.Entry[]> {
  const rough = look.rough ?? new Map<string, Listed>(), vids = await videos(ids.filter((id) => !rough.has(id)));
  const marks = new Map(s.marks), w = m.textWidth(THUMB_COLS), muted = (t: string) => m.paint("muted", t), pad = m.picturesOn() ? " ".repeat(THUMB_COLS + 2) : "";
  return Promise.all(ids.map(async (id) => {
    const r = rough.get(id), x: Video = r ? { id, title: r.title, channel: "", channelId: "", date: "", views: r.views, seconds: r.seconds } : vids[id], sym = ({ V: `${m.paint("accent", "▶")} `, A: `${m.paint("accent", "♪")} ` } as Record<string, string>)[marks.get(id) ?? ""] ?? "";
    const under = look.under ? look.under(x) : x.channel, title = look.title ?? ((x, cols) => m.fit(x.title, cols));
    const adult = x.adult ? `${m.C.red}${m.C.bold}18+${m.C.reset} ` : "";  // (age-restricted: won't download without signing in)
    return { id, picCols: THUMB_COLS, pic: r ? undefined : await (async (f) => (f ? m.picture(f, THUMB_COLS, ROWS) : undefined))(await (look.picture ?? thumbnail)(id)), lines: [
      `${sym}${adult}${m.C.bold}${title(x, w - (sym ? 2 : 0) - (adult ? 4 : 0))}${m.C.reset}`, ...(under ? [muted(m.fit(under, w))] : []),
      muted(`\uf073 ${r ? ago(r.t) : m.longDate(x.date)}`), muted(`\uf06e ${m.human(x.views) || "–"}` + (look.length && x.seconds ? `     \uf017 ${minutes(x.seconds)}` : ""))]
      .map((l) => (r ? pad + l : l)) };
  }));
}
export const minutes = (seconds: number) => `${Math.max(1, Math.round(seconds / 60))}m`;  // 12m
export const thumbnail = (id: string) => m.image(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, `${id}.jpg`);
export const url = (id: string) => (id.startsWith("UC") ? `https://www.youtube.com/channel/${id}` : `https://www.youtube.com/watch?v=${id}`);
export const copied = (s: m.State, text: string) => void (s.notice = m.copy(text) ? `copied ${text}` : "no clipboard program (wl-copy or xclip)");

// -------------------------------------------------------------- downloads ---
// the marked videos (or the highlighted one), in a box; downloaded ones are unmarked.
// dir: where each goes; cmd: the command per kind (V video, A audio) and video, the URL added
// YouTube's token provider for yt-dlp (its bgutil plugin asks it), a podman container: started before
// downloads if it isn't running (made the first time); nothing without podman
export const POT = ["sh", "-c", "command -v podman >/dev/null || exit 0; podman ps --format '{{.Names}}' | grep -qx pot-provider && exit 0; "
  + "podman start pot-provider || podman run -d --name pot-provider --restart unless-stopped -p 4416:4416 docker.io/brainicism/bgutil-ytdlp-pot-provider:latest"];
export const command = (custom: string, fishAlias: string) =>
  custom.trim() ? custom.trim().split(/\s+/) : ["fish", "-c", `${fishAlias} $argv`, "--"];
export async function download(s: m.State, id: string, dir: (id: string, kind: string) => string, cmd: (kind: string, id: string) => string[]) {
  const marks: m.Mark[] = s.marks.length ? s.marks : id ? [[id, "V"]] : [];
  if (!marks.length) return;
  const vids = await videos(marks.map((x) => x[0])), groups = new Map<string, m.Mark[]>(), preview: string[] = [];
  for (const mk of marks) { const k = `${mk[1] === "V" ? "Video" : "Audio only"} → ${m.tilde(dir(...mk))}`; groups.set(k, [...(groups.get(k) ?? []), mk]); }
  for (const [k, g] of groups) preview.push(k, ...g.map(([v]) => `  [${vids[v].date}] ${vids[v].title} · ${vids[v].channel}`), "");
  const done = await m.jobsBox("Download", preview, "download", m.markSummary(marks),
    marks.map(([v, kind]) => ({ id: v, label: vids[v].title, cwd: dir(v, kind), cmd: [...cmd(kind, v), url(v)] })), POT);
  s.marks = s.marks.filter((x) => !done.some((j) => j.id === x[0]));
}
