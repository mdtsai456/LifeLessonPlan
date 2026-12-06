# Shared Understanding — 專案目標與問題重新描述

## 1. 核心問題（Problem Statement）

目前已有五款 Unity 遊戲。老師需要根據不同學生的能力及訓練需求，調整遊戲素材、內容、難度、任務條件及遊戲流程，而不需要工程師每次修改 Unity 原始碼、重新建置或重新發布遊戲。

系統需要解決以下問題：

- 不同學生需要不同的訓練內容及難度。
- 圖片及 3D 模型需要持續增加，不能完全依賴工程師或美術人員提供。
- 老師需要自行安排遊戲順序及分支式訓練流程。
- Unity 需要取得最新的學生專屬配置及素材。
- 多位老師共用同一系統時，必須保護私有資料及共用素材的引用完整性。
- 系統必須容易操作、容易維護，並具有合理的部署及營運成本。

核心問題是訓練內容配置與遊戲程式碼之間的耦合，而不只是建立 CRUD 管理系統。

## 2. 專案目標（Project Goal）

**Configuration-Driven Game-Based Training Authoring and Runtime Platform** — 配置驅動式遊戲訓練內容製作與執行平台。

採用 Authoring/Runtime Separation，將老師配置訓練內容的環境與學生實際執行遊戲的環境分離。

```mermaid
flowchart TD
    W[React Web：老師配置內容] <--> A[FastAPI：驗證、管理及提供資料]
    A <--> D[(SQLite / Persistent Volume)]
    A <--> B[Private Storage Bucket]
    A <--> F[fal.ai：圖片及 3D 模型生成]
    U[Unity + C#：獨立執行訓練] -->|兩支 Stateless REST API| A
    U -->|Presigned URL：素材預載| B
```

Web 負責配置、資料管理、存取驗證及資料提供。Unity 負責遊戲操作、流程切換及過關判斷。Web 不管理 Unity 的遊玩狀態。

## 3. 使用者與權限（Identity & Access）

| 項目 | 確認規格 |
|---|---|
| 老師總數 | 最多 100 位 |
| 每位老師的學生數量 | 全系統共用的可調設定值（一個班級的人數上限），設為 40 |
| 全系統學生總數 | 老師數 × 上述設定值（100 × 40 = 4,000 位） |
| 老師帳號 | 預先建立 `Teacher001` 至 `Teacher100` |
| 自行註冊 | 不支援 |
| 老師帳號管理介面 | 不建立 |
| 登入方式 | Cookie + Server-side Session（HttpOnly、Secure、SameSite=Lax；寫入類請求另檢查自訂標頭以防 CSRF） |
| 登入有效期限 | 固定 24 小時，不因操作延長；過期時於原頁面重新登入，保留未儲存的編輯狀態 |
| 登入保護 | 同一帳號 15 分鐘內失敗 5 次即鎖定 15 分鐘 |
| 帳號建立 | 指令腳本建立；正式環境產生隨機密碼並只輸出一次成 CSV |
| 密碼重設 | 由工程師以指令腳本執行，不建立介面 |
| 正式環境密碼 | 各自獨立的安全密碼；不儲存明文 |
| 開發或封閉測試環境 | 允許帳號與密碼相同 |
| 學生登入 | 不需要 Web 登入介面或密碼 |

老師可以新增、讀取、修改及刪除自己的學生。學生資料包含獨立且不可變的資料庫主鍵、Student Code、顯示名稱（由老師決定填本名或代號，不收其他個人資料）、所屬老師及建立與更新時間。新增學生時由系統指派該老師的下一個流水號，只增不減，刪除後不重用；支援貼上名單（一行一個顯示名稱）一次建立多位，仍保留單筆新增。

Student Code 範例（流水號固定三位數，`Student001` 至 `Student999`）：

```text
Teacher001
├── Teacher001Student001
├── Teacher001Student002
├── Teacher001Student003
├── Teacher001Student004
└── Teacher001Student005
```

刪除學生後，其 Student Code 永久作廢，不再指派給其他學生。每位老師的流水號發到 `Student999` 後即拒絕新增，並顯示請聯絡工程師的訊息。Unity 每次開始新訓練時必須重新取得資料；仍設定已刪除代碼的訓練裝置會收到「學生不存在」的錯誤。

老師只能存取自己的學生、遊戲配置及 Game Flow。所有老師共用全域 Tag。素材預設全體共用；建立者可將素材設為私有，只有自己看得到、可引用。FastAPI 必須強制執行權限及學生數量限制，不能只依賴前端介面。新增學生與數量檢查必須具有交易一致性。

刪除學生需要確認，並清除其配置及 Game Flow，不刪除共用素材。依照已確認的 Stateless Unity API 設計，後端不再依據學生是否正在遊玩限制刪除。

## 4. 全域素材庫（Digital Asset Management）

建立輕量化的 Digital Asset Management（DAM）模組，讓所有老師共用遊戲素材。

| 類型 | 建立方式 |
|---|---|
| Image | 手動上傳圖片、Text-to-Image、Image-to-Image |
| Model | Text-to-Model、Image-to-Model |

### 4.1 Tag

- 支援新增、讀取及刪除，不支援重新命名。只有建立者可以刪除自己建立的 Tag，且只能刪除底下沒有任何素材的 Tag；底下還有素材（包含其他老師的私有素材）時禁止刪除並顯示原因。
- 每個素材只屬於一個 Tag；同一 Tag 可以包含 Image 和 Model。
- 新增的 Tag 及共用素材立即提供所有老師使用。
- 刪除 Tag 需要確認視窗。
- 後端須在實際刪除時重新驗證 Tag 底下沒有素材，避免並行操作造成無效引用。

四個預設系統 Tag 不允許刪除，但允許管理其下的素材：

| System Tag | 用途 |
|---|---|
| 蔬菜類 | MarketShopping 蔬菜冷藏櫃 |
| 水果類 | MarketShopping 水果陳列台 |
| 肉類 | MarketShopping 肉類冷藏櫃 |
| 牛奶類 | MarketShopping 牛奶冷藏櫃 |

### 4.2 Material

- 建立前先選擇 Tag。
- 支援新增、讀取、修改名稱及刪除。只有建立者可以修改名稱或刪除。
- 建立時可勾選「只有我能用」，預設為共用。私有素材只有建立者能在列表看到、預覽及在配置中引用，由後端強制。私有素材之後可改為共用；共用素材不能改回私有。
- 正式素材建立後，不允許替換圖片、模型、類型或 Tag。
- 使用固定且唯一的 Material ID，允許不同老師、學生及遊戲配置重複使用，不複製實體檔案。
- 任何正式遊戲配置仍引用素材時，禁止刪除該素材。
- 刪除素材或 Tag 時，必須處理資料庫與實體檔案的一致性。
- 圖片：接受 PNG、JPEG、WebP，單張上限 10 MB，經 FastAPI 接收驗證後寫入 Bucket（不做瀏覽器直傳）；含透明像素的圖片轉存為 PNG，其餘轉存為 JPEG（暫定，待 Unity 端確認兩種格式皆可載入）；長邊超過 2048 像素時由後端縮小；另產生 256 像素縮圖。
- 3D 模型（暫定，待 Unity 端確認）：只接受 GLB、貼圖內嵌、面數上限 20,000、貼圖上限 1024 像素、檔案上限 15 MB；超出規格的生成結果不能存為正式素材；後端只拒絕，不做縮貼圖或減面等後處理。
- 模型縮圖於老師確認素材時由瀏覽器從預覽畫面擷取並上傳，後端不做 3D 算圖。
- 新素材庫從空的開始，只有四個系統 Tag；不從舊平台遷移任何資料。
- 素材列表支援依 Tag、類型、名稱搜尋及「只看我建立的」篩選，並分頁。同一 Tag 下允許同名素材，以縮圖及建立者帳號區分。

## 5. AI 素材生成（AI Asset Generation）

| 功能 | 服務供應商 |
|---|---|
| Text-to-Image | fal.ai |
| Image-to-Image | fal.ai |
| Text-to-Model | fal.ai |
| Image-to-Model | fal.ai |

Text-to-Model 採兩段式：先生成一張圖片供老師確認，再由該圖片生成模型；中間那張圖只供當次生成使用，不存入素材庫。

Image-to-Image 及 Image-to-Model 支援兩種圖片來源：既有 Material Library 或直接上傳圖片。直接上傳的來源圖片只供當次生成使用，不自動加入正式素材庫，也不修改既有來源素材。

```mermaid
flowchart TD
    A[選擇 Tag 及生成方式] --> B[輸入 Prompt 或選擇來源圖片]
    B --> C[fal.ai 生成]
    C --> D[素材格式及資源限制驗證]
    D --> E[預覽生成結果]
    E --> F{使用者確認？}
    F -->|確認並命名| G[建立正式素材]
    F -->|取消| H[安全清理暫存資料]
```

- 生成結果必須預覽、命名及確認後才成為正式素材。
- 上傳及生成結果須通過格式、完整性、大小及適用的資源限制驗證。
- 所有生成操作須提供等待狀態、錯誤處理、防止重複提交及安全重試。
- 圖片與模型生成皆經 fal.ai 的佇列 API：送出後先將 `request_id` 寫入 `operations`，由後端輪詢狀態（不用 Webhook），完成後立刻下載至暫存區；模型生成時即傳入面數上限。憑 `request_id` 可查回結果，逾時或重啟後不重送、不重複付費。
- fal.ai 階段的第一步是真實 API 測試；若預設結果經常超出素材規格，先停下來與 Unity 端調整規格或更換模型，再繼續實作。
- 素材頁提供「待確認的生成結果」清單：只有發起的老師看得到，可確認或取消；進行中及未確認的結果在離開頁面、重新登入或更換裝置後仍可找回，24 小時後自動清除。
- API Key 由後端環境變數管理，不提供給 Web 前端。
- AI 費用由供應商端控制。Web 不建立計費系統、每日使用配額或預算管理介面。部署前確認供應商的費用限制設定：fal.ai 的 Spending Controls 可對單一 API Key 設定警示與鎖定，但須先向 fal.ai 申請開通；預付餘額本身不是硬上限。上限設為每月 30 美元。
- 正式模型選擇以功能、Unity 相容性、品質及最低成本為優先，並考量生成時間。模型 ID 透過環境變數設定；不建立模型選擇介面。起始選擇：圖片與模型全部使用 fal.ai，以真實 API 測試通過為前提。文字生圖用 Z-Image Turbo，圖生圖用 Qwen Image Edit；圖片轉模型先測 Trellis v1，符合素材規格即採用，不合格才升級到 Trellis 2。
- 模型及實際素材格式須經真實 API 測試確認。
- 本專案撰寫素材規格並保證素材庫內的模型符合；規格由 Unity 端確認，本專案不在 Unity 內實測。碰撞體與尺寸正規化屬於 Unity 端。

## 6. 遊戲配置（Data-Driven Gameplay）

每位學生的每款遊戲可有 0 至 N 份配置。五款遊戲使用獨立的配置 Schema，但共用配置管理機制。

每份配置包含 Configuration ID（唯一且不可變）、配置名稱、所屬學生、遊戲類型、遊戲專屬參數、素材引用、Opening Dialogue、Ending Dialogue、`schema_version` 及 `revision`。

- 支援 CRUD 及 Duplicate。複製時建立新的 Configuration ID，保留原配置內容及素材引用，不複製素材檔案。複製後可獨立修改。複製時可勾選一位或多位目標學生（限同一位老師名下，預設為原學生），各得一份獨立副本。
- Opening Dialogue 及 Ending Dialogue 各支援 0 至 N 句文字，可新增、編輯、刪除及排序；空白時跳過，不支援對話分支，不含 NPC 名稱欄位。
- 配置仍被 Game Flow 引用時禁止刪除；允許修改，並更新 Revision。
- 遊戲內的執行、互動及過關判斷由 Unity 負責；FastAPI 驗證配置合法性。
- 長度上限（放在設定檔，可調）：名稱 50 字、每句對話 200 字、每段對話最多 20 句、每份 Game Flow 最多 50 個節點。
- 以下各遊戲敘述中的 Unity 行為僅為背景說明，不是本專案的交付項目。
- 五款遊戲不設遊玩時間或失敗次數限制；MemoryMatch 的記憶時間是遊戲參數，不是失敗計時器。

### 6.1 MemoryMatch — 記憶翻牌

| 配置項目 | 規格 |
|---|---|
| 素材類型 | Image |
| 正確配對 | 固定 3 組 |
| 干擾圖片 | 固定 3 張 |
| 卡片總數 | 9 張，固定 3 × 3 |
| 不同素材 | 6 個，不得重複 |
| 記憶時間 | 老師設定，正數秒；範圍由 Unity 端提供，在此之前只驗證為正數 |

Unity 每次開始時隨機排列卡片，先顯示全部卡片供學生記憶，再翻回。學生選擇兩張不同卡片，正確配對保持翻開，錯誤配對重新翻回。完成三組配對後過關，不需要處理剩餘干擾圖片。

### 6.2 PairVacuum — 配對吸塵

| 配置項目 | 規格 |
|---|---|
| 素材類型 | Model |
| 正確配對 | 3 至 9 組 |
| 干擾物 | 3 至 9 個 |
| 數量關係 | 配對組數與干擾物數量獨立設定 |
| 不同素材 | 6 至 18 個，配對素材及干擾素材不得重複 |
| 物件總數 | 9 至 27 個（配對組數 × 2 + 干擾物數量） |

Unity 在有效位置隨機生成物件。吸塵器暫存第一個物件並顯示目前內容，吸入第二個物件後立即判斷。正確配對移除兩個物件並清除暫存；錯誤配對則兩個物件均返回原本位置，並清除暫存。完成全部正確配對後過關，不需要吸取剩餘干擾物。

### 6.3 SortArena — 分類競技場

| 球門數量 | 最少模型數量 | 最多模型數量 |
|---:|---:|---:|
| 3 | 3 | 9 |
| 4 | 4 | 12 |
| 5 | 5 | 15 |

- 素材類型為 Model。
- 球門數量由老師選擇，範圍為 3 至 5 個。
- 老師自行設定分類名稱，不必使用全域 Tag。
- 每個分類至少包含一個模型，各分類數量可不同。
- 同一配置的所有模型 ID 不得重複；模型總數不得超過球門數量的三倍。

Unity 隨機排列所有模型的生成順序，每次只生成一個。學生將物件踢入球門。正確時給予回饋、移除物件並生成下一個；錯誤時給予回饋，將同一物件返回生成位置。所有物件分類正確後過關。

### 6.4 DecisionParkour — 決策跑酷

| 配置項目 | 規格 |
|---|---|
| 素材類型 | Model |
| 主題 | 老師設定，訓練期間持續顯示 |
| 前進速度 | 老師設定正數；單位、範圍及預設值由 Unity 端提供，在此之前只驗證為正數 |
| 選擇題數量 | 3 至 9 組 |
| 每組正確物件 | 1 個 |
| 每組干擾物件 | 2 個 |
| 跑道 | 左、中、右 |

同一組題目的三個素材 ID 必須不同，不同題目可重複使用素材。老師可新增、編輯、刪除及拖曳排序題目。

Unity 控制角色自動前進，學生選擇跑道。題目順序由老師設定，每組物件的位置由 Unity 隨機分配。答錯或未取得正確物件時，重新執行同一題並重新隨機分配位置；答對才進入下一題。全部答對後過關。

### 6.5 MarketShopping — 超市購物

老師先配置超市內的商品，再設定購物任務。素材類型為 Model。

#### Supermarket Configuration

| 陳列區域 | 固定插槽數量 | 分類限制 |
|---|---:|---|
| 普通貨架 | 21 | 不限制 |
| 蔬菜冷藏櫃 | 4 | 蔬菜類 |
| 水果陳列台 | 8 | 水果類 |
| 肉類冷藏櫃 | 4 | 肉類 |
| 牛奶冷藏櫃 | 2 | 牛奶類 |
| **合計** | **39** | |

- 插槽固定，不允許老師新增或刪除。
- 每個插槽最多配置一種模型素材，允許多個相同商品，也允許空白。
- 同一素材可以配置至不同插槽。老師在 Unity 定義的最大陳列容量內設定初始庫存。
- 商品以 `material_id` 識別，插槽以 `slot_id` 識別。購物任務以商品而非插槽為識別依據。
- 相同商品在同一配置中的價格一致；不同配置的價格可不同。價格使用新臺幣非負整數；BudgetMode 及混合模式必須設定價格。
- 商品總庫存由所有相關插槽的初始庫存加總。學生可從任一具有該商品的插槽取得商品。
- 遊戲重新開始時恢復初始庫存；移除購物車商品時恢復對應庫存。
- 實際 Slot ID、排列及最大容量由 Unity 端提供；在此之前以 repo 內單一設定檔中的暫定值（本表 39 個插槽）運作，改值不必改程式。

#### 三種遊戲模式

| 模式 | 任務規則 |
|---|---|
| OrderList | 從已配置商品建立有順序的購物清單，可重複引用相同商品。必須依序購買，錯誤商品不得加入購物車。 |
| BudgetMode | 自由選擇商品及購買順序，結帳時必須滿足所有指定條件。 |
| OrderList + BudgetMode | 先依序完成購物清單，再允許購買其他商品以滿足剩餘預算條件；所有商品均納入數量及金額計算。 |

BudgetMode 支援五種條件：

| Condition Type | 範例 |
|---|---|
| Product Quantity | 蘋果數量 ≥ 2 |
| Category Quantity | 肉類數量 = 3 |
| Category Subtotal | 蔬菜類總額 ≤ 100 元 |
| Total Quantity | 購物車商品總數 ≥ 5 |
| Total Amount | 購物車總額 ≤ 300 元 |

分類條件中的「分類」指素材所屬的 Tag（任何 Tag），與商品所在的陳列區域無關。

支援 `=`、`≥`、`≤`，所有條件採用 AND，不支援 OR、NOT、巢狀條件或自訂公式。不建立通用 Rule Engine。

- BudgetMode 購物車至少須包含一個商品才能過關。若要求購買特定分類，老師須明確設定該分類的數量條件。
- BudgetMode 可移除任意商品；OrderList 及混合模式只能移除最後加入的商品。移除後重新計算任務進度及金額。
- 遊戲期間持續提供相關任務資訊、購物車內容及金額（依模式顯示）。
- 必須前往結帳區執行最終驗證。失敗時顯示未完成條件，允許繼續購物，不必重新開始遊戲。
- FastAPI 執行 Configuration Feasibility Validation，確保商品存在、庫存足夠、價格有效，且全部任務條件至少有一組可行解。禁止儲存無法過關的配置。
- 成功結帳後播放 Ending Dialogue，再進入 Game Flow 的下一個節點。

## 7. 分支式遊戲流程（Tree-based Game Flow）

每位學生最多有一份 Game Flow；尚未設定 Game Flow 時不能開始訓練。老師透過 React Flow 編輯節點、連線、分支及屬性。

| Node Type | 責任及限制 |
|---|---|
| StartNode | 唯一起點，只有一個後續節點 |
| GameNode | 引用同一學生的既有配置，只有一個後續節點 |
| ChoiceNode | 具有至少兩個由老師命名的選項，由學生選擇後續路徑；可有一段選填的題目文字 |
| EndNode | 結束流程，沒有後續節點 |

```mermaid
flowchart TD
    S[Start] --> M[MemoryMatch：配置 A]
    M --> C{Choice}
    C -->|選項 A| P[PairVacuum：配置 B]
    C -->|選項 B| T[SortArena：配置 C]
    T --> E1[End]
    P --> C2{Choice}
    C2 -->|選項 A| D[DecisionParkour：配置 D]
    C2 -->|選項 B| K[MarketShopping：配置 E]
    D --> E2[End]
    K --> E3[End]
```

- 允許多層分支，ChoiceNode 可出現在遊戲前或遊戲後。
- 允許相同遊戲類型或相同配置在不同 GameNode 重複出現。不要求每次包含全部五款遊戲。
- 必須符合 Tree 結構：所有節點連通，不允許循環、分支合併、孤立節點或無法結束的路徑。
- 整份流程至少包含一個 GameNode；個別分支可以直接接到 EndNode。
- Game Flow 具有 `revision`，用於 Optimistic Concurrency Control，並隨 Unity API 回傳。
- 整套複製：可將一位學生的 Game Flow 連同其引用的配置，一次複製給同一位老師名下勾選的多位學生；目標學生已有流程時，確認後取代舊流程，舊配置保留不刪。
- 編輯期間可暫時存在不完整的流程，但只有有效流程才能儲存；不建立 Draft/Publish 或歷史版本管理。
- 學生依路徑向前執行，不支援返回、跳過、續玩或 Checkpoint；允許重新開始。
- 不建立通用 Workflow Engine、平行節點、AI 自動適性學習或自動分支判斷機制。

## 8. Unity 與 Web 整合（API Contract）

本專案對 Unity 的交付止於下列兩支 API 的回應；Unity 端的載入、執行及過關判斷不在範圍內。OpenAPI 與五款遊戲的 JSON Schema 是唯一契約，Unity 端依此對接，新舊格式衝突時以此為準。

Unity 主動取得學生資料，僅部署於受控訓練裝置，不提供一般使用者自由下載安裝。Unity 為原生應用程式（非 WebGL），API 與 Bucket 不設定 CORS。

| 驗證資訊 | 說明 |
|---|---|
| Student Code | 例如 `Teacher001Student001` |
| Probe | `02750963`，公司統一編號，以 String 傳遞 |
| API Key | Unity API 的獨立存取憑證 |

Probe 是公司識別資訊，不是秘密憑證。共用 API Key 在 Unity 客戶端仍可能外洩，受控裝置不等於完整的安全保證。正式設計須處理此信任邊界及權限驗證。已確認的最低措施：Unity API 不回傳學生姓名、套用速率限制（以來源 IP + Student Code 為單位每分鐘 120 次，另設每個 IP 每分鐘 3,000 次的總上限；兩個數值皆放在設定檔，於負載測試及確認部署場域後校正），API Key 由後端環境變數管理以便更換；憑證以標頭 `X-Unity-Key`、`X-Probe` 傳遞，不放在網址參數。

Unity 只需要兩支業務 API。兩支 API 都必須驗證 Student Code、Probe 及 API Key。以下 URL 僅為示意，實際路徑及欄位留待 System Design 確認。

| API | 示意路徑 | 回傳內容 |
|---|---|---|
| Get Game Flow | `GET /api/unity/students/{student_code}/game-flow` | 完整流程及其 Revision、Configuration IDs 及 Revisions |
| Get Game Configuration | `GET /api/unity/students/{student_code}/game-configurations/{configuration_id}` | 遊戲類型、配置、版本、NPC 對話及素材下載網址 |

第二支 API 使用 Configuration ID，而不是 Game Type，因為同一學生可以有多份相同遊戲類型的配置。後端必須驗證配置屬於該學生。素材使用 Presigned URL，直接向 Private Storage Bucket 下載；不另外建立第三支素材下載 API。Presigned URL 效期初步設為 1 小時，依 Unity 端回報的預載時間調整。

契約形狀：Game Flow 回傳節點與連線的完整樹；配置回應中每個素材為 `{material_id, type, name, url, size_bytes}`，`type` 為 `image` 或 `model`；錯誤統一為 `{code, message}`，Unity 依 `code` 判斷。

### 載入流程（給 Unity 端的對接建議，非本專案交付項目）

1. Unity 取得完整 Game Flow 及其引用的 Configuration IDs、Revisions。
2. 取得所有被流程引用的遊戲配置，包括所有可能分支。相同配置只需取得一次。
3. 驗證 Revision，下載所有必要素材，保留當次訓練所需資料。
4. 形成 Client-side Snapshot，再開始訓練。
5. Unity 獨立執行流程、分支、遊戲互動及過關判斷。

`schema_version` 用於識別資料格式版本；`revision` 用於識別配置內容修訂。更新配置時更新 Revision，不建立歷史版本資料表。

若學生不存在、尚未設定有效 Game Flow、配置已被刪除、Revision 不一致或必要素材下載失敗，則不得開始訓練。Unity 顯示明確錯誤及重新載入功能；版本不一致時重新取得完整 Game Flow 及配置，不混合使用不同修訂版本的資料。

成功預載後，老師後續修改或刪除伺服器資料不影響當次訓練。預載能力、磁碟與記憶體需求由 Unity 端評估。

不建立 Unity Game Session、Game Session Token、Session Expiration、遊戲進度或結果回報 API，也不限制每位學生的並行遊玩次數。不保存遊玩歷史、分數或訓練時間。

## 9. 前端 UI/UX

- 使用 Progressive Disclosure，依目前遊戲、模式及操作顯示相關配置欄位，不將所有遊戲配置集中於單一大型表單。
- 電腦（桌上型與筆記型）及平板（直向與橫向）均須支援完整功能；不要求相同版面。手機暫不列入強制支援範圍。
- 支援滑鼠、鍵盤及觸控。Drag and Drop 提供觸控支援及適當替代操作；必要功能不得只依賴 Hover、右鍵或快捷鍵。
- Game Flow Editor 支援節點新增、移動、刪除、連線、縮放、畫布移動及屬性編輯。
- 3D Model Preview 支援滑鼠與觸控旋轉及縮放，使用 `<model-viewer>` 元件。
- 介面只提供繁體中文，不引入多語系框架。
- 使用單一 React Codebase，採用 CSS Flexbox、Grid、Media Queries 及共用 UI Components。

### Loading State 與操作保護

| 操作 | 等待介面 |
|---|---|
| 新增、更新、刪除、複製 | Loading Dialog |
| 讀取資料 | Skeleton / Loading Spinner |
| 檔案上傳 | Progress Bar / Loading Dialog |
| AI 生成 | Loading Dialog / Status |
| 檔案下載 | Loading Indicator |

操作開始後立即鎖定相關操作，避免連點。前後端共同防止重複提交。成功後更新資料並解除鎖定；失敗後顯示錯誤、保留輸入及提供安全重試。逾時後先確認原操作結果。只有取得真實進度時才顯示百分比。

會建立資料的請求（新增、複製、批次）由前端附上一次性的識別碼，後端記錄於 `operations`；相同識別碼重送時回傳原結果，不重複建立。儲存時若 `revision` 已過期，顯示資料已被更新，由老師選擇「以我的版本覆蓋」或「放棄並載入最新版」。

## 10. 資料庫及儲存架構

SQLite 是結構化資料的 Single Source of Truth，存放於 Persistent Volume。不另外產生衍生配置 JSON 檔；Unity 所需配置由 FastAPI 於請求時產生。圖片、3D 模型、貼圖及縮圖存放於 Private Storage Bucket，SQLite 只保存 Metadata 與 Object Key 等引用資料。

### 初步資料表（10 張）

| Table | 責任 |
|---|---|
| `teachers` | 老師帳號、已發出的學生流水號 |
| `students` | 學生資料及 Student Code |
| `tags` | 全域及系統標籤、建立者 |
| `materials` | 全域素材資訊、建立者、私有標記 |
| `game_configurations` | 五款遊戲配置、Schema Version 及 Revision |
| `configuration_materials` | 配置與素材引用 |
| `game_flows` | 分支式遊戲流程及 Revision |
| `game_flow_configurations` | 流程與配置引用 |
| `login_sessions` | 老師登入 Session |
| `operations` | 防止重複提交及非同步操作；第一段只建防重複所需的欄位，fal.ai 相關欄位於該階段補上 |

```mermaid
erDiagram
    TEACHERS ||--o{ STUDENTS : owns
    TEACHERS ||--o{ LOGIN_SESSIONS : authenticates
    TEACHERS ||--o{ OPERATIONS : submits
    TEACHERS ||--o{ TAGS : creates
    TEACHERS ||--o{ MATERIALS : creates
    TAGS ||--o{ MATERIALS : classifies
    STUDENTS ||--o{ GAME_CONFIGURATIONS : owns
    STUDENTS ||--o| GAME_FLOWS : owns
    GAME_CONFIGURATIONS ||--o{ CONFIGURATION_MATERIALS : references
    MATERIALS ||--o{ CONFIGURATION_MATERIALS : referenced_by
    GAME_FLOWS ||--o{ GAME_FLOW_CONFIGURATIONS : references
    GAME_CONFIGURATIONS ||--o{ GAME_FLOW_CONFIGURATIONS : referenced_by
```

不為五款遊戲分別建立資料表。使用 `game_type` 及遊戲專屬 JSON Schema 區分。Pydantic 驗證配置；Foreign Key、Transaction 及後端驗證共同保護引用。配置內容及素材引用在同一資料庫交易中更新。

SQLite 與 Storage Bucket 不共用 Database Transaction，必須處理部分失敗、補償操作及一致性檢查。

此處為初步邏輯設計，實體 Schema、索引、Constraints、Migration 及 API Contract 尚未定稿。不建立 Unity Game Session 或永久配置歷史版本資料表。

## 11. 技術堆疊（Tech Stack）

| Layer | Technology |
|---|---|
| Frontend | React.js |
| Language | TypeScript（Strict Mode） |
| Build Tool | Vite（Node 22、npm、ESLint、`tsc`） |
| Routing | React Router |
| Game Flow Editor | React Flow |
| 3D Preview | `<model-viewer>` |
| State Management | React 原生狀態管理 |
| HTTP Client | Native Fetch |
| Responsive Layout | CSS Flexbox、Grid、Media Queries |
| Backend | Python 3.12 + FastAPI（uv、ruff、mypy） |
| Data Validation | Pydantic |
| Database | SQLite（WAL Mode） |
| ORM | SQLAlchemy 2.x |
| Database Migration | Alembic |
| API Specification | OpenAPI |
| Web Authentication | Cookie + Server-side Session |
| Unity Authentication | Student Code + Probe + API Key |
| Unity Integration | Stateless REST API |
| Database Storage | Railway Persistent Volume |
| Material Storage | Railway Private Storage Bucket（新加坡區域） |
| Object Storage SDK | boto3 |
| Material Access | Presigned URL |
| AI Image Generation | fal.ai |
| AI 3D Model Generation | fal.ai |
| Game Engine | Unity + C#（由 Unity 端負責，不在本專案範圍） |
| Deployment | Railway（Hobby 方案起步；第一段只建一個環境，含 Volume 與 Bucket；另有一個供自動測試使用的獨立 Bucket，與一個不同區域的備份 Bucket） |
| Architecture | Modular Monolith |
| Repository | Monorepo：`web/`、`api/`、`docs/`；repo `mdtsai456/LifeLessonPlan`（建議設為私有） |
| Deployment Strategy | Single Application Service / Single Backend Instance |

React 建置結果由 FastAPI 提供，同源部署。SQLite 啟用 Foreign Key Constraints、WAL Mode、Busy Timeout（初步方向 5000 ms），使用短交易，不在等待 AI 服務時占用寫入交易。接受短暫重新部署停機。SQLite 的適用性仍須透過負載測試驗證。

## 12. 系統可靠性及非功能性需求（NFR）

| Requirement | 目標 |
|---|---|
| Referential Integrity | 防止無效引用及不安全刪除 |
| Idempotency | 防止重複新增、複製及重複付費 |
| Concurrency Control | 保護並行操作與數量上限 |
| Optimistic Concurrency Control | 防止舊頁面覆蓋已更新資料 |
| Loading State | 提供等待回饋並防止連點 |
| Failure Recovery | 處理部分成功、部分失敗及服務重啟 |
| Schema Evolution | 使用 `schema_version` 及必要 Migration Functions |
| Runtime Asset Validation | 驗證素材格式、完整性及是否符合素材規格 |
| Resource Budget | 限制檔案大小、圖片解析度、模型複雜度及記憶體需求 |
| Configuration Feasibility | 防止建立無法過關的購物任務 |
| Observability | 必要的結構化日誌及錯誤追蹤 |
| Data Privacy | 學生資料最小化及權限隔離 |
| Cost Guardrails | 防止重複付費；費用限制由供應商管理 |

### 初步效能目標

| 操作 | 目標 |
|---|---:|
| 一般 CRUD API | P95 ≤ 1 秒 |
| 一般頁面資料載入 | P95 ≤ 2 秒 |
| Game Configuration 儲存 | P95 ≤ 2 秒 |
| Game Flow 儲存 | P95 ≤ 2 秒 |
| Loading State | 操作後立即進入 |

AI 生成及大型素材傳輸不採用相同回應時間限制，但必須提供明確等待狀態。100 位老師與 4,000 位學生為容量上限，不等於同時在線人數；負載測試情境定為 100 位老師同時編輯加上 400 台裝置同時預載（相當於 10 個班同時開始訓練）。

### 備份及復原

- 每日備份，保留最近 30 天。備份包括 SQLite 及正式素材。設定檔在 repo 內、機密值在 Railway 環境變數，不另外備份。
- 由 FastAPI 行程內的每日任務（臺北時間 03:00）產生 SQLite 快照，連同素材複製至第二個 Railway Bucket（不同區域），並自行刪除超過 30 天的備份；另開啟 Railway 內建 Volume 備份作為第二層。已接受兩份資料同在 Railway 的風險。
- 備份位置獨立於正式資料，定期測試復原及資料一致性。
- 具體復原時間目標及備份成本留待正式設計確認。

### 資料保留及清理

| 資料 | 保留規則 |
|---|---|
| 正式學生資料、遊戲配置、素材 | 保留至合法刪除 |
| 未確認的 AI 素材 | 24 小時 |
| 已取消的 AI 素材、失敗上傳 | 安全清理 |
| 已逾時的老師 Login Session | 定期清理 |
| 已完成的 Operations | 7 天 |
| 尚未完成復原的 Operations | 保留至處理完成 |
| 無有效引用的暫存檔案 | 驗證後清理 |

採用行程內的定期清理機制（每小時一次），不新增獨立排程服務；不得刪除仍被正式配置引用的素材。

## 13. 測試與品質閘門（Testing & Quality Gate）

| 測試項目 | 工具或要求 |
|---|---|
| Frontend Unit Testing | Vitest |
| Frontend Component Testing | React Testing Library |
| Backend Unit Testing | pytest |
| Backend API Testing | pytest + HTTPX |
| Database Integration Testing | pytest + 實際 SQLite |
| Storage Integration Testing | pytest + boto3 + 獨立測試 Bucket |
| AI Integration Testing | Mock API + 手動 Live API |
| End-to-End Testing | Playwright |
| Unity API Contract Testing | pytest：驗證兩支 API 的回應符合 OpenAPI 與 JSON Schema |
| Device Testing | 實際電腦及平板（直向、橫向、觸控） |
| CI/CD | GitHub Actions |

前後端各自的 Line Coverage 至少 80%，自第一個功能 PR（第 5 號 Issue）起於 CI 強制。Playwright 於第 10 號 Issue 完成時撰寫一條主流程，之後每段交付再擴充。平板實機驗證以 iPad Safari 與 Android Chrome 為準（老師實際使用的裝置尚未確定）。所有關鍵業務規則、權限限制及資料完整性情境須有對應測試，即使覆蓋率已達 80% 也不能省略。

測試必須涵蓋登入、權限隔離、學生數量上限、CRUD、素材引用及刪除限制、五款遊戲配置、Game Flow、配置 Revision、Unity 兩支 API（契約測試）、圖片上傳、檔案格式及完整性、AI 生成、非同步操作、重複提交、並行操作、資料庫 Migration、Transaction Rollback、Storage Bucket 一致性、Presigned URL、備份及復原、RWD、觸控與錯誤處理。

AI Mock API 用於日常開發及 CI；Live API 測試手動觸發，並於模型變更及正式部署前執行必要驗證。自動測試使用獨立的測試 Bucket 與各自建立的 SQLite，不碰部署環境的資料。上線前不存放真實學生資料；是否另建正式環境於上線前決定。

```mermaid
flowchart TD
    A[Git Push / Pull Request] --> B[GitHub Actions]
    B --> C[Frontend Checks：Lint / Type Check / Tests / Build]
    B --> D[Backend Checks：Lint / Type Check / Tests]
    C --> E[Integration & E2E Tests]
    D --> E
    E --> F{必要品質檢查全部通過？}
    F -->|是| G[允許部署至 Railway]
    F -->|否| H[禁止部署]
```

正式發布前另須完成必要的真實 AI API 及實際平板驗證。測試與功能同步開發；修正 Bug 時新增 Regression Test。不以刪除、跳過或弱化測試隱藏問題，不為增加 Coverage 而建立無實際價值的測試。

測試為 Definition of Done 的必要條件。上述覆蓋率與效能數值均為目標，並非目前實測結果。

## 14. 不在範圍內（Out of Scope）

| 不建立的功能或架構 | 原因 |
|---|---|
| 完整 LMS | 不需要課程、成績及教務管理 |
| 學生 Web 登入系統 | Unity 使用 Student Code |
| Unity Game Session Management | Web 不管理遊戲執行狀態 |
| 遊戲歷史、成績分析、遊玩時間紀錄 | 不在目前需求範圍 |
| AI 自動適性訓練 | 老師自行設定內容 |
| 通用 Workflow Engine | Tree-based Game Flow 足以描述需求 |
| 通用 Rule Engine | 固定購物條件足以描述需求 |
| AI 計費系統及使用配額 | 供應商端控制費用 |
| 永久配置版本管理 | 使用 Schema Version 及 Revision |
| Microservices | Modular Monolith 已足夠 |
| PostgreSQL / Redis / Celery | 不提前引入，依實際需求及測試證據評估 |
| Redux / XState | React 原生狀態管理優先 |
| 獨立電腦版與平板版 Codebase | 使用 RWD |
| 完整老師帳號管理介面 | 預建老師帳號 |
| Unity 端的實作、測試及 Codebase Audit | 本專案只負責兩支 API 的回應 |
| 舊平台（`LifeLessonPlanWebGames`）資料遷移 | 新系統從空的開始，由老師重建 |
| 多語系 | 只做繁體中文 |

## 15. 老師的完整使用流程

1. 老師登入 Web 管理平台。
2. 新增或選擇學生。
3. 建立 Tag 或選擇既有 Tag。
4. 上傳圖片或使用 AI 生成素材。
5. 預覽、命名並確認素材。
6. 建立學生專屬遊戲配置。
7. 設定素材、難度、任務及 NPC 對話。
8. 建立分支式 Game Flow。
9. 驗證並儲存有效配置及流程。
10. Unity 使用兩支 API 取得資料。
11. Unity 預載必要素材並固定當次訓練資料。
12. 學生執行個別化遊戲訓練。

## 16. 專案執行方式

- 全新 repo 重寫；舊平台 `LifeLessonPlanWebGames` 只當參考，維持運作到新平台就緒後一次切換，不做新舊雙相容。
- 訓練裝置每次開始訓練時必須能連上網際網路。
- 不設固定上線日期，依 Issue 逐一實作。Web 端每個 Issue 一個 PR；`main` 受保護，CI 必須通過，採 squash merge，由專案負責人審查合併。
- 交付順序：先完成貫通的最小路徑，接著做 fal.ai 模型生成（其餘四款遊戲都需要模型素材，而模型只能經由生成建立），再依 DecisionParkour、SortArena、PairVacuum、MarketShopping 的順序做其餘四款遊戲，最後是 fal.ai 圖片生成（沿用同一套串接）。後續 Issue 於前一段完成後再開。

第一段交付的 Issue（已開在 GitHub Issues，標題以 1 至 12 編號；本文件的「第 N 號」指標題編號，不是 GitHub 的 Issue 編號）：

1. repo 骨架與工具設定
2. GitHub Actions 品質檢查
3. System Design：第一段用到的資料表之實體 Schema、OpenAPI、MemoryMatch 與 Game Flow 的 JSON Schema（先以 PR 審查合併，之後才寫功能程式碼）
4. Railway 部署骨架（一個環境、Volume、Bucket）
5. 老師登入、Session、帳號建立腳本、登入限流
6. 學生 CRUD 與人數上限
7. Tag 與素材：圖片上傳、驗證、轉檔、縮圖、寫入 Bucket
8. 配置共用機制與 MemoryMatch 配置
9. Game Flow：後端驗證與 React Flow 編輯器
10. Unity 兩支 API 與契約測試
11. 行程內的清理與備份任務
12. 批次功能：貼上名單建立學生、配置複製給多位學生、整套複製

- Railway 的專案、環境、Volume 與 Bucket 於第 4 號 Issue 建立；fal.ai 與 Unity API Key 等機密值由專案負責人自行填入。fal.ai 的帳號與 Key 於第一段完成時備妥。
- 第 3 號 Issue 合併後，將 OpenAPI 與素材規格草稿轉交 Unity 端；Unity 端回覆插槽、容量、速度與記憶時間範圍後更新設定檔。
- 上線前：負載測試、平板實機驗證、真實 AI API 驗證；清空開發期間的資料並以隨機密碼重建老師帳號；決定是否另建正式環境。
