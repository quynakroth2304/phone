# Measuring wasmdroid on an LG G8X

The local server listens on `127.0.0.1:8497`; this is a loopback-only server, not a LAN service. Run Chrome on the same phone for these steps:

1. Update Chrome, reboot the phone if it has been running for a long time, and close other heavy apps. Keep screen brightness, orientation, power mode, Wi-Fi, and room temperature the same between runs. Do not run while charging.
2. In Termux, run `node local/run.mjs` from the project directory. Keep the terminal visible enough to notice errors. Open `http://127.0.0.1:8497/?perf=1` in Chrome. `127.0.0.1` is a secure context; cross-origin isolation is required for `SharedArrayBuffer`.
3. Before testing, verify the page reports `crossOriginIsolated: true` in the exported JSON and that Chrome's remote DevTools Network panel shows `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on the page. Do not use a proxy that removes these headers.
4. Let the guest settle for 60 seconds. Confirm the guest display is still **1080p** (the JSON reports the `#fb` canvas dimensions; also check Android Display settings if available). Do not compare runs with different guest resolutions.
5. After warm-up, press **Reset & start** in the HUD. Use this same five-minute workload for each run:
   - Open the app drawer and scroll its list continuously for 30 seconds.
   - Open the browser inside Android and scroll a fixed page for 60 seconds.
   - Return to the app drawer and perform 30 deliberate taps, about one per second.
   - Repeat that sequence until five minutes have elapsed. Avoid typing or network-heavy downloads.
6. Press **Copy JSON** in the performance HUD to stop that run and export it. If clipboard access is denied, the JSON appears in the text box for manual copying.
7. Repeat with `?perf=1&perfDesync=0` to compare the 2D canvas `desynchronized` hint against the default. Change only that query flag; reload and repeat the same workload. To disable the added touch CSS for an additional A/B run, append `&perfTouch=0`. The Android canvas already has `touch-action:none` in its stylesheet. For a server-response A/B, add `?perfCompress=0&perfCache=0` to one static asset URL to compare it without compression and immutable caching; these are per-request controls. The patch script itself accepts `?perfCompress=0`.

   Page-only A/B flags added in the perf patch v2 (each keeps the 1080p resolution; change one flag per run):
   - `&perfOpaque=0` — the `#fb` canvas stays alpha-blended instead of opaque (`alpha:false`). Compare frame time p50/p95.
   - `&autostart=0` — the page waits for a manual Start/Continue press (the escape hatch; also the source-side `?autostart=0`).
   - `&perfKeepAlive=0` — no screen Wake Lock, no keep-alive worker, no held Web Lock. Compare the 30-minute run: without it a hidden or dimmed tab throttles harder.
   - `&perfGovernor=0` — no rolling-window thermal suspicion marker (the HUD's `HEAT?` flag and the JSON's `thermal` block).
   - `?refresh=90` / `?refresh=120` (source build) — the guest's EDID advertises that rate; meaningful only on a viewer display that physically supports it. The G8X panel is 60 Hz: there, keep the default (no flag = 60 Hz).
8. For a separate, uninstrumented Chrome DevTools trace, connect Android Chrome to desktop Chrome's `chrome://inspect/#devices`, open the page, and record the same workload in **Performance**. Tracing adds overhead, so do not mix its run with the HUD result.
9. Run a separate 30-minute continuous workload using the same fixed app and scrolling actions. Record battery temperature at the start and end (Android Settings or `adb shell dumpsys battery`; Android reports tenths of a degree C), battery level, and any visible throttling/frame degradation. Browser JavaScript cannot reliably read thermal throttling sensors.
10. Record total memory while the guest is running. With USB debugging, `adb shell dumpsys meminfo com.android.chrome` and the Termux process can help; Android's system memory view is useful for overall pressure. `performance.memory` in the JSON is only the JS heap, **not** Wasm linear memory, `SharedArrayBuffer`, GPU memory, or Node RSS.

## CPU-count comparison

Compare 4 and 8 vCPUs only with separate fresh test sessions and the same workload. Do not change the CPU count of a saved phone or reuse a snapshot created with a different CPU count; that can make the snapshot incompatible. Keep the normal default unchanged until repeated measurements show a consistent winner.

## Reading the results

- `frameTimeMs` is based on `requestAnimationFrame` callback intervals, not a hardware photon measurement. The HUD's live percentile is the recent 300-frame window; export retains up to 200,000 intervals (about 55 minutes at 60 FPS).
- `inputToCanvasSubmitMs` is an estimate from `pointerdown` until the next canvas drawing call on `#fb`. It is **not** input-to-photon latency.
- `inputToPixelChangeMs`, when present, is read from the page's built-in sampled-pixel probe. That probe calls `getImageData` for the full canvas while active and can itself add load. Treat it as a rough visual-change estimate, not a photodiode result.
- `observedFps` is the rate of observed animation-frame callbacks. It does not prove a physical 60/90Hz refresh rate or that every frame reached the display.
- JS heap and worker counts are partial diagnostics. They do not measure vCPU ticks, JIT cache hits, Wasm heap, GPU allocations, or active worker count.

The current LG G8X panel is 60Hz. A 90Hz target is meaningful only on a separate viewer with a physical display that supports at least 90Hz, and must be measured there; this procedure does not claim 90Hz.

## Keeping the phone alive

- Termux: run `termux-wake-lock` for the test and `termux-wake-unlock` afterwards. Exempt Termux and Chrome from battery optimization/background restrictions.
- Avoid charging during the sustained run; heat can cause throttling. Remove a thick case if needed, keep vents unobstructed, and stop if the phone becomes uncomfortably hot.
- Close background apps and watch Android's memory pressure/LMK notices. The VM's configured 2048 MiB is only one part of total use; Chrome, Node, WebGL and the OS also need headroom in 6 GB.
- `local/run.mjs` binds to loopback only. If a separate device is used as the viewer, use a deliberately configured HTTPS reverse proxy/tunnel that preserves COOP/COEP, or run the server and viewer on the same device. Do not expose the current local relay/server by changing its bind address without reviewing its origin and public-address protections.
