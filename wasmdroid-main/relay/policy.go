// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import (
	"errors"
	"net"
	"net/netip"
	"syscall"
)

// refusedRanges are never reached, written out rather than taken from a library's idea of "private".
var refusedRanges = prefixes(
	"0.0.0.0/8", "240.0.0.0/4", "::/128", // unspecified, reserved (broadcast too)
	"127.0.0.0/8", "::1/128", // loopback
	"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", // private
	"169.254.0.0/16", "fe80::/10", // link-local
	"fc00::/7",                // unique local
	"100.64.0.0/10",           // shared address space
	"224.0.0.0/4", "ff00::/8", // multicast
	"198.18.0.0/15", "192.0.0.0/29", // benchmarking, protocol assignments
	"192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "2001:db8::/32", // documentation
	"2002::/16", // 6to4
)

// A NAT64 gateway connects to the IPv4 address in the last 32 bits: that address is checked.
var nat64 = netip.MustParsePrefix("64:ff9b::/96")

var errRefused = errors.New("refused address")

// interfaceAddrs is this computer's addresses with their networks (a variable for the tests).
var interfaceAddrs = net.InterfaceAddrs

func prefixes(s ...string) []netip.Prefix {
	p := make([]netip.Prefix, len(s))
	for i, v := range s {
		p[i] = netip.MustParsePrefix(v)
	}
	return p
}

// refusedAddr reports whether a is in refusedRanges or in own, IPv4-mapped and NAT64 forms by their IPv4 address.
func refusedAddr(a netip.Addr, own []netip.Prefix) bool {
	if !a.IsValid() {
		return true
	}
	a = a.WithZone("").Unmap()
	if nat64.Contains(a) {
		b := a.As16()
		a = netip.AddrFrom4([4]byte(b[12:]))
	}
	for _, list := range [][]netip.Prefix{refusedRanges, own} {
		for _, p := range list {
			if p.Contains(a) {
				return true
			}
		}
	}
	return false
}

// ownNetworks are this computer's addresses with their networks: an IPv4 address without a mask is itself, an IPv6
// one covers at least its /64.
func ownNetworks() ([]netip.Prefix, error) {
	addrs, err := interfaceAddrs()
	if err != nil {
		return nil, err
	}
	var own []netip.Prefix
	for _, a := range addrs {
		n, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		ip, ok := netip.AddrFromSlice(n.IP)
		if !ok {
			continue
		}
		ip = ip.Unmap()
		ones, bits := n.Mask.Size()
		if ip.Is4() && bits == 128 {
			ones = max(ones-96, 0)
		}
		switch {
		case ip.Is4() && ones == 0:
			ones = 32
		case ip.Is6() && (ones == 0 || ones > 64):
			ones = 64
		}
		if p, err := ip.Prefix(ones); err == nil {
			own = append(own, p)
		}
	}
	return own, nil
}

// defaultRefuse checks a against the ranges and this computer's networks as they are now (a VPN may come up).
func defaultRefuse(a netip.Addr) bool {
	own, err := ownNetworks()
	return err != nil || refusedAddr(a, own)
}

// control runs on each socket before it connects, with the address it connects to (after any name lookup): the
// address checked is the address used.
func control(refuse func(netip.Addr) bool) func(network, address string, c syscall.RawConn) error {
	return func(_, address string, _ syscall.RawConn) error {
		ap, err := netip.ParseAddrPort(address)
		if err != nil || refuse(ap.Addr()) {
			return errRefused
		}
		return nil
	}
}
