/** 日時を日本時間の「YYYY-MM-DD HH:mm」にする（画面の既存表記と同じ） */
export function formatJst(d: Date | null): string | null {
  if (!d) return null;
  const p = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
  return p.slice(0, 16);
}
