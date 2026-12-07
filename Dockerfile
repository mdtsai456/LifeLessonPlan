FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# 相依套件在這個階段裝進 .venv；uv 只留在這裡，不進最終映像檔。
FROM python:3.12-slim AS packages
RUN pip install --no-cache-dir uv
WORKDIR /app/api
COPY api/pyproject.toml api/uv.lock api/.python-version ./
RUN uv sync --locked --no-dev --no-cache

FROM python:3.12-slim
WORKDIR /app/api
COPY --from=packages /app/api/.venv .venv
ENV PATH="/app/api/.venv/bin:$PATH"
COPY api/ ./
COPY --from=web /web/dist /app/web/dist
# --forwarded-allow-ips：容器只接受 Railway 代理轉來的連線，信任它帶來的來源 IP（Unity API 的限流要用）。
# 先執行 Migration 再啟動；Volume 只在執行階段掛載，所以 Migration 不放在建置階段。
# 最前面的 restore-requested 只有在設了 RESTORE_SNAPSHOT 時才動作，見 docs/restore.md。
CMD ["sh", "-c", "python -m app.tasks restore-requested && alembic upgrade head && python -m app.accounts seed && uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --forwarded-allow-ips '*'"]
