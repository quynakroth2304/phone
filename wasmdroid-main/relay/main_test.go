// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import (
	"bytes"
	"errors"
	"net"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// What it prints in the plain look, for the default origin and port: the page's RELAY_SCRIPT_SAYS (scripts.test.mjs
// checks the page's file against these constants).
func TestPrintsThreeLinesThenStoppedOnSignal(t *testing.T) {
	runUntilStopped(t, look{}, "Your relay runs on this computer.\n"+
		"Open this link to use it: https://wasmdroid.dev/?wisp=ws://127.0.0.1:6001/\n"+
		"Chrome may ask to let wasmdroid reach devices on your local network: allow it. Press Ctrl+C to stop the relay.\n")
}

// In a terminal it prints the banner instead, and the same last line.
func TestPrintsBannerThenStoppedOnSignal(t *testing.T) {
	lk := lookFrom(envOf("COLORTERM", "truecolor", "TERM", "xterm"), true, 120, "darwin")
	banner := bannerText(lk, defaultOrigin, defaultPort)
	if !strings.Contains(banner, "https://wasmdroid.dev/?wisp=ws://127.0.0.1:6001/") {
		t.Fatalf("banner %q", banner)
	}
	runUntilStopped(t, lk, banner)
}

// runUntilStopped runs the relay on a free port for the default origin and port until it printed want, then sends
// Ctrl+C: it must exit with 130 after "The relay stopped." and free the port.
func runUntilStopped(t *testing.T, lk look, want string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	var out syncBuffer
	sig := make(chan os.Signal, 1)
	code := make(chan int, 1)
	go func() { code <- run(ln, &out, &Relay{Origin: normalizeOrigin("")}, defaultPort, sig, lk) }()
	for deadline := time.Now().Add(5 * time.Second); out.String() != want; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("printed %q", out.String())
		}
	}
	sig <- os.Interrupt
	if c := <-code; c != 130 {
		t.Fatalf("exit status %d, want 130", c)
	}
	if got := out.String(); got != want+"The relay stopped.\n" {
		t.Fatalf("printed %q", got)
	}
	// The port is free again.
	again, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("the port stayed taken: %v", err)
	}
	again.Close()
}

func TestNormalizeOrigin(t *testing.T) {
	for in, want := range map[string]string{
		"": "https://wasmdroid.dev", " ": "https://wasmdroid.dev", "/": "https://wasmdroid.dev",
		"https://test.wasmdroid.dev": "https://test.wasmdroid.dev", " HTTPS://Test.Wasmdroid.dev/ ": "https://test.wasmdroid.dev",
		"http://127.0.0.1:8497//": "http://127.0.0.1:8497",
	} {
		if got := normalizeOrigin(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func TestPortInUse(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	_, err = net.Listen("tcp", ln.Addr().String())
	if err == nil || !addrInUse(err) {
		t.Fatalf("second listen: %v, want in use", err)
	}
	if got := inUseText(6001, defaultOrigin, "darwin"); got != "Port 6001 on this computer is in use: is the relay already running in another window? Stop what uses the port, or choose another one: curl -fsSL https://wasmdroid.dev/relay.sh | WASMDROID_RELAY_PORT=6002 sh" {
		t.Errorf("unix: %q", got)
	}
	if got := inUseText(6001, defaultOrigin, "windows"); got != "Port 6001 on this computer is in use: is the relay already running in another window? Stop what uses the port, or choose another one: $env:WASMDROID_RELAY_PORT = '6002'; irm https://wasmdroid.dev/relay.ps1 | iex" {
		t.Errorf("windows: %q", got)
	}
}

func TestLicenses(t *testing.T) {
	for _, s := range []string{"MIT", "Android robot is reproduced or modified from work created and shared by Google", "https://creativecommons.org/licenses/by/3.0/", "github.com/coder/websocket (ISC)", "Copyright (c) 2025 Coder", "Copyright 2009 The Go Authors."} {
		if !strings.Contains(licenses, s) {
			t.Errorf("LICENSES.md lacks %q", s)
		}
	}
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// A pipe is no terminal, and what terminalOut hands back can be called.
func TestTerminalOutOnAPipe(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	defer w.Close()
	terminal, width, enable := terminalOut(w)
	if terminal || width != 0 || enable == nil {
		t.Fatalf("terminal %v, width %d, enable nil %v", terminal, width, enable == nil)
	}
	if restore, _ := enable(); restore != nil {
		restore()
	}
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("write failed") }

// A write that fails does not stop the relay from serving until the signal.
func TestRunServesWhenWritesFail(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	sig := make(chan os.Signal, 1)
	code := make(chan int, 1)
	go func() {
		code <- run(ln, failingWriter{}, &Relay{Origin: defaultOrigin}, defaultPort, sig, look{colours24, 120})
	}()
	var conn net.Conn
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if conn, err = net.Dial("tcp", addr); err == nil {
			conn.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("not serving: %v", err)
		}
	}
	select {
	case c := <-code:
		t.Fatalf("run returned %d before the signal", c)
	case <-time.After(100 * time.Millisecond):
	}
	sig <- os.Interrupt
	if c := <-code; c != 130 {
		t.Fatalf("exit status %d, want 130", c)
	}
}
