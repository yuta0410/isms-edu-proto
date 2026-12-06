/**
 * サービス名と説明（画面・<title>・メール・証跡 PDF・操作マニュアル動画で使う）。
 * 名前を変えるときは lib/brand.json の1か所だけを直す（操作マニュアル動画の道具 manual/ も同じ JSON を読む）。
 * パートナーごとのブランド名（partners.brand_name）は DB にあり、ここでは決めない。
 */
import brand from "./brand.json";

/** サービス名（例：情報セキュリティ教育ツール） */
export const SERVICE_NAME: string = brand.service_name;
/** サービスの説明（<meta name="description"> など） */
export const SERVICE_DESCRIPTION: string = brand.service_description;
/** メールの件名の頭（例：【情報セキュリティ教育ツール】） */
export const MAIL_SUBJECT_PREFIX = `【${SERVICE_NAME}】`;
/** 招待メールの「〜から招待されました」の差出人 */
export const OPERATOR_LABEL = `${SERVICE_NAME} 運営事務局`;
