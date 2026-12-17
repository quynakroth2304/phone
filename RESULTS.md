# Performance results

**Status: CHƯA ĐO.** The server tests verify response behavior only; they do not measure Android performance. Fill both result rows on the same LG G8X, with the same Chrome version, screen brightness, guest 1080p resolution, workload and environment. Use [BASELINE.md](./BASELINE.md) for the pre-change run and [MEASURE.md](./MEASURE.md) for the procedure.

| Metric | Before | After | Units / notes |
|---|---:|---:|---|
| Browser / Chrome version |  |  |  |
| Guest resolution / vCPU / RAM |  |  | Resolution must remain 1080p |
| Observed rAF FPS |  |  |  |
| Frame time p50 |  |  | ms |
| Frame time p95 |  |  | ms |
| Frame time p99 |  |  | ms |
| Frames over 16.7 ms |  |  | count |
| Frames over 11.1 ms |  |  | count |
| Input to canvas submission p50/p95/p99 |  |  | ms; approximate |
| Input to sampled pixel change p50/p95/p99 |  |  | ms; probe estimate |
| CPU total / per-core |  |  |  |
| Chrome / Node / total memory |  |  |  |
| Battery temperature start / end |  |  | °C |
| Sustained run duration / throttle |  |  |  |

## Fresh-session vCPU comparison

Only test these counts in separate fresh sessions; never overwrite or restore across different CPU counts.

| Metric | 4 vCPU | 8 vCPU | Notes |
|---|---:|---:|---|
| Observed rAF FPS |  |  |  |
| Frame time p95 / p99 |  |  | ms |
| CPU use by core |  |  |  |
| Chrome / Node / total memory |  |  |  |
| Battery temperature after 30 min |  |  | °C |

## Limits

- No measurement here demonstrates p95 input-to-photon below 50 ms, stable 60 FPS, p99 below 20 ms, or thermal stability over 30 minutes.
- The HUD's pointer-to-canvas-call interval is not input-to-photon. The built-in sampled-pixel probe is approximate and performs full-canvas reads.
- The LG G8X display is 60Hz. No 90Hz or 120Hz result is claimed; `?refresh=` changes only the guest's EDID timing, and a rate above the panel's is bounded by the panel.
- vCPU/JIT tick and hit-rate counters, Wasm/GPU memory, and thermal sensors are not exposed by the added browser HUD; the `HEAT?` marker is frame-time inference only.
- The JSON now reports `autostart`, `wakeLock`, `keepAlive` and `thermal` blocks (schema `wasmdroid-perf-v2`); a Before run made with v1 lacks them, so compare only the shared fields.
