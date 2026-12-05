// Cloud Run Jobs の書き出しを1回起動する（受付のサービスから呼ぶ）。
// 認証はサービスに付けたサービスアカウントの一時的なトークン（メタデータサーバーから取る。鍵ファイルは使わない）。
// 環境変数：GOOGLE_CLOUD_PROJECT・RENDER_REGION（asia-northeast1）・RENDER_JOB（ジョブ名）
//          JOB_TRIGGER=none なら起動しない（手元の確認用）
const METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

async function accessToken(): Promise<string> {
  const res = await fetch(METADATA, { headers: { "Metadata-Flavor": "Google" } });
  if (!res.ok) throw new Error(`トークンを取れませんでした（${res.status}）`);
  return ((await res.json()) as { access_token: string }).access_token;
}

const jobPath = () => {
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  if (!project) throw new Error("GOOGLE_CLOUD_PROJECT がありません");
  return `https://run.googleapis.com/v2/projects/${project}/locations/${process.env.RENDER_REGION ?? "asia-northeast1"}/jobs/${process.env.RENDER_JOB ?? "render-job"}`;
};

/** 今動いている書き出しの数（終わっていない実行） */
export async function runningCount(): Promise<number> {
  if (process.env.JOB_TRIGGER === "none") return 0;
  const res = await fetch(`${jobPath()}/executions?pageSize=100`, { headers: { authorization: `Bearer ${await accessToken()}` } });
  if (!res.ok) throw new Error(`書き出しの一覧を取れませんでした（${res.status}）`);
  const { executions = [] } = (await res.json()) as { executions?: { completionTime?: string }[] };
  return executions.filter((e) => !e.completionTime).length;
}

/** ジョブを起動し、実行の名前を返す（終わるまでは待たない） */
export async function runJob(jobId: string): Promise<string> {
  if (process.env.JOB_TRIGGER === "none") return "（起動していません：JOB_TRIGGER=none）";
  const res = await fetch(`${jobPath()}:run`, {
    method: "POST",
    headers: { authorization: `Bearer ${await accessToken()}`, "content-type": "application/json" },
    body: JSON.stringify({ overrides: { containerOverrides: [{ env: [{ name: "JOB_ID", value: jobId }] }] } }),
  });
  if (!res.ok) throw new Error(`ジョブを起動できませんでした（${res.status} ${(await res.text()).slice(0, 300)}）`);
  const op = (await res.json()) as { metadata?: { name?: string }; name?: string };
  return op.metadata?.name ?? op.name ?? "";
}
