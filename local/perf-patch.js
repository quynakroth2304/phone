// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
(() => {
	"use strict";

	const params = new URLSearchParams(location.search);
	const enabled = params.get("perf") === "1";
	const touchStyles = params.get("perfTouch") !== "0";
	const desynchronized = params.get("perfDesync") !== "0";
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

	const canvasProto = globalThis.HTMLCanvasElement?.prototype;
	const getContext = canvasProto?.getContext;
	if (typeof getContext === "function" && (desynchronized || enabled)) {
		canvasProto.getContext = function (kind, attributes) {
			const screen2d = this.id === "fb" && String(kind).toLowerCase() === "2d";
			const options = screen2d && desynchronized ? { ...(attributes ?? {}), desynchronized: true } : attributes;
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
			schema: "wasmdroid-perf-v1",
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
			notes: {
				inputToCanvasSubmitMs: "Approximation: pointerdown to the next drawImage/putImageData/fillRect/clearRect call on #fb; not photon time.",
				inputToPixelChangeMs: "Read from the page's built-in sampled-pixel probe when available; the probe itself performs full-canvas getImageData reads.",
				observedFps: "Measured from requestAnimationFrame callbacks; does not prove the display's physical refresh rate.",
				workersCreated: "Worker constructors observed by this window since page load; not the active worker count.",
				memory: "performance.memory JS heap only; not Wasm, SharedArrayBuffer, GPU memory, or Node RSS.",
				gc: "The browser does not expose a reliable per-page GC event/timing API; long tasks are not GC-specific.",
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
				`rAF FPS ${fps.toFixed(1)} | frames ${frameCount}`,
				`recent frame ms p50/p95/p99 ${percentile(recent, 0.5) ?? "-"} / ${percentile(recent, 0.95) ?? "-"} / ${percentile(recent, 0.99) ?? "-"}`,
				`>16.7ms ${data.framesOver16_7ms} | >11.1ms ${data.framesOver11_1ms}`,
				`input→draw ${percentile(data.inputToCanvasSubmitMs, 0.5) ?? "-"} / ${percentile(data.inputToCanvasSubmitMs, 0.95) ?? "-"} / ${percentile(data.inputToCanvasSubmitMs, 0.99) ?? "-"} ms`,
				`long tasks ${data.longTasks.count} | workers created ${data.workersCreated}`,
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
