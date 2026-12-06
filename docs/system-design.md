# System Design

第一段交付的實作依據。API 的形狀在 `openapi.yaml`，遊戲資料的形狀在 `schemas/`，可調數值在 `api/config.toml`。這份文件只寫那三處放不下的東西：資料表、交易、一致性與驗證規則。

與 `Shared-Understanding.md` 相同，功能做出來並有測試之後，對應的段落就從這裡刪除。

## 1. 待負責人確認的預設做法

合併這份文件即表示同意以下各項。

1. Web 端的素材預覽與縮圖經由 FastAPI 同源提供，不直接連 Bucket。Bucket 不開 CORS。
2. 貼上名單建立學生時，若會超過人數上限則整批拒絕，並顯示還能新增幾位。
3. Unity 端的正式數值到位後，既有配置重新驗證，不符合者標示出來請老師修正。
4. MarketShopping 的分類條件只能選用該配置已上架商品所屬的 Tag。
5. 素材備份採增量複製，因為素材建立後不可變。
6. Student Code 由系統指派下一個流水號，只增不減。發到 999 後拒絕新增。
7. 圖片含透明像素時存為 PNG，其餘存為 JPEG。這一項列在 `asset-spec.md` 請 Unity 端確認。

以下是撰寫這份設計時新做的選擇，設計文件沒有規定。

8. 所有主鍵都是自動遞增的整數，刪除後不重用。Material ID 與 Configuration ID 就是主鍵。
9. 標頭與 Cookie 的名稱：Cookie `session`、防 CSRF 的 `X-CSRF-Protection: 1`、防重複的 `Idempotency-Key`。
10. 老師端 API 的錯誤在 `{code, message}` 之外，可以多帶一個 `details` 陣列，用來指出有問題的欄位或 Game Flow 節點。Unity API 的錯誤仍然只有 `{code, message}`。
11. Unity API 回傳的 Game Flow 不含節點的畫布座標。
12. Unity API 對「配置不存在」與「配置不屬於該學生」回同一個錯誤 `configuration_not_found`，不讓呼叫端分辨。
13. 設定檔中三個設計文件沒有給值的數字：JPEG 品質 90、超市每個插槽最多 10 件、貼上名單一次最多 40 行。

## 2. 資料表

通用規則：

- 主鍵 `id` 為 `INTEGER PRIMARY KEY AUTOINCREMENT`。
- 時間欄位存 UTC。`created_at` 於新增時寫入，`updated_at` 於每次修改時更新。
- 布林存 0 或 1。JSON 存為 `TEXT`。
- 每條連線都執行 `PRAGMA foreign_keys = ON`、`journal_mode = WAL`、`busy_timeout = 5000`。
- 外鍵除了下面標示「連帶刪除」的以外，一律使用預設的 `NO ACTION`：被引用的資料列刪不掉。應用程式先自行檢查並回傳清楚的錯誤，外鍵是最後一道防線。

## 3. 交易

- 每個寫入請求使用一個以 `BEGIN IMMEDIATE` 開始的交易。檢查與寫入都在這個交易裡，不分兩段。
- 交易中不呼叫外部服務。Bucket 的讀寫都在交易之外。
- 讀取請求不開寫入交易。

必須在同一個交易內完成的組合：

| 操作 | 同一個交易內做的事 |
|---|---|
| 貼上名單 | 與新增學生相同，一次處理整批；任何一位不能建立就整批不建立 |
| 複製給多位學生 | 每位目標學生一個交易，互不影響 |

## 4. 防止重複提交

所有會建立資料的 POST 都使用 `app/idempotency.py` 的共用機制。operations 列保存 7 天後由清理任務刪除。

## 5. SQLite 與 Bucket 的一致性

兩者不共用交易。原則是：資料庫的資料列絕不指向不存在的檔案；反過來，Bucket 裡可以短暫存在沒有資料列的檔案，由清理任務收掉。

上傳與刪除素材的順序已實作於 `app/materials.py`。

孤兒的清理：每小時的清理任務列出 Bucket 中的檔案，刪除建立超過 1 小時且沒有任何 materials 列引用的檔案。1 小時的緩衝是為了不誤刪上傳中、資料列還沒寫入的檔案。

## 6. Unity API

- 驗證順序：先比對 `X-Unity-Key` 與 `X-Probe`，任一不符就回 401 `invalid_credentials`，不透露是哪一個錯。再查 Student Code。比對使用固定時間的比較函式。
- 速率限制在記憶體內計數，因為只有一個執行個體。服務重啟後計數歸零。超過時回 429 `rate_limited` 並帶 `Retry-After`。
- 兩支 API 都只讀資料庫，不寫入任何東西。
- Presigned URL 在每次請求時產生，不快取。
