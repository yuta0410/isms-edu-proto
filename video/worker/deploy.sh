#!/usr/bin/env bash
# 書き出し用のサーバーを Cloud Run に置く。何度実行してもよい（あるものは作り直さない）
#   bash video/worker/deploy.sh <手順>                 開発用（render-api・render-job・バケット isms-edu-dev）
#   STAGE=prod bash video/worker/deploy.sh <手順>      本番用（render-api-prod・render-job-prod・バケット isms-edu-prod）
#   手順：setup | secrets | build | deploy | all
# - setup   ：Artifact Registry のリポジトリ・サービスアカウント・Secret Manager の有効化
# - secrets ：秘密の値を Secret Manager に入れる（画面にもログにも出さない）
#             R2 の鍵は本線の .env.local の R2_ACCESS_KEY_ID・R2_SECRET_ACCESS_KEY（開発用のバケットの鍵）から読む。
#             RENDER_WORKER_SECRET・RENDER_CALLBACK_SECRET は、まだなければ乱数で作る（あれば変えない）
# - build   ：Cloud Build でコンテナを作る（手元の PC では作らない）
# - deploy  ：書き出しのジョブ（render-job）と受付のサービス（render-api）を置く
# 開発用：書き出し先は開発用のバケットだけ。受付の設定 CALLBACK_ALLOWED_HOSTS（結果の送り先。カンマ区切り）、ENABLE_TEST_CALLBACK=1（確認用の受け取り口）
# 本番用：書き出し先は isms-edu-prod だけ、結果の送り先は isms-academy.vercel.app だけ（変えられない）。
#         確認用の受け取り口と Preview の合言葉は使わない。R2 の鍵（isms-edu-prod だけを読み書きできる鍵）は
#         Secret Manager の r2-prod-access-key-id・r2-prod-secret-access-key に先に入れておく（secrets はそれを使うだけ）
set -euo pipefail

PROJECT="${PROJECT:-isms-edu-render}"
REGION="${REGION:-asia-northeast1}"
REPO="$REGION-docker.pkg.dev/$PROJECT/render"
TAG="${TAG:-$(git -C "$(dirname "$0")" rev-parse --short HEAD)}"
IMAGE="$REPO/worker:$TAG"
STAGE="${STAGE:-dev}"
HERE="$(cd "$(dirname "$0")" && pwd)"
VIDEO="$(dirname "$HERE")"
APP="$(dirname "$VIDEO")"

# .env.local から1つの値を読む（表示しない）
env_value() { node -e 'const {parseEnv}=require("util");const v=parseEnv(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]];if(!v)process.exit(2);process.stdout.write(v)' "$APP/.env.local" "$1"; }
# R2 の接続先（アカウントごとの URL。開発用と本番用で同じ）
R2_ENDPOINT="$(env_value R2_ENDPOINT)"
case "$STAGE" in
  dev)
    SUFFIX=""
    BUCKET="$(env_value R2_BUCKET)"
    [ "$BUCKET" = "isms-edu-dev" ] || { echo "開発用のバケット（isms-edu-dev）ではありません。止めます"; exit 1; }
    CALLBACK_HOSTS="${CALLBACK_ALLOWED_HOSTS:-.vercel.app}"
    TEST_CALLBACK="${ENABLE_TEST_CALLBACK:-0}"
    S_R2_ID=r2-access-key-id; S_R2_SECRET=r2-secret-access-key
    S_WORKER=render-worker-secret; S_CALLBACK=render-callback-secret
    ;;
  prod)
    SUFFIX="-prod"
    BUCKET="isms-edu-prod"
    CALLBACK_HOSTS="isms-academy.vercel.app"
    TEST_CALLBACK="0"
    S_R2_ID=r2-prod-access-key-id; S_R2_SECRET=r2-prod-secret-access-key
    S_WORKER=render-worker-secret-prod; S_CALLBACK=render-callback-secret-prod
    ;;
  *) echo "STAGE は dev か prod です"; exit 1 ;;
esac
API="render-api$SUFFIX"
JOB="render-job$SUFFIX"
API_SA="$API@$PROJECT.iam.gserviceaccount.com"
JOB_SA="$JOB@$PROJECT.iam.gserviceaccount.com"

g() { gcloud --project "$PROJECT" --quiet "$@"; }

setup() {
  g services enable secretmanager.googleapis.com run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com
  g artifacts repositories describe render --location "$REGION" >/dev/null 2>&1 \
    || g artifacts repositories create render --repository-format docker --location "$REGION" --description "書き出し用のサーバー"
  for sa in "$API" "$JOB"; do
    g iam service-accounts describe "$sa@$PROJECT.iam.gserviceaccount.com" >/dev/null 2>&1 \
      || g iam service-accounts create "$sa" --display-name "書き出し（$sa）"
  done
}

# 秘密を1つ入れる。値は標準入力から（コマンドの引数やログに出さない）
put_secret() {
  local name="$1"
  if g secrets describe "$name" >/dev/null 2>&1; then
    g secrets versions add "$name" --data-file=- >/dev/null
  else
    g secrets create "$name" --replication-policy user-managed --locations "$REGION" --data-file=- >/dev/null
  fi
  echo "Secret Manager：$name を入れました（値は表示しない）"
}
new_secret_if_missing() {
  local name="$1"
  if g secrets describe "$name" >/dev/null 2>&1; then echo "Secret Manager：$name はあります（変えない）"; return; fi
  node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64url"))' | put_secret "$name"
}
grant_secret() { g secrets add-iam-policy-binding "$1" --member "serviceAccount:$2" --role roles/secretmanager.secretAccessor >/dev/null; }

secrets() {
  if [ "$STAGE" = dev ]; then
    env_value R2_ACCESS_KEY_ID | put_secret "$S_R2_ID"
    env_value R2_SECRET_ACCESS_KEY | put_secret "$S_R2_SECRET"
  else
    for s in "$S_R2_ID" "$S_R2_SECRET"; do
      g secrets describe "$s" >/dev/null 2>&1 || { echo "Secret Manager に $s がありません（本番の R2 の鍵を先に入れる）。止めます"; exit 1; }
    done
  fi
  new_secret_if_missing "$S_WORKER"
  new_secret_if_missing "$S_CALLBACK"
  for s in "$S_R2_ID" "$S_R2_SECRET" "$S_CALLBACK"; do grant_secret "$s" "$API_SA"; grant_secret "$s" "$JOB_SA"; done
  grant_secret "$S_WORKER" "$API_SA"
}

build() {
  g builds submit "$VIDEO" --config "$HERE/cloudbuild.yaml" --substitutions "_REPO=$REPO,_TAG=$TAG" --region "$REGION"
}

deploy() {
  local secrets_env="R2_ACCESS_KEY_ID=$S_R2_ID:latest,R2_SECRET_ACCESS_KEY=$S_R2_SECRET:latest,RENDER_CALLBACK_SECRET=$S_CALLBACK:latest"
  # Vercel の Preview の保護を通す合言葉（開発用で、Secret Manager に vercel-protection-bypass があるときだけ。本番用には入れない）
  if [ "$STAGE" = dev ] && g secrets describe vercel-protection-bypass >/dev/null 2>&1; then
    grant_secret vercel-protection-bypass "$API_SA"
    grant_secret vercel-protection-bypass "$JOB_SA"
    secrets_env="$secrets_env,VERCEL_PROTECTION_BYPASS=vercel-protection-bypass:latest"
    echo "結果の知らせに x-vercel-protection-bypass を付けます（vercel-protection-bypass）"
  fi
  # 書き出し：8 vCPU・16 GiB、1回の上限60分、失敗しても自動で繰り返さない（二重に書き出さない）
  g run jobs deploy "$JOB" --image "$IMAGE" --region "$REGION" --service-account "$JOB_SA" \
    --cpu 8 --memory 16Gi --task-timeout 3600s --max-retries 0 --tasks 1 \
    --set-env-vars "WORKER_MODE=job,STATE_BUCKET=$BUCKET,R2_ENDPOINT=$R2_ENDPOINT,RENDER_CONCURRENCY=6,RENDER_CHUNK_FRAMES=1000000,RENDER_STILLS=start,REMOTION_PORT=3001" \
    --set-secrets "$secrets_env"
  # 受付：小さく、使わないときは0台。Bearer で確かめるので、Cloud Run の認証は外す（本線は Vercel から呼ぶ）
  g run deploy "$API" --image "$IMAGE" --region "$REGION" --service-account "$API_SA" \
    --allow-unauthenticated --cpu 1 --memory 512Mi --min-instances 0 --max-instances 2 --concurrency 20 --timeout 60s \
    --set-env-vars "^@^GOOGLE_CLOUD_PROJECT=$PROJECT@RENDER_REGION=$REGION@RENDER_JOB=$JOB@MAX_RUNNING=2@STATE_BUCKET=$BUCKET@ALLOWED_BUCKETS=$BUCKET@R2_ENDPOINT=$R2_ENDPOINT@CALLBACK_ALLOWED_HOSTS=$CALLBACK_HOSTS@ENABLE_TEST_CALLBACK=$TEST_CALLBACK" \
    --set-secrets "$secrets_env,RENDER_WORKER_SECRET=$S_WORKER:latest"
  # 受付のサービスだけが、書き出しのジョブを起動し、実行の一覧を読める
  g run jobs add-iam-policy-binding "$JOB" --region "$REGION" --member "serviceAccount:$API_SA" --role roles/run.jobsExecutorWithOverrides >/dev/null
  g run jobs add-iam-policy-binding "$JOB" --region "$REGION" --member "serviceAccount:$API_SA" --role roles/run.viewer >/dev/null
  echo "受付の URL（$STAGE）：$(g run services describe "$API" --region "$REGION" --format 'value(status.url)')"
}

case "${1:-}" in
  setup) setup ;;
  secrets) secrets ;;
  build) build ;;
  deploy) deploy ;;
  all) setup; secrets; build; deploy ;;
  *) echo "使い方: bash video/worker/deploy.sh setup|secrets|build|deploy|all"; exit 1 ;;
esac
