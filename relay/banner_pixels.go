// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

// The pixels were made once from the wasmdroid mascot (wasmdroid-mascot.svg) and the "wasmdroid" wordmark (Jersey 10
// pixels) and are kept by hand. The mascot's attribution is in LICENSES.md.

package main

// mascotRows is the mascot, 31 × 35 pixels: a letter of mascotInks per pixel, '.' for none.
var mascotRows = []string{
	".......a...............a.......",
	"......aba.............aba......",
	".....abbba...........abbba.....",
	"......aba.............aba......",
	".......a.a...........a.a.......",
	".......aaaaaaaaaaaaaaaaa.......",
	".....aaccccccccccccccccdaa.....",
	"....acceeeeeeeeeeeeeeeeecda....",
	"...aceeeeeeeeeeeeeeeeeeeeeda...",
	"...aceeeeefgeeeeeeefgeeeeeda...",
	"..aceeeeeeggeeeeeeeggeeeeeeda..",
	"..aceeeeeeggeeeeeeeggeeeeeeda..",
	"..aceeeeeeeeeeeeeeeeeeeeeeeda..",
	"..aceeehheeeegeeegeeeehheeeda..",
	"..aceeeeeeeeeegggeeeeeeeeeeda..",
	"..aceeeeeeeeeeeeeeeeeeeeeeeda..",
	"..aceeeeeeeeeeeeeeeeeeeeeeeda..",
	"..aceeeeeeeeeeeeeeeeeeeeeeeda..",
	"..iiiiiiiiiieeeeeeeiiiiiiiiii..",
	"..ijkkkkkkkkieeeeeikkkkkkkkli..",
	".aijkkkkkkkkkiieiikkkkkkkkklia.",
	"accikkkkkkkkkkkikkkkkkkkkkkicda",
	"aceikkkffkkfffkkffkkfffkkkkieda",
	"aceikkkffkkfffkkffkkfffkkkkieda",
	"addikkkkffkfffkffkkffkffkkkidda",
	".aijkkkkffkfkfkffkkffkffkkklia.",
	"..ijkkkkffffkffffkkffkffkkkli..",
	"..ilkkkkkfffkfffkkkfffffkkkli..",
	"...ijkkkkffkkkffkkffkkkffkli...",
	"...ilkkkkffkkkffkkffkkkffkli...",
	"....illkkkkkkkkkkkkkkkkklli....",
	".....iiliiiillllllliiiilii.....",
	".......iceediiiiiiiceedi.......",
	".......adddda.....adddda.......",
	"........aaaa.......aaaa........",
}

// mascotInks are the mascot's 12 colours.
var mascotInks = map[byte]ink{
	'a': 0x0b3f3b,
	'b': 0x7ff3ff,
	'c': 0xa3f8e4,
	'd': 0x14b394,
	'e': 0x2ee6c0,
	'f': 0xffffff,
	'g': 0x0c2626,
	'h': 0xff9bb8,
	'i': 0x1e1546,
	'j': 0x7f63ff,
	'k': 0x654ff0,
	'l': 0x4b38cf,
}

// wordmarkRows is the pixel wordmark, 70 × 10: 'w' for "wasm", 'd' for "droid", '.' for none.
var wordmarkRows = []string{
	"..........................................dd................dd......dd",
	"..........................................dd................dd......dd",
	"ww..ww..ww..wwwww...wwww..ww.ww..ww...dddddd.dd.dd...ddddd......dddddd",
	"ww..ww..ww.wwwwwww.wwwwww.wwwwwwwwww.ddddddd.dddddd.ddddddd.dd.ddddddd",
	"ww..ww..ww......ww.ww.....ww..ww..ww.dd...dd.ddd.d..dd...dd.dd.dd...dd",
	"ww..ww..ww..wwwwww.wwwww..ww..ww..ww.dd...dd.dd.....dd...dd.dd.dd...dd",
	"ww..ww..ww.wwwwwww..wwwww.ww..ww..ww.dd...dd.dd.....dd...dd.dd.dd...dd",
	"www.ww.www.ww...ww.....ww.ww..ww..ww.dd...dd.dd.....dd...dd.dd.dd...dd",
	".wwwwwwww..wwwwwww.wwwwww.ww..ww..ww.ddddddd.dd.....ddddddd.dd.ddddddd",
	"..ww..ww....www.ww..wwww..ww..ww..ww..ddd.dd.dd......ddddd..dd..ddd.dd",
}
