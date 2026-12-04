/**
 * Remotion CLI（studio / render / still）の設定。
 * Node.js の API から書き出すときはこのファイルは効かないので、pipeline/render.ts で同じ値を渡す。
 * 書き出しは林さんのPC（Windows・内蔵GPU・メモリ16GB）で行う前提：WebGL は ANGLE、同時実行数は 1。
 */
import { Config } from "@remotion/cli/config";

Config.setRspack(true);
Config.setVideoImageFormat("jpeg");
Config.setOverwriteOutput(true);
Config.setDefaultPremountInSeconds(2);
Config.setChromiumOpenGlRenderer("angle");
Config.setConcurrency(1);
// 本線の開発サーバーが 3000 を使うので、Studio は 3001
Config.setStudioPort(3001);
