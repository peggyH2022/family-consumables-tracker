# family-consumables-tracker
Zero-cost family consumables inventory &amp; budget tracker using Google Sheets, Apps Script &amp; Gemini AI

<img width="300" alt="手機操作介面截圖_快速登記" src="https://github.com/user-attachments/assets/9a4be93c-11d8-4607-8bed-2b703fa1a206" />

<img width="300" alt="手機操作介面截圖_批次入庫" src="https://github.com/user-attachments/assets/7b4f6c47-df3a-4848-abd2-b7fece05da1b" />

<img width="300" alt="手機操作介面截圖_庫存燈號" src="https://github.com/user-attachments/assets/453381b3-b269-4c67-adec-6440bd8d80cb" />

<img width="300" alt="手機操作介面截圖_最近紀錄" src="https://github.com/user-attachments/assets/ea083ac5-4b60-4d4a-baa2-838b09d469b2" />


🧴 家庭消耗品管理系統（Google 試算表 ＋ 手機網頁 ＋ Gemini AI 批次入庫）
一套完全零月費、免天天記帳、資料 100% 留在自己 Google 雲端的個人／家庭消耗品庫存與預算管理系統。
針對「生活清潔用品、臉部身體保養品、保健食品與飲品」設計，解決網購囤貨族最常碰到的痛點：「以為還有結果沒了」、「特價時不小心重複買太多」、以及**「本品配大小補充包、多入組、換品牌試用很難算庫存」**。
---
✨ 系統特色
免天天記帳（兩點式紀錄法）：只需要在「新購入庫」、「拆封使用」或「用完」時用手機點一下，系統就會自動算出個人真實的日均消耗量與預估剩餘天數（連保健食品吃一天休兩天、或劑量減半都能自動適應）。
三種計量模式分流：
`單線週期`：適合一瓶接一瓶的保養品、洗髮精、保健品，自動計算可用天數。
`多點領用`：適合牙刷（多支交錯）、護唇膏、除濕集水袋（多房間並行），只需記「領用」不用記「用完」。
`純數量預警`：適合季節性或生理期用品（暖暖包、足貼、衛生棉），只依安全庫存亮燈，不被淡旺季干擾。
隨用隨買開關：安全庫存設為 `-1` 即可不亮紅燈，僅統計年度花費與消耗量。
品類與規格兩層架構：支援「同品類換不同品牌試用」（如換不同牌足貼或防曬）與「多入組自動換算」（買 1 組 3 入自動入庫 3 支）。
手機專屬網頁 ＋ AI 貼明細/拍收據批次入庫：可加到手機桌面當 App 用；買了一大箱網購（Amazon JP、藥妝、蝦皮）或拍日本實體收據，可呼叫免費額度的 Gemini API 自動辨識品名、換算匯率與分攤台幣金額，一鍵批次入庫。
---
🚀 3 步驟快速啟用教學
步驟 1：複製範本到自己的 Google 雲端
打開公開範本試算表：https://docs.google.com/spreadsheets/d/1gfzLP6qc-B-Ym01aemG_KvvBgceLEEwlHilQgDcybA0/edit?usp=sharing
點選左上角 「檔案」→「建立副本」，儲存到你自己的 Google 雲端硬碟。
在「品類總覽」、「商品規格」清空示範資料並填入自己的品項，並在「紀錄」分頁用 `初始盤點` 填入目前未拆封的庫存件數。
步驟 2：部署手機專用網頁（約 2 分鐘）
在你自己的試算表副本上方點選 「擴充功能」→「Apps Script」。
確認左側有 `Code.gs` 與 `Index.html`（若複製副本未帶入，請從本專案複製貼上）。
> 💡 程式碼最上方已包含 `/** @OnlyCurrentDoc */` 且不依賴外部連線權限，可避免個人 `@gmail.com` 帳號觸發 `This app is blocked` 封鎖。
點選右上角 「部署」→「新增部署作業」：
左側齒輪「選取類型」選擇 「網頁應用程式」
「執行身分」選 我
「誰可以存取」選 僅限我自己
複製產出的網頁網址，在手機瀏覽器（iPhone 用 Safari / Android 用 Chrome）打開並點選 「加入主畫面」，即可像 App 一樣使用。
步驟 3：（選用）啟用 AI 訂單／收據批次入庫
前往 Google AI Studio 免費申請一組 Gemini API Key（不需綁定信用卡）。
打開手機網頁的 「📋 批次入庫」 分頁 → 點右上方 「🔑 設定 API Key」 貼上並儲存（金鑰僅存於你自己的試算表後端）。
之後只要貼上訂單明細或上傳收據照片，就能一鍵解析並批次入庫！（系統內建自動偵測目前有效的免費 Gemini 模型，免擔心模型改版失效。）
