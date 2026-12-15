// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

// Wisp v1 (https://github.com/MercuryWorkshop/wisp-protocol), as the page's client speaks it:
// packets [type u8][stream id u32 LE][payload]; CONNECT (type u8: 1 TCP, 2 UDP; port u16 LE; host), DATA, CONTINUE
// (buffer remaining u32: TCP streams' credit in packets), CLOSE (reason u8). The server opens with CONTINUE on stream 0.

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"
)

const (
	pktConnect  = 0x01
	pktData     = 0x02
	pktContinue = 0x03
	pktClose    = 0x04

	streamTCP = 0x01
	streamUDP = 0x02

	closeNormal      = 0x02
	closeNetwork     = 0x03
	closeInvalid     = 0x41
	closeUnreachable = 0x42
	closeTimeout     = 0x43
	closeRefused     = 0x44

	queueSize     = 128 // the packets a stream buffers towards its host; a TCP stream's credit
	continueEvery = queueSize / 4
	readSize      = 64 << 10
	maxMessage    = 1 << 20
	dialTimeout   = 30 * time.Second
)

// Relay serves Wisp to WebSockets whose Origin is exactly Origin.
type Relay struct {
	Origin string
	// Refuse reports whether an address may not be reached; nil is defaultRefuse (tests allow loopback).
	Refuse func(netip.Addr) bool
}

func (r *Relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.Header.Get("Upgrade") == "" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusUpgradeRequired)
		io.WriteString(w, "wasmdroid's relay: a Wisp server for one page.\n")
		return
	}
	// One Origin header, the page's: other sites in the browser, and clients without one, are refused.
	if o := req.Header.Values("Origin"); len(o) != 1 || o[0] != r.Origin {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	if !strings.HasSuffix(req.URL.Path, "/") {
		http.NotFound(w, req)
		return
	}
	c, err := websocket.Accept(w, req, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	c.SetReadLimit(maxMessage)
	refuse := r.Refuse
	if refuse == nil {
		refuse = defaultRefuse
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &session{c: c, ctx: ctx, streams: map[uint32]*stream{}, dialer: &net.Dialer{Timeout: dialTimeout, Control: control(refuse)}}
	s.run()
	cancel()
	s.closeAll()
	c.CloseNow()
}

type session struct {
	c      *websocket.Conn
	ctx    context.Context
	dialer *net.Dialer
	mu     sync.Mutex
	// guarded by mu
	streams map[uint32]*stream
}

type stream struct {
	s    *session
	id   uint32
	udp  bool
	in   chan []byte
	done chan struct{}
	once sync.Once
	mu   sync.Mutex
	// guarded by mu
	conn   net.Conn
	closed bool
}

func packet(typ byte, id uint32, payload []byte) []byte {
	b := make([]byte, 5+len(payload))
	b[0] = typ
	binary.LittleEndian.PutUint32(b[1:], id)
	copy(b[5:], payload)
	return b
}

func continuePacket(id uint32, remaining int) []byte {
	return packet(pktContinue, id, binary.LittleEndian.AppendUint32(nil, uint32(remaining)))
}

func (s *session) send(b []byte) error {
	return s.c.Write(s.ctx, websocket.MessageBinary, b)
}

func (s *session) run() {
	if s.send(continuePacket(0, queueSize)) != nil {
		return
	}
	for {
		typ, m, err := s.c.Read(s.ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageBinary || len(m) < 5 {
			continue
		}
		id := binary.LittleEndian.Uint32(m[1:5])
		switch m[0] {
		case pktConnect:
			s.connect(id, m[5:])
		case pktData:
			s.data(id, m[5:])
		case pktClose:
			if st := s.get(id); st != nil {
				st.end(0, false)
			}
		}
	}
}

func (s *session) get(id uint32) *stream {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.streams[id]
}

func (s *session) remove(st *stream) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.streams[st.id] == st {
		delete(s.streams, st.id)
	}
}

func (s *session) closeAll() {
	s.mu.Lock()
	all := make([]*stream, 0, len(s.streams))
	for _, st := range s.streams {
		all = append(all, st)
	}
	s.mu.Unlock()
	for _, st := range all {
		st.end(0, false)
	}
}

func (s *session) connect(id uint32, p []byte) {
	if len(p) < 4 || (p[0] != streamTCP && p[0] != streamUDP) || !utf8.Valid(p[3:]) {
		s.send(packet(pktClose, id, []byte{closeInvalid}))
		return
	}
	st := &stream{s: s, id: id, udp: p[0] == streamUDP, in: make(chan []byte, queueSize), done: make(chan struct{})}
	s.mu.Lock()
	old := s.streams[id]
	s.streams[id] = st
	s.mu.Unlock()
	if old != nil {
		old.end(0, false)
	}
	go st.open(string(p[3:]), int(binary.LittleEndian.Uint16(p[1:3])))
}

// data queues a DATA packet for its stream: a TCP stream's client keeps to its credit, so this waits only for a
// client that does not; a UDP datagram that finds the queue full is dropped, as a NAT would.
func (s *session) data(id uint32, p []byte) {
	st := s.get(id)
	if st == nil {
		return
	}
	if st.udp {
		select {
		case st.in <- p:
		default:
		}
		return
	}
	select {
	case st.in <- p:
	case <-st.done:
	case <-s.ctx.Done():
	}
}

func (st *stream) open(host string, port int) {
	network := "tcp"
	if st.udp {
		network = "udp"
	}
	ctx, cancel := context.WithCancel(st.s.ctx)
	go func() {
		select {
		case <-st.done:
			cancel()
		case <-ctx.Done():
		}
	}()
	conn, err := st.s.dialer.DialContext(ctx, network, net.JoinHostPort(host, strconv.Itoa(port)))
	cancel()
	if err != nil {
		st.end(dialReason(err), true)
		return
	}
	st.mu.Lock()
	if st.closed {
		st.mu.Unlock()
		conn.Close()
		return
	}
	st.conn = conn
	st.mu.Unlock()
	go st.toHost(conn)
	st.fromHost(conn)
}

func (st *stream) toHost(conn net.Conn) {
	for sent := 1; ; sent++ {
		var b []byte
		select {
		case <-st.done:
			return
		case b = <-st.in:
		}
		if _, err := conn.Write(b); err != nil {
			if st.udp && !isRefused(err) {
				continue // a datagram lost
			}
			st.end(readReason(err), true)
			return
		}
		if !st.udp && sent%continueEvery == 0 {
			if st.s.send(continuePacket(st.id, queueSize-len(st.in))) != nil {
				return
			}
		}
	}
}

func (st *stream) fromHost(conn net.Conn) {
	buf := make([]byte, readSize)
	for {
		n, err := conn.Read(buf)
		if n > 0 && st.s.send(packet(pktData, st.id, buf[:n])) != nil {
			st.end(0, false)
			return
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				st.end(closeNormal, true)
			} else {
				st.end(readReason(err), true)
			}
			return
		}
	}
}

// end closes the stream once; tell sends CLOSE with reason (not when the client closed it, nor after the WebSocket).
func (st *stream) end(reason byte, tell bool) {
	st.once.Do(func() {
		st.mu.Lock()
		st.closed = true
		conn := st.conn
		st.mu.Unlock()
		close(st.done)
		if conn != nil {
			conn.Close()
		}
		st.s.remove(st)
		if tell {
			st.s.send(packet(pktClose, st.id, []byte{reason}))
		}
	})
}

func dialReason(err error) byte {
	var ne net.Error
	switch {
	case isRefused(err):
		return closeRefused
	case errors.As(err, &ne) && ne.Timeout():
		return closeTimeout
	}
	return closeUnreachable
}

// readReason: a closed UDP port (ICMP port unreachable) is "refused", which the page gives the guest as such.
func readReason(err error) byte {
	if isRefused(err) {
		return closeRefused
	}
	return closeNetwork
}
