# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Aditya Salunkhe
# wasmdroid's local relay, for Windows. It fetches wasmdroid-relay, one small open-source program (a Wisp server, MIT:
# https://github.com/Aditya1404Sal/wasmdroid/tree/main/relay), into a folder of its own, checks its SHA-256 and runs it
# on this computer only (127.0.0.1), so the phone on wasmdroid.dev reaches the internet through your own connection. The
# relay serves wasmdroid's page only, refuses connections to this computer, to the private addresses of your network
# and to other special ranges (the shared address space 100.64.0.0/10, multicast, reserved), carries UDP (the phone's
# DNS and QUIC), writes no log, and stops on Ctrl+C.
#
#   irm https://wasmdroid.dev/relay.ps1 | iex
#
# Needs nothing but PowerShell 5.1 (in Windows 10 and 11); no administrator rights, nothing outside its folder (delete
# the folder to remove it). Its only network use is the program's download from wasmdroid.dev when the folder does not
# hold it yet, and the program runs only if it has the SHA-256 written below. WASMDROID_RELAY_DIR: its folder (default
# ~\.wasmdroid-relay). WASMDROID_RELAY_PORT: its port (default 6001). WASMDROID_RELAY_ORIGIN: the one page origin it
# serves (default https://wasmdroid.dev).

# One script block, so that nothing it sets stays in your PowerShell session.
& {
	# Native commands report through exit codes: a Stop error preference in your session must not cut them short.
	$ErrorActionPreference = 'Continue'
	# Windows PowerShell's progress bar slows a download many times over.
	$ProgressPreference = 'SilentlyContinue'
	$Port = if ($env:WASMDROID_RELAY_PORT) { $env:WASMDROID_RELAY_PORT } else { '6001' }
	$Origin = if ($env:WASMDROID_RELAY_ORIGIN) { $env:WASMDROID_RELAY_ORIGIN } else { 'https://wasmdroid.dev' }
	$From = 'https://wasmdroid.dev/relay'

	# Each system's program and its SHA-256: SHA256SUMS of relay/build.sh, as is (relay.sh holds the same lines).
	$Sums = @'
e1bea805efdc71bdab1e967e75591868b10019605c03ca8ff691aad5b811127b  wasmdroid-relay-darwin-amd64
6dbb53ed72909f24342c855b79c265d7646656ae99e7dd9542e6774ab9c57374  wasmdroid-relay-darwin-arm64
73be036b5596892519670bc94082759454a2fbb1649a48bfd354edb9f5a86392  wasmdroid-relay-linux-amd64
8db5592ca7652697224f7befd9147e2fa4173e423d7a9e1ff9f26539c86fbd3d  wasmdroid-relay-linux-arm64
a98e56a82119ebb8741e00bf2051cce41e6370d7f5fa4e0858c52b1be6af6982  wasmdroid-relay-windows-amd64.exe
a98838640bd81454801fe7caed7a6cadb1c6eff3c9620ec8b837ec83f7c7e725  wasmdroid-relay-windows-arm64.exe
'@

	if ($Port -notmatch '^[1-9][0-9]{0,4}$' -or [int]$Port -gt 65535) {
		Write-Host "WASMDROID_RELAY_PORT=${Port}: give a port number from 1 to 65535."
		return
	}

	# The processor Windows runs on (a 32-bit PowerShell sees its own in PROCESSOR_ARCHITECTURE).
	$Arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
	$Name = switch ($Arch) {
		'AMD64' { 'wasmdroid-relay-windows-amd64.exe' }
		'ARM64' { 'wasmdroid-relay-windows-arm64.exe' }
		default { $null }
	}
	if (-not $Name) {
		Write-Host "The relay runs on 64-bit Windows (x64 or ARM64); this computer is $Arch. On macOS or Linux, run in a terminal: curl -fsSL https://wasmdroid.dev/relay.sh | sh"
		return
	}
	$Sum = $null
	foreach ($line in $Sums -split '\r?\n') {
		$f = $line -split '\s+'
		if ($f.Count -eq 2 -and $f[1] -eq $Name) { $Sum = $f[0] }
	}
	if (-not $Sum) { Write-Host "This script names no relay for $Name."; return }

	$Dir = if ($env:WASMDROID_RELAY_DIR) { $env:WASMDROID_RELAY_DIR } else { Join-Path $HOME '.wasmdroid-relay' }
	$Dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dir)
	$Relay = Join-Path $Dir $Name
	$Part = "$Relay.part"
	function Get-Sha256($File) {
		if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { return '' }
		(Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
	}
	if ((Get-Sha256 $Relay) -ne $Sum) {
		Write-Host "Fetching wasmdroid's relay into $Dir..."
		try {
			New-Item -ItemType Directory -Force -Path $Dir -ErrorAction Stop | Out-Null
		} catch {
			Write-Host "Could not make the folder $Dir."
			return
		}
		Remove-Item -LiteralPath $Part -Force -ErrorAction SilentlyContinue
		try {
			Invoke-WebRequest -Uri "$From/$Name" -OutFile $Part -UseBasicParsing -ErrorAction Stop
		} catch {
			Remove-Item -LiteralPath $Part -Force -ErrorAction SilentlyContinue
			Write-Host "The download of the relay failed ($($_.Exception.Message)). Check your internet connection, then run this again."
			return
		}
		if ((Get-Sha256 $Part) -ne $Sum) {
			Remove-Item -LiteralPath $Part -Force -ErrorAction SilentlyContinue
			Write-Host "The relay from $From/$Name is not the program this script names (its SHA-256 differs), so it was deleted without running. Run this again later."
			return
		}
		try {
			Move-Item -LiteralPath $Part -Destination $Relay -Force -ErrorAction Stop
		} catch {
			Write-Host "Could not put the relay into $Dir."
			return
		}
	}

	# The relay itself prints the link, the port-in-use answer, and "The relay stopped." on Ctrl+C.
	try {
		$proc = Start-Process -FilePath $Relay -ArgumentList "-port $Port -origin `"$Origin`"" -NoNewWindow -PassThru -ErrorAction Stop
	} catch {
		Write-Host "The relay did not start: $($_.Exception.Message)"
		return
	}
	try {
		while (-not $proc.HasExited) { Start-Sleep -Milliseconds 200 }
	} finally {
		# Ctrl+C reaches the relay too, which stops by itself; one that does not is ended here.
		if (-not $proc.WaitForExit(3000)) {
			Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
			Write-Host 'The relay stopped.'
		}
	}
}
