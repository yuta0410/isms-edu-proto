# 書き出し用のサーバー（Cloud Run。受付のサービスと書き出しのジョブで同じイメージを使う）
# ビルドの文脈は video/（gcloud builds submit video --config video/worker/cloudbuild.yaml）
# - VOICEVOX エンジン（CPU 版。手元と同じ 0.26.2）の公式イメージに、Node.js・ffmpeg・Chrome の部品を足す
# - 書き出しの仕組みは手元と同じ（pipeline/script.ts・narrate.ts・render.ts と src/ の Remotion の部品）

# Node.js は公式イメージから実行ファイルだけを持ってくる（VOICEVOX のイメージは Ubuntu 24.04 で、Node.js がない）
FROM node:24.13.1-bookworm-slim AS node

FROM voicevox/voicevox_engine:cpu-amd64-ubuntu24.04-0.26.2
ENV DEBIAN_FRONTEND=noninteractive
# ffmpeg（音量の調整・チャプターの埋め込み）、日本語の予備の文字、Chrome Headless Shell が使うライブラリ
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates ffmpeg fonts-noto-cjk \
      libnss3 libdbus-1-3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libgbm1 libasound2t64 \
      libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 libpango-1.0-0 libcairo2 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node --version && ffmpeg -version | head -1

WORKDIR /app
COPY package.json package-lock.json ./
# 書き出しに使う Chrome Headless Shell もここで入れる（実行のたびに取りに行かない）
RUN npm ci --omit=dev --no-audit --no-fund && npx remotion browser ensure
COPY . .
RUN chmod +x worker/entrypoint.sh

ENV NODE_ENV=production \
    NODE_OPTIONS=--disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
    VOICEVOX_URL=http://127.0.0.1:50021
ENTRYPOINT ["/app/worker/entrypoint.sh"]
