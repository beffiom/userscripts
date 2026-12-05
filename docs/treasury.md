# treasury: spec

Status: proposal, not built. Your highlights and book notes, reviewed a few at a time, in the spirit of Readwise's
daily review: passages to reread, not questions to answer.

## What it is

`bin/treasury`, Bun, on `lib/media.ts`. Two Markdown files are the collection; a small file keeps when each item is
next due; a folder holds the covers.

## The collection

Plain Markdown, readable and editable by hand, a heading per book or article, one item per block:

| File | Holds |
|---|---|
| `data/highlights.md` | passages, each a `>` quote |
| `data/book-notes.md` | your own notes on books, each a block of text |
| `data/covers/<book-slug>.jpg` | each book's cover (`.png` too); articles share `share/img/article-cover.png`, a generic one |

```markdown
# <Book title> (<author>)

> <a highlighted passage>

> <another one>

# <Article title> (<author>) · article
...
```

Items are separated by a blank line. An item's identity is a hash of its text and source, so fixing a typo makes it
a new item (its review history starts over), and moving it around the file changes nothing.

## Getting things in

**`treasury add`**, one flow, asked in turn:

1. Highlight or book note (a two-item list).
2. The text (an input box; the clipboard's text filled in when there is some).
3. The title: a list of your books and articles to pick from, or type a new one.
4. For a new title: the author.

It's added under its heading (the files kept sorted by title), then it tells you about the cover:
`Cover: data/covers/the-psychology-of-money.jpg`, or for a book without one,
`No cover yet: save it as data/covers/the-psychology-of-money.jpg (or .png)`.

**Clippings files:** readmd's article highlights (`data/article-clippings.txt`) are read on every run, new ones only;
copied, never moved (readmd paints them from that file). `treasury import FILE` reads any other file in the same
Kindle clippings format, such as KOReader's "My Clippings" export: new ones only, so importing the same file again
after more reading adds just what's new.

**Covers** aren't in clippings files: after an import, it lists the books still without a cover and the file name to
save each one as, the same message `add` gives.

## Reviewing

One item at a time, centred, its title and author under it (book notes marked as yours). Always in sets of 5.

| Review | Draws from |
|---|---|
| **Daily** (`treasury`) | the 10 most due today, as two sets of 5. Then as many more sets of 5 as you like (the next most due) |
| **Random** (`R`) | sets of 5 from everything, as many as you like |
| **By book** (`B`) | pick a book from a list; sets of 5 from it, in the book's order |
| **By author** (`A`) | pick an author; sets of 5 from all their books |

- **Spacing:** an item seen comes back after 7 days, then each interval doubles (14, 28, 56…, at most a year). Any
  review counts, so what you read in a random set isn't in tomorrow's daily one.
- **Keys:** `l`/`→` next, `h`/`←` back, `+` more often (the interval back to 7 days), `-` less often (doubled twice),
  `x` never again (asks first; it stays in the file, only out of reviews), `o` opens the article in readmd when it
  came from one, `e` export this one (below), `q` back.
- State: `data/treasury-review.txt`, `hash:::next date:::interval:::never`, written whole.

## Export as an image

`treasury export` (pick an item with fzf: its text, title, author; type to search), or `e` while reviewing. It makes
a PNG laid out like Readwise's share images (samples in `share/img/`), without Readwise's name or logo:

- 16:9, 1600×900.
- The background: a dark gradient, top-left to bottom-right, from a dark shade of the cover's main colour (so each
  book gets its own, as Readwise does). Articles: a neutral dark grey.
- Left: a thick vertical bar in light text colour beside the passage, the passage in a large serif (Noto Serif),
  left-aligned, wrapped to about 60% of the width. Long passages get a smaller size so the layout keeps its shape.
- Under it, no bar: the title in a sans (Noto Sans), the author smaller under it.
- Right: the cover, tilted a few degrees, running off the right edge and the top and bottom.
- Saved to `~/Pictures/treasury/<title>-<first words>.png` and copied to the clipboard.

Made with ImageMagick (already used by sports), no new tools. (Readwise's fonts, a serif like Literata and the sans
Mulish, aren't installed: Noto Serif and Noto Sans are the closest; installing those two fonts is your call.)

## Commands

`treasury` (the daily review), `treasury add`, `treasury import FILE`, `treasury export`.

## Won't do

Flashcards or questions (repeater does those), streaks or scores, reminders to come back, tags, syncing with Readwise
or Kindle, fetching covers from the web.

## Size

About 400 lines.
