#!/bin/sh
# WORKER_MODE=job なら書き出し（Cloud Run Jobs）、それ以外は依頼の受付（Cloud Run のサービス）
set -e
cd /app
if [ "$WORKER_MODE" = "job" ]; then
  exec node worker/job.ts
fi
exec node worker/server.ts
