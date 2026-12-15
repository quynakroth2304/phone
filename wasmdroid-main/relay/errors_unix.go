// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe

//go:build !windows

package main

import "syscall"

var (
	addrInUseErrors = []error{syscall.EADDRINUSE}
	refusedErrors   = []error{syscall.ECONNREFUSED}
)
