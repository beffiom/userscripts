# fixtures

Real responses, recorded once and trimmed, for `tests/parsers.test.ts` (offline).

| File | What | Recorded |
|------|------|----------|
| `innertube_browse.json` | More Perfect Union's videos tab: the `richGridRenderer` of YouTube's `browse` answer, 5 videos (with "Fundraiser" badge rows) and the next page's token | 2026-12-05 |
| `substack_rss.xml` | Alex Danco's Substack feed, its first 3 posts (their text cut) | 2026-12-05 |

Record again when YouTube or Substack change what they send (`LIVE=1 bun test` tells you), then update the tests' expectations to the new shape:

```sh
# YouTube: a channel's videos tab (keep richGridRenderer.contents: a few richItemRenderer videos and the last, continuation, item)
curl -s 'https://www.youtube.com/youtubei/v1/browse' -H 'Content-Type: application/json' -o page.json -d '{"context":{"client":
  {"clientName":"WEB","clientVersion":"2.20251201.00.00","hl":"en"}},"browseId":"UCehBVAPy-bxmnbNARF-_tvA","params":"EgZ2aWRlb3PyBgQKAjoA"}'
# Substack: any feed (keep the channel header and 3 <item>s)
curl -s -A 'Mozilla/5.0' https://danco.substack.com/feed -o feed.xml
```
