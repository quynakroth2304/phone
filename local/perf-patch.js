// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
(() => {
	"use strict";

	const params = new URLSearchParams(location.search);
	const enabled = params.get("perf") === "1";
	const touchStyles = params.get("perfTouch") !== "0";
	const desynchronized = params.get("perfDesync") !== "0";
	const opaqueCanvas = params.get("perfOpaque") !== "0";
	const autostart = params.get("autostart") !== "0";
	const keepAlive = params.get("perfKeepAlive") !== "0";
	const governor = params.get("perfGovernor") !== "0";
	const limit = 200000;
	const frameWindow = 300;
	const data = {
		startedAt: null,
		frameTimes: [],
		inputToCanvasSubmitMs: [],
		inputToPixelChangeMs: [],
		pendingDraws: [],
		pointerDowns: 0,
		pointerMoves: 0,
		coalescedPointerMoves: 0,
		pointerRawUpdates: 0,
		framesOver16_7ms: 0,
		framesOver11_1ms: 0,
		longTasks: { count: 0, totalMs: 0, maxMs: 0 },
		workersCreated: 0,
		contexts: [],
		memory: { samples: 0, minUsedJSHeapSize: null, maxUsedJSHeapSize: null, latest: null },
		autostart: { clicks: 0, last: null },
		wakeLock: { supported: typeof navigator !== "undefined" && typeof navigator.wakeLock?.request === "function", requests: 0, held: false },
		keepAlive: { on: false, workers: 0, lockHeld: false },
		thermal: { suspected: false, since: null, notes: [] },
	};
	let frameWrite = 0;
	let frameCount = 0;
	let firstFrameAt = null;
	let lastFrameAt = null;
	let recording = false;
	let rafRunning = false;
	let lastMemorySample = 0;

	const boundedPush = (list, value) => {
		if (list.length === limit) list.shift();
		list.push(value);
	};
	const addFrameTime = (value) => {
		if (data.frameTimes.length < limit) data.frameTimes.push(value);
		else {
			data.frameTimes[frameWrite] = value;
			frameWrite = (frameWrite + 1) % limit;
		}
	};
	const recentFrameTimes = () => {
		const count = Math.min(frameWindow, data.frameTimes.length);
		if (data.frameTimes.length < limit) return data.frameTimes.slice(-count);
		const start = (frameWrite - count + limit) % limit;
		return Array.from({ length: count }, (_, i) => data.frameTimes[(start + i) % limit]);
	};
	const addStyle = () => {
		if (!touchStyles) return;
		const style = document.createElement("style");
		style.textContent = "#fb{touch-action:none;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}";
		(document.head ?? document.documentElement).append(style);
	};
	addStyle();

	if (enabled) {
		const NativeWorker = globalThis.Worker;
		if (typeof NativeWorker === "function") {
			globalThis.Worker = new Proxy(NativeWorker, {
				construct(target, args, newTarget) {
					data.workersCreated++;
					return Reflect.construct(target, args, newTarget);
				},
			});
		}

		const observer = globalThis.PerformanceObserver;
		if (typeof observer === "function") {
			try {
				new observer((list) => {
					for (const entry of list.getEntries()) {
						if (!recording) continue;
						data.longTasks.count++;
						data.longTasks.totalMs += entry.duration;
						data.longTasks.maxMs = Math.max(data.longTasks.maxMs, entry.duration);
					}
				}).observe({ type: "longtask" });
			} catch (error) {
				console.warn("wasmdroid perf: long-task observation unavailable", error);
			}
		}
	}

	// The page's screen canvas (#fb) takes the guest's pictures on a 2D context: with
	// desynchronized the compositor presents it without syncing to the page's paint,
	// and with alpha false the canvas is opaque (no blending with what is behind it).
	const canvasProto = globalThis.HTMLCanvasElement?.prototype;
	const getContext = canvasProto?.getContext;
	if (typeof getContext === "function") {
		canvasProto.getContext = function (kind, attributes) {
			const screen2d = this.id === "fb" && String(kind).toLowerCase() === "2d";
			let options = attributes;
			if (screen2d) {
				options = { ...(attributes ?? {}) };
				if (desynchronized) options.desynchronized = true;
				if (opaqueCanvas) options.alpha = false;
			}
			const context = Reflect.apply(getContext, this, options === undefined ? [kind] : [kind, options]);
			if (screen2d && context && enabled) {
				const actual = context.getContextAttributes?.();
				data.contexts.push({
					type: "2d",
					requested: options ?? null,
					actual: actual ? { alpha: actual.alpha, desynchronized: actual.desynchronized } : null,
				});
			}
			return context;
		};
	}

	// The phone starts by itself: when a Start / Continue button appears enabled, press it
	// (?autostart=0 keeps the old behavior). Turnstile's widget still has its own say; this
	// presses nothing a human check is gating.
	const pressed = new WeakSet();
	const pressWhenReady = (button) => {
		if (!autostart || !button || pressed.has(button) || button.disabled) return;
		pressed.add(button);
		setTimeout(() => {
			if (!button.isConnected || button.disabled) return;
			button.click();
			data.autostart.clicks++;
			data.autostart.last = button.id || "?";
		}, 250);
	};
	const watchAutostart = () => {
		if (!autostart) return;
		const ids = ["start", "continue-saved", "start-new"];
		const scan = () => { for (const id of ids) pressWhenReady(document.getElementById(id)); };
		scan();
		const mo = new MutationObserver(scan);
		mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
	};
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchAutostart, { once: true });
	else watchAutostart();

	// The screen stays on while the page shows it (Wake Lock), asked again when the tab
	// comes back; a worker's timer and a held Web Lock keep a hidden tab's clocks less
	// throttled (the browser still decides: this asks, it does not force).
	const wake = { sentinel: null };
	const takeWakeLock = async () => {
		if (!keepAlive || !data.wakeLock.supported) return;
		try {
			data.wakeLock.requests++;
			wake.sentinel = await navigator.wakeLock.request("screen");
			data.wakeLock.held = true;
			wake.sentinel.addEventListener("release", () => { data.wakeLock.held = false; });
		} catch (error) {
			console.warn("wasmdroid perf: wake lock refused", error);
		}
	};
	if (keepAlive) {
		document.addEventListener("visibilitychange", () => {
			if (!document.hidden && wake.sentinel?.released !== false) takeWakeLock();
		});
		// A wake lock needs a user gesture on most browsers: take it at the first one.
		for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => { if (!wake.sentinel || wake.sentinel.released) takeWakeLock(); }, { once: false, capture: true, passive: true });
		takeWakeLock();
		try {
			// A worker's setInterval is not throttled like the page's while the tab is hidden:
			// its pings keep this page's timers warmer (they do not stop the browser saving power).
			const src = "let n=0;setInterval(()=>{postMessage(++n)},1000);";
			const worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
			worker.addEventListener("message", () => {});
			data.keepAlive.workers++;
			data.keepAlive.on = true;
		} catch (error) {
			console.warn("wasmdroid perf: keep-alive worker unavailable", error);
		}
		// A held lock marks the page busy: the browser's tab-discarding heuristics hold off.
		if (navigator.locks?.request) {
			navigator.locks.request("wasmdroid-keepalive", () => new Promise(() => {})).catch(() => {});
			data.keepAlive.lockHeld = true;
		}
	}

	// Heat shows up as frame times that stay long: watch a rolling window and say when it
	// looks like throttling (the browser gives no thermal sensor). It reports only: the page
	// never lowers the guest's resolution or its rate by itself.
	const thermal = { window: [], goodAt: 0 };
	const watchThermal = () => {
		if (!governor) return;
		let last = 0;
		const step = (now) => {
			if (last) {
				thermal.window.push(now - last);
				if (thermal.window.length > 600) thermal.window.shift();
			}
			last = now;
			if (!document.hidden && thermal.window.length >= 300 && now - (thermal.goodAt || 0) > 5000) {
				const sorted = [...thermal.window].sort((a, b) => a - b);
				const p95 = sorted[Math.floor(sorted.length * 0.95)];
				const p50 = sorted[Math.floor(sorted.length * 0.5)];
				if (p50 < 20 && p95 > 50) {
					if (!data.thermal.suspected) {
						data.thermal.suspected = true;
						data.thermal.since = new Date().toISOString();
						data.thermal.notes.push(`p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms: possible thermal throttling`);
						if (data.thermal.notes.length > 20) data.thermal.notes.shift();
					}
				} else if (p95 < 25) {
					data.thermal.suspected = false;
					thermal.goodAt = now;
				}
			}
			requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	};
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watchThermal, { once: true });
	else watchThermal();

	if (!enabled) return;

	let lastFrame = 0;
	let lastHud = 0;
	let inputId = 0;
	const canvas = (target) => target instanceof Element ? target.closest("#fb") : null;
	const taps = () => Array.isArray(globalThis.android?.taps) ? globalThis.android.taps : [];

	document.addEventListener("pointerdown", (event) => {
		if (!recording || !canvas(event.target)) return;
		const id = ++inputId;
		const at = performance.now();
		const tapStart = taps().length;
		const mark = `wasmdroid-perf-input-${id}`;
		if (data.pendingDraws.length >= 128) {
			const old = data.pendingDraws.shift();
			if (old?.mark) performance.clearMarks(old.mark);
		}
		performance.mark(mark);
		data.pointerDowns++;
		data.pendingDraws.push({ id, at, tapStart, mark, measured: false });
	}, true);
	document.addEventListener("pointermove", (event) => {
		if (!recording || !canvas(event.target)) return;
		data.pointerMoves++;
		try {
			data.coalescedPointerMoves += Math.max(0, event.getCoalescedEvents().length - 1);
		} catch {}
	}, true);
	globalThis.addEventListener?.("pointerrawupdate", () => { data.pointerRawUpdates++; }, { capture: true, passive: true });

	const drawMethods = ["drawImage", "putImageData", "fillRect", "clearRect"];
	const contextProto = globalThis.CanvasRenderingContext2D?.prototype;
	for (const method of drawMethods) {
		const original = contextProto?.[method];
		if (typeof original !== "function") continue;
		contextProto[method] = function (...args) {
			const result = Reflect.apply(original, this, args);
			if (recording && this.canvas?.id === "fb") {
				const now = performance.now();
				const pending = data.pendingDraws.find((input) => !input.measured);
				if (pending) {
					pending.measured = true;
					const ms = Math.max(0, now - pending.at);
					boundedPush(data.inputToCanvasSubmitMs, ms);
					const end = `wasmdroid-perf-draw-${pending.id}`;
					const measure = `wasmdroid-perf-input-to-canvas-submit-${pending.id}`;
					try {
						performance.mark(end);
						performance.measure(measure, pending.mark, end);
					} catch (error) {
						console.warn("wasmdroid perf: performance.measure failed", error);
					} finally {
						performance.clearMarks(pending.mark);
						performance.clearMarks(end);
						performance.clearMeasures(measure);
					}
				}
			}
			return result;
		};
	}

	const percentile = (values, p) => {
		if (!values.length) return null;
		const sorted = [...values].sort((a, b) => a - b);
		return +sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)].toFixed(2);
	};
	const summary = (values) => ({
		count: values.length,
		p50: percentile(values, 0.5),
		p95: percentile(values, 0.95),
		p99: percentile(values, 0.99),
	});
	const exportResults = () => {
		const screen = document.getElementById("fb");
		const duration = firstFrameAt === null || lastFrameAt === null ? 0 : lastFrameAt - firstFrameAt;
		return {
			schema: "wasmdroid-perf-v2",
			startedAt: data.startedAt,
			exportedAt: new Date().toISOString(),
			browser: navigator.userAgent,
			crossOriginIsolated: globalThis.crossOriginIsolated === true,
			hardwareConcurrency: navigator.hardwareConcurrency ?? null,
			screen: { width: screen?.width ?? null, height: screen?.height ?? null, devicePixelRatio: devicePixelRatio },
			observedFps: duration > 0 ? +((frameCount - 1) * 1000 / duration).toFixed(2) : null,
			frameCount,
			frameTimeMs: summary(data.frameTimes),
			framesOver16_7ms: data.framesOver16_7ms,
			framesOver11_1ms: data.framesOver11_1ms,
			inputToCanvasSubmitMs: summary(data.inputToCanvasSubmitMs),
			inputToPixelChangeMs: summary(data.inputToPixelChangeMs),
			inputEvents: {
				pointerDowns: data.pointerDowns,
				pointerMoves: data.pointerMoves,
				coalescedPointerMoves: data.coalescedPointerMoves,
				pointerRawUpdates: data.pointerRawUpdates,
			},
			longTasks: data.longTasks,
			memory: data.memory.samples ? data.memory : null,
			workersCreated: data.workersCreated,
			canvasContexts: data.contexts,
			autostart: data.autostart,
			wakeLock: data.wakeLock,
			keepAlive: data.keepAlive,
			thermal: data.thermal,
			notes: {
				inputToCanvasSubmitMs: "Approximation: pointerdown to the next drawImage/putImageData/fillRect/clearRect call on #fb; not photon time.",
				inputToPixelChangeMs: "Read from the page's built-in sampled-pixel probe when available; the probe itself performs full-canvas getImageData reads.",
				observedFps: "Measured from requestAnimationFrame callbacks; does not prove the display's physical refresh rate.",
				workersCreated: "Worker constructors observed by this window since page load; not the active worker count.",
				memory: "performance.memory JS heap only; not Wasm, SharedArrayBuffer, GPU memory, or Node RSS.",
				gc: "The browser does not expose a reliable per-page GC event/timing API; long tasks are not GC-specific.",
				thermal: "Inferred from sustained frame times only; no thermal sensor is read. It reports, it does not throttle.",
			},
		};
	};
	Object.defineProperty(globalThis, "__wasmdroidPerf", { configurable: true, value: { export: exportResults } });

	const installHud = () => {
		const panel = document.createElement("section");
		panel.setAttribute("aria-label", "wasmdroid performance measurements");
		panel.style.cssText = "position:fixed;z-index:2147483647;top:8px;right:8px;max-width:min(440px,calc(100vw - 16px));padding:8px;background:#111e;color:#fff;border:1px solid #888;border-radius:6px;font:12px/1.4 ui-monospace,monospace;pointer-events:none;backdrop-filter:blur(8px)";
		const summaryText = document.createElement("pre");
		summaryText.style.cssText = "margin:0;white-space:pre-wrap";
		const start = document.createElement("button");
		start.type = "button";
		start.textContent = "Reset & start";
		start.style.cssText = "pointer-events:auto";
		const copy = document.createElement("button");
		copy.type = "button";
		copy.textContent = "Copy JSON";
		copy.style.cssText = "pointer-events:auto;margin-top:6px";
		const output = document.createElement("textarea");
		output.readOnly = true;
		output.setAttribute("aria-label", "Performance JSON results");
		output.style.cssText = "display:none;width:min(400px,calc(100vw - 48px));height:120px;margin-top:6px;pointer-events:auto";
		start.addEventListener("click", () => {
			for (const input of data.pendingDraws) if (input.mark) performance.clearMarks(input.mark);
			data.startedAt = new Date().toISOString();
			data.frameTimes.length = 0;
			data.inputToCanvasSubmitMs.length = 0;
			data.inputToPixelChangeMs.length = 0;
			data.pendingDraws.length = 0;
			data.pointerDowns = 0;
			data.pointerMoves = 0;
			data.coalescedPointerMoves = 0;
			data.pointerRawUpdates = 0;
			data.framesOver16_7ms = 0;
			data.framesOver11_1ms = 0;
			data.longTasks = { count: 0, totalMs: 0, maxMs: 0 };
			data.memory = { samples: 0, minUsedJSHeapSize: null, maxUsedJSHeapSize: null, latest: null };
			lastMemorySample = 0;
			frameWrite = 0;
			frameCount = 0;
			firstFrameAt = null;
			lastFrameAt = null;
			lastFrame = 0;
			recording = true;
			if (!rafRunning) {
				rafRunning = true;
				requestAnimationFrame(frame);
			}
			start.textContent = "Reset run";
			output.style.display = "none";
		});
		copy.addEventListener("click", () => {
			if (!recording || !data.startedAt) {
				summaryText.textContent = "Press Reset & start after the guest has warmed up.";
				return;
			}
			recording = false;
			output.value = JSON.stringify(exportResults(), null, 2);
			output.style.display = "block";
			if (!navigator.clipboard?.writeText) {
				output.focus();
				output.select();
				copy.textContent = "Select and copy JSON";
				return;
			}
			navigator.clipboard.writeText(output.value).then(
				() => { copy.textContent = "Copied JSON"; },
				(error) => {
					console.error("wasmdroid perf: clipboard export failed", error);
					output.focus();
					output.select();
					copy.textContent = "Select and copy JSON";
				},
			);
		});
		panel.append(summaryText, start, copy, output);
		document.body.append(panel);
		const update = (now) => {
			if (!recording) {
				summaryText.textContent = "Warm up the guest, then press Reset & start.";
				return;
			}
			const fps = frameCount > 1 && firstFrameAt !== null && lastFrameAt !== null
				? (frameCount - 1) * 1000 / (lastFrameAt - firstFrameAt)
				: 0;
			const recent = recentFrameTimes();
			if (performance.memory && now - lastMemorySample >= 1000) {
				const sample = {
					atMs: Math.round(now),
					usedJSHeapSize: performance.memory.usedJSHeapSize,
					totalJSHeapSize: performance.memory.totalJSHeapSize,
					jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
				};
				data.memory.samples++;
				data.memory.minUsedJSHeapSize = data.memory.minUsedJSHeapSize === null
					? sample.usedJSHeapSize : Math.min(data.memory.minUsedJSHeapSize, sample.usedJSHeapSize);
				data.memory.maxUsedJSHeapSize = data.memory.maxUsedJSHeapSize === null
					? sample.usedJSHeapSize : Math.max(data.memory.maxUsedJSHeapSize, sample.usedJSHeapSize);
				data.memory.latest = sample;
				lastMemorySample = now;
			}
			summaryText.textContent = [
				`rAF FPS ${fps.toFixed(1)} | frames ${frameCount}${data.thermal.suspected ? " | HEAT?" : ""}`,
				`recent frame ms p50/p95/p99 ${percentile(recent, 0.5) ?? "-"} / ${percentile(recent, 0.95) ?? "-"} / ${percentile(recent, 0.99) ?? "-"}`,
				`>16.7ms ${data.framesOver16_7ms} | >11.1ms ${data.framesOver11_1ms}`,
				`input→draw ${percentile(data.inputToCanvasSubmitMs, 0.5) ?? "-"} / ${percentile(data.inputToCanvasSubmitMs, 0.95) ?? "-"} / ${percentile(data.inputToCanvasSubmitMs, 0.99) ?? "-"} ms`,
				`long tasks ${data.longTasks.count} | autostart presses ${data.autostart.clicks} | wake lock ${data.wakeLock.held ? "on" : "off"}`,
			].join("\n");
			lastHud = now;
		};
		const frame = (now) => {
			if (!recording) {
				rafRunning = false;
				return;
			}
			if (lastFrame) {
				const dt = now - lastFrame;
				addFrameTime(dt);
				if (dt > 16.7) data.framesOver16_7ms++;
				if (dt > 11.1) data.framesOver11_1ms++;
			} else firstFrameAt = now;
			lastFrame = now;
			lastFrameAt = now;
			frameCount++;
			const currentTaps = taps();
			for (const input of data.pendingDraws) {
				if (input.tapStart < currentTaps.length) {
					const value = Number(currentTaps[input.tapStart]);
					if (Number.isFinite(value)) boundedPush(data.inputToPixelChangeMs, value);
					input.tapStart = Number.MAX_SAFE_INTEGER;
				}
			}
			data.pendingDraws = data.pendingDraws.filter((input) => !input.measured || input.tapStart < Number.MAX_SAFE_INTEGER);
			if (now - lastHud >= 500) update(now);
			requestAnimationFrame(frame);
		};
		update(performance.now());
	};

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", installHud, { once: true });
	else installHud();
})();