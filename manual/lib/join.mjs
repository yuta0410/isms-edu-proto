// 章の動画を 1 本につなぐ（ffmpeg の concat。同じ形式なので再エンコードしない）。
// 小見出し単位の章情報（MP4 のメタデータ。タイトルは「5-3 根拠の図面を見る」）・目次（chapters.md）・
// 章を選んで見る再生ページ（index.html。外部への通信なし・1 ファイル）と、配信用のフォルダ（dist/）を出す
// 情報セキュリティ教育ツール用：目次と再生ページの章の一覧を、部（第1部 運営・第2部 会社の管理者・第3部 受講者）ごとに分ける
import brand from '../../lib/brand.json' with { type: 'json' } // サービス名（アプリと同じ1か所）
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { OUT, WORK } from './paths.mjs'
import { probeDuration } from './render.mjs'
import { chapterLabel } from './overlay.mjs'
import { voiceCredit } from './narration.mjs'

const TITLE = `${brand.service_name} 操作マニュアル`
/** 配信用のフォルダ（章の動画と再生ページだけ。全編は入れない） */
export const DIST = path.join(OUT, 'dist')
export const hms = (t) => {
  const s = Math.floor(t + 1e-6)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const metaEsc = (s) => String(s).replace(/([=;#\\\n])/g, '\\$1')
const htmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** 章の書き出しの記録（.work/<id>/log.json）から、小見出しの時刻（章の動画の中の時刻）を読む */
function sectionsOf(c) {
  const f = path.join(WORK, c.id, 'log.json')
  const secs = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).render?.sections : null
  if (!secs?.length) throw new Error(`小見出しの時刻がありません（${c.id} を書き出し直す: node run.mjs rerender ${c.id}）`)
  if (secs.length !== c.sections.length || secs.some((s, k) => s.title !== c.sections[k].title))
    throw new Error(`台本の小見出しと書き出しが合いません（node run.mjs rerender ${c.id}）`)
  return secs
}

export function joinAll(chapters) {
  const list = []
  let t = 0
  const toc = []
  const meta = [';FFMETADATA1', `title=${metaEsc(TITLE)}`, '']
  for (const c of chapters) {
    const f = path.join(OUT, `${c.id}.mp4`)
    if (!existsSync(f)) throw new Error(`章の動画がありません: ${f}`)
    const d = probeDuration(f)
    list.push(`file '${f.replace(/\\/g, '/')}'`)
    // local: 章の動画の中の時刻、start・end: 全編の中の時刻
    const secs = sectionsOf(c).map((s, k, a) => ({
      no: s.no,
      title: s.title,
      local: s.start,
      start: t + s.start,
      end: t + (k + 1 < a.length ? a[k + 1].start : d),
    }))
    for (const s of secs)
      meta.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(s.start * 1000)}`, `END=${Math.round(s.end * 1000)}`, `title=${metaEsc(`${s.no} ${s.title}`)}`, '')
    toc.push({ id: c.id, part: c.part, label: chapterLabel(c), title: c.title, start: t, dur: d, sections: secs })
    t += d
  }
  const listFile = path.join(OUT, '.concat.txt')
  const metaFile = path.join(OUT, '.chapters.ffmeta')
  writeFileSync(listFile, list.join('\n') + '\n')
  writeFileSync(metaFile, meta.join('\n'))
  const full = path.join(OUT, 'manual-full.mp4')
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-i', metaFile, '-map', '0', '-map_metadata', '1', '-map_chapters', '1', '-c', 'copy', '-movflags', '+faststart', full])
  const total = probeDuration(full)
  const nSec = toc.reduce((n, c) => n + c.sections.length, 0)
  const md = [
    `# ${TITLE}— 目次`,
    '',
    `動画: manual-full.mp4（全編 ${hms(total)}・1920×1080・29.97fps・H.264）。${toc.length} 章・小見出し ${nSec} 個。章ごとの動画は chNN.mp4（付録は appendix.mp4）。`,
    '章を選んで見るときは index.html をブラウザで開く（章の動画と同じフォルダに置く。インターネットは使わない）。',
    '「章の中」は章ごとの動画の中の時刻、「全編」は manual-full.mp4 の中の時刻。',
    '',
    ...[...new Set(toc.map((c) => c.part))].flatMap((part) => [
      `## ${part}`,
      '',
      '| 章・小見出し | タイトル | 章の中 | 全編 | 長さ |',
      '|---|---|---|---|---|',
      ...toc.filter((c) => c.part === part).flatMap((c) => [
        `| **${c.label}** | **${c.title}**（${c.id}.mp4） | **0:00** | **${hms(c.start)}** | **${hms(c.dur)}** |`,
        ...c.sections.map((s) => `| ${s.no} | ${s.title} | ${hms(s.local)} | ${hms(s.start)} | ${hms(s.end - s.start)} |`),
      ]),
      '',
    ]),
  ]
  writeFileSync(path.join(OUT, 'chapters.md'), md.join('\n'))
  // 手元用（全編のダウンロードのリンクあり）と、配信用（dist/。リンクなし・全編は入れない）
  writeFileSync(path.join(OUT, 'index.html'), indexHtml(toc, total, { full: true }))
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(DIST)
  writeFileSync(path.join(DIST, 'index.html'), indexHtml(toc, total, { full: false }))
  for (const c of toc) copyFileSync(path.join(OUT, `${c.id}.mp4`), path.join(DIST, `${c.id}.mp4`))
  // アプリの「操作マニュアル」の画面が使う目次（npm run manual:upload が読む。章ごとの動画と同じ版）
  const credit = (voiceCredit() ?? '').replace(/^ナレーション\s*/, '')
  const manifest = {
    credit,
    chapters: toc.map((c) => ({
      id: c.id,
      part: c.part,
      label: c.label,
      title: c.title,
      seconds: Math.round(c.dur * 10) / 10,
      sections: c.sections.map((s) => ({ no: s.no, title: s.title, t: Math.round(s.local * 10) / 10 })),
    })),
  }
  writeFileSync(path.join(DIST, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return { full, total, toc, sections: nSec, dist: DIST }
}

/** 再生ページ（1 ファイル。外部の文字・スクリプトは読まない）。章を選ぶと chNN.mp4 を読み込む */
function indexHtml(toc, total, { full }) {
  const data = toc.map((c) => ({
    id: c.id,
    label: c.label,
    title: c.title,
    dur: Math.round(c.dur * 1000) / 1000,
    sections: c.sections.map((s) => ({ no: s.no, title: s.title, t: Math.round(s.local * 1000) / 1000 })),
  }))
  const nav = toc
    .map(
      (c, i) =>
        (i === 0 || toc[i - 1].part !== c.part ? `<li class="part">${htmlEsc(c.part)}</li>` : '') +
        `<li><button class="chb" data-i="${i}" aria-current="false"><span class="cl">${htmlEsc(c.label)}</span><span class="ct">${htmlEsc(c.title)}</span><span class="tm">${hms(c.dur)}</span></button></li>`,
    )
    .join('')
  const dl = full
    ? `<a class="dl" href="manual-full.mp4" download>全編をダウンロード（${hms(total)}・MP4）</a>`
    : ''
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${htmlEsc(TITLE)}</title>
<style>
:root{--navy:#0f2a44;--navy2:#1e3a5f;--accent:#f97316;--accent2:#fdba74;--bg:#f3f5f8;--text:#1f2937;--muted:#64748b;--line:#dde3ea;--hi:#fff1e6}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{font-family:'Yu Gothic UI','Yu Gothic','Meiryo',sans-serif;background:var(--bg);color:var(--text);display:flex;flex-direction:column;min-height:100vh}
header{background:linear-gradient(90deg,var(--navy),var(--navy2));color:#fff;padding:10px 20px;border-bottom:3px solid var(--accent);display:flex;align-items:center;gap:16px;flex-wrap:wrap}
header h1{font-size:20px;margin:0}
header .help{font-size:13px;color:#cbd5e1;flex:1}
.dl{color:#fff;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.35);border-radius:6px;padding:5px 12px;font-size:13px;text-decoration:none;white-space:nowrap}
.dl:hover{background:rgba(255,255,255,.22)}
main{flex:1;display:flex;min-height:0}
nav{width:330px;flex:none;background:#fff;border-right:1px solid var(--line);padding:8px 0}
nav h2,.secs h2{font-size:13px;color:var(--muted);margin:6px 16px 6px;font-weight:700}
ol{list-style:none;margin:0;padding:0}
button.chb,button.sb{all:unset;box-sizing:border-box;cursor:pointer;display:flex;gap:10px;align-items:baseline;width:100%;padding:9px 16px;font-size:15px;line-height:1.4}
button.chb:hover,button.sb:hover{background:#f1f5f9}
button.chb:focus-visible,button.sb:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.chb[aria-current=true]{background:var(--hi);box-shadow:inset 4px 0 0 var(--accent);font-weight:700}
.cl{color:#c2410c;flex:none;min-width:3.6em;font-weight:700}
.ct,.st{flex:1}
.tm{color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
section.player{flex:1;display:flex;flex-direction:column;min-width:0;padding:16px;gap:12px}
video{width:100%;max-height:calc(100vh - 260px);background:#000;border-radius:6px;aspect-ratio:16/9}
.bar{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
#now{font-size:18px;font-weight:700;color:var(--navy);flex:1;min-width:12em}
#now .n{color:#c2410c;margin-right:10px}
.ld{font-size:14px;color:#c2410c}
.ld[hidden]{display:none}
.sw{display:flex;align-items:center;gap:8px;font-size:14px;cursor:pointer;user-select:none}
.sw input{appearance:none;width:42px;height:24px;border-radius:12px;background:#cbd5e1;position:relative;cursor:pointer;margin:0;transition:background .15s}
.sw input::after{content:"";position:absolute;left:3px;top:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .15s;box-shadow:0 1px 2px rgba(0,0,0,.3)}
.sw input:checked{background:var(--accent)}
.sw input:checked::after{left:21px}
.sw input:focus-visible{outline:2px solid var(--navy);outline-offset:2px}
.secs{background:#fff;border:1px solid var(--line);border-radius:6px;padding:6px 0}
.sn{color:var(--muted);flex:none;min-width:3.6em;font-variant-numeric:tabular-nums}
.sb.on{background:var(--hi);box-shadow:inset 4px 0 0 var(--accent)}
.sb.on .st{font-weight:700}
footer{padding:10px 20px;font-size:13px;color:var(--muted);border-top:1px solid var(--line);background:#fff}
footer strong{color:#b91c1c}
@media (max-width:820px){main{flex-direction:column}nav{width:auto;border-right:0;border-bottom:1px solid var(--line)}nav ol{display:flex;flex-wrap:wrap}nav li{width:50%}button.chb{padding:7px 12px;font-size:14px}.chb .tm{display:none}section.player{padding:10px}video{max-height:none}}
li.part{list-style:none;margin:14px 0 4px;font-weight:700;color:#9a3412;font-size:14px}
</style></head>
<body>
<header><h1>${htmlEsc(TITLE)}</h1><span class="help">左で章を選び、下の小見出しを押すとその操作から再生します。← → で 10 秒戻る・進む、スペースで再生／一時停止</span>${dl}</header>
<main>
<nav aria-label="章"><h2>章（${toc.length}）</h2><ol>${nav}</ol></nav>
<section class="player">
<video id="v" controls preload="metadata" playsinline></video>
<div class="bar"><div id="now" aria-live="polite"></div><span id="ld" class="ld" hidden>動画を読み込み中…</span>
<label class="sw"><input type="checkbox" id="auto">章の最後まで見たら次の章を自動再生</label></div>
<div class="secs"><h2 id="sh">小見出し</h2><ol id="sl"></ol></div>
</section>
</main>
<footer>${htmlEsc(brand.service_name)}の操作説明です。画面のデータはすべてサンプル（架空の会社・人・メールアドレス）です。${htmlEsc(voiceCredit() ?? '')}</footer>
<script>
const TOC = ${JSON.stringify(data)};
const v = document.getElementById('v');
const now = document.getElementById('now');
const sl = document.getElementById('sl');
const sh = document.getElementById('sh');
const auto = document.getElementById('auto');
const chbs = [...document.querySelectorAll('.chb')];
const hms = (t) => { const s = Math.floor(t + 1e-6); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const ld = document.getElementById('ld');
let ci = -1, cur = -1, sbs = [], seq = 0, blobUrl = null, loaded = Promise.resolve();
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
/** 章の動画を読み込む。サーバーから開いたときは 1 本まるごと読んでから再生する（途中から読む指定〔Range〕に
 * 対応しない配信でも、好きな位置へ飛べるように）。ファイルを直接開いたとき・読めないときは、そのまま再生する */
function load(c) {
  const my = ++seq;
  ld.hidden = false;
  const direct = () => { if (my === seq) v.src = c.id + '.mp4'; };
  const got = location.protocol === 'file:'
    ? Promise.resolve(direct())
    : fetch(c.id + '.mp4', { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((b) => {
          if (my !== seq) return;
          if (blobUrl) URL.revokeObjectURL(blobUrl);
          blobUrl = URL.createObjectURL(b);
          v.src = blobUrl;
        }, direct);
  loaded = got
    .then(() => (my === seq && v.readyState < 1 ? new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true })) : null))
    .then(() => { if (my === seq) ld.hidden = true; });
}
/** 章を選ぶ（t: 章の動画の中の秒。play: 読み込んだら再生） */
function select(i, t, play) {
  const c = TOC[i];
  if (i !== ci) {
    ci = i; cur = -1;
    chbs.forEach((b, k) => b.setAttribute('aria-current', String(k === i)));
    load(c);
    sh.textContent = c.label + '　' + c.title + ' の小見出し';
    sl.replaceChildren(...c.sections.map((s, k) => {
      const b = el('button', 'sb'); b.type = 'button';
      b.append(el('span', 'sn', s.no), el('span', 'st', s.title), el('span', 'tm', hms(s.t)));
      b.addEventListener('click', () => seek(s.t + 0.01, true));
      const li = el('li'); li.append(b); return li;
    }));
    sbs = [...sl.querySelectorAll('.sb')];
    if (location.hash !== '#' + c.id) history.replaceState(null, '', '#' + c.id);
    mark();
  }
  if (t != null || play) seek(t, play);
}
/** 章の動画の中の t 秒へ（読み込みが終わってから） */
function seek(t, play) {
  const my = seq;
  loaded.then(() => {
    if (my !== seq) return;
    if (t != null) v.currentTime = t;
    if (play) v.play().catch(() => {});
  });
}
function mark() {
  const c = TOC[ci]; if (!c) return;
  let k = 0;
  for (let i = 0; i < c.sections.length; i++) if (v.currentTime + 0.05 >= c.sections[i].t) k = i;
  if (k === cur) return;
  cur = k;
  sbs.forEach((b, i) => b.classList.toggle('on', i === k));
  const s = c.sections[k];
  now.replaceChildren(el('span', 'n', c.label + '　' + s.no), document.createTextNode(s.title));
}
chbs.forEach((b, i) => b.addEventListener('click', () => select(i, 0, true)));
v.addEventListener('timeupdate', mark);
v.addEventListener('seeked', mark);
v.addEventListener('ended', () => { if (auto.checked && ci + 1 < TOC.length) select(ci + 1, 0, true); });
document.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    v.currentTime = Math.max(0, Math.min((v.duration || 1e9) - 0.1, v.currentTime + (e.key === 'ArrowLeft' ? -10 : 10)));
  } else if (e.key === ' ' && e.target === document.body) {
    e.preventDefault();
    v.paused ? v.play().catch(() => {}) : v.pause();
  }
});
const h = TOC.findIndex((c) => '#' + c.id === location.hash);
select(h >= 0 ? h : 0, null, false);
</script>
</body></html>
`
}
