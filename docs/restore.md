# 備份與還原

## 備份了什麼

服務每天臺北時間 03:00 之後備份一次到備份 Bucket（環境變數 `BACKUP_BUCKET_*`）：

- `db/YYYY-MM-DD.db`：當天的 SQLite 一致性快照，保留 30 天。
- `materials/`、`thumbnails/`：素材檔案，只複製備份裡還沒有的。素材不會從備份中刪除，這樣任何一天的快照都找得到它引用的檔案。

不在備份範圍：`api/config.toml`（在 repo 裡）與機密值（在 Railway 的環境變數）。

每次執行會在服務的 log 留下一行 JSON，例如 `{"task": "backup", "ok": true, "materials_copied": 4, "snapshots_deleted": 0}`；失敗時 `ok` 為 `false` 並帶 `error`。

## 還原

還原會把資料庫換成指定日期的快照，並補回正式 Bucket 裡缺少的素材檔案。該日期之後的變更會遺失。不需要連進容器。

1. 在 Railway 的 `web` 服務加一個環境變數，值是要還原的日期，然後部署：

   ```
   RESTORE_SNAPSHOT=2026-12-06
   ```

2. 容器啟動時，在伺服器開始之前：
   - 先把快照下載到旁邊。備份裡沒有這一天的快照時，啟動會失敗，原本的資料庫不會被動到；改成正確的日期或拿掉變數再部署即可。
   - 把原本的資料庫改名為 `/data/app.db.before-restore`（連同它的 `-wal`、`-shm`）保留下來。
   - 換上快照，補回缺少的素材檔案，並留下記號檔 `/data/app.db.restored-2026-12-06`。
   - 接著照常套用快照之後才加入的 Migration 並啟動。

   部署的 log 會有一行 `{"task": "restore", "snapshot": "2026-12-06", "restored": 1, "materials_copied": 0}`。
3. 登入確認：學生、配置與流程都在，素材庫的縮圖顯示正常，任選一份配置呼叫 Unity API 並下載一個素材網址。
4. 確認無誤後拿掉 `RESTORE_SNAPSHOT`。

同一個日期只會還原一次：有記號檔時，容器重新啟動不會再還原，還原之後寫入的資料不會被蓋掉（log 會是 `"restored": 0`）。要再還原同一天，或要清掉 `app.db.before-restore`，用 `railway ssh` 進容器刪除對應的檔案。

還原錯了要回到還原前：`railway ssh` 進容器，把 `app.db.before-restore`（與它的 `-wal`、`-shm`）改回原名後重新部署。

需要立刻多備份一次時（例如還原演練之前），重新部署一次即可：服務啟動後，只要已過臺北時間 03:00 就會備份當天的快照。
