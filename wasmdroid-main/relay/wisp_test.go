// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

const page = "https://wasmdroid.dev"

// loopbackOnly lets the tests' own servers on 127.0.0.1 through and refuses the rest.
func loopbackOnly(a netip.Addr) bool { return a != netip.MustParseAddr("127.0.0.1") }

func relayServer(t *testing.T, refuse func(netip.Addr) bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(&Relay{Origin: page, Refuse: refuse})
	t.Cleanup(srv.Close)
	return srv
}

type pkt struct {
	typ     byte
	id      uint32
	payload []byte
}

type client struct {
	t       *testing.T
	c       *websocket.Conn
	ctx     context.Context
	seen    []pkt // every packet read
	pending []pkt // read by await, not yet taken
}

// dial opens a Wisp connection with the page's Origin and takes the server's first packet, CONTINUE on stream 0.
func dial(t *testing.T, srv *httptest.Server) *client {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {page}}})
	if err != nil {
		t.Fatal(err)
	}
	c.SetReadLimit(maxMessage)
	t.Cleanup(func() { c.CloseNow() })
	cl := &client{t: t, c: c, ctx: ctx}
	if p := cl.next(); p.typ != pktContinue || p.id != 0 || binary.LittleEndian.Uint32(p.payload) != queueSize {
		t.Fatalf("first packet %+v, want CONTINUE 0 %d", p, queueSize)
	}
	return cl
}

func (cl *client) send(typ byte, id uint32, payload []byte) {
	cl.t.Helper()
	if err := cl.c.Write(cl.ctx, websocket.MessageBinary, packet(typ, id, payload)); err != nil {
		cl.t.Fatal(err)
	}
}

func (cl *client) connect(typ byte, id uint32, host string, port int) {
	cl.send(pktConnect, id, append([]byte{typ, byte(port), byte(port >> 8)}, host...))
}

func (cl *client) next() pkt {
	cl.t.Helper()
	_, m, err := cl.c.Read(cl.ctx)
	if err != nil {
		cl.t.Fatal(err)
	}
	if len(m) < 5 {
		cl.t.Fatalf("short packet %x", m)
	}
	p := pkt{m[0], binary.LittleEndian.Uint32(m[1:5]), m[5:]}
	cl.seen = append(cl.seen, p)
	return p
}

// await takes the first packet of typ on stream id, read before or now; the others stay pending.
func (cl *client) await(typ byte, id uint32) pkt {
	cl.t.Helper()
	for i, p := range cl.pending {
		if p.typ == typ && p.id == id {
			cl.pending = append(cl.pending[:i], cl.pending[i+1:]...)
			return p
		}
	}
	for {
		p := cl.next()
		if p.typ == typ && p.id == id {
			return p
		}
		cl.pending = append(cl.pending, p)
	}
}

func (cl *client) awaitClose(id uint32, reason byte) {
	cl.t.Helper()
	if p := cl.await(pktClose, id); len(p.payload) != 1 || p.payload[0] != reason {
		cl.t.Fatalf("stream %d: CLOSE %x, want %#x", id, p.payload, reason)
	}
}

// tcpServer runs serve on each connection to a listener on 127.0.0.1 and returns its port.
func tcpServer(t *testing.T, serve func(net.Conn)) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go serve(c)
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestOrigin(t *testing.T) {
	srv := relayServer(t, loopbackOnly)
	upgrade := func(path string, origins ...string) int {
		req, _ := http.NewRequest("GET", srv.URL+path, nil)
		for k, v := range map[string]string{"Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="} {
			req.Header.Set(k, v)
		}
		for _, o := range origins {
			req.Header.Add("Origin", o)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	for _, c := range []struct {
		path    string
		origins []string
		want    int
	}{
		{"/", []string{page}, http.StatusSwitchingProtocols},
		{"/wisp/", []string{page}, http.StatusSwitchingProtocols},
		{"/", nil, http.StatusForbidden},
		{"/", []string{""}, http.StatusForbidden},
		{"/", []string{"null"}, http.StatusForbidden},
		{"/", []string{"https://evil.example"}, http.StatusForbidden},
		{"/", []string{"http://wasmdroid.dev"}, http.StatusForbidden},
		{"/", []string{"https://wasmdroid.dev.evil.example"}, http.StatusForbidden},
		{"/", []string{"https://wasmdroid.dev:443"}, http.StatusForbidden},
		{"/", []string{"https://wasmdroid.dev/"}, http.StatusForbidden},
		{"/", []string{page, "https://evil.example"}, http.StatusForbidden},
		{"/", []string{page, page}, http.StatusForbidden},
		{"/x", []string{page}, http.StatusNotFound},
	} {
		if got := upgrade(c.path, c.origins...); got != c.want {
			t.Errorf("%s with Origin %q: %d, want %d", c.path, c.origins, got, c.want)
		}
	}
	res, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUpgradeRequired {
		t.Errorf("plain GET: %d", res.StatusCode)
	}
}

func TestTCPStream(t *testing.T) {
	srv := relayServer(t, loopbackOnly)
	gone := make(chan struct{}, 2)
	port := tcpServer(t, func(c net.Conn) {
		io.Copy(c, c) // echo until the relay closes the connection
		c.Close()
		gone <- struct{}{}
	})
	cl := dial(t, srv)
	cl.connect(streamTCP, 1, "127.0.0.1", port)
	cl.send(pktData, 1, []byte("hello"))
	if p := cl.await(pktData, 1); string(p.payload) != "hello" {
		t.Fatalf("echo %q", p.payload)
	}
	// After every 32 packets written to the host, the stream's credit: the buffer's free packets.
	var want bytes.Buffer
	for i := range continueEvery {
		b := []byte(strconv.Itoa(i) + ",")
		want.Write(b)
		cl.send(pktData, 1, b)
	}
	var echoed bytes.Buffer
	credit := -1
	for echoed.Len() < want.Len() || credit < 0 {
		switch p := cl.next(); {
		case p.typ == pktData && p.id == 1:
			echoed.Write(p.payload)
		case p.typ == pktContinue && p.id == 1:
			credit = int(binary.LittleEndian.Uint32(p.payload))
		}
	}
	if echoed.String() != want.String() {
		t.Fatalf("echoed %q, want %q", echoed.String(), want.String())
	}
	if credit < 1 || credit > queueSize {
		t.Fatalf("CONTINUE %d", credit)
	}
	// The client's CLOSE closes the host connection; no CLOSE comes back.
	cl.send(pktClose, 1, []byte{closeNormal})
	select {
	case <-gone:
	case <-time.After(5 * time.Second):
		t.Fatal("the host connection stayed open after CLOSE")
	}
	// Packets for a closed or unknown stream are ignored, and the connection goes on.
	cl.send(pktData, 1, []byte("late"))
	cl.send(pktClose, 99, []byte{closeNormal})
	cl.connect(streamTCP, 2, "127.0.0.1", port)
	cl.send(pktData, 2, []byte("again"))
	if p := cl.await(pktData, 2); string(p.payload) != "again" {
		t.Fatalf("second stream %q", p.payload)
	}
	for _, p := range cl.seen {
		if p.id == 1 && p.typ == pktClose {
			t.Fatal("a CLOSE for the stream the client closed")
		}
	}
}

// The host closing its side ends the stream: what it sent, then CLOSE 0x02.
func TestHostCloses(t *testing.T) {
	srv := relayServer(t, loopbackOnly)
	port := tcpServer(t, func(c net.Conn) {
		c.Write([]byte("bye"))
		c.Close()
	})
	cl := dial(t, srv)
	cl.connect(streamTCP, 7, "127.0.0.1", port)
	if p := cl.await(pktData, 7); string(p.payload) != "bye" {
		t.Fatalf("got %q", p.payload)
	}
	cl.awaitClose(7, closeNormal)
}

// The WebSocket's end closes every stream's host connection.
func TestWebSocketEndClosesStreams(t *testing.T) {
	srv := relayServer(t, loopbackOnly)
	gone := make(chan struct{}, 2)
	port := tcpServer(t, func(c net.Conn) {
		c.Write([]byte("up"))
		io.Copy(io.Discard, c)
		c.Close()
		gone <- struct{}{}
	})
	cl := dial(t, srv)
	cl.connect(streamTCP, 1, "127.0.0.1", port)
	cl.connect(streamTCP, 2, "127.0.0.1", port)
	cl.await(pktData, 1)
	cl.await(pktData, 2)
	cl.c.Close(websocket.StatusNormalClosure, "")
	for range 2 {
		select {
		case <-gone:
		case <-time.After(5 * time.Second):
			t.Fatal("a host connection stayed open after the WebSocket closed")
		}
	}
}

func TestUDPStream(t *testing.T) {
	srv := relayServer(t, loopbackOnly)
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	go func() {
		buf := make([]byte, 65535)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			pc.WriteTo(append([]byte("re:"), buf[:n]...), from)
		}
	}()
	cl := dial(t, srv)
	port := pc.LocalAddr().(*net.UDPAddr).Port
	cl.connect(streamUDP, 3, "127.0.0.1", port)
	for _, d := range []string{"one", "two"} {
		cl.send(pktData, 3, []byte(d))
		if p := cl.await(pktData, 3); string(p.payload) != "re:"+d {
			t.Fatalf("datagram %q", p.payload)
		}
	}
	cl.send(pktClose, 3, []byte{closeNormal})
	// A closed UDP port answers with ICMP port unreachable: CLOSE "refused".
	dead, _ := net.ListenPacket("udp", "127.0.0.1:0")
	deadPort := dead.LocalAddr().(*net.UDPAddr).Port
	dead.Close()
	cl.connect(streamUDP, 4, "127.0.0.1", deadPort)
	cl.send(pktData, 4, []byte("anyone?"))
	cl.awaitClose(4, closeRefused)
}

// With the relay's own rules: this computer, its networks and the special ranges are refused, by name or address.
func TestRefusedTargets(t *testing.T) {
	srv := relayServer(t, nil)
	reached := make(chan struct{}, 8)
	port := tcpServer(t, func(c net.Conn) {
		c.Close()
		reached <- struct{}{}
	})
	cl := dial(t, srv)
	id := uint32(10)
	for _, host := range []string{"localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1", "0.0.0.0", "64:ff9b::7f00:1", "10.0.0.1", "192.168.1.1", "169.254.169.254"} {
		for _, typ := range []byte{streamTCP, streamUDP} {
			id++
			cl.connect(typ, id, host, port)
			cl.awaitClose(id, closeUnreachable)
		}
	}
	select {
	case <-reached:
		t.Fatal("a refused target was reached")
	case <-time.After(200 * time.Millisecond):
	}
}

func TestInvalidConnect(t *testing.T) {
	srv := relayServer(t, loopbackOnly)
	cl := dial(t, srv)
	cl.connect(3, 1, "127.0.0.1", 80)
	cl.awaitClose(1, closeInvalid)
	cl.connect(streamTCP, 2, "", 80)
	cl.awaitClose(2, closeInvalid)
	cl.send(pktConnect, 3, []byte{streamTCP, 80})
	cl.awaitClose(3, closeInvalid)
	cl.connect(streamTCP, 4, "\xff\xfe", 80)
	cl.awaitClose(4, closeInvalid)
	// A closed TCP port: "refused".
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	deadPort := ln.Addr().(*net.TCPAddr).Port
	ln.Close()
	cl.connect(streamTCP, 5, "127.0.0.1", deadPort)
	cl.awaitClose(5, closeRefused)
}
