# 生活教案

## 常用指令

需要 Node 22 與 uv。後端使用 Python 3.12，由 uv 依 `api/.python-version` 選用。

前端，在 `web/` 執行：

```bash
npm install        # 安裝
npm run dev        # 開發伺服器，/api 轉送到 localhost:8000
npm run lint       # ESLint
npm run typecheck  # tsc
npm test           # Vitest
npm run build      # 建置到 web/dist
```

後端，在 `api/` 執行：

```bash
uv sync                           # 安裝
uv run uvicorn app.main:app --reload  # 啟動於 localhost:8000，有 web/dist 時一併提供前端
uv run ruff check .               # Lint
uv run ruff format --check .      # 格式檢查
uv run mypy                       # 型別檢查
uv run pytest                     # 測試
```

健康檢查端點是 `GET /api/health`。

## 部署

Railway 依 `railway.json` 用 `Dockerfile` 建置：先建置前端，再啟動 FastAPI；啟動前執行 `alembic upgrade head`。健康檢查為 `GET /api/health`。環境變數名稱見 `.env.example`。
