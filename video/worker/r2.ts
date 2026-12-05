// Cloudflare R2（S3 互換）への読み書き。本線の lib/storage/r2.ts と同じ署名方式（AWS Signature Version 4）を
// ライブラリを足さずに Node の crypto で作る。こちらはバケットを呼び出しごとに指定する（書き出し先は依頼で決まるため）。
// 環境変数：R2_ENDPOINT・R2_ACCESS_KEY_ID・R2_SECRET_ACCESS_KEY（値はログに出さない。Cloud Run では Secret Manager から入る）
import { createHash, createHmac } from "node:crypto";

const REGION = "auto";
const SERVICE = "s3";

type R2Config = { endpoint: string; host: string; accessKeyId: string; secretAccessKey: string };

export class R2Error extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "R2Error";
    this.status = status;
  }
}

const config = (): R2Config => {
  const endpoint = process.env.R2_ENDPOINT?.trim().replace(/\/+$/, "");
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !accessKeyId || !secretAccessKey)
    throw new R2Error("R2 の設定（R2_ENDPOINT・R2_ACCESS_KEY_ID・R2_SECRET_ACCESS_KEY）がありません", 0);
  return { endpoint, host: new URL(endpoint).host, accessKeyId, secretAccessKey };
};

const sha256 = (x: string | Uint8Array) => createHash("sha256").update(x).digest("hex");
const hmac = (k: string | Buffer, x: string) => createHmac("sha256", k).update(x).digest();
const enc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (key: string) => key.split("/").map(enc).join("/");

async function send(
  bucket: string,
  method: string,
  key: string,
  o: { body?: Uint8Array; headers?: Record<string, string> } = {},
) {
  const c = config();
  const amz = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = amz.slice(0, 8);
  const path = `/${enc(bucket)}/${encPath(key)}`;
  const payloadHash = sha256(o.body ?? "");
  const headers: Record<string, string> = { host: c.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amz };
  for (const [k, v] of Object.entries(o.headers ?? {})) headers[k.toLowerCase()] = v.trim();
  const names = Object.keys(headers).sort();
  const canonical = [method, path, "", names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const signingKey = hmac(hmac(hmac(hmac("AWS4" + c.secretAccessKey, date), REGION), SERVICE), "aws4_request");
  const signature = hmac(signingKey, ["AWS4-HMAC-SHA256", amz, scope, sha256(canonical)].join("\n")).toString("hex");
  const { host: _host, ...sendHeaders } = headers;
  void _host;
  return fetch(`${c.endpoint}${path}`, {
    method,
    body: o.body ? Buffer.from(o.body) : undefined,
    headers: {
      ...sendHeaders,
      authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
    },
  });
}

/** 保存する。overwrite=false なら同じ名前があるとき R2Error(412)（同じ依頼を二重に受けないための目印に使う） */
export async function putObject(
  bucket: string,
  key: string,
  body: Uint8Array,
  o: { contentType: string; overwrite?: boolean; metadata?: Record<string, string> },
) {
  const headers: Record<string, string> = { "content-type": o.contentType };
  for (const [k, v] of Object.entries(o.metadata ?? {})) headers[`x-amz-meta-${k}`] = v;
  if (o.overwrite === false) headers["if-none-match"] = "*";
  const res = await send(bucket, "PUT", key, { body, headers });
  if (!res.ok) throw new R2Error(`R2 への保存に失敗しました（${res.status}）`, res.status);
}

/** 読む。ないときは null */
export async function getObject(bucket: string, key: string): Promise<Uint8Array | null> {
  const res = await send(bucket, "GET", key);
  if (res.status === 404) return null;
  if (!res.ok) throw new R2Error(`R2 からの読み取りに失敗しました（${res.status}）`, res.status);
  return new Uint8Array(await res.arrayBuffer());
}

export async function deleteObject(bucket: string, key: string): Promise<void> {
  const res = await send(bucket, "DELETE", key);
  if (!res.ok && res.status !== 404) throw new R2Error(`R2 からの削除に失敗しました（${res.status}）`, res.status);
}

export const putJson = (bucket: string, key: string, data: unknown, overwrite = true) =>
  putObject(bucket, key, new TextEncoder().encode(JSON.stringify(data, null, 2)), {
    contentType: "application/json",
    overwrite,
  });

export const getJson = async <T>(bucket: string, key: string): Promise<T | null> => {
  const b = await getObject(bucket, key);
  return b ? (JSON.parse(new TextDecoder().decode(b)) as T) : null;
};
