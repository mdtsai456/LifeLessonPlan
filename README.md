# 生活教案

## 常用指令

需要 Node 22 與 uv。後端使用 Python 3.12，由 uv 依 `api/.python-version` 選用。

前端，在 `web/` 執行：

```bash
npm install        # 安裝
npm run dev        # 開發伺服器，/api 轉送到 localhost:8000
npm run lint       # ESLint
npm run typecheck  # tsc
npm run format     # Prettier 排版（CI 會檢查）
npm run check      # lint、型別、排版、測試一次跑完
npm test           # Vitest
npm run build      # 建置到 web/dist
npm run e2e        # Playwright 主流程；需先啟動後端（已建置前端、已建立 same 模式帳號、設定 UNITY_API_KEY），以 BASE_URL 指定位址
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

## 老師帳號

在 `api/` 執行。資料庫位置由環境變數 `DATABASE_PATH` 決定。部署的容器裡沒有 uv，指令去掉開頭的 `uv run`。

```bash
uv run alembic upgrade head                                          # 建立或更新資料表
uv run python -m app.accounts create --mode same                     # Teacher001–100，密碼等於帳號（僅限上線前）
uv run python -m app.accounts create --mode random --out teachers.csv  # 隨機密碼，只輸出這一次
uv run python -m app.accounts reset Teacher005                       # 重設密碼、解除鎖定並登出該帳號
```

部署環境設定 `SEED_TEACHERS=same` 時，啟動會在沒有任何帳號的情況下自動執行 `same` 模式；已有帳號就不動。

## 部署

Railway 依 `railway.json` 用 `Dockerfile` 建置：先建置前端，再啟動 FastAPI；啟動前執行 `alembic upgrade head`。健康檢查為 `GET /api/health`。環境變數名稱見 `.env.example`。

服務行程內每小時清理一次、每天備份一次，沒有另外的排程服務。備份內容與還原步驟見 `docs/restore.md`。
