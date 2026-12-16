# Unity 對接說明

給 Unity 端：如何用學生代碼取得這位學生的遊戲流程與遊戲配置。

契約以 `openapi.yaml`（`unity` 標籤的兩支 API）與 `schemas/` 為準；本文說明怎麼用。完整的回應範例在 `examples/`，素材檔案的規格在 `asset-spec.md`。

## 1. 兩支 API

| 用途 | 請求 |
|---|---|
| 取得學生的完整遊戲流程 | `GET {BASE_URL}/api/unity/students/{student_code}/game-flow` |
| 取得一份遊戲配置與素材下載網址 | `GET {BASE_URL}/api/unity/students/{student_code}/game-configurations/{configuration_id}` |

- 兩支都只讀資料，伺服器不記錄遊玩狀態，可以重複呼叫。
- `BASE_URL` 與 API Key 由專案負責人另外提供，不寫在文件裡。
- `student_code` 是老師在網站上看到的學生代碼，格式為 `Teacher001Student001`（`Teacher` 加三位數、`Student` 加三位數）。
- 回應不含學生姓名。

## 2. 驗證

每個請求都要帶兩個標頭：

| 標頭 | 值 |
|---|---|
| `X-Unity-Key` | 共用的 API Key |
| `X-Probe` | `02750963` |

放在網址參數裡無效。任一個缺少或錯誤都回 401 `invalid_credentials`，回應不會說是哪一個錯。

## 3. 取得遊戲流程

回應範例見 `examples/unity-game-flow.json`：

```json
{
  "revision": 3,
  "nodes": [
    { "id": "start", "type": "start" },
    { "id": "g1", "type": "game", "configuration_id": 12 },
    { "id": "c1", "type": "choice", "prompt": "接下來想玩哪一個？",
      "options": [ { "id": "a", "label": "再玩一次" }, { "id": "b", "label": "結束" } ] },
    { "id": "g2", "type": "game", "configuration_id": 15 },
    { "id": "end1", "type": "end" },
    { "id": "end2", "type": "end" }
  ],
  "edges": [
    { "source": "start", "target": "g1" },
    { "source": "g1", "target": "c1" },
    { "source": "c1", "option_id": "a", "target": "g2" },
    { "source": "c1", "option_id": "b", "target": "end1" },
    { "source": "g2", "target": "end2" }
  ],
  "configurations": [
    { "configuration_id": 12, "game_type": "memory_match", "revision": 4 },
    { "configuration_id": 15, "game_type": "memory_match", "revision": 1 }
  ]
}
```

| 欄位 | 說明 |
|---|---|
| `revision` | 流程的修訂版號，老師每次儲存流程就加一。 |
| `nodes` | 節點。`type` 是 `start`、`game`、`choice`、`end` 之一。 |
| `edges` | 連線，從 `source` 節點走到 `target` 節點。來源是 `choice` 節點時帶 `option_id`，指出屬於哪個選項。 |
| `configurations` | 流程用到的每一份配置，各列一次，附遊戲類型與修訂版號。 |

伺服器保證流程是一棵樹，Unity 不必再檢查：

- 恰好一個 `start` 節點，至少一個 `game` 節點，最多 50 個節點。
- `start` 與 `game` 節點各有恰好一條往後的連線。
- `choice` 節點至少兩個選項，每個選項恰好一條往後的連線。`prompt`（題目文字）可能是空字串；較早存下的流程也可能沒有這個欄位，兩種都當作沒有題目。
- `end` 節點沒有往後的連線。每條路徑都走到 `end`。
- 除了 `start`，每個節點恰好有一條連入的連線，所以沒有迴圈，也沒有兩條路匯合。
- 每個 `game` 節點的 `configuration_id` 都屬於這位學生。同一份配置可以被多個節點使用。

走流程的方式：從 `start` 沿連線前進；到 `game` 節點就執行那份配置的遊戲，過關後走下一條連線；到 `choice` 節點顯示 `prompt` 與各選項的 `label`，學生選了之後走 `option_id` 相同的那條連線；到 `end` 結束。

## 4. 取得遊戲配置

對 `configurations` 裡的每個 `configuration_id` 各呼叫一次。回應範例（MemoryMatch，素材只列一個）：

```json
{
  "configuration_id": 12,
  "game_type": "memory_match",
  "schema_version": 3,
  "revision": 4,
  "opening_dialogue": [
    { "speaker": "teacher", "text": "我們來玩翻牌遊戲。" },
    { "speaker": "teacher", "text": "先記住每張牌的位置。" }
  ],
  "ending_dialogue": [{ "speaker": "teacher", "text": "你全部找到了。" }],
  "settings": {
    "memory_seconds": 10,
    "pair_material_ids": [101, 102, 103, 104],
    "distractor_material_ids": [105, 106, 107, 108, 109]
  },
  "materials": [
    { "material_id": 101, "type": "image", "name": "蘋果",
      "url": "https://bucket.example/materials/3f2a.png?X-Amz-Signature=abc",
      "size_bytes": 184320, "tag_id": 2, "tag_name": "水果類" }
  ]
}
```

| 欄位 | 說明 |
|---|---|
| `game_type` | 決定 `settings` 的形狀，見下表。 |
| `schema_version` | `settings` 的格式版本。MemoryMatch 現在儲存的是 3，較早存下的是 1 或 2；MarketShopping 都是 2；其他遊戲都是 1。 |
| `revision` | 這份配置的修訂版號，老師每次儲存就加一。 |
| `opening_dialogue`、`ending_dialogue` | 開場與結尾對話，各是一串依序播放的句子，最多 20 句。每一句是 `{ "speaker", "text" }`：`speaker` 是說這一句的人：`teacher`（老師）、`father`（爸爸）或 `mother`（媽媽），前後兩句可以是同一位；`text` 是句子。較早存下的句子，`speaker` 可能是 `student`（學生），現在已經不能再這樣儲存。現在儲存的配置至少一句；較早存下的配置可能是空陣列，遇到空陣列就跳過。 |
| `settings` | 這款遊戲的設定，裡面以 `material_id` 引用素材。 |
| `materials` | `settings` 引用到的每個素材，各列一次。 |

五款遊戲的 `settings`：

| `game_type` | Schema | 範例 | 素材類型 |
|---|---|---|---|
| `memory_match` | `schemas/memory-match.schema.json` | `examples/unity-game-configuration-memory-match.json` | `image` |
| `pair_vacuum` | `schemas/pair-vacuum.schema.json` | `examples/unity-game-configuration-pair-vacuum.json` | `model` |
| `sort_arena` | `schemas/sort-arena.schema.json` | `examples/unity-game-configuration-sort-arena.json` | `model` |
| `decision_parkour` | `schemas/decision-parkour.schema.json` | `examples/unity-game-configuration-decision-parkour.json` | `model` |
| `market_shopping` | `schemas/market-shopping.schema.json` | `examples/unity-game-configuration-market-shopping.json` | `model` |

MemoryMatch 有三個版本，請依 `schema_version` 處理：

- 版本 3：`pair_material_ids` 是四張正確圖片，同一個種類；`distractor_material_ids` 是五張干擾圖片，種類都和正確圖片不同。合計九張牌，排成 3×3。Schema 與範例描述的是這個版本。
- 版本 2：和版本 3 相同，只是干擾圖片是四張，合計八張牌。
- 版本 1：兩個欄位各是三張圖片，沒有種類規則。

版本 1 與版本 2 的配置不會被改寫，照存下時的樣子提供；老師重新儲存後才會變成版本 3。

MarketShopping 只有版本 2：插槽沒有 `stock`，商品拿不完；條件只有 `category_subtotal` 與 `total_amount` 兩種金額，沒有 `material_id`。版本 1 的配置在伺服器更新時都已改寫成版本 2，不會再出現。較早存下的購物清單可能超過 20 項。

每個欄位的意思寫在各 Schema 的 `description`。

### 素材

| 欄位 | 說明 |
|---|---|
| `material_id` | `settings` 用它引用素材。 |
| `type` | `image`（PNG 或 JPEG）或 `model`（GLB）。 |
| `name` | 老師取的名稱。 |
| `url` | 下載網址，**核發後 1 小時失效**。直接 GET，不要帶 `X-Unity-Key` 與 `X-Probe`。 |
| `size_bytes` | 檔案大小，可用來顯示下載進度或檢查下載是否完整。 |
| `tag_id`、`tag_name` | 素材的種類。`tag_id` 不會變，`tag_name` 在老師改名後跟著變。MarketShopping 的分類條件以 `tag_id` 為準。 |

下載網址會過期，所以不要把網址存起來下次用；要存就存下載好的檔案。過期後重新呼叫這支 API 就會拿到新的網址。

## 5. 建議的載入順序

1. 取得遊戲流程。
2. 對 `configurations` 裡的每個 `configuration_id` 取得配置。
3. 核對每份配置回應的 `revision` 與流程 `configurations` 列的相同。不同表示老師正在修改，從第 1 步重來，不要混用不同版本的資料。
4. 下載所有配置的所有素材。
5. 全部成功後才開始訓練。之後整場訓練只用已經載入的資料，不再呼叫 API；老師在訓練中修改或刪除資料不影響當次訓練。

任何一步失敗都不要開始訓練，顯示錯誤與「重新載入」。

## 6. 錯誤

錯誤回應的本體一律是 `{ "code": "...", "message": "..." }`。請依 `code` 判斷，`message` 是給人看的中文說明。

| 狀態 | `code` | 意思 | 建議處理 |
|---|---|---|---|
| 401 | `invalid_credentials` | Key 或 Probe 錯誤，或伺服器沒有設定 Key | 這是設定問題，重試沒有用，請聯絡專案負責人 |
| 404 | `student_not_found` | 沒有這個學生代碼 | 請使用者檢查輸入的代碼 |
| 404 | `game_flow_not_found` | 這位學生還沒有遊戲流程 | 請老師先在網站上建立流程 |
| 404 | `configuration_not_found` | 配置不存在，或不屬於這位學生 | 流程剛被修改，從取得遊戲流程重來 |
| 429 | `rate_limited` | 請求太頻繁 | 等回應標頭 `Retry-After` 的秒數後再試 |

伺服器依序檢查速率、憑證、學生代碼，所以憑證錯誤時不會知道學生代碼是否存在。

速率限制（暫定）：同一個對外 IP 加同一個學生代碼每分鐘 120 次，同一個對外 IP 每分鐘 3000 次。每分鐘整點歸零。

## 7. C# 範例

這段只示範請求與錯誤的形狀，沒有在 Unity 裡編譯或執行過。`settings` 的形狀隨 `game_type` 而不同，內建的 `JsonUtility` 處理不了，建議用 Newtonsoft Json（`com.unity.nuget.newtonsoft-json`）。

```csharp
using System.Collections;
using Newtonsoft.Json.Linq;
using UnityEngine.Networking;

public class LessonApi
{
    readonly string baseUrl;   // 由專案負責人提供
    readonly string apiKey;    // 由專案負責人提供，不要提交到版本控制

    public LessonApi(string baseUrl, string apiKey)
    {
        this.baseUrl = baseUrl;
        this.apiKey = apiKey;
    }

    public IEnumerator GetGameFlow(string studentCode, System.Action<JObject> onOk, System.Action<string, long> onError)
    {
        return Get($"/api/unity/students/{studentCode}/game-flow", onOk, onError);
    }

    public IEnumerator GetGameConfiguration(string studentCode, long configurationId, System.Action<JObject> onOk, System.Action<string, long> onError)
    {
        return Get($"/api/unity/students/{studentCode}/game-configurations/{configurationId}", onOk, onError);
    }

    IEnumerator Get(string path, System.Action<JObject> onOk, System.Action<string, long> onError)
    {
        using (var request = UnityWebRequest.Get(baseUrl + path))
        {
            request.SetRequestHeader("X-Unity-Key", apiKey);
            request.SetRequestHeader("X-Probe", "02750963");
            yield return request.SendWebRequest();

            if (request.result == UnityWebRequest.Result.Success)
            {
                onOk(JObject.Parse(request.downloadHandler.text));
            }
            else if (request.result == UnityWebRequest.Result.ProtocolError)
            {
                // 伺服器回了錯誤：本體是 { code, message }
                var code = (string)JObject.Parse(request.downloadHandler.text)["code"];
                onError(code, request.responseCode);
            }
            else
            {
                // 沒有連上伺服器
                onError("network_error", 0);
            }
        }
    }
}
```

下載素材時直接 `UnityWebRequest.Get(material.url)`，不加上面兩個標頭。

## 8. 還沒定案的事

以下數值是暫定的，等 Unity 端回覆後更新，清單見 `asset-spec.md` 的「請 Unity 端回覆」：

- MemoryMatch 的記憶時間範圍、DecisionParkour 的速度單位與範圍：目前只保證是正數。
- MarketShopping 的 Slot ID：目前是 `陳列區代號-流水號`（例如 `shelf-1`），共 39 個插槽。
- 下載網址的效期（1 小時）與速率限制。
