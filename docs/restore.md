# 備份與還原

## 備份了什麼

服務每天臺北時間 03:00 之後備份一次到備份 Bucket（環境變數 `BACKUP_BUCKET_*`）：

- `db/YYYY-MM-DD.db`：當天的 SQLite 一致性快照，保留 30 天。
- `materials/`、`thumbnails/`：素材檔案，只複製備份裡還沒有的。素材不會從備份中刪除，這樣任何一天的快照都找得到它引用的檔案。

不在備份範圍：`api/config.toml`（在 repo 裡）與機密值（在 Railway 的環境變數）。

每次執行會在服務的 log 留下一行 JSON，例如 `{"task": "backup", "ok": true, "materials_copied": 4, "snapshots_deleted": 0}`；失敗時 `ok` 為 `false` 並帶 `error`。

## 還原

還原會把資料庫換成指定日期的快照，並補回正式 Bucket 裡缺少的素材檔案。該日期之後的變更會遺失。

1. 在 Railway 把 `web` 服務的啟動指令暫時改成 `sleep infinity` 並部署，讓服務停止寫入資料庫但容器還在。
2. 連進容器：`railway ssh`。
3. 移走現有的資料庫（保留到確認還原成功為止）：

   ```bash
   mv /data/app.db /data/app.db.before-restore
   rm -f /data/app.db-wal /data/app.db-shm
   ```

4. 還原指定日期：

   ```bash
   uv run --no-dev python -m app.tasks restore 2026-12-06
   ```

   指令會印出補回了幾個素材檔案。資料庫檔案已存在時指令會拒絕執行。
5. 把啟動指令改回原樣並部署。啟動時會自動套用快照之後才加入的 Migration。
6. 登入確認：學生、配置與流程都在，素材庫的縮圖顯示正常，任選一份配置呼叫 Unity API 並下載一個素材網址。
7. 確認無誤後刪除 `/data/app.db.before-restore`。

需要立刻多備份一次時（例如還原演練之前），在容器內執行 `uv run --no-dev python -m app.tasks backup`。
