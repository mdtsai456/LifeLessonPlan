# 生活教案 — 專案守則

配置驅動式遊戲訓練內容製作與執行平台。老師在 Web 上為每位學生配置五款 Unity 遊戲的素材、難度、任務與流程；Unity 端透過兩支 API 取得配置。

## 先讀這兩份

- `docs/Shared-Understanding.md`：已定稿的設計文件，是所有需求與決定的唯一來源。與本檔衝突時以它為準。
- GitHub Issues：第一段交付的 12 個 Issue，含範圍、完成條件與相依關係。標題以 1 至 12 編號；文件中的「第 N 號」指標題編號，不是 GitHub 的 Issue 編號。

設計文件中的決定都經過專案負責人逐項確認。不要自行推翻；若發現矛盾或缺漏，停下來提出，不要猜。

## 範圍界線

- **在範圍內**：React Web 管理平台、FastAPI 後端、SQLite、Railway 部署、fal.ai 素材生成、提供給 Unity 的兩支 API。
- **不在範圍內**：Unity 端的任何實作、測試與稽核。本專案對 Unity 的交付止於兩支 API 的回應，OpenAPI 與各遊戲的 JSON Schema 是唯一契約。
- **不要建立**：設計文件第 14 節列出的項目（LMS、學生登入、Game Session、成績紀錄、Workflow Engine、Rule Engine、計費系統、Microservices、PostgreSQL、Redis、Celery、Redux、XState、多語系、舊平台資料遷移）。
- 舊平台 `mdtsai456/LifeLessonPlanWebGames` 只當參考，不沿用程式碼，不遷移資料。

## 技術堆疊

| 層 | 技術 |
|---|---|
| 前端 | React、TypeScript（Strict）、Vite、React Router、React Flow、`<model-viewer>`、原生 Fetch、React 原生狀態管理 |
| 後端 | Python 3.12、FastAPI、Pydantic、SQLAlchemy 2.x、Alembic |
| 資料 | SQLite（WAL、Foreign Keys、Busy Timeout）於 Railway Volume；素材於 Railway Private Bucket（boto3、Presigned URL） |
| AI | fal.ai（圖片與 3D 模型皆是），經佇列 API |
| 工具 | uv、ruff、mypy；Node 22、npm、ESLint、`tsc` |
| 測試 | pytest、HTTPX、Vitest、React Testing Library、Playwright |
| 部署 | Railway，單一服務、單一執行個體；React 建置結果由 FastAPI 同源提供 |

目錄：`web/`（前端）、`api/`（後端）、`docs/`（文件）。

實際的安裝、啟動、測試指令由第 1 號 Issue 建立；建立後請補在本檔的「常用指令」一節。

## 工作方式

1. 一個 Issue 一個分支、一個 PR。PR 說明連結對應的 Issue。
2. `main` 受保護：只能經由 PR 合併，CI 必須全部通過，採 squash merge，由專案負責人審查合併。
3. 依 Issue 標題編號的順序與各 Issue 所列的相依關係進行。第 3 號（System Design）合併之前，不寫功能程式碼。
4. 每個 PR 只做該 Issue 要求的事。不順手重構、不加未要求的功能或設定項。
5. 動手前先說明計畫與驗證方式；有多種解讀時列出來問，不要默默選一個。
6. 第一段之後的 Issue（fal.ai 生成、其餘四款遊戲）等前一段完成再開，不要提前開。

## 測試與品質

- 測試與功能在同一個 PR 內完成；修 Bug 時先寫能重現的 Regression Test。
- 前後端 Line Coverage 各至少 80%，自第 5 號 Issue 起於 CI 強制。
- 關鍵業務規則、權限隔離與資料完整性情境必須有測試，即使覆蓋率已達標。
- 不以刪除、跳過或弱化測試來讓 CI 通過；不為了覆蓋率寫沒有實際價值的測試。
- 資料庫整合測試使用實際的 SQLite；AI 相關測試在 CI 中使用 Mock，真實 API 測試只手動觸發。
- Playwright 於第 10 號 Issue 完成時撰寫一條主流程，之後每段交付再擴充。

## 資料與安全

- 機密值（fal.ai Key、Unity API Key、Bucket 憑證、Session 密鑰）只放環境變數，不進 repo；`.env.example` 只放變數名稱。
- 不把真實學生資料放進 repo、測試資料或日誌。
- 所有權限與數量限制都由後端強制，不能只靠前端。
- 老師只能存取自己的學生、配置與流程。Tag 全體共用；素材預設共用，建立者可設為私有（只有建立者看得到、可引用）。只有建立者能改名或刪除。
- Unity API 不回傳學生姓名。
- 建立 Railway 資源、變更正式環境設定或任何會花錢的操作之前，先向專案負責人確認。

## 寫程式時容易做錯的地方

- SQLite 是唯一的資料來源。不要另外產生衍生的配置 JSON 檔；Unity 的回應由 FastAPI 在請求當下產生。
- 寫入交易要短，等待 fal.ai 期間不可持有寫入交易。
- SQLite 與 Bucket 不共用交易：每個同時動到兩邊的操作都要處理部分失敗與補償。
- fal.ai 沒有冪等鍵：送出後先把 `request_id` 寫入 `operations`，再做其他事；逾時或重啟後用它查回結果，不要重送。
- 配置、Game Flow 等可編輯資源都帶 `revision`，更新時檢查，避免舊頁面覆蓋新資料。
- 新增學生與人數上限檢查必須在同一個交易內。
- 刪除素材時，在實際刪除的那一刻重新驗證引用關係；刪除 Tag 時重新驗證底下沒有素材。
- Student Code 只增不減，不重用已刪除學生的號碼。
- 會建立資料的請求都帶識別碼，由 `operations` 擋重複；不要只靠前端鎖定。
- 取決於 Unity 端的數值（超市插槽與容量、跑酷速度範圍、記憶時間範圍、內容長度上限）放在單一設定檔，不寫死在程式裡。

## 尚未定案的事項

- 老師實際使用的平板型號：暫以 iPad Safari 與 Android Chrome 為準。
- Railway Hobby 方案能否使用 Volume 備份：第 4 號 Issue 時確認。
- Unity 端的實際插槽、容量、速度與記憶時間範圍，以及 3D 素材規格的確認：第 3 號合併後由專案負責人轉交 Unity 端。
- fal.ai 的 Spending Controls 需向 fal.ai 申請開通。
- 圖片儲存格式（含透明存 PNG、其餘存 JPEG）：待 Unity 端確認。
- 上線後是否需要第二個環境：上線前決定。

## 常用指令

（由第 1 號 Issue 補上。）
