// go test (in src/readmd): highlights found in the text, narrow and empty pages, and a key press on a long article
// with many highlights under a frame (16 ms). go test -bench . -benchtime 200x: the same as a benchmark.
// Offline; the clippings file is a temporary one (READ_HIGHLIGHTS isn't read: `highlights` is set directly).
//
// If one fails: the table row's name says which case. A highlight not found → paintAll (the text joined to one line,
// near its Location first); found in the wrong place → the Location sum ((n-2)*150) or index's plain text changed. Slow
// → drawCells (it asks marked() for every cell: with many highlights, look there first) or handle.
package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// a reader of md (its title "T", author "A"), laid out at width columns, with clippings (each a highlight's text,
// at an optional Location) in a temporary clippings file
func open(t testing.TB, md string, width int, clips ...string) *reader {
	highlights = filepath.Join(t.TempDir(), "clippings.txt")
	var b strings.Builder
	for _, c := range clips {
		loc, text, ok := strings.Cut(c, "|")
		if !ok {
			loc, text = "1", c
		}
		fmt.Fprintf(&b, "T (A)\n- Your Highlight on Location %s | Added on Monday, January 5, 2026 1:00:00 PM\n\n%s\n%s\n", loc, text, sep)
	}
	if err := os.WriteFile(highlights, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	r := &reader{file: "T.md", out: bufio.NewWriter(io.Discard), cols: width + 4, rows: 40, width: width, cw: 9, ch: 18}
	r.md = r.prepare(r.meta("---\ntitle: T\nauthor: A\n---\n" + md))
	r.layout()
	r.paintAll()
	return r
}

func TestHighlightsFound(t *testing.T) {
	long := strings.Repeat("filler words here. ", 40) // (~760 characters: Location 1 and 7 are far apart)
	for _, c := range []struct {
		name, md string
		clips    []string
		want     []string // the text each mark covers, in the plain text
	}{
		{"plain", "The quick brown fox jumps.", []string{"brown fox"}, []string{"brown fox"}},
		{"across bold and italic", "Some **bold words** and _slanted_ ones.", []string{"bold words and slanted"}, []string{"bold words and slanted"}},
		{"across wrapped lines", strings.Repeat("alpha beta gamma delta ", 8), []string{"gamma delta alpha beta gamma delta alpha"},
			[]string{"gamma delta alpha beta gamma delta alpha"}},
		{"newlines in the clipping", "One two three four.", []string{"two\nthree"}, []string{"two three"}},
		{"a link's text", "See [the docs](https://x.com) now.", []string{"the docs now"}, []string{"the docs now"}},
		{"stale: the text changed since", "Nothing like it here.", []string{"a sentence that was edited away"}, nil},
		{"the same phrase twice: both clippings, both places", "same words. " + long + "same words.", []string{"1|same words", "6|same words"},
			[]string{"same words", "same words"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := open(t, c.md, 60, c.clips...)
			var got []string
			for _, m := range r.marks {
				got = append(got, r.plain[m.from:m.to])
			}
			if fmt.Sprint(got) != fmt.Sprint(c.want) {
				t.Fatalf("marks %q, want %q (plain: %.120q)", got, c.want, r.plain)
			}
		})
	}
}

func TestDuplicatePhraseUsesLocation(t *testing.T) {
	long := strings.Repeat("filler words here. ", 40)
	r := open(t, "same words. "+long+"same words.", 60, "7|same words")
	if len(r.marks) != 1 || r.marks[0].from < 600 {
		t.Fatalf("the Location 7 clipping marked at %v: want the second one (past 600)", r.marks)
	}
}

func TestNarrowAndEmptyPages(t *testing.T) {
	md := "# A heading that is long\n\nSome text with words to wrap, and `code` and **bold**.\n\n> a quote\n\n- an item\n- another one here"
	for _, c := range []struct {
		name  string
		md    string
		width int
	}{
		{"narrow (20, the least)", md, 20}, {"narrow (30)", md, 30}, {"narrow (39)", md, 39},
		{"empty file", "", 40}, {"only spaces and blank lines", "  \n\n   \n", 40}, {"only front matter", "", 20},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := open(t, c.md, c.width, "text with")
			for i, l := range r.lines {
				w := 0
				for _, cl := range l.cells {
					w += cl.w
				}
				if w > c.width {
					t.Errorf("line %d is %d columns, over %d: %q", i, w, c.width, plainOf(l.cells))
				}
			}
			for _, k := range []string{"v", "j", "l", "w", "v", "e", "G", "g", "k", "\r", "\x1b", "\x1b"} { // (no panic, anywhere)
				r.handle(k)
				r.draw()
			}
		})
	}
}

// ~10,000 words, 500 highlights saved (each a phrase somewhere in it)
func article(t testing.TB) *reader {
	words := strings.Fields("the reader moves through long articles while highlights stay where they were saved and nothing slows down")
	var md strings.Builder
	var clips []string
	for p := range 500 {
		var para []string
		for i := range 20 {
			para = append(para, fmt.Sprintf("%s%d", words[(p+i)%len(words)], p))
		}
		md.WriteString(strings.Join(para, " ") + ".\n\n")
		clips = append(clips, strings.Join(para[5:9], " ")) // (unique: each word carries its paragraph's number)
	}
	return open(t, md.String(), 80, clips...)
}

// A key press in visual mode (move, extend the selection, redraw) under a frame at 60 fps, on average
func TestKeyPressUnderAFrame(t *testing.T) {
	r := article(t)
	if len(r.marks) != 500 {
		t.Fatalf("%d of 500 highlights found", len(r.marks))
	}
	r.handle("v")
	r.handle("v")
	keys := []string{"l", "w", "j", "e", "b", "k", "j", "w"}
	start := time.Now()
	for i := range 400 {
		r.handle(keys[i%len(keys)])
		r.draw()
	}
	if avg := time.Since(start) / 400; avg > 16*time.Millisecond {
		t.Fatalf("a key press takes %v on average: over a frame (16 ms)", avg)
	} else {
		t.Logf("a key press: %v on average (10,000 words, 500 highlights)", avg)
	}
}

func BenchmarkVisualKeyPress(b *testing.B) {
	r := article(b)
	r.handle("v")
	r.handle("v")
	b.ResetTimer()
	for i := range b.N {
		r.handle([]string{"l", "w", "j", "e", "b", "k"}[i%6])
		r.draw()
	}
}

// FAILS → saving a highlight loses the ones already saved, or leaves a .part file: highlight() (written whole, renamed)
func TestHighlightSavedWhole(t *testing.T) {
	r := open(t, "The quick brown fox jumps over the lazy dog.", 60, "quick brown")
	i := strings.Index(r.plain, "lazy dog")
	r.highlight(i, i+len("lazy dog"))
	es := entries()
	if len(es) != 2 || es[0].text != "quick brown" || es[1].text != "lazy dog" {
		t.Fatalf("clippings now %+v: want the old one, then the new one", es)
	}
	if _, err := os.Stat(highlights + ".part"); err == nil {
		t.Fatal("a .part file was left behind")
	}
}
