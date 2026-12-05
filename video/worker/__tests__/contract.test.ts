// 受け渡しの決まり（依頼の確認・認証・署名）のテスト：npm run test:worker
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { bearerOk, callbackAllowed, sign, signatureOk, validateRequest } from "../contract.ts";

process.env.ALLOWED_BUCKETS = "isms-edu-dev";
process.env.CALLBACK_ALLOWED_HOSTS = ".vercel.app,render.example.run.app";

// 本線の docs/render-contract.md（contract_version 1）の形
const good = () => ({
  contract_version: 1 as number,
  jobId: "0b6f2c1e-4a7d-4f3b-9a51-2d8e6c0f1a23",
  tenantId: null as string | null,
  courseVersionId: "5c1d0e9a-0000-4000-8000-000000000001",
  contentHash: "a".repeat(64),
  lesson: {
    id: "phishing-v2--smart-flow",
    title: "標的型メール攻撃への対策",
    description: "",
    estimated_minutes: 10,
    keyword: "標的型メール",
    slides: [{ title: "はじめに", bullets: ["a"], narration: "こんにちは" }],
    quiz: [{ question: "q", options: ["1", "2"] }],
    chapters: [{ index: 0, title: "はじめに" }],
    public_sources: ["IPA「情報セキュリティ10大脅威」（https://www.ipa.go.jp/）を基に作成"],
    policy: null as unknown,
  },
  voice: { provider: "voicevox", speaker_name: "No.7", style_name: "アナウンス", speed: 1.0, pitch: 0, intonation: 1.0, credit: "VOICEVOX:No.7" },
  output: { bucket: "isms-edu-dev", key: "videos/test/job_0123456789.mp4" },
  callbackUrl: "https://isms-edu-proto-abc.vercel.app/api/render/callback",
});

test("正しい依頼は通り、chapters.json の場所を補う", () => {
  const v = validateRequest(good());
  assert.equal(v.ok, true);
  if (v.ok) {
    assert.equal(v.req.output.chaptersKey, "videos/test/job_0123456789.chapters.json");
    assert.deepEqual(v.req.lesson.public_sources, good().lesson.public_sources);
    assert.equal(v.req.voice.speaker_name, "No.7");
  }
});

test("書き出してはいけないバケット・場所・送り先は断る", () => {
  const cases: [string, (b: ReturnType<typeof good>) => void][] = [
    ["本番のバケット", (b) => (b.output.bucket = "isms-edu-prod")],
    ["依頼の記録の場所", (b) => (b.output.key = "render-jobs/x/request.mp4")],
    ["上の階層", (b) => (b.output.key = "videos/../secret.mp4")],
    ["mp4 以外", (b) => (b.output.key = "videos/a.png")],
    ["http の送り先", (b) => (b.callbackUrl = "http://isms.vercel.app/cb")],
    ["許可していない送り先", (b) => (b.callbackUrl = "https://evil.example.com/cb")],
    ["似た名前の送り先", (b) => (b.callbackUrl = "https://evilvercel.app/cb")],
    ["短い jobId", (b) => (b.jobId = "abc")],
    ["形の版が違う", (b) => (b.contract_version = 2)],
    ["UUID でない tenantId", (b) => (b.tenantId = "smart-flow")],
    ["ハッシュの形", (b) => (b.contentHash = "xyz")],
    ["大文字の lesson.id", (b) => (b.lesson.id = "Phishing")],
    ["スライドなし", (b) => (b.lesson.slides = [])],
    ["policy あり", (b) => (b.lesson.policy = { id: "x", rules: [] })],
    ["声の速さが範囲外", (b) => (b.voice.speed = 9)],
    ["VOICEVOX 以外の声", (b) => (b.voice.provider = "other")],
  ];
  for (const [name, change] of cases) {
    const b = good();
    change(b);
    assert.equal(validateRequest(b).ok, false, name);
  }
});

test("送り先の許可（完全一致と、. で始まる下の名前）", () => {
  assert.equal(callbackAllowed("https://render.example.run.app/_test/callback"), true);
  assert.equal(callbackAllowed("https://a.b.vercel.app/x"), true);
  assert.equal(callbackAllowed("https://user:pw@a.vercel.app/x"), false);
});

test("Bearer は同じ値だけ通す（短い秘密は使わない）", () => {
  const secret = "s".repeat(43);
  assert.equal(bearerOk(`Bearer ${secret}`, secret), true);
  assert.equal(bearerOk(`Bearer ${secret}x`, secret), false);
  assert.equal(bearerOk(secret, secret), false);
  assert.equal(bearerOk("Bearer short", "short"), false); // 16文字未満
  assert.equal(bearerOk(undefined, secret), false);
});

test("結果の署名（本線の signBody と同じ sha256=＋HMAC-SHA256 の16進）", () => {
  const raw = JSON.stringify({ jobId: "job_0123456789", status: "succeeded", error: "日本語" });
  const secret = "k".repeat(43);
  const sig = sign(raw, secret);
  assert.equal(sig, `sha256=${createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`);
  assert.equal(signatureOk(raw, sig, secret), true);
  assert.equal(signatureOk(raw + " ", sig, secret), false);
  assert.equal(signatureOk(raw, sig, "x".repeat(43)), false);
  assert.equal(signatureOk(raw, "zz", secret), false);
});
