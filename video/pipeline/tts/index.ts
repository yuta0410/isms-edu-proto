// 設定（data/voice.json）から音声合成を選ぶ。クラウドの音声合成を足すときはここに登録する
import { readJson } from "../lib.ts";
import type { TtsProvider, VoiceConfig } from "./provider.ts";
import { VoicevoxProvider } from "./voicevox.ts";

export const readVoiceConfig = () => readJson<VoiceConfig>("data/voice.json");

export const createProvider = (config: VoiceConfig = readVoiceConfig()): TtsProvider => {
  switch (config.provider) {
    case "voicevox":
      return new VoicevoxProvider(config);
    default:
      throw new Error(`未対応の音声合成です：${config.provider}（data/voice.json の provider）`);
  }
};
