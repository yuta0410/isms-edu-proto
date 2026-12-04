// VOICEVOX Engine（ローカル、既定ポート 50021）の音声合成
// 流用元：YouTube動画生成/pipeline/narrate.ts（audio_query → synthesis の流れ）
// ユーザー辞書（エンジン全体で共有）は使わず、読み替えは data/reading-dict.json で行う（他のプロジェクトの読みに影響させないため）
import type { VoiceInfo } from "../../src/types.ts";
import { wavDuration, type SynthResult, type TtsProvider, type VoiceConfig } from "./provider.ts";

type VvQuery = {
  speedScale: number;
  pitchScale: number;
  intonationScale: number;
  prePhonemeLength: number;
  postPhonemeLength: number;
  kana?: string;
  [k: string]: unknown;
};

export class VoicevoxProvider implements TtsProvider {
  readonly name = "voicevox";
  private readonly url: string;
  private readonly config: VoiceConfig;
  private speakerId: number | null = null;

  constructor(config: VoiceConfig, url = process.env.VOICEVOX_URL ?? "http://127.0.0.1:50021") {
    this.config = config;
    this.url = url;
  }

  private async api(path: string, init?: RequestInit) {
    const res = await fetch(this.url + path, init);
    if (!res.ok) throw new Error(`VOICEVOX ${path} → ${res.status} ${await res.text()}`);
    return res;
  }

  async ready() {
    try {
      await this.api("/version");
    } catch {
      throw new Error(
        `VOICEVOX Engine に接続できません（${this.url}）。VOICEVOX（アプリ）を起動してから、もう一度実行してください`,
      );
    }
    const speakers = (await (await this.api("/speakers")).json()) as {
      name: string;
      styles: { name: string; id: number }[];
    }[];
    const sp = speakers.find((s) => s.name === this.config.speaker_name);
    const st = sp?.styles.find((s) => s.name === this.config.style_name);
    if (!st)
      throw new Error(
        `VOICEVOX に「${this.config.speaker_name}（${this.config.style_name}）」がいません。data/voice.json を確認してください`,
      );
    this.speakerId = st.id;
  }

  voice(): VoiceInfo {
    return {
      provider: this.name,
      name: this.config.speaker_name,
      style: this.config.style_name,
      credit: this.config.credit,
    };
  }

  private async query(text: string) {
    if (this.speakerId == null) await this.ready();
    const q = (await (
      await this.api(
        `/audio_query?${new URLSearchParams({ text, speaker: String(this.speakerId) })}`,
        { method: "POST" },
      )
    ).json()) as VvQuery;
    return q;
  }

  async reading(text: string) {
    return (await this.query(text)).kana ?? null;
  }

  async synthesize(text: string): Promise<SynthResult> {
    const q = await this.query(text);
    q.speedScale = this.config.speed;
    q.pitchScale = this.config.pitch ?? 0;
    q.intonationScale = this.config.intonation ?? 1;
    q.prePhonemeLength = 0.05;
    q.postPhonemeLength = 0.12;
    const wav = Buffer.from(
      await (
        await this.api(`/synthesis?speaker=${this.speakerId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(q),
        })
      ).arrayBuffer(),
    );
    return { wav, duration: wavDuration(wav), reading: q.kana ?? null };
  }
}
