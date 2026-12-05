// readmd — a Markdown article, read like an e-reader: a centred page drawn as glow draws it (glamour), its
// pictures (Ghostty, kitty), a cursor with vim's motions, and highlights saved to a Kindle-style clippings file
// (one file for every article, $READ_HIGHLIGHTS). Build: cd src/readmd && go build -o ../../bin/readmd .
package main

import (
	"bufio"
	"cmp"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/charmbracelet/glamour"
	"github.com/charmbracelet/glamour/ansi"
	"github.com/charmbracelet/glamour/styles"
	"github.com/rivo/uniseg"
	"golang.org/x/sys/unix"
	"golang.org/x/term"
)

// ------------------------------------------------------------------ settings ---
const (
	pageWidth   = 80 // the page's columns (narrower on a small terminal)
	sideMargin  = 0.08 // at least this share of the window either side of the text (a large font: fewer columns, margins kept)
	zoomSteps   = 1    // Ghostty: its font made this many steps larger while reading (ctrl+=, pressed by wtype), reset on quitting; 0: off
	pictureRows = 30 // a picture's most rows
	scrollOff   = 5  // rows kept above and below the cursor
	wheelLines  = 3  // rows a mouse-wheel step scrolls
	selectBg    = "\x1b[48;2;58;58;58m"
	markBg      = "\x1b[48;2;90;51;0m\x1b[38;2;255;255;255m" // a saved highlight
	muted       = "\x1b[38;2;122;122;122m"
	sep         = "=========="
)

var (
	root = func() string {
		p, _ := os.Executable()
		p, _ = filepath.EvalSymlinks(p)
		return filepath.Dir(filepath.Dir(p))
	}()
	highlights = cmp.Or(os.Getenv("READ_HIGHLIGHTS"), filepath.Join(root, "data", "article-clippings.txt"))
	cacheDir   = filepath.Join(root, "cache", "readmd") // every picture as a PNG
)

const help = `readmd — a Markdown article, read like an e-reader (pictures in Ghostty and kitty, not inside tmux)
  readmd FILE.md
  readmd --epub PATH…   articles in one EPUB, oldest first, a chapter each (title, date), named for their blog
                        (PATH: .md files, folders (. is this one) or patterns, * and ?; pandoc; asked twice)
  j/k a line (smooth: gg/G {/} counts, Ctrl-d/u half a page, Ctrl-f/b SPACE a page, Ctrl-e/y, the wheel)
  / and ? search, n/N again (the match shown) · v shows a cursor: j/k h/l w/b/e 0/^/$ (or a search) move it to where a
  selection starts, then v selects (V: whole lines) to wherever it moves: ENTER highlights it (at once), y copies it; or x
  on a highlight deletes it (asked twice) · ESC a step back (the selection, the cursor), then quits · q quits
Highlights: ` + "%s" + ` (Kindle's My Clippings format: Title (Author), Location, Added on)
`

// --------------------------------------------------------------------- model ---
type cell struct {
	ch  string // one grapheme
	w   int    // its columns
	sgr string // its style
	at  int    // where it is in the plain text (−1: a bullet, a quote bar, a collapsed space)
}
type line struct {
	cells []cell
	pic   *picture // one of a picture's rows (row: which)
	row   int
}
type picture struct {
	alt, src, png          string
	id, pw, ph, cols, rows int // pw, ph: its PNG's pixels
	sent                   bool
}
type mark struct { // a highlight: plain[from:to]; text: as the clippings file has it
	from, to int
	text     string
}
type reader struct {
	file, md, title, author string
	pics                    []*picture
	lines                   []line
	plain                   string   // the text without styles, spaces collapsed (highlights and search use it)
	pos                     [][2]int // per byte of plain: its line and cell
	marks                   []mark
	row, col, want, top     int
	visual                  byte // 'v', 'V' or 0
	flash                   bool // the cursor shown once outside visual mode (a search's match)
	pointing                bool // v: a cursor, moved to where a selection starts (v again) or onto a highlight (x)
	vr, vc                  int
	msg, search             string
	back, graphics          bool
	cols, rows, cw, ch      int // the terminal: columns, rows, a cell's pixels
	width                   int
	queue                   []string
	in                      chan string
	out                     *bufio.Writer
}

func main() {
	die := func(code int, msg any) { fmt.Fprintf(os.Stderr, "readmd: %v\n", msg); os.Exit(code) }
	if len(os.Args) > 2 && os.Args[1] == "--epub" {
		if err := epub(os.Args[2:]); err != nil {
			die(1, err)
		}
		return
	}
	if len(os.Args) != 2 || os.Args[1] == "-h" || os.Args[1] == "--help" {
		fmt.Printf(help, highlights)
		os.Exit(map[bool]int{true: 64}[len(os.Args) != 2])
	}
	file := os.Args[1]
	if real, err := filepath.EvalSymlinks(file); err == nil {
		file = real // (a favorite, articles' favorites/: the article itself, so its pictures are found beside it)
	}
	src, err := os.ReadFile(file)
	if err != nil {
		die(66, err)
	}
	if !term.IsTerminal(int(os.Stdin.Fd())) || !term.IsTerminal(int(os.Stdout.Fd())) {
		die(1, "needs a terminal")
	}
	r := &reader{file: file, in: make(chan string, 64), out: bufio.NewWriterSize(os.Stdout, 1<<16)}
	r.graphics = os.Getenv("TMUX") == "" && regexp.MustCompile(`(?i)kitty|ghostty|wezterm`).MatchString(os.Getenv("TERM")+" "+os.Getenv("TERM_PROGRAM"))
	if _, err := exec.LookPath("magick"); err != nil {
		r.graphics = false
	}
	body := r.meta(string(src))
	r.md = r.prepare(strings.ReplaceAll(body, "\t", "    "))
	if r.graphics {
		r.loadPictures()
	}

	old, err := term.MakeRaw(int(os.Stdin.Fd()))
	if err != nil {
		die(1, err)
	}
	// Ghostty's own font-size keys, pressed by wtype (Ghostty has no other way in): they go to the focused window, this one
	zoom := func(key string, times int) {
		if p, err := exec.LookPath("wtype"); err == nil && os.Getenv("GHOSTTY_RESOURCES_DIR") != "" {
			for range times {
				exec.Command(p, "-M", "ctrl", "-k", key, "-m", "ctrl").Run()
			}
		}
	}
	quit := func(gone bool) { // gone: the terminal closed (no reset then: the keys would go to another window)
		r.out.WriteString("\x1b_Ga=d,d=A,q=2\x1b\\\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l")
		r.out.Flush()
		if !gone && zoomSteps > 0 {
			zoom("BackSpace", 1) // (ctrl+backspace: Ghostty's reset_font_size)
		}
		term.Restore(int(os.Stdin.Fd()), old)
		os.Exit(map[bool]int{true: 3}[quitAll])
	}
	r.out.WriteString("\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h")
	zoom("equal", zoomSteps) // (the page laid out again when the size changes)
	go func() { // the keys
		buf := make([]byte, 4096)
		for {
			n, err := os.Stdin.Read(buf)
			if err != nil {
				close(r.in)
				return
			}
			r.in <- string(buf[:n])
		}
	}()
	winch := make(chan os.Signal, 1)
	signal.Notify(winch, syscall.SIGWINCH)
	go func() {
		for range winch {
			r.in <- "\x00resize"
		}
	}()
	signal.Notify(make(chan os.Signal, 1), syscall.SIGTERM, syscall.SIGHUP)

	r.size()
	r.layout()
	r.paintAll()
	r.draw()
	for {
		k, ok := r.key()
		if !ok || !r.handle(k) {
			quit(!ok)
		}
		if len(r.queue) == 0 && len(r.in) == 0 { // (keys held down: drawn once they stop)
			r.draw()
		}
	}
}

// ------------------------------------------------------------------ the page ---
// The title and author, as the clippings file names them: from the header block (front matter: title:, author:;
// else the file's name); the text without the header block
func (r *reader) meta(src string) string {
	fm, body := frontMatter(src)
	r.title = cmp.Or(fm["title"], strings.TrimSuffix(filepath.Base(r.file), filepath.Ext(r.file)))
	r.author = cmp.Or(fm["author"], "Unknown")
	return body
}

// The header block's fields (key: "value", the value a JSON-style string or bare), and the text after it
func frontMatter(src string) (map[string]string, string) {
	fm, src := map[string]string{}, strings.ReplaceAll(src, "\r\n", "\n")
	if rest, ok := strings.CutPrefix(src, "---\n"); ok {
		if head, body, ok := strings.Cut(rest, "\n---\n"); ok {
			for _, l := range strings.Split(head, "\n") {
				k, v, _ := strings.Cut(l, ":")
				v = strings.TrimSpace(v)
				if u, err := strconv.Unquote(v); err == nil {
					v = u
				}
				fm[strings.TrimSpace(k)] = v
			}
			src = body
		}
	}
	return fm, src
}

// ------------------------------------------------------------------- epub ---
// readmd --epub PATH…: articles in one EPUB (for e-readers, KOReader), through pandoc: oldest first, a chapter each (its
// title, its date under it), the book titled with their blog's name (their feed, else their folder), by their author.
// PATH: .md files, folders (their .md files: . is this one), or patterns (* and ?, quoted or not)
var (
	reBylineDate = regexp.MustCompile(`(?m)^\*((?:[A-Z][a-z]+ (?:\d{1,2}, )?)?\d{4}|date unknown)\*\\?$`) // (as precise as it was known)
	reTitleBlock = regexp.MustCompile(`^\s*# [^\n]*\n\n(?:[^\n]+\n)+\n---\n\n`) // the article's own title, byline and rule
	reHeading    = regexp.MustCompile(`(?m)^(#{1,5}) `)
	reRef        = regexp.MustCompile(`\]\[([^\]]+)\]`)
	reRefDef     = regexp.MustCompile(`(?m)^( {0,3})\[([^\]]+)\]:`)
	reLocalPic   = regexp.MustCompile(`(!\[[^\]]*\]\()([^)\s:]+)`) // a picture with a relative path
	reFileDate   = regexp.MustCompile(`^\[(\d{4}-\d\d-\d\d)\]`)
)

func epub(args []string) error {
	var files []string
	for _, a := range args {
		if fi, err := os.Stat(a); err == nil && fi.IsDir() {
			a = filepath.Join(a, "*.md")
		}
		if _, err := os.Stat(a); err != nil && strings.ContainsAny(a, "*?[") { // (a file that exists is itself: their names have [date])
			found, _ := filepath.Glob(a)
			files = append(files, found...)
		} else {
			files = append(files, a)
		}
	}
	type article struct{ path, title, date, body string }
	var arts []article
	feeds, authors, seen := map[string]int{}, map[string]int{}, map[string]bool{}
	for _, f := range files {
		if real, err := filepath.EvalSymlinks(f); err == nil {
			f = real // (a favorite: the article itself)
		}
		if f, _ = filepath.Abs(f); !strings.HasSuffix(f, ".md") || seen[f] {
			continue
		}
		seen[f] = true
		src, err := os.ReadFile(f)
		if err != nil {
			return err
		}
		fm, body := frontMatter(string(src))
		feeds[cmp.Or(fm["feed"], filepath.Base(filepath.Dir(f)))]++
		authors[fm["author"]]++
		date := fm["published"]
		if d := reFileDate.FindStringSubmatch(filepath.Base(f)); date == "" && d != nil {
			date = d[1] // (no header block: the date in its name)
		}
		arts = append(arts, article{f, cmp.Or(fm["title"], strings.TrimSuffix(filepath.Base(f), ".md")), date, body})
	}
	if len(arts) == 0 {
		return fmt.Errorf("no articles (.md files) in %s", strings.Join(args, " "))
	}
	slices.SortStableFunc(arts, func(a, b article) int { return cmp.Compare(cmp.Or(a.date, "~"), cmp.Or(b.date, "~")) }) // (undated last)
	most := func(n map[string]int) (best string) { // the most common (empty only if it's all there is)
		for k, c := range n {
			if k != "" && (best == "" || c > n[best] || c == n[best] && k < best) {
				best = k
			}
		}
		return
	}
	blog, author := most(feeds), most(authors)
	out := strings.ReplaceAll(blog, "/", "-") + ".epub"
	for _, a := range arts {
		fmt.Printf("  %-10s  %s\n", a.date, a.title)
	}
	fmt.Printf("\n  %d articles, oldest first, into %s (\"%s\" by %s)%s\n\n", len(arts), out, blog, cmp.Or(author, "no author"),
		map[bool]string{true: ", replacing it"}[func() bool { _, err := os.Stat(out); return err == nil }()])
	in := bufio.NewReader(os.Stdin)
	ask := func(q string) string { fmt.Print(q); l, _ := in.ReadString('\n'); return strings.TrimSpace(l) }
	if strings.ToLower(ask("Proceed with epub? [y/N] ")) != "y" || ask("FINAL WARNING: type 'epub' to continue: ") != "epub" {
		return nil
	}
	var md strings.Builder
	esc := strings.NewReplacer(`\`, `\\`, "*", `\*`, "_", `\_`, "[", `\[`, "]", `\]`, "<", `\<`, "#", `\#`)
	for i, a := range arts {
		body := reHeading.ReplaceAllString(reTitleBlock.ReplaceAllString(a.body, ""), "#$1 ") // (under the date)
		body = reRefDef.ReplaceAllString(reRef.ReplaceAllString(body, fmt.Sprintf("][c%d-$1]", i)), fmt.Sprintf("$1[c%d-$2]:", i))
		body = reLocalPic.ReplaceAllStringFunc(body, func(s string) string { // (found from the article's folder)
			p := reLocalPic.FindStringSubmatch(s)
			return p[1] + filepath.Join(filepath.Dir(a.path), p[2])
		})
		date := cmp.Or(a.date, "date unknown")
		if t, err := time.Parse("2006-01-02", date); err == nil {
			date = t.Format("January 2, 2006")
		}
		if b := reBylineDate.FindStringSubmatch(reTitleBlock.FindString(a.body)); b != nil {
			date = b[1] // (the byline's: "September 2017" where the day isn't known)
		}
		fmt.Fprintf(&md, "# %s\n\n## %s\n\n%s\n\n", esc.Replace(a.title), date, strings.TrimSpace(body))
	}
	cmd := exec.Command("pandoc", "-f", "markdown-yaml_metadata_block", "-t", "epub3", "--toc-depth=1", "-M", "title="+blog,
		"-M", "author="+author, "-M", "lang=en", "-o", out+".part")
	cmd.Stdin, cmd.Stderr = strings.NewReader(md.String()), os.Stderr
	if err := cmd.Run(); err != nil {
		os.Remove(out + ".part")
		return fmt.Errorf("pandoc: %v", err)
	}
	fmt.Println("wrote " + out)
	return os.Rename(out+".part", out)
}

var (
	reImage  = regexp.MustCompile(`\[?!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)(?:\]\([^)]*\)|\]\[[^\]]*\]|\])?`)
	reDef    = regexp.MustCompile(`(?m)^ {0,3}\[[^\]]+\]:[ \t]+\S.*\n?`)
	reLink   = regexp.MustCompile(`\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])`)
	reMarker = regexp.MustCompile(`READMDPICTURE(\d+)`)
	reBreak  = regexp.MustCompile(`(?m)(?:\\| {2,})\n`) // a hard line break (a backslash or two spaces at a line's end)
)

// glamour's wrapping joins a hard line break's lines again: each is marked before, and split after
const lineBreak = "\u2063"

// Pictures become a marker paragraph each (their rows are kept for them); links become their text (no URLs
// between the words: this is for reading)
func (r *reader) prepare(md string) string {
	md = reImage.ReplaceAllStringFunc(md, func(s string) string {
		m := reImage.FindStringSubmatch(s)
		r.pics = append(r.pics, &picture{alt: m[1], src: m[2], id: len(r.pics) + 1})
		return fmt.Sprintf("\n\nREADMDPICTURE%d\n\n", len(r.pics)-1)
	})
	md = reBreak.ReplaceAllString(md, lineBreak+" ")
	return reLink.ReplaceAllString(reDef.ReplaceAllString(md, ""), "$1")
}

// Each picture as a PNG in the cache, all at once (local files only: articles saves them beside the text); one
// that fails, or is on the web, shows its alt text
func (r *reader) loadPictures() {
	os.MkdirAll(cacheDir, 0o755)
	var wg sync.WaitGroup
	for _, p := range r.pics {
		wg.Add(1)
		go func() {
			defer wg.Done()
			src, err := url.PathUnescape(p.src)
			if err != nil || strings.Contains(src, "://") {
				return
			}
			if !filepath.IsAbs(src) {
				src = filepath.Join(filepath.Dir(r.file), src)
			}
			st, err := os.Stat(src)
			if err != nil {
				return
			}
			png := filepath.Join(cacheDir, hash(fmt.Sprint(src, st.ModTime().UnixNano()))+".png")
			if _, err := os.Stat(png); err != nil {
				if exec.Command("magick", src+"[0]", "-resize", "1600x1600>", "-strip", "png:"+png).Run() != nil {
					os.Remove(png)
					return
				}
			}
			f, err := os.Open(png)
			if err != nil {
				return
			}
			defer f.Close()
			head := make([]byte, 24)
			if _, err := io.ReadFull(f, head); err != nil {
				return
			}
			p.pw, p.ph, p.png = int(binary.BigEndian.Uint32(head[16:20])), int(binary.BigEndian.Uint32(head[20:24])), png
		}()
	}
	wg.Wait()
}

func hash(s string) string { return fmt.Sprintf("%x", sha1.Sum([]byte(s)))[:16] }

func (r *reader) size() {
	r.cols, r.rows, _ = term.GetSize(int(os.Stdout.Fd()))
	r.cw, r.ch = 9, 18
	if ws, err := unix.IoctlGetWinsize(int(os.Stdout.Fd()), unix.TIOCGWINSZ); err == nil && ws.Xpixel > 0 && ws.Col > 0 {
		r.cw, r.ch = int(ws.Xpixel)/int(ws.Col), int(ws.Ypixel)/int(ws.Row)
	}
	r.width = max(20, min(pageWidth, r.cols-2*int(math.Ceil(float64(r.cols)*sideMargin)))) // (margins kept, zoomed in too)
}

// The Markdown drawn by glamour (glow's dark style) at the page's width, as cells; the plain text indexed
func (r *reader) layout() {
	st := styles.DarkStyleConfig
	zero := uint(0)
	st.Document.Margin = &zero
	grey, orange, white, soft := "240", "#ff6600", "#ffffff", "#ffa366" // (articles' colours: the title white on orange)
	st.HorizontalRule.Format, st.HorizontalRule.Color = "\n"+strings.Repeat("─", r.width)+"\n", &grey
	// Headings without their #s, one font size, so ranked by how much they stand out: H1 a block (white on orange);
	// H2 bold orange; H3 orange underlined; H4 bold white; H5 italic orange; H6 italic grey. A blank line before each
	yes, no := true, false
	h := func(b *ansi.StyleBlock, color string, bold, under, italic bool) {
		b.Prefix, b.BlockPrefix, b.Color, b.Bold, b.Underline, b.Italic = "", "\n", &color, &bold, &under, &italic
	}
	st.H1.Color, st.H1.BackgroundColor = &white, &orange
	h(&st.H2, orange, yes, no, no)
	h(&st.H3, orange, no, yes, no)
	h(&st.H4, white, yes, no, no)
	h(&st.H5, soft, no, no, yes)
	h(&st.H6, "245", no, no, yes)
	st.Heading.Bold = &no // (each level says its own)
	// the rest: bold white (above the grey-white text), quotes behind an orange bar, list bullets and inline code in orange
	st.Strong.Color, st.BlockQuote.IndentToken, st.BlockQuote.Color = &white, stringPtr("\x1b[38;2;255;102;0m▎\x1b[0m "), stringPtr("250")
	st.Item.BlockPrefix, st.Code.Color = "• ", &soft
	tr, err := glamour.NewTermRenderer(glamour.WithStyles(st), glamour.WithWordWrap(r.width))
	out := r.md
	if err == nil {
		if s, err := tr.Render(r.md); err == nil {
			out = s
		}
	}
	r.lines = r.lines[:0]
	var rows [][]cell
	for _, s := range strings.Split(strings.TrimRight(out, "\n "), "\n") {
		cs := cells(s)
		for i := 0; i < len(cs); i++ {
			if cs[i].ch == lineBreak {
				rows = append(rows, trimCells(cs[:i]))
				cs, i = cs[i+1:], -1
				for len(cs) > 0 && strings.TrimSpace(cs[0].ch) == "" {
					cs = cs[1:]
				}
			}
		}
		rows = append(rows, cs)
	}
	for _, cs := range rows {
		plain := plainOf(cs)
		if m := reMarker.FindStringSubmatch(plain); m != nil {
			p := r.pics[atoi(m[1])]
			if p.png == "" {
				r.lines = append(r.lines, line{cells: cells(muted + "▣ " + cmp.Or(p.alt, "picture"))})
				continue
			}
			p.cols = min(r.width, (p.pw+r.cw-1)/r.cw)
			p.rows = max(1, (p.cols*r.cw*p.ph/p.pw+r.ch-1)/r.ch)
			if p.rows > pictureRows {
				p.rows, p.cols = pictureRows, max(1, pictureRows*r.ch*p.pw/p.ph/r.cw)
			}
			for i := range p.rows {
				r.lines = append(r.lines, line{pic: p, row: i})
			}
			continue
		}
		if plain == "" {
			cs = nil
		}
		if len(cs) == 0 && len(r.lines) > 0 && len(r.lines[len(r.lines)-1].cells) == 0 && r.lines[len(r.lines)-1].pic == nil {
			continue // (one blank line between blocks)
		}
		r.lines = append(r.lines, line{cells: cs})
	}
	for len(r.lines) > 0 && len(r.lines[0].cells) == 0 && r.lines[0].pic == nil {
		r.lines = r.lines[1:]
	}
	if len(r.lines) == 0 {
		r.lines = []line{{}}
	}
	r.index()
}

func atoi(s string) int { n, _ := strconv.Atoi(s); return n }

// A styled line as cells (each grapheme with its style; OSC sequences dropped; trailing spaces trimmed)
func cells(s string) []cell {
	var out []cell
	sgr := ""
	for len(s) > 0 {
		if strings.HasPrefix(s, "\x1b[") {
			i := 2
			for i < len(s) && (s[i] < 0x40 || s[i] > 0x7e) {
				i++
			}
			if i < len(s) && s[i] == 'm' {
				if p := s[2:i]; p == "" || p == "0" {
					sgr = ""
				} else {
					sgr += s[:i+1]
				}
			}
			s = s[min(i+1, len(s)):]
			continue
		}
		if strings.HasPrefix(s, "\x1b]") {
			end := strings.IndexAny(s, "\x07")
			if st := strings.Index(s, "\x1b\\"); st >= 0 && (end < 0 || st < end) {
				end = st + 1
			}
			if end < 0 {
				return out
			}
			s = s[end+1:]
			continue
		}
		g, rest, w, _ := uniseg.FirstGraphemeClusterInString(s, -1)
		s = rest
		if g == "\x1b" {
			continue
		}
		out = append(out, cell{ch: g, w: max(1, w), sgr: sgr, at: -1})
	}
	return trimCells(out)
}

func trimCells(cs []cell) []cell {
	for len(cs) > 0 && strings.TrimSpace(cs[len(cs)-1].ch) == "" {
		cs = cs[:len(cs)-1]
	}
	return cs
}

func plainOf(cs []cell) string {
	var b strings.Builder
	for _, c := range cs {
		b.WriteString(c.ch)
	}
	return strings.TrimSpace(b.String())
}

const decoration = "│┃▌•◦▪●○"

// plain: every line's text in order, spaces collapsed, lines joined by a space, bullets and quote bars left
// out; each cell learns its place in it
func (r *reader) index() {
	var b strings.Builder
	r.pos = r.pos[:0]
	add := func(s string, li, ci int) {
		b.WriteString(s)
		for range len(s) {
			r.pos = append(r.pos, [2]int{li, ci})
		}
	}
	space := func() bool { return b.Len() == 0 || strings.HasSuffix(b.String(), " ") }
	for li := range r.lines {
		cs := r.lines[li].cells
		lead := true
		for ci := range cs {
			c := &cs[ci]
			blank := strings.TrimSpace(c.ch) == ""
			if lead && (blank || strings.Contains(decoration, c.ch)) {
				continue
			}
			lead = false
			if blank {
				if space() {
					c.at = max(0, b.Len()-1)
					continue
				}
				c.at = b.Len()
				add(" ", li, ci)
				continue
			}
			c.at = b.Len()
			add(c.ch, li, ci)
		}
		if !space() {
			add(" ", li, max(0, len(cs)-1))
		}
	}
	r.plain = b.String()
}

// ------------------------------------------------------------------- drawing ---
func (r *reader) draw() {
	h, left := r.rows-1, max(0, (r.cols-r.width)/2)
	b := r.out
	b.WriteString("\x1b[?2026h")
	if r.graphics {
		b.WriteString("\x1b_Ga=d,d=a,q=2\x1b\\") // (the pictures placed last time)
	}
	for y := range h {
		i := r.top + y
		fmt.Fprintf(b, "\x1b[%d;1H\x1b[2K", y+1)
		if i >= len(r.lines) {
			continue
		}
		l := r.lines[i]
		if l.pic == nil {
			b.WriteString(strings.Repeat(" ", left))
			r.drawCells(b, i)
			continue
		}
		if i == r.row && left > 1 && r.cursor() {
			fmt.Fprintf(b, "\x1b[%d;%dH\x1b[38;2;255;102;0m▌\x1b[0m", y+1, left-1)
		}
		if y > 0 && r.lines[i-1].pic == l.pic {
			continue
		}
		p, vis := l.pic, 0
		for i+vis < len(r.lines) && vis < h-y && r.lines[i+vis].pic == p {
			vis++
		}
		if !p.sent {
			r.send(p)
		}
		sy := l.row * p.ph / p.rows
		sh := min(p.ph-sy, vis*p.ph/p.rows)
		fmt.Fprintf(b, "\x1b[%d;%dH\x1b_Ga=p,i=%d,p=1,x=0,y=%d,w=%d,h=%d,c=%d,r=%d,C=1,q=2\x1b\\",
			y+1, left+(r.width-p.cols)/2+1, p.id, sy, p.pw, sh, p.cols, vis)
	}
	fmt.Fprintf(b, "\x1b[%d;1H\x1b[2K%s%s%s\x1b[0m\x1b[?2026l", r.rows, strings.Repeat(" ", left), muted, r.msg)
	b.Flush()
}

func (r *reader) send(p *picture) { // a picture's PNG, to the terminal once (kitty's graphics protocol)
	data, err := os.ReadFile(p.png)
	if err != nil {
		return
	}
	enc := base64.StdEncoding.EncodeToString(data)
	for i := 0; i < len(enc); i += 4096 {
		chunk, more := enc[i:min(i+4096, len(enc))], map[bool]int{true: 1}[i+4096 < len(enc)]
		if i == 0 {
			fmt.Fprintf(r.out, "\x1b_Ga=t,f=100,i=%d,q=2,m=%d;%s\x1b\\", p.id, more, chunk)
		} else {
			fmt.Fprintf(r.out, "\x1b_Gm=%d;%s\x1b\\", more, chunk)
		}
	}
	p.sent = true
}

func (r *reader) drawCells(b *bufio.Writer, li int) {
	cs, last := r.lines[li].cells, "-"
	ar, ac, br, bc := r.selection()
	if len(cs) == 0 && li == r.row && r.cursor() {
		b.WriteString("\x1b[7m \x1b[0m")
	}
	for ci, c := range cs {
		st := "\x1b[0m" + c.sgr
		if c.at >= 0 && r.marked(c.at) >= 0 {
			st += markBg
		}
		if r.visual != 0 && (r.visual == 'V' && li >= ar && li <= br || r.visual == 'v' && before(ar, ac, li, ci) && before(li, ci, br, bc)) {
			st += selectBg
		}
		if li == r.row && ci == r.col && r.cursor() {
			st += "\x1b[7m"
		}
		if st != last {
			b.WriteString(st)
			last = st
		}
		b.WriteString(c.ch)
	}
	b.WriteString("\x1b[0m")
}

func before(r1, c1, r2, c2 int) bool { return r1 < r2 || r1 == r2 && c1 <= c2 }

// The cursor shows only for highlighting (v: placing it, v again: selecting), and once after a search to show its match:
// reading, the page just moves
func (r *reader) cursor() bool { return r.pointing || r.visual != 0 || r.flash }

// A move of more than a line drawn in a few frames that slow at the end (from `from` to where the page is now), not one jump
func (r *reader) glide(from int) {
	to := r.top
	steps := min(8, max(to-from, from-to))
	for i := 1; i < steps; i++ {
		f := 1 - math.Pow(1-float64(i)/float64(steps), 3)
		r.top = from + int(math.Round(float64(to-from)*f))
		r.draw()
		time.Sleep(12 * time.Millisecond)
	}
	r.top = to
}
func (r *reader) selection() (int, int, int, int) {
	if before(r.vr, r.vc, r.row, r.col) {
		return r.vr, r.vc, r.row, r.col
	}
	return r.row, r.col, r.vr, r.vc
}
func (r *reader) marked(at int) int {
	for i, m := range r.marks {
		if at >= m.from && at < m.to {
			return i
		}
	}
	return -1
}

// --------------------------------------------------------------------- input ---
var reKey = regexp.MustCompile(`^(\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[[0-9;?]*[\x40-\x7e]|\x1bO.|\x1b)`)

func (r *reader) key() (string, bool) {
	for len(r.queue) == 0 {
		s, ok := <-r.in
		if !ok {
			return "", false
		}
		if s == "\x00resize" {
			return s, true
		}
		for len(s) > 0 {
			k := reKey.FindString(s)
			if k == "" {
				_, n := utf8.DecodeRuneInString(s)
				k = s[:n]
			}
			r.queue = append(r.queue, k)
			s = s[len(k):]
		}
	}
	k := r.queue[0]
	r.queue = r.queue[1:]
	return k, true
}

func (r *reader) ask(q string) string { // one key, for a question on the bottom line
	r.msg = q
	r.draw()
	k, _ := r.key()
	r.msg = ""
	return k
}
func (r *reader) prompt(q string) (string, bool) { // a line typed on the bottom line (ENTER takes it, ESC drops it)
	s := ""
	for {
		r.msg = q + s + "▏"
		r.draw()
		k, ok := r.key()
		switch {
		case !ok || k == "\x1b" || k == "\x03":
			r.msg = ""
			return "", false
		case k == "\r":
			r.msg = ""
			return s, true
		case k == "\x7f" || k == "\b":
			if s != "" {
				_, n := utf8.DecodeLastRuneInString(s)
				s = s[:len(s)-n]
			}
		case !strings.HasPrefix(k, "\x1b") && k >= " ":
			s += k
		}
	}
}

var count string
var pendingG bool

// One key; false to quit
func (r *reader) handle(k string) bool {
	if k == "\x00resize" {
		at := r.at()
		r.size()
		r.layout()
		r.paintAll()
		r.row, r.col = r.posOf(at)
		r.want = r.col
		r.ensure()
		return true
	}
	if len(k) == 1 && (k >= "1" && k <= "9" || k == "0" && count != "") {
		count += k
		return true
	}
	n, had := max(1, atoi(count)), count != ""
	count = ""
	r.msg = ""
	start, flashed := r.top, r.flash
	r.flash = false
	defer func() {
		r.ensure()
		r.glide(start)
		if r.msg == "" && r.visual != 0 {
			r.msg = "ENTER highlights · y copies · ESC back to the cursor"
		} else if r.msg == "" && r.pointing {
			r.msg = "move to where it starts, then v selects (V: whole lines) · x deletes the highlight here · ESC back"
		}
	}()
	if pendingG {
		pendingG = false
		if k == "g" {
			r.goRow(map[bool]int{true: n - 1, false: 0}[had])
		}
		return true
	}
	h := r.rows - 1
	switch k {
	case "q", "\x03":
		return false
	case "Q": // quits what opened it too (articles: exit status 3)
		quitAll = true
		return false
	case "j", "\x1b[B", "\x0e": // reading: the page a line on; selecting: the cursor
		if !r.cursor() {
			r.scroll(n)
		} else {
			r.goRow(r.row + n)
		}
	case "k", "\x1b[A", "\x10":
		if !r.cursor() {
			r.scroll(-n)
		} else {
			r.goRow(r.row - n)
		}
	case "h", "\x1b[D":
		r.col = max(0, r.col-n)
		r.want = r.col
	case "l", "\x1b[C":
		r.col = min(r.lastCol(r.row), r.col+n)
		r.want = r.col
	case "0", "\x1b[H", "\x1b[1~":
		r.col, r.want = 0, 0
	case "^":
		r.col = 0
		for r.col < r.lastCol(r.row) && r.lines[r.row].cells[r.col].at < 0 {
			r.col++
		}
		r.want = r.col
	case "$", "\x1b[F", "\x1b[4~":
		r.col, r.want = r.lastCol(r.row), 1<<30
	case "w", "W", "b", "B", "e", "E":
		at := r.at()
		for range n {
			at = r.word(at, strings.ToLower(k))
		}
		r.row, r.col = r.posOf(at)
		r.want = r.col
	case "g":
		pendingG = true
	case "G":
		r.goRow(map[bool]int{true: n - 1, false: len(r.lines) - 1}[had])
	case "}", "{":
		d := map[string]int{"}": 1, "{": -1}[k]
		i := r.row
		for range n {
			i += d
			for i > 0 && i < len(r.lines)-1 && !(len(r.lines[i].cells) == 0 && r.lines[i].pic == nil) {
				i += d
			}
		}
		r.goRow(i)
	case "\x04", "\x15": // Ctrl-d, Ctrl-u: half a page
		d := map[string]int{"\x04": 1, "\x15": -1}[k] * h / 2 * n
		r.top += d
		r.goRow(r.row + d)
	case "\x06", " ", "\x1b[6~", "\x02", "\x1b[5~": // a page
		r.scroll(map[bool]int{true: -1, false: 1}[k == "\x02" || k == "\x1b[5~"] * (h - 2) * n)
	case "\x05", "\x19": // Ctrl-e, Ctrl-y
		r.scroll(map[string]int{"\x05": n, "\x19": -n}[k])
	case "/", "?":
		if s, ok := r.prompt(k); ok {
			if s != "" {
				r.search = s
			}
			r.back = k == "?"
			r.find(false)
			r.flash = true
		}
	case "n", "N":
		r.find(k == "N")
		r.flash = true
	case "v", "V": // v: a cursor (at the top of the page; after a search, at its match); v again: a selection from it
		switch {
		case !r.pointing:
			r.pointing = true
			if !flashed {
				_, so := r.edges()
				r.want = 0
				r.goRow(r.top + map[bool]int{true: so, false: 0}[r.top > 0])
				for r.row < len(r.lines)-1 && len(r.lines[r.row].cells) == 0 { // (its first line of text)
					r.goRow(r.row + 1)
				}
			}
		case r.visual == 0:
			r.vr, r.vc, r.visual = r.row, r.col, k[0]
		case r.visual == k[0]:
			r.visual = 0
		default:
			r.visual = k[0]
		}
	case "\x1b": // a step back: the selection dropped, then the cursor, then quits
		switch {
		case r.visual != 0:
			r.visual = 0
		case r.pointing:
			r.pointing = false
		default:
			return false
		}
	case "\r", "y":
		if r.visual != 0 {
			from, to := r.selected()
			r.visual, r.pointing = 0, false
			if from < to && k == "y" {
				c := exec.Command("wl-copy")
				c.Stdin = strings.NewReader(r.plain[from:to])
				if c.Run() == nil {
					r.msg = "copied"
				}
			} else if from < to {
				r.highlight(from, to)
			}
		}
	case "x": // selecting: the highlight under the cursor
		if !r.pointing {
			r.msg = "v, then onto a highlight, then x deletes it"
		} else {
			r.visual, r.pointing = 0, false
			r.delete()
		}
	case "\x0c":
		r.out.WriteString("\x1b[2J")
	default:
		if m := regexp.MustCompile(`^\x1b\[<(\d+);\d+;\d+M$`).FindStringSubmatch(k); m != nil { // the wheel
			switch m[1] {
			case "64":
				r.scroll(-wheelLines)
			case "65":
				r.scroll(wheelLines)
			}
		}
	}
	return true
}

// ------------------------------------------------------------------- motions ---
func (r *reader) lastCol(row int) int { return max(0, len(r.lines[row].cells)-1) }
func (r *reader) goRow(row int) {
	r.row = max(0, min(len(r.lines)-1, row))
	r.col = min(r.want, r.lastCol(r.row))
}
func (r *reader) edges() (int, int) { h := r.rows - 1; return h, min(scrollOff, (h-1)/2) } // the page's rows, scrolloff
func (r *reader) scroll(d int) {
	h, so := r.edges()
	r.top = max(0, min(max(0, len(r.lines)-h), r.top+d))
	if r.row < r.top+so {
		r.goRow(min(r.top+so, len(r.lines)-1))
	} else if r.row > r.top+h-1-so {
		r.goRow(r.top + h - 1 - so)
	}
}
func (r *reader) ensure() { // the cursor in view, scrolloff rows from the edges
	h, so := r.edges()
	if r.row < r.top+so {
		r.top = r.row - so
	}
	if r.row > r.top+h-1-so {
		r.top = r.row - h + 1 + so
	}
	r.top = max(0, min(max(0, len(r.lines)-h), r.top))
}

// where the cursor is in the plain text (the next text after it, on a blank line or a picture)
func (r *reader) at() int {
	for li := r.row; li < len(r.lines); li++ {
		cs := r.lines[li].cells
		for ci := map[bool]int{true: r.col, false: 0}[li == r.row]; ci < len(cs); ci++ {
			if cs[ci].at >= 0 {
				return cs[ci].at
			}
		}
	}
	return max(0, len(r.plain)-1)
}
func (r *reader) posOf(at int) (int, int) {
	if len(r.pos) == 0 {
		return 0, 0
	}
	p := r.pos[max(0, min(len(r.pos)-1, at))]
	return p[0], p[1]
}

func class(s string, i int) int { // 0 space, 1 a word's letters, 2 punctuation, −1 past the end
	if i < 0 || i >= len(s) {
		return -1
	}
	c, _ := utf8.DecodeRuneInString(s[i:])
	switch {
	case unicode.IsSpace(c):
		return 0
	case unicode.IsLetter(c) || unicode.IsDigit(c) || c == '_' || c == '\'' || c == '’':
		return 1
	}
	return 2
}
func next(s string, i int) int {
	_, n := utf8.DecodeRuneInString(s[min(i, len(s)):])
	return i + max(1, n)
}
func prev(s string, i int) int {
	_, n := utf8.DecodeLastRuneInString(s[:max(0, i)])
	return i - max(1, n)
}

func (r *reader) word(i int, k string) int { // vim's w, b and e over the plain text (across lines)
	s := r.plain
	switch k {
	case "w":
		if c := class(s, i); c > 0 {
			for class(s, i) == c {
				i = next(s, i)
			}
		}
		for class(s, i) == 0 {
			i = next(s, i)
		}
	case "e":
		i = next(s, i)
		for class(s, i) == 0 {
			i = next(s, i)
		}
		for c := class(s, i); c > 0 && class(s, next(s, i)) == c; {
			i = next(s, i)
		}
	case "b":
		i = prev(s, i)
		for i > 0 && class(s, i) == 0 {
			i = prev(s, i)
		}
		for c := class(s, i); i > 0 && class(s, prev(s, i)) == c; {
			i = prev(s, i)
		}
	}
	return max(0, min(len(s)-1, i))
}

func (r *reader) find(reverse bool) {
	if r.search == "" {
		return
	}
	hay, needle := r.plain, r.search
	if strings.ToLower(needle) == needle { // (smartcase)
		hay = strings.ToLower(hay)
	}
	at, back := r.at(), r.back != reverse
	i := -1
	if back {
		if i = strings.LastIndex(hay[:at], needle); i < 0 {
			i = strings.LastIndex(hay, needle)
		}
	} else if i = strings.Index(hay[min(len(hay), at+1):], needle); i >= 0 {
		i += at + 1
	} else {
		i = strings.Index(hay, needle)
	}
	if i < 0 {
		r.msg = "not found: " + r.search
		return
	}
	r.row, r.col = r.posOf(i)
	r.want = r.col
}

// ---------------------------------------------------------------- highlights ---
type entry struct{ head, info, text string }

func entries() []entry {
	b, err := os.ReadFile(highlights)
	if err != nil {
		return nil
	}
	var out []entry
	all := strings.ReplaceAll(strings.TrimPrefix(string(b), "\ufeff"), "\r\n", "\n")
	for _, chunk := range strings.Split(all, "\n"+sep) {
		ls := strings.SplitN(strings.TrimLeft(chunk, "\n "), "\n", 3)
		if len(ls) == 3 {
			out = append(out, entry{ls[0], ls[1], strings.TrimSpace(ls[2])})
		}
	}
	return out
}

func (r *reader) head() string { return fmt.Sprintf("%s (%s)", r.title, r.author) }

var reLoc = regexp.MustCompile(`Location (\d+)`)

// This article's saved highlights, found in the text near their location (~150 characters each)
func (r *reader) paintAll() {
	r.marks = r.marks[:0]
	for _, e := range entries() {
		if e.head != r.head() || !strings.Contains(e.info, "Highlight") {
			continue
		}
		t := strings.Join(strings.Fields(e.text), " ")
		near := 0
		if m := reLoc.FindStringSubmatch(e.info); m != nil {
			near = max(0, min(len(r.plain), (atoi(m[1])-2)*150))
		}
		i := strings.Index(r.plain[near:], t)
		if i >= 0 {
			i += near
		} else {
			i = strings.Index(r.plain, t)
		}
		if i >= 0 {
			r.marks = append(r.marks, mark{i, i + len(t), e.text})
		}
	}
}

func (r *reader) selected() (int, int) { // the selection in the plain text, spaces at its ends left out
	ar, ac, br, bc := r.selection()
	if r.visual == 'V' {
		ac, bc = 0, r.lastCol(br)
	}
	from, to := -1, -1
	for li := ar; li <= br; li++ {
		for ci, c := range r.lines[li].cells {
			if c.at < 0 || li == ar && ci < ac || li == br && ci > bc {
				continue
			}
			if from < 0 {
				from = c.at
			}
			to = max(to, c.at+len(c.ch))
		}
	}
	if from < 0 {
		return 0, 0
	}
	t := r.plain[from:to]
	return from + len(t) - len(strings.TrimLeft(t, " ")), to - len(t) + len(strings.TrimRight(t, " "))
}

func short(s string) string {
	if utf8.RuneCountInString(s) > 100 {
		return string([]rune(s)[:97]) + "…"
	}
	return s
}

func (r *reader) highlight(from, to int) { // saved at once, as a Kindle appends it (x deletes it, asked)
	text := r.plain[from:to]
	old, err := os.ReadFile(highlights) // (the whole file written anew, then renamed: a crash never leaves half a highlight)
	if err != nil && !os.IsNotExist(err) {
		r.msg = err.Error()
		return
	}
	entry := fmt.Sprintf("%s\n- Your Highlight on Location %d-%d | Added on %s\n\n%s\n%s\n", r.head(), from/150+1, to/150+1,
		time.Now().Format("Monday, January 2, 2006 3:04:05 PM"), text, sep)
	if os.WriteFile(highlights+".part", append(old, entry...), 0o644) != nil || os.Rename(highlights+".part", highlights) != nil {
		r.msg = "couldn't write " + highlights
		return
	}
	r.marks = append(r.marks, mark{from, to, text})
	r.msg = "highlighted"
}

func (r *reader) delete() { // the highlight under the cursor (asked twice), from the file and the page
	i := r.marked(r.at())
	if i < 0 {
		r.msg = "no highlight here"
		return
	}
	m := r.marks[i]
	if r.ask(fmt.Sprintf("Delete the highlight “%s”? [y/N] ", short(m.text))) != "y" {
		return
	}
	if s, ok := r.prompt("FINAL WARNING: type 'delete' to continue: "); !ok || s != "delete" {
		return
	}
	var b strings.Builder
	gone := false
	for _, e := range entries() {
		if !gone && e.head == r.head() && e.text == m.text {
			gone = true
			continue
		}
		fmt.Fprintf(&b, "%s\n%s\n\n%s\n%s\n", e.head, e.info, e.text, sep)
	}
	if os.WriteFile(highlights+".part", []byte(b.String()), 0o644) != nil || os.Rename(highlights+".part", highlights) != nil {
		r.msg = "couldn't rewrite " + highlights
		return
	}
	r.marks = append(r.marks[:i], r.marks[i+1:]...)
	r.msg = "deleted"
}

func stringPtr(s string) *string { return &s }

var quitAll bool // Q: the app that opened readmd quits as well
