// 設定（data/voice.json）から音声合成を選ぶ。クラウドの音声合成を足すときはここに登録する
import { readJson } from "../lib.ts";
import type { TtsProvider, VoiceConfig } from "./provider.ts";
import { VoicevoxProvider } from "./voicevox.ts";

/**
 * 声の設定。data/voice.json を、環境変数 VOICE_CONFIG_JSON（一部の項目だけの JSON）で上書きできる。
 * 例：VOICE_CONFIG_JSON={"speaker_name":"冥鳴ひまり","style_name":"ノーマル","credit":"VOICEVOX:冥鳴ひまり"}
 * （書き出し用のサーバー video/worker で声を変えるとき。クレジットも声に合わせて変える）
 */
export const readVoiceConfig = (): VoiceConfig => {
  const base = readJson<VoiceConfig>("data/voice.json");
  const raw = process.env.VOICE_CONFIG_JSON?.trim();
  if (!raw) return base;
  const over = JSON.parse(raw) as Partial<VoiceConfig>;
  return { ...base, ...over };
};

export const createProvider = (config: VoiceConfig = readVoiceConfig()): TtsProvider => {
  switch (config.provider) {
    case "voicevox":
      return new VoicevoxProvider(config);
    default:
      throw new Error(`未対応の音声合成です：${config.provider}（data/voice.json の provider）`);
  }
};
