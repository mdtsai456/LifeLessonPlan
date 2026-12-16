# 素材規格草稿

這份草稿交給 Unity 端確認。標示「待確認」的項目在 Unity 端回覆前都是暫定值。

Unity 透過 Get Game Configuration 的回應取得素材。每個素材是 `{material_id, type, name, url, size_bytes, tag_id, tag_name}`。`tag_id` 與 `tag_name` 是素材所屬的種類；`tag_id` 不會變，`tag_name` 在老師改名後跟著變。`url` 是 Presigned URL，效期 1 小時，Unity 直接向 Bucket 下載。完整的回應範例在 `examples/`。

## 圖片

`type` 為 `image`。

| 項目 | 規格 |
|---|---|
| 格式 | 含透明像素的圖片為 PNG，其餘為 JPEG。待確認：Unity 兩種都能在執行時載入。 |
| 判斷格式 | 下載回應的 `Content-Type` 為 `image/png` 或 `image/jpeg`，網址路徑的副檔名為 `.png` 或 `.jpg`。 |
| 尺寸 | 長邊最多 2048 像素。長寬比不固定，維持老師上傳時的比例。 |
| 色彩 | sRGB，8 位元。PNG 為 RGBA。 |
| JPEG 品質 | 90。待確認。 |

系統不裁切圖片，也不補成正方形。MemoryMatch 的卡片若需要固定比例，由 Unity 端縮放。

## 3D 模型

`type` 為 `model`。

| 項目 | 規格 |
|---|---|
| 格式 | GLB，`Content-Type` 為 `model/gltf-binary`。 |
| 貼圖 | 內嵌於 GLB，長邊最多 1024 像素。待確認。 |
| 面數 | 最多 20,000 個三角面。待確認。 |
| 檔案大小 | 最多 15 MB。待確認。 |

超出規格的生成結果不會進入素材庫，所以 Unity 收到的模型都符合上表。系統不做減面、縮貼圖、尺寸正規化，也不產生碰撞體。尺寸正規化與碰撞體由 Unity 端處理。

## 請 Unity 端回覆

1. 圖片的 PNG 與 JPEG 雙格式是否可行。
2. 3D 模型的面數、貼圖與檔案大小上限是否合適。
3. MemoryMatch 記憶時間的範圍與單位。
4. DecisionParkour 前進速度的單位、範圍與預設值。
5. MarketShopping 的實際 Slot ID、排列方式，以及每個插槽的最大陳列容量。目前暫定 39 個插槽，每個插槽最多 10 件。
6. 預載一次完整流程所需的時間。Presigned URL 的效期依此調整。
7. 訓練裝置是否多台共用同一個對外 IP。速率限制依此調整。
