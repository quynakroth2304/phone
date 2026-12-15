// A stand-in for R2's bucket binding over local files: only the members the
// Worker uses (head, get with a range) and a count of calls.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

/** `fileFor(key)` returns the local file path for a key, or null. */
export function fileBucket(fileFor) {
	const calls = [];
	async function info(key) {
		const file = fileFor(key);
		if (!file) return null;
		try {
			const st = await stat(file);
			if (!st.isFile()) return null;
			return { file, size: st.size, httpEtag: `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"` };
		} catch {
			return null;
		}
	}
	return {
		calls,
		async head(key) {
			calls.push(["head", key]);
			const i = await info(key);
			return i && { size: i.size, httpEtag: i.httpEtag };
		},
		async get(key, opts = {}) {
			calls.push(["get", key, opts.range]);
			const i = await info(key);
			if (!i) return null;
			const inm = opts.onlyIf?.get?.("if-none-match");
			if (inm && (inm.trim() === "*" || inm.split(",").some((t) => t.trim() === i.httpEtag))) {
				return { size: i.size, httpEtag: i.httpEtag };
			}
			const r = opts.range;
			let offset = 0, length = i.size;
			if (r?.suffix !== undefined) {
				offset = Math.max(0, i.size - r.suffix);
				length = i.size - offset;
			} else if (r) {
				offset = r.offset ?? 0;
				length = Math.max(0, Math.min(r.length ?? i.size - offset, i.size - offset));
			}
			const body = length > 0
				? Readable.toWeb(createReadStream(i.file, { start: offset, end: offset + length - 1 }))
				: new ReadableStream({ start: (c) => c.close() });
			return { body, size: i.size, httpEtag: i.httpEtag, range: { offset, length } };
		},
	};
}
