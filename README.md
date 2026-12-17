# 股票財務儀表板 PWA

把原本 Google Apps Script 的「股票財務儀表板」打包成 PWA：前端（介面）放在 GitHub Pages 取得固定連結，可加入手機主畫面；後端仍是原來的 Apps Script + Google 試算表，交易資料不進 GitHub。

## 架構

```
手機 / 電腦瀏覽器
  │  開啟固定連結（PWA，可安裝到主畫面）
  ▼
GitHub Pages（公開 repo，只放程式碼）
  index.html + api.js + sw.js + manifest.webmanifest + icon.svg
  │  api.js 提供 google.script.run 相容層，
  │  以 POST { token, action, args } 呼叫後端
  ▼
Google Apps Script Web App（apps-script/Code.gs 的 doPost）
  │  驗證 token → 白名單 action → 呼叫原有函式
  ▼
Google 試算表（交易紀錄 / 系統設定 / 期貨筆記）
```

- 原介面與功能邏輯不變：`index.html` 由原 `Index.html` 衍生，只移除了 `<base target="_top">`、加上 PWA 的 manifest／圖示／meta，並在主程式前載入 `api.js`。
- `api.js` 把原本的 `google.script.run.withSuccessHandler(...).函式名(...)` 呼叫轉成對 Apps Script Web App 的 POST 請求，並注入右上角「連線設定」按鈕。
- `apps-script/Index.html` 是原介面逐字保留版，Apps Script 直接開啟 Web App 網址時仍可使用原介面。
- Service Worker（`sw.js`）只快取程式本身（app shell）與 CDN 檔案，**不快取任何交易資料**；所有資料請求都是 POST，即時向後端取得。

## 部署步驟

### 1. 更新 Apps Script 後端

1. 開啟原試算表 →「擴充功能 → Apps Script」。
2. 把 `apps-script/Code.gs` 的內容貼上取代原 `Code.gs`（原有函式全部保留，只新增了 `doPost` JSON API 與 `doGet` 的 ping 健康檢查）。
3. `Index.html` 不需更動（repo 內的 `apps-script/Index.html` 與原版相同，僅供版控對照）。
4. 若原專案已有 `appsscript.json`，請先比對再合併，不要直接覆蓋；repo 內的 `apps-script/appsscript.json` 設定為時區 `Asia/Taipei`、Web App 執行身分 `USER_DEPLOYING`（我）、存取權 `ANYONE`（任何人），並包含試算表與外部請求（抓 Yahoo 股價）所需的 OAuth 範圍。
5. 設定 API Token：
   - Apps Script 編輯器左側「專案設定（齒輪）」→「指令碼屬性」→ 新增屬性：
     - 屬性：`API_TOKEN`
     - 值：一組長隨機字串（建議 32 字元以上，英數混合；可用密碼產生器產生）。
   - **未設定 `API_TOKEN` 時 API 一律拒絕所有請求**（fail closed），這是刻意的安全設計。
6. 部署 Web App：「部署 → 新增部署作業 → 網頁應用程式」：
   - 執行身分：**我**（部署者本人）
   - 存取權：**任何人**
   - 部署後複製結尾為 `/exec` 的網址。
   - 之後每次改 `Code.gs`，都要「管理部署作業 → 編輯 → 版本選『新版本』→ 部署」，`/exec` 網址才會更新到新程式碼（網址本身不變）。
7. （可選）健康檢查：在瀏覽器開啟 `<你的 /exec 網址>?action=ping`，應回傳 `{"ok":true,"result":"pong"}`。

### 2. 啟用 GitHub Pages

把本目錄推上 GitHub repo 後，二選一：

- **方式 A（建議）GitHub Actions**：repo → Settings → Pages → Build and deployment → Source 選 **GitHub Actions**。之後每次 push 到 `main`，`.github/workflows/pages.yml` 會自動產生 `icon-192.png`／`icon-512.png` 並部署。固定連結形式：`https://<你的 GitHub 帳號>.github.io/<repo 名稱>/`
- **方式 B 從 branch 部署**：Settings → Pages → Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾選 `/ (root)`。注意：此方式不會自動產生 PNG 圖示，PWA 安裝圖示會以 `icon.svg` 為主，部分瀏覽器安裝提示可能不完整；建議用方式 A。

> GitHub Free 帳號的 Pages 需要公開 repo。公開的是「程式碼」，不是你的交易資料（見下方安全說明）。

### 3. 首次開啟 PWA 連線設定

1. 用手機或電腦開啟 Pages 固定連結。
2. 第一次開啟會跳出「連線設定」，填入：
   - **Web App 網址**：步驟 1 複製的 `/exec` 網址。
   - **API Token**：步驟 1 設定的 `API_TOKEN` 值。
3. 按「儲存」後頁面會重新整理並載入資料。這兩項只存在該裝置瀏覽器的 `localStorage`，每台裝置要各設定一次。
4. 之後要改設定，點右上角「連線設定」即可；「清除設定」會移除該裝置儲存的網址與 token。
5. 手機安裝：瀏覽器選單「加入主畫面／安裝應用程式」即可像 App 一樣開啟。

## 安全說明

- **repo 只放程式碼**：本 repo 不含任何交易資料、試算表 ID、Web App 網址或 token；請勿把這些寫進程式碼或 commit 進 repo。
- **交易資料留在 Google 試算表**，只有通過 token 驗證的 API 請求能讀寫；`doPost` 只允許白名單內的函式（儀表板、明細、期貨筆記、卡片排序、即時股價、交易新增／修改／刪除），寫入類操作另有 LockService 保護避免併發覆蓋。
- **試算表分享請改為「限制」**：不要用「知道連結的任何人」分享試算表；Apps Script 以部署者身分執行，不需要公開試算表也能運作。
- **token 等同密碼**：知道 Web App 網址 + token 的人就能讀寫你的交易紀錄。不要把 token 貼到公開地方；每台裝置只在自己的瀏覽器輸入。
- **更換 token**：Apps Script「專案設定 → 指令碼屬性」改 `API_TOKEN` 的值（不需重新部署），再到每台裝置的「連線設定」輸入新 token 儲存即可；舊 token 立即失效。
- Web App 存取權設「任何人」是為了讓 PWA 能呼叫 API，真正的門禁是 token；未帶正確 token 的請求一律回 `unauthorized`。

## 本機預覽

在本目錄執行：

```bash
python3 -m http.server 8000
```

然後開啟 `http://localhost:8000/`。本機預覽一樣需要先完成「連線設定」（填入正式的 `/exec` 網址與 token）才能載入資料；Service Worker 在 `localhost` 也會註冊，方便測試離線開啟介面。

## 檔案說明

| 檔案 | 說明 |
| --- | --- |
| `index.html` | PWA 前端（原介面 + PWA meta + 載入 `api.js`） |
| `api.js` | `google.script.run` 相容層、連線設定對話框、Service Worker 註冊 |
| `sw.js` | Service Worker（快取 app shell，不快取資料） |
| `manifest.webmanifest` / `icon.svg` | PWA 安裝資訊與圖示（PNG 圖示由 Actions 產生） |
| `apps-script/Code.gs` | 後端（原函式 + `doPost` JSON API） |
| `apps-script/Index.html` | 原介面逐字保留版（Apps Script 直接使用） |
| `apps-script/appsscript.json` | Apps Script 專案設定（原專案已有此檔時請比對合併） |
| `.github/workflows/pages.yml` | GitHub Actions 自動部署 Pages |
