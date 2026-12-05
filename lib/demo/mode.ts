/**
 * デモ環境かどうか（NEXT_PUBLIC_DEMO_MODE=true）。ブラウザ側の部品でも使えるよう、
 * process.env.NEXT_PUBLIC_DEMO_MODE をそのまま書く（ビルド時に値が埋め込まれる）。
 * 本番（Production）には設定しないので false になり、デモの見本の表示は出ない。
 */
export const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
