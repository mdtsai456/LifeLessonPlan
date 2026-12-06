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

### teachers

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵 |
| username | TEXT | NOT NULL，UNIQUE。`Teacher001` 至 `Teacher100` |
| password_hash | TEXT | NOT NULL。Argon2id |
| failed_login_count | INTEGER | NOT NULL，預設 0 |
| failed_login_window_start | DATETIME | 可為 NULL |
| locked_until | DATETIME | 可為 NULL |
| last_student_sequence | INTEGER | NOT NULL，預設 0。已發出的最大學生流水號 |
| created_at | DATETIME | NOT NULL |

登入鎖定：登入失敗時，若距離 `failed_login_window_start` 已超過視窗長度，把計數重設為 1 並更新視窗起點，否則計數加一。計數達到上限時設定 `locked_until`。`locked_until` 尚未到期時，不論密碼對錯一律回 `account_locked`。登入成功時清除這三個欄位。

### login_sessions

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵 |
| token_hash | TEXT | NOT NULL，UNIQUE。Cookie 值的 SHA-256 |
| teacher_id | INTEGER | NOT NULL，外鍵 teachers，連帶刪除 |
| created_at | DATETIME | NOT NULL |
| expires_at | DATETIME | NOT NULL，有索引。等於 `created_at` 加 24 小時，之後不再更動 |

Cookie 的值是隨機的 256 位元字串，資料庫只存雜湊。登出時刪除該列。

### students

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵 |
| teacher_id | INTEGER | NOT NULL，外鍵 teachers |
| sequence | INTEGER | NOT NULL |
| code | TEXT | NOT NULL，UNIQUE。例如 `Teacher001Student007` |
| display_name | TEXT | NOT NULL |
| created_at、updated_at | DATETIME | NOT NULL |

UNIQUE (`teacher_id`, `sequence`)。

### tags

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵 |
| name | TEXT | NOT NULL，UNIQUE |
| is_system | INTEGER | NOT NULL，預設 0 |
| created_by | INTEGER | 外鍵 teachers。系統 Tag 為 NULL |
| created_at | DATETIME | NOT NULL |

四個系統 Tag 由 Migration 建立。

### materials

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵。即 Material ID |
| tag_id | INTEGER | NOT NULL，外鍵 tags，有索引 |
| type | TEXT | NOT NULL，CHECK 為 `image` 或 `model` |
| name | TEXT | NOT NULL |
| is_private | INTEGER | NOT NULL，預設 0 |
| created_by | INTEGER | NOT NULL，外鍵 teachers，有索引 |
| object_key | TEXT | NOT NULL，UNIQUE。Bucket 中的檔案 |
| thumbnail_key | TEXT | NOT NULL，UNIQUE。Bucket 中的縮圖 |
| content_type | TEXT | NOT NULL |
| size_bytes | INTEGER | NOT NULL |
| created_at、updated_at | DATETIME | NOT NULL |

建立後只有 `name` 可以改，`is_private` 只能從 1 改為 0。

### game_configurations

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵。即 Configuration ID |
| student_id | INTEGER | NOT NULL，外鍵 students，有索引 |
| game_type | TEXT | NOT NULL |
| name | TEXT | NOT NULL |
| schema_version | INTEGER | NOT NULL |
| revision | INTEGER | NOT NULL，預設 1 |
| content | TEXT | NOT NULL。JSON：`opening_dialogue`、`ending_dialogue`、`settings` |
| created_at、updated_at | DATETIME | NOT NULL |

`game_type` 不設 CHECK，由 Pydantic 驗證，這樣之後加入其餘四款遊戲不需要 Migration。

### configuration_materials

| 欄位 | 型別 | 限制 |
|---|---|---|
| configuration_id | INTEGER | NOT NULL，外鍵 game_configurations，連帶刪除 |
| material_id | INTEGER | NOT NULL，外鍵 materials，有索引 |

主鍵 (`configuration_id`, `material_id`)。這張表是「素材被哪些配置引用」的唯一依據。每次儲存配置時，在同一個交易內依 `settings` 重建該配置的所有列。

### game_flows

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵 |
| student_id | INTEGER | NOT NULL，UNIQUE，外鍵 students |
| revision | INTEGER | NOT NULL，預設 1 |
| content | TEXT | NOT NULL。JSON：`nodes`、`edges`，節點含畫布座標 |
| created_at、updated_at | DATETIME | NOT NULL |

### game_flow_configurations

| 欄位 | 型別 | 限制 |
|---|---|---|
| game_flow_id | INTEGER | NOT NULL，外鍵 game_flows，連帶刪除 |
| configuration_id | INTEGER | NOT NULL，外鍵 game_configurations，有索引 |

主鍵 (`game_flow_id`, `configuration_id`)。每次儲存流程時，在同一個交易內依 GameNode 重建。

### operations

第一段只用來防止重複提交。fal.ai 的欄位與狀態機於 fal.ai 階段加入。

| 欄位 | 型別 | 限制 |
|---|---|---|
| id | INTEGER | 主鍵 |
| teacher_id | INTEGER | NOT NULL，外鍵 teachers |
| idempotency_key | TEXT | NOT NULL |
| endpoint | TEXT | NOT NULL。HTTP 方法加路徑 |
| request_hash | TEXT | NOT NULL。請求內容的 SHA-256 |
| response_status | INTEGER | NOT NULL |
| response_body | TEXT | NOT NULL。JSON |
| created_at | DATETIME | NOT NULL，有索引 |

UNIQUE (`teacher_id`, `idempotency_key`)。

## 3. 交易

- 每個寫入請求使用一個以 `BEGIN IMMEDIATE` 開始的交易。檢查與寫入都在這個交易裡，不分兩段。
- 交易中不呼叫外部服務。Bucket 的讀寫都在交易之外。
- 讀取請求不開寫入交易。

必須在同一個交易內完成的組合：

| 操作 | 同一個交易內做的事 |
|---|---|
| 新增學生 | 計算現有人數並比對上限、`last_student_sequence` 加一、新增 students、新增 operations |
| 貼上名單 | 同上，一次處理整批；任何一位不能建立就整批不建立 |
| 刪除學生 | 依序刪除該學生的 game_flows、game_configurations、students |
| 儲存配置 | 比對 `revision`、驗證每個素材存在且為共用或屬於該老師、更新內容、重建 configuration_materials |
| 刪除配置 | 確認 game_flow_configurations 沒有引用、刪除 |
| 儲存流程 | 比對 `revision`、驗證結構與配置歸屬、更新內容、重建 game_flow_configurations |
| 刪除素材 | 確認 configuration_materials 沒有引用、刪除資料列 |
| 刪除 Tag | 確認底下沒有任何素材、刪除 |
| 複製給多位學生 | 每位目標學生一個交易，互不影響 |

刪除學生時不依賴連帶刪除的順序，由應用程式照上表的順序明確刪除。

## 4. 樂觀並行控制

配置與 Game Flow 帶 `revision`，從 1 開始。

- 更新時，請求帶著讀取時拿到的 `revision`。伺服器執行 `UPDATE ... SET revision = revision + 1 WHERE id = ? AND revision = ?`。沒有任何列被更新就回 409 `revision_conflict`，不寫入。
- Game Flow 第一次儲存時請求帶 `revision: null`。若該學生已有流程，回 409。
- 前端收到 409 後，由老師選擇放棄並載入最新版，或以自己的版本覆蓋。覆蓋的做法是先讀取最新的 `revision`，再帶著它重送。伺服器沒有強制覆蓋的參數。

## 5. 防止重複提交

- 適用於 `openapi.yaml` 中帶有 `Idempotency-Key` 參數的端點，也就是所有會建立資料的 POST。
- 前端在使用者按下送出時產生一個 UUID，同一次送出的重試都使用同一個值。
- 伺服器在建立資料的同一個交易內新增 operations 列，記下回應。
- 相同老師、相同識別碼再次送來時：請求內容相同就回傳記下的回應，不再執行；請求內容不同就回 422 `idempotency_key_reused`。
- 兩個相同的請求同時到達時，UNIQUE 限制讓後到的交易失敗並回復。後到的請求接著讀出先到的那一筆並回傳它的回應。
- 只記錄成功建立的請求。失敗的請求沒有留下任何資料，可以用同一個識別碼重試。
- operations 列保存 7 天後由清理任務刪除。

## 6. SQLite 與 Bucket 的一致性

兩者不共用交易。原則是：資料庫的資料列絕不指向不存在的檔案；反過來，Bucket 裡可以短暫存在沒有資料列的檔案，由清理任務收掉。

上傳圖片：

1. 驗證並處理圖片，產生檔案與縮圖。
2. 以隨機產生的 key 把兩個檔案寫入 Bucket。
3. 在一個交易內新增 materials 與 operations。
4. 第 3 步失敗時刪除剛寫入的兩個檔案。刪除也失敗的話，檔案留在 Bucket 成為孤兒。

刪除素材：

1. 在一個交易內確認沒有引用並刪除資料列。
2. 交易提交後刪除 Bucket 中的兩個檔案。刪除失敗的話，檔案成為孤兒。

孤兒的清理：每小時的清理任務列出 Bucket 中的檔案，刪除建立超過 1 小時且沒有任何 materials 列引用的檔案。1 小時的緩衝是為了不誤刪上傳中、資料列還沒寫入的檔案。

## 7. Game Flow 的結構規則

`schemas/game-flow.schema.json` 檢查資料的形狀。以下規則由伺服器另外檢查，違反時回 422 `invalid_game_flow`，`details` 的每一項帶下表的 `code` 與相關的 `node_id`。

| code | 規則 |
|---|---|
| `duplicate_node_id` | 節點的 `id` 不重複；同一個 ChoiceNode 內選項的 `id` 不重複 |
| `too_many_nodes` | 節點數不超過設定檔的上限 |
| `start_count` | 恰好一個 StartNode |
| `no_game_node` | 至少一個 GameNode |
| `unknown_node` | 每條連線的 `source` 與 `target` 都是存在的節點 |
| `wrong_out_degree` | StartNode 與 GameNode 恰好一條連出的連線；EndNode 沒有；ChoiceNode 的每個選項恰好一條，以 `option_id` 對應 |
| `merge` | 除了 StartNode 以外，每個節點恰好一條連入的連線；StartNode 沒有 |
| `unreachable` | 每個節點都能從 StartNode 走到。這一條同時排除了循環與孤立節點 |
| `configuration_not_owned` | GameNode 的 `configuration_id` 是該學生的配置 |

通過以上規則的流程必然是一棵樹，而且每條路徑都會走到 EndNode，不需要另外檢查。

文字長度依設定檔檢查：選項文字用名稱的上限，題目文字用單句對話的上限。超過時回 422 `validation_error`。

## 8. MemoryMatch 的驗證規則

`schemas/memory-match.schema.json` 檢查形狀。伺服器另外檢查：

- 六個素材 ID 互不相同。
- 每個素材都存在，`type` 為 `image`，而且是共用素材或由這位老師建立。
- 配置名稱與對話的長度、對話的句數不超過設定檔的上限。

`schema_version` 目前為 1。

## 9. Unity API

- 驗證順序：先比對 `X-Unity-Key` 與 `X-Probe`，任一不符就回 401 `invalid_credentials`，不透露是哪一個錯。再查 Student Code。比對使用固定時間的比較函式。
- 速率限制在記憶體內計數，因為只有一個執行個體。服務重啟後計數歸零。超過時回 429 `rate_limited` 並帶 `Retry-After`。
- 兩支 API 都只讀資料庫，不寫入任何東西。
- Presigned URL 在每次請求時產生，不快取。
