# Coach Bear's Baseball Arcade (`oikid-baseball`)

OiKID 課後個人化英語棒球複習系統（專為 5 歲大班孩子設計的 iPad 互動網頁版）。

## 本機預覽方式

```bash
cd /home/antigravity/oikid-baseball
python3 -m http.server 8080
# 於瀏覽器開啟 http://127.0.0.1:8080/
```

## 執行自動化回歸測試

```bash
# 1. 核心引擎單元與回歸測試（題序、略過、獎卡規則、句型辨識、去重、舊資料遷移、隱私檢查）
node --test tests/engine.test.mjs

# 2. 無頭 Chromium E2E、多解析度（1024x768 / 1180x820 / 768x1024）與畫面截圖驗收
python3 tests/e2e_playwright.py
```

## 隱私與資料備份

- 本公開專案**不含任何孩子個人資料、真實課堂回放時間點或私人分析**。
- 家長可於「家長控制台（長按右上角 🔒 家長 3 秒）」使用「匯入本機私人分析 / 備份 JSON」將私人備份匯入該裝置瀏覽器 `localStorage`（純靜態網站換裝置不會自動同步）。
- 本系統不錄音存檔，且不保存自我介紹題之語音逐字稿。
