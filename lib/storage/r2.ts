/**
 * Cloudflare R2（S3 互換）へのファイル保存（D9）。バケットは非公開で、ファイルは期限付きの署名URLで渡す。
 * ライブラリを足さず、S3 の署名方式（AWS Signature Version 4）を Node の crypto で作る。
 * 環境変数：R2_BUCKET・R2_ENDPOINT・R2_ACCESS_KEY_ID・R2_SECRET_ACCESS_KEY（値はログに出さない）。
 */
import "server-only";

import { createHash, createHmac } from "node:crypto";

interface R2Config {
  bucket: string;
  endpoint: string;
  host: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const REGION = "auto";
const SERVICE = "s3";

export function r2Config(): R2Config | null {
  const bucket = process.env.R2_BUCKET?.trim();
  const endpoint = process.env.R2_ENDPOINT?.trim().replace(/\/+$/, "");
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) return null;
  return { bucket, endpoint, host: new URL(endpoint).host, accessKeyId, secretAccessKey };
}

export class R2Error extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "R2Error";
  }
}

const sha256 = (x: string | Uint8Array) => createHash("sha256").update(x).digest("hex");
const hmac = (k: string | Buffer, x: string) => createHmac("sha256", k).update(x).digest();
/** S3 の署名で使う URL エンコード（RFC 3986） */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (key: string) => key.split("/").map(enc).join("/");

function stamp(now = new Date()) {
  const amz = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  return { amz, date: amz.slice(0, 8) };
}

function signingKey(c: R2Config, date: string) {
  return hmac(hmac(hmac(hmac("AWS4" + c.secretAccessKey, date), REGION), SERVICE), "aws4_request");
}

function query(q: Record<string, string>) {
  return Object.keys(q)
    .sort()
    .map((k) => `${enc(k)}=${enc(q[k])}`)
    .join("&");
}

/** ヘッダーで署名したリクエストを送る */
async function send(c: R2Config, method: string, key: string, o: { body?: Uint8Array; headers?: Record<string, string>; query?: Record<string, string> } = {}) {
  const { amz, date } = stamp();
  // key が空ならバケットそのもの（一覧の取得）
  const path = key ? `/${enc(c.bucket)}/${encPath(key)}` : `/${enc(c.bucket)}`;
  const qs = o.query ? query(o.query) : "";
  const payloadHash = sha256(o.body ?? "");
  const headers: Record<string, string> = { host: c.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amz };
  for (const [k, v] of Object.entries(o.headers ?? {})) headers[k.toLowerCase()] = v.trim();
  const names = Object.keys(headers).sort();
  const canonical = [method, path, qs, names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const signature = hmac(signingKey(c, date), ["AWS4-HMAC-SHA256", amz, scope, sha256(canonical)].join("\n")).toString("hex");
  const { host: _host, ...sendHeaders } = headers;
  void _host;
  return fetch(`${c.endpoint}${path}${qs ? `?${qs}` : ""}`, {
    method,
    body: o.body ? Buffer.from(o.body) : undefined,
    headers: { ...sendHeaders, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
    cache: "no-store",
  });
}

function need(): R2Config {
  const c = r2Config();
  if (!c) throw new R2Error("ファイルの保存先（R2）が設定されていません", 0);
  return c;
}

/**
 * ファイルを保存する。overwrite=false なら、同じ名前のファイルがあるときは上書きせず R2Error(412) にする。
 * 送る中身のハッシュ値を署名に入れるので、途中で中身が変わると R2 が受け付けない。
 */
export async function putObject(key: string, body: Uint8Array, o: { contentType: string; metadata?: Record<string, string>; overwrite?: boolean }) {
  const c = need();
  const headers: Record<string, string> = { "content-type": o.contentType };
  for (const [k, v] of Object.entries(o.metadata ?? {})) headers[`x-amz-meta-${k}`] = v;
  if (o.overwrite === false) headers["if-none-match"] = "*";
  const res = await send(c, "PUT", key, { body, headers });
  if (!res.ok) throw new R2Error(`R2 への保存に失敗しました（${res.status}）`, res.status);
}

/** ファイルの有無と付けた情報（metadata）。ないときは null */
export async function headObject(key: string): Promise<{ size: number; metadata: Record<string, string> } | null> {
  const c = need();
  const res = await send(c, "HEAD", key);
  if (res.status === 404) return null;
  if (!res.ok) throw new R2Error(`R2 の確認に失敗しました（${res.status}）`, res.status);
  const metadata: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (k.startsWith("x-amz-meta-")) metadata[k.slice("x-amz-meta-".length)] = v;
  });
  return { size: Number(res.headers.get("content-length") ?? 0), metadata };
}

/**
 * ファイルを削除する（運営の手順専用：モニター終了時のデータ削除 `ops:tenant:purge`）。
 * アプリの画面からは呼ばない（証跡は消さない方針のため）。ないファイルを消しても成功になる（S3 と同じ）。
 */
export async function deleteObject(key: string): Promise<void> {
  const c = need();
  const res = await send(c, "DELETE", key);
  if (!res.ok && res.status !== 404) throw new R2Error(`R2 からの削除に失敗しました（${res.status}）`, res.status);
}

/**
 * 期限付きの署名URL（読み取り用）。downloadName を付けると、そのファイル名で保存される。
 * 期限は短く（既定 5 分）。URL を知っていれば期限内は誰でも開けるので、権限を確かめてから作る。
 */
export function presignGet(key: string, o: { expiresSec?: number; downloadName?: string; contentType?: string } = {}): string {
  const c = need();
  const { amz, date } = stamp();
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const path = `/${enc(c.bucket)}/${encPath(key)}`;
  const q: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${c.accessKeyId}/${scope}`,
    "X-Amz-Date": amz,
    "X-Amz-Expires": String(Math.min(Math.max(o.expiresSec ?? 300, 1), 3600)),
    "X-Amz-SignedHeaders": "host",
  };
  if (o.downloadName) {
    const ascii = o.downloadName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    q["response-content-disposition"] = `attachment; filename="${ascii}"; filename*=UTF-8''${enc(o.downloadName)}`;
  }
  if (o.contentType) q["response-content-type"] = o.contentType;
  const qs = query(q);
  const canonical = ["GET", path, qs, `host:${c.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const signature = hmac(signingKey(c, date), ["AWS4-HMAC-SHA256", amz, scope, sha256(canonical)].join("\n")).toString("hex");
  return `${c.endpoint}${path}?${qs}&X-Amz-Signature=${signature}`;
}

/** ファイルの中身を読む（運営の手順専用：バックアップの復元）。ないときは null */
export async function getObject(key: string): Promise<Uint8Array | null> {
  const c = need();
  const res = await send(c, "GET", key);
  if (res.status === 404) return null;
  if (!res.ok) throw new R2Error(`R2 からの読み取りに失敗しました（${res.status}）`, res.status);
  return new Uint8Array(await res.arrayBuffer());
}

export interface R2Object {
  key: string;
  size: number;
  lastModified: Date;
}

const xmlDecode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** prefix で始まるファイルの一覧（ListObjectsV2。1000件ずつ続きを取る） */
export async function listObjects(prefix: string): Promise<R2Object[]> {
  const c = need();
  const out: R2Object[] = [];
  let token: string | undefined;
  for (let page = 0; page < 100; page++) {
    const q: Record<string, string> = { "list-type": "2", prefix };
    if (token) q["continuation-token"] = token;
    const res = await send(c, "GET", "", { query: q });
    if (!res.ok) throw new R2Error(`R2 の一覧の取得に失敗しました（${res.status}）`, res.status);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const pick = (tag: string) => m[1].match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1] ?? "";
      out.push({ key: xmlDecode(pick("Key")), size: Number(pick("Size")), lastModified: new Date(pick("LastModified")) });
    }
    const next = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1];
    if (!/<IsTruncated>true<\/IsTruncated>/.test(xml) || !next) break;
    token = xmlDecode(next);
  }
  return out;
}
