// 署名付き URL（期限つきの再生用リンク）が切れる前に取り直し、再生位置と再生中かどうかを保ったまま差し替える
// 受講用の Mp4Player と、管理画面の確認用の <video> で使う。DOM だけを使う（React・Remotion に依存しない）

export type SourceRefresh = {
  /** 新しい URL を取る。取れなければ null（少し待ってやり直す） */
  fetch: () => Promise<string | null>;
  /** 何秒ごとに取り直すか（URL の期限より短く） */
  everySec: number;
};

export type RefreshHooks = {
  /** 差し替えの間は true。再生部品はこの間の再生・停止・シークの出来事を記録しない */
  swapping?: (on: boolean) => void;
  /** 差し替えが終わったとき（位置を戻した後） */
  swapped?: (at: number) => void;
};

/** 差し替えの待ち時間の上限（読み込めないときに止まったままにしない） */
const SWAP_TIMEOUT_MS = 15_000;
/** エラーで取り直すのは、前回からこの秒数より後だけ（取り直しを繰り返さない） */
const ERROR_RETRY_GAP_SEC = 10;

/**
 * v の src を定期的に新しい URL に差し替える。読み込みのエラー（期限切れの 403 など）でも取り直す。
 * 戻り値を呼ぶと止める
 */
export function keepSourceFresh(v: HTMLVideoElement, r: SourceRefresh, hooks: RefreshHooks = {}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let stopped = false;
  let failures = 0;
  let lastSwap = Date.now();

  const schedule = (sec: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void swap(), Math.max(1, sec) * 1000);
  };

  /** 新しい URL を読み込み、元の位置に戻す（loadedmetadata → 位置を戻す → seeked を待つ） */
  const load = (url: string, at: number) =>
    new Promise<void>((resolve) => {
      let t: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        clearTimeout(t);
        v.removeEventListener("loadedmetadata", onMeta);
        v.removeEventListener("seeked", done);
        v.removeEventListener("error", done);
        resolve();
      };
      const onMeta = () => {
        if (at > 0) v.currentTime = Math.min(at, Number.isFinite(v.duration) ? v.duration : at);
        else done();
      };
      v.addEventListener("loadedmetadata", onMeta);
      v.addEventListener("seeked", done);
      v.addEventListener("error", done);
      t = setTimeout(done, SWAP_TIMEOUT_MS);
      v.src = url;
      v.load();
    });

  async function swap() {
    if (busy || stopped) return;
    busy = true;
    try {
      const url = await r.fetch().catch(() => null);
      if (stopped) return;
      if (!url) {
        failures += 1;
        schedule(Math.min(30 * failures, 300));
        return;
      }
      failures = 0;
      // 期限切れのエラーで止まった後でも、最後に再生していた位置に戻す
      const at = v.currentTime;
      const playing = !v.paused && !v.ended;
      lastSwap = Date.now();
      hooks.swapping?.(true);
      try {
        await load(url, at);
        if (playing) await v.play().catch(() => undefined);
      } finally {
        hooks.swapping?.(false);
      }
      hooks.swapped?.(v.currentTime);
      schedule(r.everySec);
    } finally {
      busy = false;
    }
  }

  const onError = () => {
    if (busy || stopped) return;
    if ((Date.now() - lastSwap) / 1000 < ERROR_RETRY_GAP_SEC) return;
    void swap();
  };
  v.addEventListener("error", onError);
  schedule(r.everySec);
  return () => {
    stopped = true;
    clearTimeout(timer);
    v.removeEventListener("error", onError);
  };
}
