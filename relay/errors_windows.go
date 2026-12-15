// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

package main

import "syscall"

var (
	// WSAEADDRINUSE, and WSAEACCES for a port Windows keeps for itself (an excluded port range).
	addrInUseErrors = []error{syscall.Errno(10048), syscall.Errno(10013)}
	refusedErrors   = []error{syscall.Errno(10061)} // WSAECONNREFUSED
)
