FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-fonttools python3-brotli 7zip unar ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN npm init -y && npm install --no-audit --no-fund sharp
COPY extract_worker.py server.js ./

ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "server.js"]
