/** 受講者のログイン状態の Cookie（proxy.ts からも読むため、ほかに依存しない） */
export const LEARNER_COOKIE = "isms_learner";
export const LEARNER_SESSION_DAYS = 30;

export function learnerCookieOptions(maxAgeSec = LEARNER_SESSION_DAYS * 24 * 60 * 60) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSec,
  };
}
