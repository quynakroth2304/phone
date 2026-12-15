// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

// wasmdroid-relay is wasmdroid's local relay: a Wisp v1 server on 127.0.0.1 that takes WebSockets from one page origin
// only and refuses connections to this computer, its networks and the special address ranges (policy.go). relay.sh
// and relay.ps1 fetch it, check its SHA-256 and run it.
//
//	wasmdroid-relay [-port 6001] [-origin https://wasmdroid.dev]
//
// Exit status: 128 + the signal's number after Ctrl+C or TERM, 3 when the port is in use, 1 or 2 for other failures.
package main

import (
	_ "embed"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	defaultPort   = 6001
	defaultOrigin = "https://wasmdroid.dev"
	exitInUse     = 3
)

// What it prints once it listens: the page's RELAY_SCRIPT_SAYS for the default origin and port. A terminal gets them in
// the start-up banner's box (banner.go).
const (
	sayRuns    = "Your relay runs on this computer."
	sayLink    = "Open this link to use it: %s/?wisp=ws://127.0.0.1:%d/"
	sayAllow   = "Chrome may ask to let wasmdroid reach devices on your local network: allow it. Press Ctrl+C to stop the relay."
	sayStopped = "The relay stopped."
)

// When the port is taken: the command that starts it on another port, from the page's own site.
const (
	sayInUse     = "Port %d on this computer is in use: is the relay already running in another window? Stop what uses the port, or choose another one: %s"
	retryUnix    = "curl -fsSL %s/relay.sh | WASMDROID_RELAY_PORT=6002 sh"
	retryWindows = "$env:WASMDROID_RELAY_PORT = '6002'; irm %s/relay.ps1 | iex"
)

//go:embed LICENSES.md
var licenses string

func main() {
	port := flag.Int("port", defaultPort, "the port on 127.0.0.1 (1 to 65535)")
	origin := flag.String("origin", defaultOrigin, "the one page origin whose WebSockets it takes")
	showLicenses := flag.Bool("licenses", false, "print the licenses of the relay and of the code built into it")
	flag.Parse()
	if *showLicenses {
		fmt.Print(licenses)
		return
	}
	if flag.NArg() > 0 || *port < 1 || *port > 65535 {
		fmt.Fprintln(os.Stderr, "wasmdroid-relay: give -port a number from 1 to 65535 (and no other arguments).")
		os.Exit(2)
	}
	o := normalizeOrigin(*origin)
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(*port)))
	if err != nil {
		if addrInUse(err) {
			fmt.Fprintln(os.Stderr, inUseText(*port, o, runtime.GOOS))
			os.Exit(exitInUse)
		}
		fmt.Fprintf(os.Stderr, "The relay could not listen on 127.0.0.1:%d: %v\n", *port, err)
		os.Exit(1)
	}
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT)
	terminal, width, enable := terminalOut(os.Stdout)
	lk := lookFrom(os.Getenv, terminal, width, runtime.GOOS)
	restore := func() {}
	if lk.colours != 0 {
		// Escape sequences go on only for a banner; if they will not, the plain lines.
		if r, ok := enable(); ok {
			restore = r
		} else {
			lk = look{}
		}
	}
	code := run(ln, os.Stdout, &Relay{Origin: o}, *port, sig, lk)
	restore()
	os.Exit(code)
}

// run serves on ln until a signal comes, then prints sayStopped; it returns the exit status. lk is how it prints.
func run(ln net.Listener, out io.Writer, r *Relay, port int, sig <-chan os.Signal, lk look) int {
	// No log: the server's own error lines could name addresses.
	srv := &http.Server{Handler: r, ReadHeaderTimeout: 10 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	if banner := bannerText(lk, r.Origin, port); banner != "" {
		fmt.Fprint(out, banner)
	} else {
		fmt.Fprintf(out, "%s\n"+sayLink+"\n%s\n", sayRuns, r.Origin, port, sayAllow)
	}
	select {
	case s := <-sig:
		srv.Close()
		fmt.Fprintln(out, sayStopped)
		if n, ok := s.(syscall.Signal); ok {
			return 128 + int(n)
		}
		return 1
	case err := <-served:
		fmt.Fprintf(os.Stderr, "The relay stopped: %v\n", err)
		return 1
	}
}

// normalizeOrigin takes an origin as a browser sends it: lower case, no trailing /; empty is the default.
func normalizeOrigin(s string) string {
	s = strings.ToLower(strings.TrimRight(strings.TrimSpace(s), "/"))
	if s == "" {
		return defaultOrigin
	}
	return s
}

func inUseText(port int, origin, goos string) string {
	retry := retryUnix
	if goos == "windows" {
		retry = retryWindows
	}
	return fmt.Sprintf(sayInUse, port, fmt.Sprintf(retry, origin))
}

func addrInUse(err error) bool { return isAny(err, addrInUseErrors) }

func isRefused(err error) bool { return isAny(err, refusedErrors) }

func isAny(err error, list []error) bool {
	for _, e := range list {
		if errors.Is(err, e) {
			return true
		}
	}
	return false
}
