// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import (
	"fmt"
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"
)

var sgrRE = regexp.MustCompile("\x1b\\[[0-9;]*m")

// visible is what a terminal shows of s: s without its SGR sequences.
func visible(s string) string { return sgrRE.ReplaceAllString(s, "") }

// bannerLines is the banner's lines between its blank first and last lines.
func bannerLines(t *testing.T, lk look, origin string, port int) []string {
	t.Helper()
	text := bannerText(lk, origin, port)
	if !strings.HasPrefix(text, "\n") || !strings.HasSuffix(text, "\n\n") {
		t.Fatalf("no blank line around the banner: %q", text)
	}
	return strings.Split(strings.TrimSuffix(text[1:], "\n\n"), "\n")
}

func envOf(kv ...string) func(string) string {
	m := map[string]string{}
	for i := 0; i < len(kv); i += 2 {
		m[kv[i]] = kv[i+1]
	}
	return func(k string) string { return m[k] }
}

func TestLookFrom(t *testing.T) {
	for _, c := range []struct {
		name     string
		env      []string
		terminal bool
		goos     string
		want     look
	}{
		{"not a terminal", []string{"COLORTERM", "truecolor"}, false, "darwin", look{}},
		{"NO_COLOR", []string{"NO_COLOR", "1", "COLORTERM", "truecolor"}, true, "darwin", look{}},
		{"TERM=dumb", []string{"TERM", "dumb", "COLORTERM", "truecolor"}, true, "linux", look{}},
		{"NO_COLOR on Windows", []string{"NO_COLOR", "1"}, true, "windows", look{}},
		{"Windows console without escape sequences", nil, false, "windows", look{}},
		{"empty NO_COLOR", []string{"NO_COLOR", "", "COLORTERM", "truecolor", "TERM", "xterm"}, true, "darwin", look{colours24, 100}},
		{"truecolor", []string{"COLORTERM", "truecolor", "TERM", "xterm-256color"}, true, "linux", look{colours24, 100}},
		{"24BIT", []string{"COLORTERM", "24BIT", "TERM", "xterm"}, true, "darwin", look{colours24, 100}},
		{"TrueColor", []string{"COLORTERM", "TrueColor", "TERM", "xterm"}, true, "darwin", look{colours24, 100}},
		{"Windows Terminal", []string{"WT_SESSION", "1b2c"}, true, "windows", look{colours24, 100}},
		{"Windows console outside Windows Terminal", nil, true, "windows", look{}},
		{"WT_SESSION off Windows is no matter", []string{"WT_SESSION", "1b2c", "TERM", "xterm"}, true, "darwin", look{colours256, 100}},
		{"empty TERM", []string{"COLORTERM", "truecolor"}, true, "linux", look{}},
		{"no TERM at all", nil, true, "darwin", look{}},
		{"no COLORTERM", []string{"TERM", "xterm-256color"}, true, "darwin", look{colours256, 100}},
		{"COLORTERM=yes", []string{"COLORTERM", "yes", "TERM", "xterm"}, true, "linux", look{colours256, 100}},
	} {
		if got := lookFrom(envOf(c.env...), c.terminal, 100, c.goos); got != c.want {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
}

const mascotOutline = "38;2;11;63;59" // the mascot's outline colour, #0b3f3b, in 24 bits

func TestLayoutAAt120Columns(t *testing.T) {
	lines := bannerLines(t, look{colours24, 120}, defaultOrigin, defaultPort)
	link := "https://wasmdroid.dev/?wisp=ws://127.0.0.1:6001/"
	widest, linkLine := 0, ""
	for _, l := range lines {
		v := visible(l)
		widest = max(widest, utf8.RuneCountInString(v))
		if strings.Contains(v, link) {
			linkLine = l
		}
	}
	if widest != 106 {
		t.Errorf("widest line %d columns, want 106 (A's width)", widest)
	}
	if len(lines) != 18 {
		t.Errorf("%d lines, want 18 (the mascot's 35 pixel rows, two per line)", len(lines))
	}
	text := strings.Join(lines, "\n")
	if !strings.Contains(text, mascotOutline) {
		t.Error("no mascot")
	}
	// The link is unbroken and unstyled, to the right of the mascot.
	if !strings.Contains(linkLine, "\x1b[0m"+link+"\x1b[") {
		t.Errorf("link line %q", linkLine)
	}
	if v := visible(linkLine); strings.IndexAny(v, "▀▄█") > strings.Index(v, "│") || !strings.Contains(v, "█") {
		t.Errorf("the mascot is not left of the box: %q", v)
	}
	// The wordmark: "wasm" in the text colour, "droid" in green.
	if !strings.Contains(text, "\x1b[0;39m") || !strings.Contains(text, "\x1b[0;38;2;69;212;131m") {
		t.Error("no wordmark")
	}
}

func TestLayoutCAt80ColumnsOrUnknownWidth(t *testing.T) {
	lines := bannerLines(t, look{colours24, 80}, defaultOrigin, defaultPort)
	text := strings.Join(lines, "\n")
	if strings.Contains(text, mascotOutline) {
		t.Error("a mascot in layout C")
	}
	widest := 0
	for _, l := range lines {
		widest = max(widest, utf8.RuneCountInString(visible(l)))
	}
	if widest != 72 {
		t.Errorf("widest line %d columns, want 72 (C's width)", widest)
	}
	if len(lines) != 14 || lines[5] != "" || !strings.HasPrefix(visible(lines[6]), "  ╭") {
		t.Errorf("not the wordmark (5 lines), a blank line and the box: %q", visible(text))
	}
	unknown := bannerText(look{colours24, 0}, defaultOrigin, defaultPort)
	if unknown != bannerText(look{colours24, 80}, defaultOrigin, defaultPort) {
		t.Errorf("unknown width: %q", visible(unknown))
	}
}

func TestLayoutByWidth(t *testing.T) {
	long := "https://relay-test.preview.wasmdroid.dev"
	boxWidth := len(long+"/?wisp=ws://127.0.0.1:65535/") + 4
	for _, c := range []struct {
		origin  string
		port    int
		widths  []int
		layouts string // A, C or - (the plain lines) for each width
	}{
		{defaultOrigin, defaultPort, []int{200, 107, 106, 80, 73, 72, 60, 1}, "AACCC---"},
		// A longer link widens the box past the wordmark: A needs 2 + 31 + 3 + the box, C 2 + the box, each one more.
		{long, 65535, []int{2 + 31 + 3 + boxWidth + 1, 2 + 31 + 3 + boxWidth, 2 + boxWidth + 1, 2 + boxWidth, 0}, "ACC-C"},
	} {
		for i, w := range c.widths {
			text := bannerText(look{colours24, w}, c.origin, c.port)
			got := "-"
			if strings.Contains(text, mascotOutline) {
				got = "A"
			} else if text != "" {
				got = "C"
			}
			if got != c.layouts[i:i+1] {
				t.Errorf("%s at %d columns: %s, want %s", c.origin, w, got, c.layouts[i:i+1])
			}
			for _, l := range strings.Split(text, "\n") {
				if n := utf8.RuneCountInString(visible(l)); w > 0 && n > w {
					t.Errorf("%s at %d columns: a line of %d: %q", c.origin, w, n, visible(l))
				}
			}
		}
	}
}

func TestColours256(t *testing.T) {
	for _, w := range []int{120, 80} {
		text := bannerText(look{colours256, w}, defaultOrigin, defaultPort)
		if strings.Contains(text, "38;2;") || strings.Contains(text, "48;2;") || !strings.Contains(text, "38;5;") {
			t.Errorf("width %d: not 256 colours: %q", w, text)
		}
		if w == 120 && !strings.Contains(text, "48;5;") {
			t.Error("the mascot has no two-colour cells")
		}
	}
}

func TestColouredLinesEndWithAReset(t *testing.T) {
	for _, lk := range []look{{colours24, 120}, {colours24, 80}, {colours256, 120}, {colours256, 80}} {
		for _, l := range bannerLines(t, lk, defaultOrigin, defaultPort) {
			if strings.Contains(l, "\x1b[") && !strings.HasSuffix(l, "\x1b[0m") {
				t.Errorf("%+v: %q", lk, l)
			}
			if strings.HasSuffix(l, " ") {
				t.Errorf("%+v: trailing spaces: %q", lk, l)
			}
		}
	}
}

func TestBoxHoldsTheRelaysWords(t *testing.T) {
	for _, c := range []struct {
		origin string
		port   int
		inner  int
	}{
		{defaultOrigin, defaultPort, 48},
		{"https://relay-test.preview.wasmdroid.dev", 65535, 68},
	} {
		words, inner := relayBox(c.origin, c.port, boxMin)
		link := fmt.Sprintf("%s/?wisp=ws://127.0.0.1:%d/", c.origin, c.port)
		if inner != c.inner || inner != max(len(link), 48) {
			t.Errorf("%s: inner width %d, want %d", c.origin, inner, c.inner)
		}
		var texts []string
		for _, w := range words {
			texts = append(texts, w.text)
			if utf8.RuneCountInString(w.text) > inner {
				t.Errorf("%s: %q is wider than %d", c.origin, w.text, inner)
			}
		}
		if texts[0] != sayRuns || words[0].sgr != bold || texts[1] != "Open this link to use it:" ||
			texts[2] != link || words[2].sgr != "" {
			t.Errorf("%s: %q", c.origin, texts[:3])
		}
		// sayAllow wraps at spaces only: joined again, it is the constant.
		if got := strings.Join(texts[3:], " "); got != sayAllow {
			t.Errorf("%s: %q, want %q", c.origin, got, sayAllow)
		}
		for _, l := range box(words, inner, colours24) {
			if n := utf8.RuneCountInString(visible(l)); n != inner+4 {
				t.Errorf("%s: a box line %d wide, want %d: %q", c.origin, n, inner+4, visible(l))
			}
			if !strings.HasSuffix(l, "\x1b[0m") {
				t.Errorf("%s: no reset at the end: %q", c.origin, l)
			}
		}
	}
	words, _ := relayBox(defaultOrigin, defaultPort, boxMin)
	want := []boxLine{
		{"", "Chrome may ask to let wasmdroid reach devices on"},
		{"", "your local network: allow it."},
		{dim, "Press Ctrl+C to stop the relay."},
	}
	if got := words[3:]; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("sayAllow in the box: %q", got)
	}
}

func TestWrapKeepsWords(t *testing.T) {
	for _, c := range []struct {
		s     string
		width int
		want  []string
	}{
		{"aaa bbb cc", 7, []string{"aaa bbb", "cc"}},
		{"aaa bbbbbbbbbb cc", 5, []string{"aaa", "bbbbbbbbbb", "cc"}},
		{"  a  b ", 3, []string{"a b"}},
		{"", 5, nil},
	} {
		if got := wrap(c.s, c.width); fmt.Sprint(got) != fmt.Sprint(c.want) {
			t.Errorf("wrap(%q, %d) = %q, want %q", c.s, c.width, got, c.want)
		}
	}
}

func TestHalfBlockCells(t *testing.T) {
	const a, b ink = 0x112233, 0xaabbcc
	for _, c := range []struct {
		top, bottom ink
		sgr, glyph  string
	}{
		{noInk, noInk, "", " "},
		{a, noInk, "38;2;17;34;51", "▀"},
		{noInk, a, "38;2;17;34;51", "▄"},
		{a, a, "38;2;17;34;51", "█"},
		{a, b, "38;2;17;34;51;48;2;170;187;204", "▀"},
		{textInk, noInk, "39", "▀"},
		{textInk, textInk, "39", "█"},
		// The text colour over a colour, and under one: reverse video keeps it the text colour.
		{textInk, b, "39;48;2;170;187;204;7", "▄"},
		{a, textInk, "39;48;2;17;34;51;7", "▀"},
	} {
		if sgr, glyph := cell(c.top, c.bottom, colours24); sgr != c.sgr || glyph != c.glyph {
			t.Errorf("cell(%#x, %#x) = %q %q, want %q %q", c.top, c.bottom, sgr, glyph, c.sgr, c.glyph)
		}
	}
	// Two colours that are one of the 256: a full block.
	if sgr, glyph := cell(0x000001, 0x000002, colours256); sgr != "38;5;16" || glyph != "█" {
		t.Errorf("256 colours: %q %q", sgr, glyph)
	}
}

func TestNearest256(t *testing.T) {
	for _, c := range []struct{ r, g, b, want int }{
		{0, 0, 0, 16}, {255, 255, 255, 231}, {255, 0, 0, 196}, {0, 95, 135, 24},
		{128, 128, 128, 244}, {8, 8, 8, 232}, {238, 238, 238, 255}, {0x45, 0xd4, 0x83, 78},
	} {
		if got := nearest256(c.r, c.g, c.b); got != c.want {
			t.Errorf("nearest256(%d, %d, %d) = %d, want %d", c.r, c.g, c.b, got, c.want)
		}
	}
}

func TestPixelData(t *testing.T) {
	if len(mascotRows) != 35 || len(mascotInks) != 12 {
		t.Errorf("mascot: %d rows, %d colours", len(mascotRows), len(mascotInks))
	}
	for y, row := range mascotRows {
		for x := range len(row) {
			if _, ok := mascotInks[row[x]]; row[x] != '.' && !ok || len(row) != len(mascotRows[0]) {
				t.Fatalf("mascot row %d, column %d: %q", y, x, row)
			}
		}
	}
	if len(wordmarkRows) != 10 {
		t.Errorf("wordmark: %d rows", len(wordmarkRows))
	}
	for y, row := range wordmarkRows {
		// Columns before 37 spell "wasm", the rest "droid".
		if len(row) != 70 || strings.Contains(row[:37], "d") || strings.Contains(row[37:], "w") || strings.Trim(row, ".wd") != "" {
			t.Errorf("wordmark row %d: %q", y, row)
		}
	}
}
