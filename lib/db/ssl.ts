/**
 * 接続文字列の sslmode を、pg が実際に行っている検証（verify-full）として明示する。
 *
 * pg（pg-connection-string 2.x）は sslmode=prefer・require・verify-ca を verify-full と同じに扱い、
 * そのたびに「次の版で意味が変わる」という警告を出す。Neon の接続文字列は sslmode=require なので、
 * 今の動作（証明書とホスト名を検証する）を変えずに警告を消すため、verify-full に書き換える。
 * sslmode がない・disable などのときは変えない。
 */
const ALIASES = new Set(["prefer", "require", "verify-ca"]);

export function withExplicitSslMode(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const mode = u.searchParams.get("sslmode");
  if (!mode || !ALIASES.has(mode) || u.searchParams.has("uselibpqcompat"))
    return url;
  u.searchParams.set("sslmode", "verify-full");
  return u.toString();
}
