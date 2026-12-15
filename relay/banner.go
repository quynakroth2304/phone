// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import (
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

// look is how the relay prints its start-up lines: colours 0 for the plain lines, else a banner in 256 or 24-bit
// colour for a terminal width columns wide (0 when unknown).
type look struct {
	colours int
	width   int
}

const (
	colours256 = 256
	colours24  = 1 << 24
)

// lookFrom picks the look: the plain lines unless stdout is a terminal and the environment allows colours.
func lookFrom(getenv func(string) string, terminal bool, width int, goos string) look {
	if !terminal || getenv("NO_COLOR") != "" || getenv("TERM") == "dumb" {
		return look{}
	}
	// Windows has no TERM; only Windows Terminal is known to draw the box and block characters one column wide.
	if goos == "windows" && getenv("WT_SESSION") == "" || goos != "windows" && getenv("TERM") == "" {
		return look{}
	}
	if c := strings.ToLower(getenv("COLORTERM")); c == "truecolor" || c == "24bit" || goos == "windows" {
		return look{colours: colours24, width: width}
	}
	return look{colours: colours256, width: width}
}

// ink is a pixel's colour: 0xRRGGBB, noInk (no pixel), or textInk (the terminal's own text colour).
type ink int32

const (
	noInk   ink = -1
	textInk ink = -2
	green   ink = 0x45d483
)

// "wasm" in the terminal's text colour, "droid" in green.
var wordmarkInks = map[byte]ink{'w': textInk, 'd': green}

const (
	reset = "\x1b[0m"
	bold  = "1" // SGR parameters for the box's text
	dim   = "2"
)

// Sizes in columns.
const (
	indent     = 2  // before the banner
	gap        = 3  // between the mascot and the wordmark and box (layout A)
	boxMin     = 48 // the box's least inner width in layout A
	boxBorders = 4  // "│ " and " │"
)

// bannerText is the start-up banner for lk, or "" for the plain lines. Layout A, the mascot on the left of the wordmark
// and the box, when the terminal is wide enough; else layout C, the wordmark over the box; else "".
func bannerText(lk look, origin string, port int) string {
	if lk.colours == 0 {
		return ""
	}
	mascot := halfBlocks(picture(mascotRows, mascotInks), lk.colours)
	wordmark := halfBlocks(picture(wordmarkRows, wordmarkInks), lk.colours)
	wordWidth := utf8.RuneCountInString(wordmarkRows[0])
	mascotWidth := utf8.RuneCountInString(mascotRows[0])
	// Layout A's box is boxMin wide at least; layout C's is as wide as the wordmark. A terminal needs one column more.
	rightA := newRight(wordmark, origin, port, boxMin, lk.colours)
	rightC := newRight(wordmark, origin, port, wordWidth-boxBorders, lk.colours)
	needA := indent + mascotWidth + gap + max(wordWidth, rightA.width)
	needC := indent + max(wordWidth, rightC.width)
	width := lk.width
	if width == 0 {
		width = needC + 1
	}
	var lines []string
	switch {
	case width > needA:
		n := max(len(mascot), len(rightA.lines))
		left := column(mascot, n, spaces(mascotWidth))
		for i, r := range column(rightA.lines, n, "") {
			lines = append(lines, spaces(indent)+left[i]+spaces(gap)+r)
		}
	case width > needC:
		for _, r := range rightC.lines {
			lines = append(lines, spaces(indent)+r)
		}
	default:
		return ""
	}
	for i, l := range lines {
		lines[i] = strings.TrimRight(l, " ")
	}
	return "\n" + strings.Join(lines, "\n") + "\n\n"
}

// rightColumn is the wordmark over the relay's box and its width in columns.
type rightColumn struct {
	lines []string
	width int
}

// newRight puts the box, at least minInner columns wide inside, under the wordmark.
func newRight(wordmark []string, origin string, port, minInner, colours int) rightColumn {
	words, inner := relayBox(origin, port, minInner)
	lines := append(append(append([]string{}, wordmark...), ""), box(words, inner, colours)...)
	return rightColumn{lines, inner + boxBorders}
}

// column centres lines vertically in n rows, filling the rest with blank.
func column(lines []string, n int, blank string) []string {
	out := make([]string, n)
	top := (n - len(lines)) / 2
	for i := range out {
		out[i] = blank
		if j := i - top; j >= 0 && j < len(lines) {
			out[i] = lines[j]
		}
	}
	return out
}

func spaces(n int) string { return strings.Repeat(" ", max(0, n)) }

// picture turns rows of letters into pixels; an odd height gets an empty row below.
func picture(rows []string, inks map[byte]ink) [][]ink {
	px := make([][]ink, len(rows)+len(rows)%2)
	for y := range px {
		px[y] = make([]ink, len(rows[0]))
		for x := range px[y] {
			px[y][x] = noInk
			if y < len(rows) && rows[y][x] != '.' {
				px[y][x] = inks[rows[y][x]]
			}
		}
	}
	return px
}

// halfBlocks draws two pixel rows per line, each line as wide as the picture and ending without colours set.
func halfBlocks(px [][]ink, colours int) []string {
	var out []string
	for y := 0; y+1 < len(px); y += 2 {
		var s strings.Builder
		pen := ""
		for x := range px[y] {
			sgr, glyph := cell(px[y][x], px[y+1][x], colours)
			if sgr != pen {
				s.WriteString(sgrSeq(sgr))
				pen = sgr
			}
			s.WriteString(glyph)
		}
		if pen != "" {
			s.WriteString(reset)
		}
		out = append(out, s.String())
	}
	return out
}

// cell is one character for two pixels: its SGR parameters and its glyph.
func cell(top, bottom ink, colours int) (sgr, glyph string) {
	switch {
	case top == noInk && bottom == noInk:
		return "", " "
	case bottom == noInk:
		return fg(top, colours), "▀"
	case top == noInk:
		return fg(bottom, colours), "▄"
	}
	t, b := fg(top, colours), fg(bottom, colours)
	switch {
	case t == b:
		return t, "█"
	// The text colour has no background code: reverse video shows the foreground as the background.
	case top == textInk:
		return "39;" + bg(bottom, colours) + ";7", "▄"
	case bottom == textInk:
		return "39;" + bg(top, colours) + ";7", "▀"
	}
	return t + ";" + bg(bottom, colours), "▀"
}

func sgrSeq(sgr string) string {
	if sgr == "" {
		return reset
	}
	return "\x1b[0;" + sgr + "m"
}

func fg(c ink, colours int) string {
	if c == textInk {
		return "39"
	}
	return "38;" + colourSpec(c, colours)
}

func bg(c ink, colours int) string { return "48;" + colourSpec(c, colours) }

// colourSpec is the SGR colour after 38 or 48: "2;R;G;B", or "5;N" for the nearest of the 256 xterm colours.
func colourSpec(c ink, colours int) string {
	r, g, b := int(c>>16&0xff), int(c>>8&0xff), int(c&0xff)
	if colours == colours24 {
		return fmt.Sprintf("2;%d;%d;%d", r, g, b)
	}
	return "5;" + strconv.Itoa(nearest256(r, g, b))
}

// nearest256 is the closest xterm colour from the 6 × 6 × 6 cube (16 to 231) and the grey ramp (232 to 255); 0 to 15
// are left out, as terminal themes change them.
func nearest256(r, g, b int) int {
	levels := [6]int{0, 95, 135, 175, 215, 255}
	best, bestD := 0, -1
	try := func(n, cr, cg, cb int) {
		if d := (r-cr)*(r-cr) + (g-cg)*(g-cg) + (b-cb)*(b-cb); bestD < 0 || d < bestD {
			best, bestD = n, d
		}
	}
	for i := range 216 {
		try(16+i, levels[i/36], levels[i/6%6], levels[i%6])
	}
	for i := range 24 {
		v := 8 + 10*i
		try(232+i, v, v, v)
	}
	return best
}

// boxLine is a line of the box's text and its SGR parameters ("" for none).
type boxLine struct{ sgr, text string }

// relayBox is the box's words, the same as the plain lines': sayRuns in bold, the link alone on its line and unstyled
// so terminals find it, then sayAllow wrapped at spaces, its last sentence (how to stop) dim. inner is the box's width.
func relayBox(origin string, port, minInner int) (lines []boxLine, inner int) {
	label, linkFormat, _ := strings.Cut(sayLink, ": ")
	link := fmt.Sprintf(linkFormat, origin, port)
	inner = max(utf8.RuneCountInString(link), minInner)
	lines = []boxLine{{bold, sayRuns}, {"", label + ":"}, {"", link}}
	sentences := strings.SplitAfter(sayAllow, ". ")
	for i, s := range sentences {
		sgr := ""
		if i == len(sentences)-1 {
			sgr = dim
		}
		for _, l := range wrap(s, inner) {
			lines = append(lines, boxLine{sgr, l})
		}
	}
	return lines, inner
}

// wrap breaks s at spaces into lines of at most width characters; a longer word gets a line of its own.
func wrap(s string, width int) []string {
	var lines []string
	line := ""
	for _, word := range strings.Fields(s) {
		switch {
		case line == "":
			line = word
		case utf8.RuneCountInString(line)+1+utf8.RuneCountInString(word) <= width:
			line += " " + word
		default:
			lines = append(lines, line)
			line = word
		}
	}
	if line != "" {
		lines = append(lines, line)
	}
	return lines
}

// box frames lines in a rounded green border around inner columns; each line ends with a reset.
func box(lines []boxLine, inner, colours int) []string {
	pen := "\x1b[" + fg(green, colours) + "m"
	out := []string{pen + "╭" + strings.Repeat("─", inner+2) + "╮" + reset}
	for _, l := range lines {
		text := l.text
		if l.sgr != "" {
			text = "\x1b[" + l.sgr + "m" + text + reset
		}
		out = append(out, pen+"│ "+reset+text+spaces(inner-utf8.RuneCountInString(l.text))+pen+" │"+reset)
	}
	return append(out, pen+"╰"+strings.Repeat("─", inner+2)+"╯"+reset)
}
