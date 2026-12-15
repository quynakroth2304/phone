// Upload one local file to the private R2 bucket `wasmdroid` through R2's S3 API (Node built-ins only).
// Usage: node r2-put.mjs <local file> <key> [--if-changed]
// Files over 64 MiB go in 64 MiB parts (each part's MD5 is checked against the ETag R2 returns); the object gets
// x-amz-meta-sha256 = the file's sha256, and --if-changed skips the upload when the bucket already has that sha256
// and size. The secrets come from ~/.config/wasmdroid/cloudflare.env and are never printed.
import { createHash, createHmac } from "node:crypto";
import { openSync, readSync, closeSync, statSync, readFileSync } from "node:fs";

const [file, key, flag] = process.argv.slice(2);
if (!file || !key) throw new Error("usage: node r2-put.mjs <local file> <key> [--if-changed]");
const env = Object.fromEntries(readFileSync(process.env.HOME + "/.config/wasmdroid/cloudflare.env", "utf8").split("\n")
	.filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]));
const BUCKET = "wasmdroid";
const HOST = `${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`;
const PART = 64 * 1024 * 1024;
const CONCURRENCY = 4;

const sha256hex = (b) => createHash("sha256").update(b).digest("hex");
const hmac = (k, d) => createHmac("sha256", k).update(d).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const uri = "/" + BUCKET + "/" + key.split("/").map(enc).join("/");

/** One signed S3 request; returns { status, headers, text }. Never logs the Authorization header. */
async function s3(method, query, body, extra = {}) {
	const now = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
	const day = now.slice(0, 8);
	const payload = sha256hex(body ?? "");
	const qs = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join("&");
	const hdrs = { host: HOST, "x-amz-content-sha256": payload, "x-amz-date": now, ...extra };
	const names = Object.keys(hdrs).map((h) => h.toLowerCase()).sort();
	const lower = Object.fromEntries(Object.entries(hdrs).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
	const creq = [method, uri, qs, ...names.map((h) => `${h}:${lower[h]}`), "", names.join(";"), payload].join("\n");
	const scope = `${day}/auto/s3/aws4_request`;
	const sts = ["AWS4-HMAC-SHA256", now, scope, sha256hex(creq)].join("\n");
	const kSig = hmac(hmac(hmac(hmac("AWS4" + env.R2_SECRET_ACCESS_KEY, day), "auto"), "s3"), "aws4_request");
	const auth = `AWS4-HMAC-SHA256 Credential=${env.R2_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names.join(";")}, Signature=${createHmac("sha256", kSig).update(sts).digest("hex")}`;
	const { host, ...send } = lower;
	const r = await fetch(`https://${HOST}${uri}${qs ? "?" + qs : ""}`, { method, headers: { ...send, authorization: auth }, body: body ?? undefined });
	return { status: r.status, headers: r.headers, text: await r.text() };
}

const code = (t) => (t.match(/<Code>([^<]+)<\/Code>/) ?? [, "?"])[1];
async function retry(what, fn) {
	for (let i = 1; ; i++) {
		try {
			return await fn();
		} catch (e) {
			if (i >= 4) throw e;
			console.log(`${what}: try ${i} failed (${e.message}); again in ${i * 5} s`);
			await new Promise((r) => setTimeout(r, i * 5000));
		}
	}
}

const size = statSync(file).size;
const fd = openSync(file, "r");
const read = (off, len) => { const b = Buffer.alloc(len); let n = 0; while (n < len) n += readSync(fd, b, n, len - n, off + n); return b; };
const whole = createHash("sha256");
for (let off = 0; off < size; off += PART) whole.update(read(off, Math.min(PART, size - off)));
const sha = whole.digest("hex");
console.log(`${key}: ${size} B, sha256 ${sha}`);

if (flag === "--if-changed") {
	const h = await s3("HEAD", {}, null);
	if (h.status === 200 && h.headers.get("x-amz-meta-sha256") === sha && Number(h.headers.get("content-length")) === size) {
		console.log(`${key}: unchanged in the bucket, not uploaded`);
		process.exit(0);
	}
}

const t0 = Date.now();
if (size <= PART) {
	await retry(key, async () => {
		const r = await s3("PUT", {}, read(0, size), { "x-amz-meta-sha256": sha });
		if (r.status !== 200) throw new Error(`PUT ${r.status} ${code(r.text)}`);
	});
} else {
	const c = await s3("POST", { uploads: "" }, null, { "x-amz-meta-sha256": sha });
	const uploadId = (c.text.match(/<UploadId>([^<]+)<\/UploadId>/) ?? [])[1];
	if (c.status !== 200 || !uploadId) throw new Error(`CreateMultipartUpload ${c.status} ${code(c.text)}`);
	const n = Math.ceil(size / PART);
	const etags = new Array(n);
	let next = 0, done = 0;
	try {
		await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
			while (next < n) {
				const i = next++;
				const body = read(i * PART, Math.min(PART, size - i * PART));
				const md5 = createHash("md5").update(body).digest("hex");
				etags[i] = await retry(`part ${i + 1}/${n}`, async () => {
					const r = await s3("PUT", { partNumber: String(i + 1), uploadId }, body);
					const etag = r.headers.get("etag");
					if (r.status !== 200 || !etag) throw new Error(`UploadPart ${r.status} ${code(r.text)}`);
					if (etag.replace(/"/g, "") !== md5) throw new Error(`part ${i + 1}: ETag ${etag} is not the part's MD5 ${md5}`);
					return etag;
				});
				done++;
				console.log(`${key}: part ${i + 1}/${n} ok (${done}/${n} done, ${Math.round((Date.now() - t0) / 1000)} s)`);
			}
		}));
		const xml = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
		const f = await s3("POST", { uploadId }, Buffer.from(xml));
		if (f.status !== 200 || /<Error>/.test(f.text)) throw new Error(`CompleteMultipartUpload ${f.status} ${code(f.text)}`);
	} catch (e) {
		await s3("DELETE", { uploadId }, null).catch(() => {});
		throw e;
	}
}
closeSync(fd);

const h = await s3("HEAD", {}, null);
const ok = h.status === 200 && Number(h.headers.get("content-length")) === size && h.headers.get("x-amz-meta-sha256") === sha;
console.log(`${key}: ${ok ? "uploaded and checked" : "CHECK FAILED"} (HEAD ${h.status}, size ${h.headers.get("content-length")}, ${Math.round((Date.now() - t0) / 1000)} s)`);
process.exit(ok ? 0 : 1);
