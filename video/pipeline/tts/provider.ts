// 音声合成の差し替え口（TtsProvider）。開発中は VOICEVOX（ローカル）、本番でクラウドの音声合成に替えられるようにする
// 新しい音声合成を足すときは、このインターフェースを実装して pipeline/tts/index.ts の createProvider に登録する
import type { VoiceInfo } from "../../src/types.ts";

export type VoiceConfig = {
  provider: string;
  speaker_name: string;
  style_name: string;
  /** 話す速さ（1.0 が標準） */
  speed: number;
  pitch?: number;
  intonation?: number;
  /** 動画の最後と受講画面に出すクレジット。不要な音声合成なら null */
  credit: string | null;
};

export type SynthResult = {
  /** WAV（PCM）のデータ */
  wav: Buffer;
  /** 長さ（秒） */
  duration: number;
  /** 読みの確認用（VOICEVOX ならカタカナの読み。ないときは null） */
  reading: string | null;
};

export interface TtsProvider {
  readonly name: string;
  /** 使える状態か確かめる（使えないときは、利用者にわかる日本語の文で例外を投げる） */
  ready(): Promise<void>;
  /** 声の情報（クレジットを含む） */
  voice(): VoiceInfo;
  /** 声を作る。text は読み替え済みの文 */
  synthesize(text: string): Promise<SynthResult>;
  /** 読みだけを調べる（音声は作らない）。できない音声合成なら null */
  reading(text: string): Promise<string | null>;
}

/** WAV（PCM）の長さを秒で返す */
export const wavDuration = (buf: Buffer) => {
  let offset = 12;
  let byteRate = 0;
  while (offset < buf.length - 8) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") byteRate = buf.readUInt32LE(offset + 16);
    if (id === "data") return size / byteRate;
    offset += 8 + size + (size % 2);
  }
  throw new Error("WAVのdataチャンクが見つかりません");
};
