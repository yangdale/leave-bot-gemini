# 請假與加班問答（純前端）

- 純靜態網站，沒有後台、沒有資料庫、不記錄任何對話。
- 使用者在畫面上輸入自己的 Gemini 金鑰（只存在 sessionStorage，關閉分頁即清除）。
- PDF 在瀏覽器內用 pdf.js 抽字，再直接呼叫 Gemini API。

## 部署
1. 上傳到 GitHub。
2. 在 Vercel 匯入此 repo（自動偵測 Vite，Build 指令 `npm run build`，輸出 `dist`）。
3. 不需要設定任何環境變數。

## 本機執行
`npm install` 後 `npm run dev`。
