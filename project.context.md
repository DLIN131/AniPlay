# AniPlay 專案脈絡（project.context.md）

這份文件記錄 AniPlay 每次改動的**技術細節**、**改了什麼／修了什麼**，以及踩過的坑。
給之後接手（或下一次對話）的人看，避免重複犯錯。

> 維護規則：**每次改動都要更新這份文件**——在「改動紀錄」最上面新增一筆（版本、日期、改了什麼、技術細節、修了什麼），
> 有新的坑就補到「重要技術細節與坑」。這份文件不要寫出資料來源網站的名稱或網域。

---

## 1. 專案概覽

動畫播放器，三個版本共用同一個資料來源（網站的公開 JSON API，**不需要**過 Cloudflare）。

| 版本 | 位置 | 技術 | Release 檔名 |
|---|---|---|---|
| 手機 | `android/phone` | Kotlin + Jetpack Compose (Material 3)，applicationId `com.aniplay.phone` | `AniPlay.apk` |
| Android TV | `android/tv` | Kotlin + Compose for TV (`tv-material`)，applicationId `com.aniplay.tv` | `AniPlayTV.apk` |
| Windows 桌面 | `desktop` | Electron 33 + hls.js 1.6.13，純 HTML/CSS/JS（無框架） | `AniPlay-Windows.zip` |

### Android（`android/`，多模組）
- `core`：手機、電視共用。
  - `net/Api.kt`：API 呼叫與解析（`Anime`、`AnimeDetail`、`Query`…）。API 與圖片主機網域以 **Base64** 存在 `BASE` / `IMG`。
  - `net/Store.kt`：本機資料（SharedPreferences + Compose state list）：收藏、待看清單、觀看紀錄（上限 300）、每集播放進度、搜尋紀錄。
  - `net/Danmaku.kt`：彈幕抓取與解析；`net/ChineseConvert.kt`：繁→簡（搜尋用）。
  - `player/PlayerActivity.kt`：全螢幕播放器（Media3 ExoPlayer，HLS + mp4），觸控與遙控器共用；`player/DanmakuView.kt`：彈幕層。
  - `ui/ViewModels.kt`：Home / Feed（分頁列表）/ Detail / Week / Changelog 的 ViewModel、`Tags`（篩選選項快取）。
  - `util/Updater.kt`：App 內更新、更新紀錄、`checkWhatsNew()`；`App.kt` 內有 `Prefs`。
- 版本：AGP 9.0.1、Kotlin compose plugin 2.2.10、Gradle 9.1.0、Compose BOM 2025.06.00、Media3 1.6.1、Coil 2.7.0、OkHttp 4.12.0。
- 導覽：不用 navigation library，自己維護 `stack: mutableStateListOf<Route>()` + `LocalNav`。

### 桌面（`desktop/`）
- `main.js`：建立視窗、單一實例鎖、呼叫 `net-policy`、`data-store`、`updater`。
- `data-store.js` + `preload.js`（`window.appData`）：收藏、待看、觀看紀錄、播放進度、設定全部存在**程式資料夾**的 `data/aniplay-data.json`（開發時是 `desktop/data/`，gitignore），每天自動備份到 `data/backups/`；頁面用 `kv`（介面同 localStorage）讀寫。
- `net-policy.js`：關閉磁碟快取、刪舊快取、補 CORS 標頭。
- `updater.js` + `preload.js`：程式內更新（IPC：`update:supported` / `update:download` / `update:install`）。
- `src/app.js`：整個前端（hash 路由 `#/home`、`#/browse`、`#/play/<id>/<線路>/<集>`…），`src/style.css`、`src/index.html`。
- `src/t2s.js`：繁→簡對照表（由 OpenCC `TSCharacters.txt` 產生，Apache-2.0）；Android 版同一份在 `core/src/main/assets/t2s.txt`。
- `src/version.js`：`window.APP_VERSION`，CI 寫入 run_number；本機開發是 0（不檢查更新）。
- `pack.js`：打包腳本（**一定要用這個打包**，見坑 #1）。
- `devserver.js`：在瀏覽器預覽桌面版介面（`node desktop/devserver.js` → `http://localhost:5577/src/index.html`）。

### 建置、發布
- GitHub：`DLIN131/AniPlay`（public）。`.github/workflows/release.yml`：push 到 `main` → android job（ubuntu）+ desktop job（windows-latest, Node 20）→ release `v1.0.<run_number>`，附三個檔案。`**.md` 在 `paths-ignore`，只改文件不會發版。
- 固定下載網址：`https://github.com/DLIN131/AniPlay/releases/latest/download/<檔名>`。
- 簽章：`android/keystore/`（gitignore，alias `aniplay`）+ GitHub Secrets（`KEYSTORE_BASE64`、`SIGNING_*`）。弄丟 keystore 就無法覆蓋安裝。
- commit message＝Release 說明＝App 內「更新紀錄」內容 → 用**繁體中文、給使用者看的寫法**，最後一行 Co-Authored-By 會被 App 濾掉。
- 本機桌面版：打包到 `desktop/dist/AniPlay-win32-x64`（使用者直接從這裡執行）。版本號要和 GitHub 最新版一致（`APP_VERSION=1.0.N` + `src/version.js` 設成 N，打包完 `git checkout src/version.js`），不然一開就會提示更新。

### 資料來源 API（`/api.php/` 底下）
- `Vod/get_list`：`offset`、`limit`、`orderby`（只能 `hits|up|pubdate|hits_week|hits_month|hits_day|score`）、`type_id`（2 日番、21 劇場版、3 美番、20 真人、24 BD 副音軌、26 演唱會）、`vod_name`、`vod_class`、`vod_year`、`vod_area`（＝季度月份：一月／四月／七月／十月）、`vod_version`…
- `Vod/get_detail?vod_id=`：`vod_play_from`＝`cht$$$chs`，`vod_play_url`＝`01$網址#02$網址$$$…`；網址可能是 m3u8 **或 mp4**。
- `App2/weekList`（week 1＝週一）、`App2/bannerList`、`Vod/getAllTagOption`。
- 相關作品：`get_detail` 的 `vod_rel_vod`＝網站維護的同系列 id 清單（逗號分隔、含自己，可能有已下架的 id），`type_id` 2／21 分 TV／劇場版。`get_list` 的列表結果**沒有** `type_id`／`vod_version`，但可以用它們篩選；也沒有一次查多個 id 的參數（`ids=` 無效）。`vod_version` 只有 TV番／泡面番／OVA。
- 彈幕：`Scrolling/getScrolling`（POST multipart `play_url`，站內彈幕）、`Scrolling/getVodOutScrolling`（回傳外部彙整彈幕 XML 網址，B 站 `<d p="時間,模式,字號,顏色,…">` 格式；沒給時由 `…/playlist.m3u8` 推成 `….xml`）。
- 回應 `code != 1` 就是錯誤；偶爾會回 HTML 的 System Error（暫時性，重試即可）。
- 列表的 `vod_time` 是數字時間戳，時間表裡的 `vod_time` 才是「更新至03集」字串。標題等文字可能含 `&amp;` 之類的 HTML 跳脫。

---

## 2. 重要技術細節與坑

1. **桌面版打包不能在命令列傳 `--ignore=^/dist`**：Windows 上 `npx` 經過 `cmd.exe`，`^` 是跳脫字元會被吃掉，變成 `/dist`，連 `node_modules/hls.js/dist` 都被排除 → m3u8 全部播不了（v1.0.1～v1.0.4 都中招）。現在用 `pack.js`（排除規則寫在程式裡，打包完會檢查 `hls.min.js` 有沒有在 asar 裡）。Git Bash 另外還會把 `/dist` 轉成 Windows 路徑（`MSYS_NO_PATHCONV=1` 可關）。
2. **Electron 磁碟快取**：Chromium 會把看過的影片片段都存進 `userData/Cache`（看幾集就 300 MB）。`disk-cache-size` 開關、在 `webRequest.onHeadersReceived` 加 `Cache-Control: no-store` **都沒用**（快取在改標頭之前就寫了）。有效的是 `app.commandLine.appendSwitch('disable-http-cache')`（要在 ready 前）。
3. **桌面版程式內更新**（`updater.js`）：
   - 必須用 `require('original-fs')`：Electron 的 `fs` 會把解壓出來的 `app.asar` 當資料夾，刪不掉（ENOTEMPTY）還鎖住（EBUSY）。
   - 覆蓋檔案的腳本要在程式結束後跑：detached 的 `cmd /c start "" /min powershell -File update.ps1`（`windowsVerbatimArguments`）。非 detached 子程序會被 libuv 的 job object 跟著父程序關掉；detached 又沒有主控台，PowerShell 直接結束、`tasklist | find` 會卡死，所以要靠 `start` 開新主控台。
   - 背景執行的 cmd 用系統字碼頁（Big5）讀批次檔 → 路徑有中文會亂碼。腳本只放英數字，路徑全部用環境變數（`AP_SRC`、`AP_DST`、`AP_EXE`、`AP_PID`、`AP_LOG`）傳。
   - 每次更新用 `%TEMP%/AniPlay-update/<時間戳>` 新資料夾；清理時跳過正在用的和 10 分鐘內的。
   - PowerShell 錯誤訊息要設 `[Console]::OutputEncoding=UTF8`，不然是 Big5 亂碼。
4. **全螢幕**：只把 `<video>` 全螢幕，彈幕 canvas 會被蓋掉。桌面版控制列、彈幕、面板都放在 `.video-wrap` 裡。全螢幕的是**整個頁面**（`document.documentElement`），CSS `:root:fullscreen .video-wrap` 用 `position: fixed` 蓋滿畫面——不能直接全螢幕 `.video-wrap`：換集會重建播放頁，被全螢幕的元素一從 DOM 移除就會跳出全螢幕（v1.0.15）。離開播放頁由 `render()` 退出全螢幕。原生控制列不用。
5. **彈幕對齊**：彈幕位置一律由「影片目前時間 − 彈幕時間」算（Android 用 `player.currentPosition`，桌面用 `video.currentTime`），不用自己的計時器；往回拖或跳超過 1 秒就重排，並補上「現在應該在畫面上」的彈幕。
6. **hls.js 記憶體**：預設 `backBufferLength` 是無限，長片越看越吃記憶體 → 設 90 秒。
7. **桌面版 mp4**：有些作品是 mp4，不能丟給 hls.js；網址不是 `.m3u8` 就直接 `video.src`。
8. **Android**：`DanmakuView` 不能有叫 `enabled` 的屬性（和 `View.setEnabled` 撞 JVM 簽章）→ 叫 `showing`。TV 的 Compose `LazyColumn` 裡要有可聚焦元件方向鍵才捲得動（更新紀錄每筆用 `Card(onClick = {})`）。
9. **桌面版 UI 測試**：最好的方式是用 `show: false` 的 Electron 小程式載入 `desktop/src/index.html`（掛上 `net-policy.allowCors()`），用 `webContents.executeJavaScript` 跑測試腳本、印出結果——不會跳出視窗打擾使用者，也不受瀏覽器窗格的網路限制。（影片播放、全螢幕需要真的看得到的視窗才測得了。）
10. **測試桌面打包版**：用 `--remote-debugging-port=9339 --remote-allow-origins=*` 啟動，再用 CDP（WebSocket `Runtime.evaluate`，需要時 `userGesture: true`）操作。視窗被蓋住時 `document.hidden` 為 true，影片不載入、全螢幕卡住。**不要**用 `SetForegroundWindow` 把視窗拉到前面打擾使用者；能用 `show: false` 的小測試就用。
11. **Android 測試**：使用者不用模擬器，只用 Gradle 編譯；手機／電視上的實際行為都還沒在實機驗證過。
12. 改檔時用 node 腳本做字串替換要小心：heredoc 裡的 `\\n` 寫進檔案可能變成真的換行；同名欄位（例如 `Anime.year` 和 `Query.year`）會替換到第一個。
13. **桌面版紀錄不能放 localStorage**：Chromium 的 localStorage（`userData/Local Storage/leveldb`）實際上會在重開程式後掉資料（使用者電腦上看到 `000003.ldb` 和 `000003.log` 同編號、重開後 log 裡的寫入整段沒被讀回來），使用者看到的就是「更新後觀看紀錄、待看清單不見」。現在改存 `data/aniplay-data.json`（見 v1.0.14）。相關：
   - `pack.js` 的 `overwrite: true` 會刪掉整個 `dist/AniPlay-win32-x64`，所以打包前先把 `data` 搬到 `dist/.AniPlay-data-keep`，打包完（成功或失敗）再搬回去；`/data` 也排除在打包內容外。
   - 程式內更新的 robocopy 只覆蓋新版有的檔案（沒有 `/MIR`、`/PURGE`），`data` 不會被動到——**以後不能改成鏡像複製**。
   - 測試要用自己的 userData 和資料夾（`app.setPath('userData', …)`、把 `data-store.js` 複製到暫存資料夾讓 `__dirname` 指過去），不要碰使用者的 `%APPDATA%/AniPlay`；以前的測試共用使用者的 userData，可能也蓋掉過使用者的紀錄。
   - 測試 harness 要加 `app.on('window-all-closed', () => {})`，不然關掉最後一個視窗程式就結束，後面的步驟卡住。
   - 要測全螢幕就用 `webPreferences: { offscreen: true }` 的視窗：HTML 全螢幕可以用、視窗不會出現在螢幕上；`executeJavaScript(code, true)` 帶使用者手勢。
14. **Kotlin 編譯坑（雲端同步時遇到）**：`LinkedHashMap.forEach { (k, v) -> }` 放在 `JSONObject().apply {}` 裡會跟 Java 的 `forEach(BiConsumer)` 撞成 ambiguous → 用 `for ((k, v) in map)`。`object` 裡 `var user by mutableStateOf(...)` 又寫了 `private fun setUser(...)` → JVM 簽章衝突（屬性 setter 也叫 `setUser`），改名 `saveUser`。Git Bash 的 heredoc 內容有時會被當成命令解析失敗（`unexpected EOF while looking for matching '`），改用 Write 工具寫腳本檔，或用不常見的結束標記（`XEOF`）。
15. **API 快取與「要最新資料」的地方**：`api()`／`Api.get()` 有 3 分鐘快取。需要最新資料的（追番檢查）要傳 `fresh`；以後新增「重新整理」按鈕之類的也要傳，不然 3 分鐘內按了沒用。

---

## 3. 改動紀錄（新的在上面）

### v1.0.22（2026-12-04）追番有新集提醒、API 自動重試與快取、播放失敗自動重連、Android 音訊焦點（三版）
- **追番有新集**：觀看紀錄裡「看完最後一集」（`finished`）的連載，網站之後出了新集，就回到首頁「繼續觀看」**最前面**並標「N 集新的」；作品頁按鈕變成「看新的一集：第 11 集」（直接播 `episode + 1`）；觀看紀錄顯示「已看完・有 N 集新的」。播了新集（`addHistory` 寫新的一筆，沒有 `finished`）就恢復一般的「看到第 X 集」。
  - 檢查：首頁每次出現時呼叫，**30 分鐘內查過就不查**。候選＝`finished && !dismissed` 而且（在本季時間表 `weekList` 上，或當時的角標含「更新」），最多最近 30 部、同時 4 個請求，`fresh` 重抓作品資料比對**同一條線路**的集數。打開作品頁時也會順便更新（`noteEpisodes`）。
  - 存法：`new_eps` = `{ 作品 id: { s: 線路, n: 集數, last: 最新一集名稱 } }`，只記「集數 > 看完的那集 + 1」的作品；新集數是用 `n - (episode + 1)` **即時算**的，所以播了新集、再看完、換線路都不用另外清。**只存本機、不同步**（每台各自檢查；同步的 `finished` 從別台來也照樣能算）。被擠出觀看紀錄的作品順便清掉。
  - 桌面：`store.latest()／newEpisodes(x)／continueList()／noteEpisodes(d)`、`checkNewEpisodes()`（同一時間只跑一個）；首頁「繼續觀看」包在 `display: contents` 的 slot 裡，檢查有變化就只重畫這一排。卡片 `status: { cls: 'st-new' }`（漸層標籤＋粉紅外框 `.card.has-new`），點了直接 `#/play/<id>/<線路>/<episode+1>`。`kv` 的 `new_eps` 不在 `cloud.changed` 的清單裡，不會觸發同步。
  - Android：`Store.latest`（`mutableStateMapOf`，SharedPreferences `new_eps`）、`LatestEpisodes`、`newEpisodeCount()／continueLabel()／historyLabel()／noteEpisodes()`；`core/net/NewEpisodes.kt`（`check()`，`AtomicBoolean` 防重入）；`HomeViewModel.checkNewEpisodes()` 在手機／電視首頁的 `LaunchedEffect` 呼叫；`DetailViewModel` 載入後 `Store.noteEpisodes(d)`。手機、電視首頁點卡片還是進作品頁（由作品頁的「看新的一集」播）。
- **API 自動重試**：網站偶爾回 HTML 的 System Error、5xx／429、連線中斷 → 等 0.6 秒、1.5 秒各重試一次。`code != 1`（伺服器明確回的錯誤，例如找不到作品）、HTTP 4xx、Android 的 `UnknownHostException`（沒網路）不重試，直接顯示錯誤。桌面 `fetchInfo()`；Android `Api.fetchWithRetry()`（`RetryableException` 是 `IOException` 子類，最後一次失敗轉成 `ApiException` 給畫面顯示中文）。
- **API 快取**：同一個網址 **3 分鐘內**直接用上次的回應，最多 200 筆（LRU）；`fresh` 參數（`detail(id, { fresh: true })`／`Api.detail(id, fresh = true)`、`week(fresh = true)`）強制重抓，結果一樣放進快取。桌面快取的是 Promise（同時多個相同請求只打一次），失敗的不留，回傳 `structuredClone`；Android 快取回應字串、每次重新 `JSONObject` 解析（JSONObject 可變，不共用）。
  - **修了什麼**：桌面以前的 `detailCache` 是**永久**快取，程式開著好幾天，作品頁的集數、時間表的「本週停更」（10 分鐘重查一次，但拿到的是快取）都不會更新——已拿掉，改用 `api()` 的 3 分鐘快取。
- **播放失敗自動重連**：
  - 桌面：hls.js 致命錯誤 → 網路／其他錯誤自動重連 3 次（等 1.5、3、4.5 秒，**重建 hls 實例**並用 `startPosition` 接回原本的位置；只 `startLoad()` 在播放清單本身載入失敗時接不回來）；`MEDIA_ERROR` 先 `recoverMediaError()`，第二次 `swapAudioCodec()` 再修，第三次算失敗。mp4 看 `video.error.code`（2 網路、4 載入失敗 → 重連；3 解碼 → 直接失敗）。重新載入會把 `playbackRate` 重設成 1，接上後設回來。開始播放（`playing`）就把重連次數歸零。都失敗 → 影片上疊 `.play-error` 面板（全螢幕也看得到）：重試／「改看『簡體中文』」（其他線路有同一集才顯示，`goReplace` 換過去）／返回。離開播放頁（`left`）後不再重連。
  - Android：`onPlayerError` 錯誤碼 < 4000（1xxx 一般、2xxx IO、3xxx 解析；4xxx 以後是解碼、音訊、DRM，重試沒用）自動重連 3 次（`seekTo(原位置)` + `prepare()`）；都失敗跳 AlertDialog：重試／返回換線路。播放器只拿到一條線路的集數，所以是回作品頁換。換集、`onDestroy` 取消重連。
- **Android 音訊焦點**：`ExoPlayer.Builder.setAudioAttributes(USAGE_MEDIA / MOVIE, handleAudioFocus = true)` + `setHandleAudioBecomingNoisy(true)`：來電、其他 App 播音樂時暫停（短暫失去焦點會自己恢復），拔耳機、藍牙斷線時暫停。
- **測試**：桌面用 devserver + Playwright（Chromium，`--autoplay-policy=no-user-gesture-required`），`page.route` 攔截資料來源 API 和影片網址回假資料（ffmpeg 產生的 6 秒 webm），localStorage 放觀看紀錄（devserver 沒有 `window.appData`，`kv` 退回 localStorage）：
  1. 第一個 `get_list` 回 HTML → 自動重試，首頁正常，總共 7 次（6 排＋1 次重試）。
  2. 看完第 10 集、網站有 12 集的作品排在「繼續觀看」第一張、標「2 集新的」「更新到第 12 集」；`new_eps` 正確；沒看完的作品不會被查；觀看紀錄顯示「已看完・有 2 集新的」。
  3. hash 換頁回首頁：`get_list`、`get_detail` 用快取；30 分鐘內不重查追番。
  4. 作品頁「看新的一集：第 11 集」→ `#/play/100/0/10` 有在播；播了之後首頁不再標新集、紀錄變「第 11 集」。
  5. mp4 404：重連提示 1/3～3/3、影片要了 4 次 → 失敗面板「重試／改看『簡體中文』／返回」→ 換線路後正常播放。
  6. mp4 第一次 503 → 重連一次就接上、沒有失敗面板。
  7. m3u8 播放清單壞掉 → hls 重連 3 次 → 失敗面板；按重試面板關掉、有重新要播放清單。截圖確認失敗面板和「N 集新的」卡片。
  - Android：這台沒有 Android SDK（`dl.google.com` 被網路規則擋），靠 `check.yml` 的 CI 編譯；實機沒測過（音訊焦點、重連、新集提醒都要實機確認）。

### v1.0.21（2026-11-28）待看清單、觀看紀錄可以批量加到收藏（三版）
- 在待看清單、觀看紀錄的批量管理裡多一個「加到收藏」：選的作品加到收藏最前面（照清單順序），已經收藏的略過，提示「已加入收藏 N 部（M 部原本就在收藏）」／「選的作品都已經在收藏裡」，加完清掉已選、留在管理模式。原本的待看、紀錄不動。
- 多選時，已經收藏的作品右下角標一顆愛心（電腦版 `.fav-mark`、Android `AnimeCard(favMark = true)`）。
- 電腦版 `store.addFavMany(list)`（觀看紀錄用 `x.anime`，不是畫面上去掉角標的那份）、Android `Store.addFavorites(list)`，都回傳實際加了幾部、會通知雲端同步。手機在多選列加「收藏」按鈕（Toast 提示）；電視加「加到收藏 N 部」按鈕，結果顯示在標題列。
- **測試**：電腦版 `offscreen` Electron：待看選 3 部（其中 1 部已收藏）→ 加 2 部、提示正確、愛心標記、待看清單沒變；觀看紀錄全選加入；再按一次提示「都已經在收藏裡」；收藏頁沒有這個按鈕。Android 只有 CI 編譯。

### v1.0.20（2026-11-28）收藏、待看清單、觀看紀錄批量管理（三版）
- **電腦版**（`pageLocal(kind, manage, note)`）：標題右邊「批量管理」→ 上方出現黏住的工具列（已選幾部、全選／全部取消、移除（N）、完成）。點卡片是勾選不是開作品頁，Shift＋點連選（從上一次點的到這次，全部設成同一個狀態），卡片是 `role=checkbox`、Tab 可聚焦、空白鍵／Enter 勾選。移除前 `confirm`，移除完留在管理模式並在工具列顯示「已移除 N 部」，全部移除就回到空白頁。`store.removeMany(kind, ids)`：觀看紀錄連 `pos_` 進度一起刪。CSS：`.manage-bar`（sticky、毛玻璃）、`.card.selectable .check`（左上圓形勾選，選中時漸層＋外框、封面變暗）、`button.danger`、`button:disabled`。
- **手機**（`MineScreen`）：分頁列右邊「管理」，或**長按作品**進入多選；上方換成多選列（✕、已選 N 部、全選、移除／刪除）＋確認框，返回鍵結束多選；換分頁清掉已選；同步刪掉的作品會自動從已選拿掉（`LaunchedEffect(ids)`）。
- **電視**（`LocalListScreen`）：標題列「批量管理」或長按 OK 進入，OK 勾選；「移除 N 部」要按兩次（第二次顯示「再按一次確定移除」，已選數量變了就重置），返回鍵結束多選。
- 兩個 Android 版的 `AnimeCard` 加 `selected: Boolean?`（null＝不是多選），左上角勾選圈＋粉紅外框＋封面變暗。`Store` 新增 `removeFavorites`／`removeWatchLater`／`removeHistory(ids)`（紀錄連 `pos_`／`posd_` 一起刪），都會通知雲端同步。
- **測試**：電腦版 `offscreen` 靜音 Electron（獨立資料夾）：進入管理、Shift 連選 1～4、點卡片不跳頁、移除後剩下的、全選、完成、觀看紀錄刪除連進度、待看全部移除變空白頁、按取消不刪；截圖確認勾選樣式（勾選動畫 150ms，截圖前要等一下不然看到的是透明的勾）。Android 只有 CI 編譯（`batch-manage` 分支）。

### v1.0.19（2026-11-28）雲端同步（三版，Firebase）
- **Firebase 專案**：`aniplay-fdb5c`（Spark 免費方案），設定在 `desktop/src/sync.js` 的 `FIREBASE` 和 `android/core/.../net/Cloud.kt` 的 `SyncConfig`。設定值清空的話三版都顯示「這個版本還沒設定雲端同步」。在分支 `cloud-sync` 開發（靠 `check.yml` 編譯檢查），squash 合併進 `main` 發版。
- **Firebase 要開的東西**：Authentication 的「電子郵件/密碼」和「匿名」（電視配對用）、Firestore（正式版模式，`asia-east1`），規則貼 repo 根目錄的 `firestore.rules`。apiKey 不是秘密，可以放 public repo；安全靠規則（`users/{uid}` 只有本人、非匿名帳號能讀寫）。
- **不用 Firebase SDK**，三版都直接打 REST：
  - 登入：`identitytoolkit.googleapis.com/v1/accounts:signUp|signInWithPassword|sendOobCode|delete?key=`；換 token：`securetoken.googleapis.com/v1/token`（form：`grant_type=refresh_token`）。
  - 資料：Firestore `projects/<id>/databases/(default)/documents/users/<uid>`，一個文件、欄位 `json`（stringValue，整份同步資料）＋ `at`。寫入帶 `currentDocument.updateTime=`（沒有文件時 `exists=false`）做樂觀鎖，`FAILED_PRECONDITION`／`ALREADY_EXISTS` 就重讀再合併（最多 4 次）。
  - 原因：這台電腦沒有 npm 裝不了 SDK；Android 用 SDK 還要 `google-services.json` 和登記 SHA-1。
- **合併規則**：`desktop/src/sync-core.js` 和 `android/core/.../net/SyncCore.kt` 是同一套，**改一邊要一起改**（Kotlin 有 `src/test/.../SyncCoreTest.kt`，裡面放了一份 JS 寫出來的資料，確認 Kotlin 讀了不會重寫）。
  - 格式：`fav`／`later`／`hist`／`pos` 各是 `{key: 項目}`，每項有 `t`（最後修改，新的贏）、`o`（排序時間）；`del` 是墓碑 `{"分類:key": 時間}`，90 天清掉。觀看紀錄最多 300 部，不在紀錄裡的進度刪掉。`pos` 的 `p`／`d` 是秒（電腦版本來就存「秒/片長」，Android 存毫秒，另外加 `posd_` 存片長）。
  - **本機資料不記時間**：同步時跟「上次同步結果」（shadow）比，沒變的沿用舊 `t`、有變的 `t = now - 在清單裡的位置`、shadow 有本機沒有的記墓碑。所以原本存資料的程式碼都不用改，只要在有變動時通知。標記看完／移除只改 `t` 不改 `o`（不會跳到最前面）。
  - 內容比較用鍵排序後的字串（`stable`），兩個平台寫出來的欄位順序不同也不會一直重傳。內容沒變時整筆沿用 shadow（作品名稱、角標之類的小差異不算修改）。
  - 等網路的時候本機又改了（播放中每 5 秒存進度）→ 不寫回本機，重跑一次。
- **什麼時候同步**：啟動、登入後；收藏／待看／紀錄變動 3 秒後；播放進度最多 30 秒一次；開著時每 2 分鐘拉一次；切回視窗／App 回前景（超過 20 秒沒同步）。電腦版在 `kv.setItem/removeItem` 呼叫 `cloud.changed(key)`；Android 在 `Store` 各個修改函式呼叫 `onChange`，前景判斷用 `registerActivityLifecycleCallbacks`（主畫面、播放器都算）。
- **電腦版**：`sync-core.js`、`sync.js` 在 `app.js` 之前載入（`cloud` 物件只在函式裡用到 `kv`／`store`）。登入資訊和 shadow 存 `data/sync.json`（`data-store.js` 的 `sync:load`／`sync:save`），**不放進 `aniplay-data.json`**，備份檔裡不會有登入憑證；還原備份後下一次同步會把還原的內容當成本機修改推上去。側邊欄「備份與還原」改名「同步與備份」，頁面最上面是雲端同步卡片（登入／註冊／忘記密碼；登入後顯示狀態、立即同步、登出、輸入電視配對碼）。
- **電視配對**：電視匿名登入 → 建 `pairings/<8 碼>`（`owner`＝匿名 uid、`createdAt`）→ 顯示 QR Code（`aniplay://pair?c=碼`，zxing 產生）和配對碼 → 每 2 秒讀一次。手機／電腦用 `PATCH …?currentDocument.exists=true&updateMask.fieldPaths=token&updateMask.fieldPaths=email` 把**自己的 refresh token** 寫進去（規則：只能寫一次、只能加這兩個欄位、15 分鐘內）→ 電視讀到後刪文件、刪匿名帳號、用那個 refresh token 換成同一個帳號。配對碼 10 分鐘換一組，離開頁面會刪掉。字元集去掉 0 O 1 I。
- **手機**：「我的」上方「雲端同步」入口 → `SyncScreen`（Email 登入／註冊、讓電視登入）。`aniplay://pair` 深層連結（`MainActivity` 改 `singleTask`，`onNewIntent` 也收）→ 打開帳號同步頁、跳確認框按「允許」。系統相機能不能直接開自訂 scheme 看手機，不行就手動輸入配對碼。
- **電視**：側邊選單新增「帳號同步」分頁（`tv/SyncScreen.kt`），登出要按兩次。
- **CI**：新增 `.github/workflows/check.yml`，`main` 以外的分支只跑 `:core:testDebugUnitTest :phone:compileDebugKotlin :tv:compileDebugKotlin`，不發版（這台電腦沒有 JDK，靠它檢查 Android）。
- **測試**：`sync-core.js` 單元測試（兩台聯集、刪除同步、沒看到刪除的舊資料不會復活、刪了再加回來、看完不改排序、清紀錄連進度、300 部上限、墓碑過期）。電腦版完整流程用 `protocol.handle('https')` 假的 Firebase（scratchpad `sync/harness.js`，兩個獨立 data 資料夾輪流跑）：密碼太短／錯誤訊息、註冊、另一台登入合併、配對碼寫入＋第二次被拒、刪收藏和移除繼續觀看 3 秒後自動同步、第一台收到、沒變動時不寫入、`aniplay-data.json` 裡沒有 token、登出保留紀錄。Android 只有 CI 編譯＋合併規則單元測試，實機沒測過。

### v1.0.18（2026-11-28）電腦版介面美化（功能不變）
- **改了什麼**：只動外觀，所有功能、快捷鍵、版面結構照舊。
  - 設計代號集中在 `style.css` 的 `:root`：主色粉紅→紫漸層（`--accent-grad`）、深色背景三層（`--bg`／`--surface`／`--surface-2`）、細邊線 `--line`、圓角 `--r-s/m/l`、陰影 `--shadow-1/2`、動態 `--ease`／`--fast`／`--mid`。
  - **emoji 圖示全部換成線條 SVG**（emoji 每台電腦字型不同，⏮⏭🔊 會變成彩色方塊）：側邊欄（`index.html` 內嵌）、播放器控制列、詳情頁按鈕、面板關閉、繼續觀看的 ✕。`app.js` 新增 `ICONS` + `icon(name)`；播放、靜音按鈕用 `dataset.icon` 記住目前圖示，狀態真的改變才換 innerHTML（`timeupdate` 很頻繁）。圖示按鈕都加了 `aria-label`。
  - 側邊欄：漸層 Logo、目前頁面左側漸層指示條、F11 改成 `<kbd>`。標題 h2 前面加漸層短條。卡片：細邊框＋陰影、滑鼠移上去封面上浮＋圖片微放大＋粉紅外框，評分改成深色底金色 ★。輪播：左側漸層讓標題更好讀，目前頁的點變成長條。篩選、選集、線路按鈕：深色底＋細邊框，選中是漸層。詳情頁頭部變成一張帶淡漸層的卡片。播放器：控制面板毛玻璃、進度條漸層＋白色拖曳點。對話框、更新提示毛玻璃背景。深色細捲軸。
  - 無障礙：所有按鈕、連結 `:focus-visible` 有粉紅外框；`prefers-reduced-motion` 時關掉位移、縮放動畫。
  - 順手修：備份頁移除 `.json` 副檔名的正則少了反斜線（v1.0.14 被 heredoc 吃掉，`/.json$/` 碰巧也能用）。
- **注意**：`.chips button` 的背景寫在 `button.on` 後面、權重一樣，所以要另外寫 `.chips button.on`（一開始漏了，線路「繁體中文」選中看不出來）。`.panel .row` 和通用的 `.row`（卡片橫列）同名，面板裡要把 padding／margin／overflow 蓋回來。
- **測試**（`offscreen` + 靜音的 Electron，獨立 userData／data，畫面不會出現在螢幕上）：首頁、分類、時間表、搜尋、詳情、播放、觀看紀錄、備份、更新紀錄改前改後各截一張比對。功能回歸：播放／暫停、靜音圖示切換；全螢幕按鈕顯示「離開」、全螢幕中按下一集仍維持全螢幕；彈幕設定面板開關；返回退出全螢幕；收藏、待看切換（`is-on`）；繼續觀看 ✕ 移除 → 不跳頁、`dismissed: true`。
- **環境**：這台電腦沒有 Node／Python／Java。打包用 `ELECTRON_RUN_AS_NODE=1 ELECTRON_NO_ASAR=1 node_modules/electron/dist/electron.exe pack.js dist`（在 desktop 資料夾）代替 node——**一定要加 `ELECTRON_NO_ASAR=1`**，不然 Electron 的 fs 把舊的 `app.asar` 當資料夾，覆蓋時 `rmdir` 會 ENOTEMPTY 失敗（`data` 有先搬開、失敗也會搬回去）；git 要加 `-c safe.directory=D:/code/another/AniPlay`（資料夾擁有者是舊帳號）。Android 這次沒改（沒有 JDK 無法本機編譯）。

### v1.0.17（2026-11-17）詳情頁「相關作品」、「繼續觀看」可以自己移除（三版）
- **相關作品**：詳情頁選集下面列出同系列作品，分「TV 系列」「OVA・SP」「劇場版」三組，各組依年份、季度排，目前這部標「目前這部」；除了自己沒有其他作品就不顯示。詳情先出來，相關作品之後才載入，失敗就不顯示。
  - 來源 1：用系列名（標題截到第一個空白／：／（／第X季／剧场版／OVA／特别篇之前，轉簡體，至少 2 字）分三次搜尋：`type_id=21`＝劇場版、`type_id=2&vod_version=OVA`＝OVA、`type_id=2`＝TV；只留名字以系列名開頭的。
  - 來源 2：`vod_rel_vod` 裡搜尋沒找到的（例如第一季叫「我的幸福婚姻」、第二季叫「我的幸福婚约」）逐一 `get_detail`，同時 6 個、最多 40 部，只收 type 2／21。
  - TV 類名字符合 `OVA|OAD|SP|特别篇|特別篇|番外|总集篇|總集篇` 的歸到 OVA・SP（「我的幸福婚姻 特别篇」版本欄位是 TV番）。泡麵番歸 TV。
  - 桌面：`related(id, d)`（`relatedCache`）、`seriesName()`、`anime()` 多 `month`、`detail()` 多 `typeId`／`relIds`；`pageDetail()` 的 `.related`。Android：`Api.related()`（`coroutineScope` + `Semaphore(6)`）、`Related`、`Anime.month`、`AnimeDetail.typeId/relIds`、`DetailViewModel.related`；phone `DetailBody(d, related)` 用 `AnimeRow`，TV 用 `AnimeRow(title, …, subtitles)` 加 `offset(-28dp)` 對齊。
- **繼續觀看移除**：觀看紀錄那筆加 `dismissed: true`，首頁只顯示 `!finished && !dismissed`；觀看紀錄頁、播放進度都保留；重新播放任何一集（`addHistory` 寫新的一筆）就會回來。
  - 桌面：卡片滑鼠移上去左上角出現 ✕（`card(…, { onRemove })`，`stopPropagation` 不會開始播放），移除最後一張就整排拿掉。`store.setDismissed()`。
  - 手機：長按卡片 → AlertDialog 確認（`AnimeCard`／`AnimeRow` 多 `onLongClick`，用 `combinedClickable`）；標題「繼續觀看（長按可移除）」。
  - 電視：長按 OK（tv-material `Card(onLongClick)`）→ `RemoveContinueDialog`（預設焦點在「取消」）；標題「繼續觀看（長按 OK 可移除）」。
  - Android `Store.HistoryItem.dismissed`、`Store.setDismissed()`、`Store.continueList()`。
- **測試**：桌面 `offscreen` Electron（獨立 userData／data）：
  - 26377 → TV 系列：我的幸福婚姻（2023 七月）、目前；OVA・SP：特别篇（2026 十月）。
  - 27079 → TV 系列 7 部（第一季～第四季、Part.2、转生史莱姆日记、彩叶草之梦，依年份）；劇場版：红莲之绊篇、目前。
  - 26928 蠟筆小新 → 劇場版 30 部以上，從 2001 排起。27222（沒有相關作品）→ 不顯示。點相關作品卡片 → 進到那部詳情（`#/detail/25381`）。截圖確認版面。
  - 繼續觀看兩部，點一張的 ✕ → 只剩一張、沒有跳到播放頁；資料檔 `dismissed: true`；觀看紀錄頁兩部都在；移除最後一張 → 整排消失；再播 → 回來。
  - Android `:phone:compileDebugKotlin :tv:compileDebugKotlin` 通過（沒有實機測試）。
- **坑**：又踩到坑 #12——node heredoc 的樣板字串把 ``、`s`、`d` 吃掉（`` 變成退格字元）。有反斜線的正則一律用 Edit 工具寫。

### v1.0.16（2026-11-15）最後一集看完就不顯示在「繼續觀看」（三版）
- **改了什麼**：看完最後一集（播到結束，或看到最後 30 秒內離開）的作品，首頁「繼續觀看」不再顯示；觀看紀錄裡保留，副標改成「已看完」。之後重新播放這部的任何一集，又會回到「繼續觀看」。只有一集的劇場版看完也一樣。
- **技術細節**：
  - 觀看紀錄每筆多一個 `finished`（舊紀錄沒有這個欄位＝未看完，所以這次更新前就看完的，要再播一次最後一集到結束才會被隱藏）。`addHistory` 每次開始播都寫一筆新的（沒有 `finished`），所以重看會自動變回未看完。
  - 桌面 `app.js`：`store.setFinished(id, true)` 在播放頁 `save()`（每 5 秒、離開時；`done` 且 `ep === src.episodes.length - 1`）和 `ended`（最後一集）呼叫；首頁 `store.history().filter((x) => !x.finished)`；`watchInfo()` 對 finished 回傳「已看完」。
  - Android `Store.HistoryItem.finished`（JSON 欄位 `finished`）、`Store.setFinished()`（原地 copy，順序不變）；`PlayerActivity.saveProgress()` 和 `STATE_ENDED` 最後一集時標記；phone／TV 首頁過濾，觀看紀錄列表顯示「已看完」。
  - 「最後一集」是指目前這條線路當下的最後一集；連載中的作品看完最新一集也會隱藏，出新集後要從詳情頁或時間表點進去。
- **測試**：桌面 `offscreen` Electron（獨立 userData／data）：作品 A 第 1 集看到 2:00、作品 B 跳到最後一集結尾播完 → B `finished: true`，首頁「繼續觀看」只剩 A，觀看紀錄 B 顯示「已看完」；再播 B 第 1 集 → `finished: false`、回到「繼續觀看」。Android `:phone:compileDebugKotlin :tv:compileDebugKotlin` 通過（沒有實機測試）。
- **坑**：harness 用 `<<'EOF'` 寫的測試碼裡 `/\n+/g` 傳進頁面會變成真的換行，正則語法錯誤、`executeJavaScript` 永遠不回來——用 `split(String.fromCharCode(10))`。

### v1.0.15（2026-11-08）電腦版全螢幕換集不會跳出全螢幕
- **修了什麼**：全螢幕時按下一集／上一集（按鈕、N／P 鍵、選集、看完自動下一集）會跳回一般畫面。原因是換集用 `goReplace` 重建整個播放頁，原本被全螢幕的 `.video-wrap` 被移除，瀏覽器就自動退出全螢幕。Android 換集是在同一個 PlayerActivity 裡 `playEpisode()`，沒有這個問題。
- **技術細節**：
  - `toggleFs()` 改成 `document.documentElement.requestFullscreen()`；`style.css` 的 `.video-wrap:fullscreen` 全部改成 `:root:fullscreen .video-wrap`（`position: fixed; inset: 0; z-index: 901`），`:root:fullscreen body::after` 黑底（z-index 900）蓋住換集載入中的空檔。
  - 退出全螢幕從播放頁 cleanup 移到 `render()`：目標頁不是 `play` 才退出；換集載入失敗也退出（不然只剩黑畫面）。新播放頁建立時 `drawFs()` 依目前狀態畫全螢幕按鈕（換集後不會有 `fullscreenchange`）。
- **測試**（`offscreen: true` 的 Electron 視窗，不會出現在螢幕上；HTML 全螢幕在離屏繪製也能用）：全螢幕後按下一集、再按 N 鍵，`document.fullscreenElement` 一直是 HTML、`.video-wrap` 都是 1920×1080 蓋滿、標題換成第 02、03 集；按 ‹ 返回到詳情頁後退出全螢幕。截圖確認全螢幕第 2 集的影片、彈幕、控制列正常。

### v1.0.14（2026-11-01）電腦版紀錄改存程式資料夾，新增備份與還原
- **修了什麼**：電腦版每次更新後觀看紀錄、待看清單會不見。原因是紀錄存在 Chromium 的 localStorage，重開程式後會掉資料（見坑 #13）。
- **改了什麼**：
  - 收藏、待看、觀看紀錄、播放進度、音量／倍速／彈幕設定全部存到 `AniPlay 資料夾/data/aniplay-data.json`；放不進去（例如裝在 Program Files）才退回 `userData/data`。
  - 第一次開新版時，把舊版 localStorage 的資料搬進檔案（檔案不存在才搬）。
  - 側邊欄新增「💾 備份與還原」（`#/data`）：顯示資料檔位置和筆數、匯出備份（存檔對話框）、從備份檔還原、開啟資料夾、自動備份列表。
  - 每天第一次開程式自動備份到 `data/backups/YYYY-MM-DD.json`，還原前另存 `還原前-日期-時間.json`，總共保留最新 20 份。資料檔壞掉時改名成 `.broken-時間戳`，改讀最新的自動備份。
- **技術細節**：
  - 頁面端 `kv`（`getItem/setItem/removeItem/keys/replace`）：啟動時 `appData.load()`（`ipcRenderer.sendSync`）拿全部資料放記憶體；寫入後 500 ms 合併送 `data:save`；`pagehide` 時 `data:save-now`（同步），排在播放頁 `beforeunload` 存進度之後。沒有 `window.appData`（devserver 用瀏覽器開）時退回 localStorage。
  - 檔案格式 `{ app: 'AniPlay', format: 1, savedAt, data }`：頁面給的是字串，存檔時能 `JSON.parse` 成非字串的就存成物件（備份檔看得懂），解析出字串的保持原字串，讀回來才會完全一樣。先寫 `.tmp` 再 `rename`。
  - 還原：自動備份用檔名（`path.basename` 防止 `../`），其他用選檔對話框；格式不對會說「這不是 AniPlay 的備份檔」。還原後 `kv.replace(map)` 再重新載入頁面。
  - 使用者電腦上的舊紀錄救回：舊 leveldb 的 `000003.ldb`（10/28 的快照）＋ `000003.log`（之後的寫入，自己解析 leveldb log 格式）合併成 `dist/AniPlay-win32-x64/data/aniplay-data.json`，觀看紀錄 7 部。
- **測試**（`show: false` Electron，獨立 userData 和資料夾）：舊 localStorage 資料搬進檔案 ✓；新增紀錄後立刻離開頁面，檔案有寫進去 ✓；清空 localStorage 後重開，紀錄還在 ✓；改壞後從自動備份還原、還原前備份有產生 ✓；`../` 路徑被擋 ✓；截圖確認備份頁面。

### v1.0.13（2026-11-01）修正彈幕多的時候卡頓（三版）
- **修了什麼**：彈幕密集時畫面一頓一頓。原因是每一幀都把畫面上所有彈幕重新畫一次「描邊＋文字」，文字描邊點陣化很貴。
- **技術細節**：
  - 桌面 `danmakuLayer()`：每則彈幕出現時用 `OffscreenCanvas` 畫一次描邊＋文字，`transferToImageBitmap()` 存起來，之後每幀只 `drawImage`（座標對齊實際像素）。小圖在畫的時候才產生，每幀最多 `SPRITES_PER_FRAME = 12` 張，開始播放／拖動時一次要補幾十則才不會卡一下。過期彈幕原地移除（不每幀 `filter` 建新陣列）。
  - 桌面平滑時鐘 `mediaTime()`：`video.currentTime` 是一格一格跳的，播放中用 `performance.now()` 往前推算，每幀往影片時間修正 5%；差超過 0.25 秒（拖動、緩衝）或暫停就直接對齊。
  - Android `DanmakuView`：同樣做法，`Active.bmp` 存預先畫好的 `Bitmap`（ARGB_8888，四周留描邊空間），`drawBitmap` + `bmpPaint.alpha` 控制透明度，每幀最多新畫 12 張。不 recycle Bitmap（硬體加速的 display list 可能還在用）。
- **測試**（桌面，`show: false` Electron 視窗，手動推進 `requestAnimationFrame`；無職轉生第 1 集 5462 則、最密集 8 秒 385 則、1920×1080、顯示範圍全屏）：
  - 純 CPU 繪製（`disable-accelerated-2d-canvas`，每幀 `getImageData` 強制畫完）：播放中 舊 平均 22.3 / p95 38.5 / 最慢 62 ms → 新 3.2 / 5.2 / 18.5 ms；只貼圖 舊 11.5 / 23.3 → 新 1.9 / 2.4 ms；開始播放第一幀 65 → 41 ms。
  - GPU 模式下用 `getImageData` 量到的都是 ~23 ms（新舊一樣），主要是等 GPU 畫完再讀回的同步成本，不能拿來比。
  - 新舊畫出來的像素數相同（145,938 vs 145,973），並截圖確認描邊、顏色、emoji、軌道正常。
- **已知（沒改）**：置頂／置底彈幕和捲動彈幕共用同樣的高度位置，密集時中間會有重疊（舊版就這樣）。
- **坑**：測試共用同一個 userData，前一個測試把 `dm_on` 關掉後，下一個測試沒打開就會畫出空白——測試裡要明確 `layer.update('on', true)`。

### v1.0.12（2026-10-28）電腦版：返回、繼續觀看進度、本週停更
- **改了什麼**（只有電腦版）：
  1. 點進去的畫面上方有「‹ 返回」（捲動時固定在上面）；滑鼠側鍵、Alt+←、Backspace 也能返回。播放器裡換集不留紀錄，返回直接回到進播放器前那頁。
  2. 繼續觀看／觀看紀錄顯示「第 03 集 12:34 / 23:40」＋封面底部進度條；首頁「繼續觀看」點了直接從上次位置播放。
  3. 時間表改名「本季新番時間表」，標出「本週停更」（紅框、紅字、上方列出停更作品、星期按鈕顯示停更數），以及本週已更新／等待更新／已完結／尚未開播。
- **技術細節**：
  - `index.html`：`<main id="scroller">` 裡放 `#backbar`（sticky）和 `#view`；捲動相關（無限載入、回到頂端）都改用 `scroller`。
  - 返回：自己維護 `navStack`（`trackNav()` 在 `render()` 開頭判斷是前進、返回還是 `goReplace()` 取代），`goBack(fallback)` 有上一頁就 `history.back()`。播放器換集用 `location.replace`。
  - 播放進度改存 `"秒數/片長"`（`pos_<id>_<線路>_<集>`），舊格式只有秒數仍相容；`store.posInfo()`、`watchInfo()`；`card(a, sub, { href, progress, status })`。
  - 本週停更：網站時間表**沒有停更欄位**，用作品詳情的 `vod_time`（最後更新）/ `vod_time_add` 推算：`lastSlot(週幾)`＝最近一次播出日 00:00；最後更新 ≥ 播出日 −12 小時＝已更新；沒更新且已過 36 小時＝停更；未滿 36 小時＝等待更新。只判斷備註含「更新至」的每週連載（「10月25日／星期日」這類單次特別篇不算）。約 70 部作品的詳情用 6 條並行抓（`pool()`），結果快取 10 分鐘，抓的過程中逐步更新畫面。
- **修了什麼**：標題裡的數字 HTML 實體（例如 `Let&#039;s Go`）沒有還原；桌面 `unescapeHtml()` 與 Android `Api.unescape()` 都加上 `&#數字;`、`&#x十六進位;`。
- **測試**：瀏覽器窗格這次連不到 API（Failed to fetch），改用 `show: false` 的 Electron 視窗載入 `src/index.html` 跑腳本（`executeJavaScript`），驗證返回流程、滑鼠側鍵、換集後返回、繼續觀看文字與進度、停更統計（當週：已更新 53、停更 10、等待 4、完結 9、未開播 3）。

### v1.0.11（2026-10-24）新增更新紀錄
- **改了什麼**：三版都有「更新紀錄」頁（手機：我的 → 更新紀錄；電視：側邊選單；電腦：側邊欄最下面）；更新後第一次開啟跳出「這次更新了什麼」。
- **技術細節**：
  - 內容直接讀 GitHub Releases API（`/releases?per_page=50`），`cleanNotes` 去掉 `---` 以下的下載資訊和 Co-Authored-By。
  - Android：`Updater.Note`、`fetchChangelog()`、`checkWhatsNew()`（比對 `Prefs.lastSeenVersion`）、`ChangelogViewModel`；phone `Changelog.kt`（`Route.Changelog`、`WhatsNewDialog`），tv `Changelog.kt`（`Tab.Changelog`）。
  - 桌面：`fetchChangelog()`、`pageChangelog()`（`#/changelog`）、`checkWhatsNew()`（`localStorage.last_seen_version`），`.modal` 樣式；側邊欄 active 判斷改成 `.sidebar a[data-tab]`。
  - 第一次裝（沒有上次版本）不跳；從沒有這功能的舊版升上來也不會跳（會被當成第一次）。

### v1.0.10（2026-10-24）分類新增月份篩選
- **改了什麼**：分類頁新增「月份」（一月／四月／七月／十月），可搭配年份；修正標題出現 `&amp;`。
- **技術細節**：`Query.month` → `vod_area`；`Api.months`；桌面 `browseState.month`、`MONTHS`。Kotlin `JSONObject.str()` 與桌面 `str()` 加上 HTML 實體還原（`&amp;` 最後換）。
- 坑：第一次插入 `month` 欄位插到了 `Anime`（第一個 `val year`），已移到 `Query`。

### v1.0.9（2026-10-24）修正電腦版更新解壓縮時找不到更新檔（另一個工作階段）
- **修了什麼**：啟動後 3 秒的暫存清理會刪掉剛開始下載的 `update.zip`；同時開兩份程式會互相清掉暫存。
- **技術細節**：`cleanOld()` 跳過正在用的資料夾和 10 分鐘內建立的；`app.requestSingleInstanceLock()`，第二份會叫出原視窗；下載完檢查檔案大小＝`content-length`；`Expand-Archive` 錯誤訊息改 UTF-8。

### v1.0.8（2026-10-24）修正電腦版更新第二次以後會失敗（另一個工作階段）
- **修了什麼**：更新過一次後，下次更新出現「directory not empty」。
- **技術細節**：`updater.js` 改用 `original-fs`；每次更新用新的時間戳資料夾。

### v1.0.7（2026-10-23）電腦版不再越用越占空間
- **改了什麼**：影片不存硬碟快取；開啟時刪掉舊快取；更新暫存清理；記憶體回收；播放進度清理。
- **技術細節**：新增 `net-policy.js`（`disable-http-cache`、刪 `userData/Cache`、CORS）；hls `backBufferLength: 90`；`store.prunePositions()` 刪掉不在觀看紀錄裡的 `pos_*`。實測：16.4 MB 影片下載後快取增加 0；使用者電腦上舊快取 141 MB → 0。
- 坑：見「坑 #2」，兩種常見作法實測無效。

### v1.0.6（2026-10-23）新增待看清單
- **改了什麼**：作品頁「待看」按鈕、首頁最上面一列、手機「我的 → 待看」、電視側邊選單、電腦側邊欄。
- **技術細節**：Android `Store.watchLater`（key `watch_later`）、`toggleWatchLater`；TV `LocalListScreen` 改成 `LocalList` enum；桌面 `store.later()` / `toggleLater()`、`#/later`、`pageLocal(kind)`。

### v1.0.5（2026-10-23）播放器控制列、全螢幕彈幕設定，修正電腦版無法播放
- **修了什麼**：**電腦版 m3u8 全部播不出來**（打包漏掉 `hls.js/dist`，見坑 #1）；全螢幕只能雙擊進入、全螢幕看不到彈幕設定。
- **改了什麼**：桌面版自訂控制列（播放、進度條、音量、上下集、彈幕開關、彈幕設定、倍速、選集、全螢幕），全部疊在 `.video-wrap` 裡，3 秒自動隱藏；手機／電視彈幕設定改成單一面板（`danmakuSettings()` 用 AlertDialog + 自建可聚焦 chip）。
- **技術細節**：新增 `desktop/pack.js`，CI 改用 `node pack.js dist`；`package.json` 的 `pack` script 改成 `node pack.js`。

### v1.0.4（2026-10-23）全螢幕彈幕、繁體搜尋
- **修了什麼**：電腦版用原生全螢幕按鈕時彈幕被蓋掉。
- **改了什麼**：`controlslist="nofullscreen"` + 自己的全螢幕按鈕（全螢幕 `.video-wrap`）；三版搜尋自動繁→簡（`ChineseConvert` / `toSimplified`，在 `Api.list` / `list()` 統一轉換，搜尋框保留原字）。

### v1.0.3（2026-10-23）電腦版程式內更新
- **改了什麼**：電腦版按「立即更新」直接下載、安裝、重開。
- **技術細節**：`updater.js` + `preload.js`；下載用 `net.fetch`、解壓用 PowerShell `Expand-Archive`；安裝腳本細節見坑 #3（實測時依序修掉：中文路徑亂碼、`find` 卡住、子程序被一起關掉）。
- 注意：v1.0.2 以前只會開瀏覽器下載，要手動更新一次。

### v1.0.2（2026-10-23）新增彈幕
- **改了什麼**：站內彈幕＋外部彙整彈幕合併；時間微調（每部作品記住）、字體大小、不透明度、顯示範圍。
- **技術細節**：Android `DanmakuApi`（XmlPullParser）、`DanmakuView`（Canvas，`postInvalidateOnAnimation`，捲動 8 秒、置頂／置底 4 秒，軌道不夠就丟掉）；桌面 `loadDanmaku()`（DOMParser）、`danmakuLayer()`（canvas + rAF）。
- **修了什麼**：桌面版 mp4 作品無法播放（原本全部丟給 hls.js）。

### v1.0.1（2026-10-23）第一版
- 手機、Android TV、Windows 三版；首頁（輪播、繼續觀看、各分類列）、分類篩選、新番時間表、搜尋、收藏、觀看紀錄、每集播放進度；播放器（繁／簡線路、選集、看完自動下一集、倍速）；Android App 內更新；GitHub CI 自動發版、正式簽章。
