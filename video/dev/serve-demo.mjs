// 部品の動作確認用のページを作って配る（ポート 3002。3000 は本線、3001 は Studio・書き出し）
import { build } from "esbuild";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 3002);
const res = await build({
  entryPoints: [join(ROOT, "dev/player-demo.tsx")],
  bundle: true,
  write: false,
  format: "esm",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
  logLevel: "warning",
});
const js = res.outputFiles[0].contents;
console.log(`バンドルの大きさ：${(js.length / 1024).toFixed(0)} KB（圧縮なし・開発用）`);
const TYPES = {
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".json": "application/json",
  ".wav": "audio/wav",
};
createServer((req, rsp) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (url === "/") {
    rsp.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return rsp.end(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>動画部品の確認</title><div id="root"></div><script type="module" src="/demo.js"></script>',
    );
  }
  if (url === "/demo.js") {
    rsp.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    return rsp.end(js);
  }
  const base = url.startsWith("/out/")
    ? ROOT
    : url.startsWith("/lessons/")
      ? join(ROOT, "public")
      : null;
  const file = base && normalize(join(base, url));
  if (!file || !file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) {
    rsp.writeHead(404);
    return rsp.end();
  }
  const size = statSync(file).size;
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (range) {
    const a = range[1] ? Number(range[1]) : 0;
    const b = range[2] ? Number(range[2]) : size - 1;
    rsp.writeHead(206, {
      "content-type": type,
      "accept-ranges": "bytes",
      "content-range": `bytes ${a}-${b}/${size}`,
      "content-length": b - a + 1,
    });
    return createReadStream(file, { start: a, end: b }).pipe(rsp);
  }
  rsp.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": size });
  createReadStream(file).pipe(rsp);
}).listen(PORT, "127.0.0.1", () => console.log(`http://localhost:${PORT}`));
