// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import (
	"errors"
	"net"
	"net/netip"
	"testing"
	"time"
)

// fakeInterfaces makes interfaceAddrs return addrs (a nil mask: an address without one) for the test's length.
func fakeInterfaces(t *testing.T, addrs ...net.Addr) {
	t.Helper()
	was := interfaceAddrs
	interfaceAddrs = func() ([]net.Addr, error) { return addrs, nil }
	t.Cleanup(func() { interfaceAddrs = was })
}

// ipNet is an interface address with a mask of ones out of bits, or none for ones < 0.
func ipNet(ip string, ones, bits int) *net.IPNet {
	n := &net.IPNet{IP: net.ParseIP(ip)}
	if ones >= 0 {
		n.Mask = net.CIDRMask(ones, bits)
	}
	return n
}

// lastOf is a prefix's last address.
func lastOf(p netip.Prefix) netip.Addr {
	a := p.Masked().Addr()
	if a.Is4() {
		v := a.As4()
		for i := p.Bits(); i < 32; i++ {
			v[i/8] |= 0x80 >> (i % 8)
		}
		return netip.AddrFrom4(v)
	}
	v := a.As16()
	for i := p.Bits(); i < 128; i++ {
		v[i/8] |= 0x80 >> (i % 8)
	}
	return netip.AddrFrom16(v)
}

func verdict(a string) string {
	if defaultRefuse(netip.MustParseAddr(a)) {
		return "refused"
	}
	return "allowed"
}

// The cases of the Python launcher's tests, with the same interfaces: this computer's networks (an IPv6 address with
// a /128 mask covers its /64, one without a mask too; an IPv4 one without a mask is itself), then every range.
func TestRefusedAddresses(t *testing.T) {
	fakeInterfaces(t,
		ipNet("192.168.1.4", 24, 32), ipNet("2a01:4f8:c0c:1::10", 128, 128), ipNet("fe80::1c", 64, 128),
		ipNet("81.2.69.160", -1, 0), ipNet("2a02:2e0:3fe:1001::5", -1, 0),
		ipNet("185.12.64.9", 120, 128),              // an IPv4 address with a 16-byte mask: its /24
		&net.IPAddr{IP: net.ParseIP("203.0.114.1")}, // not an IPNet: skipped
	)
	refused := []string{
		"2a01:4f8:c0c:1::10", "2a01:4f8:c0c:1::99", "2a02:2e0:3fe:1001::77", "81.2.69.160", "192.168.1.4",
		"0.0.0.0", "240.0.0.1", "255.255.255.255", "::", "127.0.0.1", "::1", "::ffff:10.0.0.1", "10.0.0.1", "172.16.0.1",
		"192.168.1.1", "169.254.169.254", "fe80::1", "fe80::1%en0", "fd00::1", "100.64.0.1", "224.0.0.251", "ff02::fb",
		"198.18.0.1", "198.19.255.254", "192.0.0.1", "192.0.0.7", "192.0.2.1", "198.51.100.1", "203.0.113.1", "2001:db8::1",
		"2002:c0a8:101::1", "2002:5db8:d822::1", "64:ff9b::a00:1", "64:ff9b::c0a8:104",
		// IPv4-mapped and NAT64 forms of this computer and of loopback
		"::ffff:127.0.0.1", "::ffff:192.168.1.4", "::ffff:81.2.69.160", "64:ff9b::7f00:1", "64:ff9b::5102:45a0", "185.12.64.200",
	}
	allowed := []string{
		"1.1.1.1", "93.184.215.14", "81.2.69.161", "192.0.0.8", "2606:4700:4700::1111", "2a01:4f8:c0c:2::1", "64:ff9b::808:808",
		"::ffff:1.1.1.1", "172.32.0.1", "100.128.0.1", "198.20.0.1", "223.255.255.255", "185.12.65.1",
	}
	for _, a := range refused {
		if v := verdict(a); v != "refused" {
			t.Errorf("%s: %s, want refused", a, v)
		}
	}
	for _, a := range allowed {
		if v := verdict(a); v != "allowed" {
			t.Errorf("%s: %s, want allowed", a, v)
		}
	}
}

// Every range's first and last address, and for an IPv4 range its IPv4-mapped and NAT64 forms.
func TestEveryRangeAndItsMappedForms(t *testing.T) {
	fakeInterfaces(t)
	for _, p := range refusedRanges {
		first, last := p.Masked().Addr(), lastOf(p)
		if !p.Contains(last) || p.Contains(last.Next()) {
			t.Fatalf("%s: %s is not its last address", p, last)
		}
		for _, a := range []netip.Addr{first, last} {
			forms := []netip.Addr{a}
			if a.Is4() {
				v := a.As4()
				forms = append(forms, netip.AddrFrom16(a.As16()), netip.AddrFrom16([16]byte{0, 0x64, 0xff, 0x9b, 10: 0, 11: 0, 12: v[0], 13: v[1], 14: v[2], 15: v[3]}))
			}
			for _, f := range forms {
				if !defaultRefuse(f) {
					t.Errorf("%s (%s): allowed", f, p)
				}
			}
		}
	}
}

// This computer's networks are read at each check: a network that comes up is refused, one that went is not.
func TestOwnNetworksReadAtEachConnect(t *testing.T) {
	fakeInterfaces(t, ipNet("2a01:4f8:c0c:1::10", 64, 128), ipNet("81.2.69.160", -1, 0))
	if verdict("2a01:4f8:c0c:2::1") != "allowed" || verdict("81.2.69.160") != "refused" {
		t.Fatal("first networks")
	}
	fakeInterfaces(t, ipNet("2a01:4f8:c0c:2::20", 64, 128))
	for a, want := range map[string]string{"2a01:4f8:c0c:2::1": "refused", "2a01:4f8:c0c:1::99": "allowed", "81.2.69.160": "allowed"} {
		if v := verdict(a); v != want {
			t.Errorf("later %s: %s, want %s", a, v, want)
		}
	}
}

func TestInterfacesUnreadableRefusesAll(t *testing.T) {
	was := interfaceAddrs
	interfaceAddrs = func() ([]net.Addr, error) { return nil, errors.New("no") }
	t.Cleanup(func() { interfaceAddrs = was })
	if verdict("1.1.1.1") != "refused" {
		t.Fatal("an unreadable interface list must refuse")
	}
}

// A name that resolves to a refused address is refused after the lookup, at the address the socket would use, and
// nothing reaches the listener.
func TestNameResolvingToRefusedAddress(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	got := make(chan struct{}, 1)
	go func() {
		if c, err := ln.Accept(); err == nil {
			c.Close()
			got <- struct{}{}
		}
	}()
	d := &net.Dialer{Timeout: 5 * time.Second, Control: control(defaultRefuse)}
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	for _, network := range []string{"tcp", "udp"} {
		c, err := d.Dial(network, net.JoinHostPort("localhost", port))
		if !errors.Is(err, errRefused) {
			if c != nil {
				c.Close()
			}
			t.Errorf("%s localhost:%s: %v, want refused", network, port, err)
		}
	}
	select {
	case <-got:
		t.Fatal("the listener got a connection")
	case <-time.After(200 * time.Millisecond):
	}
}
