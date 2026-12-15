// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import (
	"os"
	"syscall"
	"unsafe"
)

var (
	kernel32                   = syscall.NewLazyDLL("kernel32.dll")
	getConsoleMode             = kernel32.NewProc("GetConsoleMode")
	setConsoleMode             = kernel32.NewProc("SetConsoleMode")
	getConsoleScreenBufferInfo = kernel32.NewProc("GetConsoleScreenBufferInfo")
)

const enableVirtualTerminalProcessing = 0x0004

// CONSOLE_SCREEN_BUFFER_INFO: the buffer's size, the cursor, the attributes, the window's edges, the largest window.
type consoleScreenBufferInfo struct {
	size, cursor             [2]int16
	attributes               uint16
	left, top, right, bottom int16
	maxWindow                [2]int16
}

// terminalOut tells whether f is a console and its width in columns; enable turns its escape sequences on and returns
// what gives the console its mode back, or not ok when they cannot be turned on.
func terminalOut(f *os.File) (terminal bool, width int, enable func() (restore func(), ok bool)) {
	h := f.Fd()
	var mode uint32
	if ok, _, _ := getConsoleMode.Call(h, uintptr(unsafe.Pointer(&mode))); ok == 0 {
		return false, 0, func() (func(), bool) { return func() {}, false } // a pipe or a file
	}
	var info consoleScreenBufferInfo
	if ok, _, _ := getConsoleScreenBufferInfo.Call(h, uintptr(unsafe.Pointer(&info))); ok != 0 {
		width = int(info.right - info.left + 1)
	}
	return true, width, func() (func(), bool) {
		if mode&enableVirtualTerminalProcessing != 0 {
			return func() {}, true
		}
		if ok, _, _ := setConsoleMode.Call(h, uintptr(mode|enableVirtualTerminalProcessing)); ok == 0 {
			return nil, false
		}
		return func() { setConsoleMode.Call(h, uintptr(mode)) }, true
	}
}
