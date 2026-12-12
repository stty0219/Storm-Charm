# Storm Charm

掛在包包上的 BLE 環境感測吊飾（nRF52840 + BME280），持續記錄溫度、濕度、氣壓，在「感覺快下雨」時提供實測數據佐證。吊飾自己記錄，網頁 App 連線時批次同步，判斷在網頁端做。完整背景見 `README.md`。

## 目錄

| 路徑 | 內容 |
|---|---|
| `README.md` | 提案、分析結果、待辦清單 |
| `docs/data-format-spec.md` | 吊飾與網頁之間的資料格式與 BLE 服務（**合約**） |
| `docs/dashboard-draft.md` | 戰情室畫面、風險等級規則、趨勢圖與警示 |
| `docs/dev-environment.md` | Zephyr 開發環境（WSL2） |
| `firmware/` | 韌體。`arduino/` 是 Arduino 硬體驗證程式；`zephyr/` 是 Zephyr 程式（`bme280_read/` 為 Zephyr 版硬體驗證） |
| `app/` | 網頁 App（戰情室） |
| `CODiS/` | 中央氣象署 CODiS 臺北站（466920）逐時觀測資料：爬蟲 `crawl_codis.py` 與說明 `CODiS/README.md`，用來取得風險門檻的初始值 |
| `CODiS/analysis/` | 測站歷史資料分析腳本 |
| `CODiS/output/` | 測站資料 CSV（由爬蟲產生；與 `CODiS/raw/`、`CODiS/logs/` 一樣不納入 git） |

## 文件的優先順序

1. `docs/data-format-spec.md` 是韌體與網頁之間的合約。**程式跟著規格走**，不是反過來。
2. 規格有歧義、缺漏或看起來有誤時，**不要自己猜、也不要直接改規格**：把問題寫下來，回報給使用者決定。
3. 規格中標示【待查】、【草案】的項目還沒定案，不要當成已確定的事實實作。
4. 改了程式行為，若牽涉上述文件，要同步更新文件，或告訴使用者哪份文件需要更新。

## 目前階段與範圍

- 階段 A：吊飾放窗台固定蒐集，用電腦瀏覽器（戰情室）同步。階段 B（手機）之後再說。
- 網頁 App 先用**假裝置**開發：假裝置輸出和真吊飾**完全相同的位元組**，之後只換傳輸層（Web Bluetooth），解碼與其他邏輯不動。
- 第一版不做：後端與雲端、閃電與光感測、「有下／沒下」標註、背景同步與通知、原生 iOS App。

## 網頁 App

- 純 HTML + JavaScript，不用框架、不用建置工具，部署到 GitHub Pages；資料存瀏覽器 IndexedDB，可匯出 CSV。引入任何相依套件前先問。
- 分層：傳輸層 → 解碼器 → 儲存 → 風險判斷 → 畫面。**風險判斷是獨立的純函式模組**，不依賴瀏覽器或 DOM，可獨立測試。
- 假裝置的編碼器要**獨立於解碼器撰寫**，不共用程式碼，否則同樣的錯誤會互相抵消。
- 規格第 3 節的測試向量必須通過：位元組 `10 0E 00 00 CD 8B 01 00 29 09 E8 17` 對應 `uptime_s = 3600`、`pressure_pa = 101325`、`temperature_cdeg = 2345`、`humidity_cpct = 6120`。露點測試向量見 `docs/dashboard-draft.md` 第 5 節。
- 畫面用 CSS 排版，不用字元畫框線；不依賴表情符號；風險等級除了顏色，也要有文字。
- 怎麼執行與測試（目前只有核心邏輯與測試，還沒有畫面；指令都在 WSL 的 `~/Storm-Charm` 執行）：
  - Node：在 repo 根目錄執行 `node app/tests/run-node.mjs`。全部通過時結束碼為 0，有失敗時為 1。
    - WSL 目前沒有安裝 Linux 版 Node，改用 Windows 的 Node（v24），從 WSL 直接呼叫，不需另外安裝：`"/mnt/c/Program Files/nodejs/node.exe" app/tests/run-node.mjs`。
  - 瀏覽器：在 `app/` 目錄執行 `python3 -m http.server 8765 --bind 127.0.0.1`，在 Windows 的瀏覽器開啟 `http://127.0.0.1:8765/tests/index.html`。ES modules 不能從 `file://` 載入，所以需要本機伺服器；它只是開發工具，不是 app 的相依。只綁 localhost。
  - 測試檔清單在 `app/tests/all.js`，兩個執行方式共用。新增測試檔要加進去。
  - 待確認事項與暫定值記在 `app/NOTES.md`。

## 風險判斷的原則

- 門檻是依 2025 臺北站逐時資料得出的**初始值**（見 README 第 12 節），**不要自行調整或新增門檻**。
- 輸出一律是「分級加證據」，並附上歷史參考那一行。**不要寫成「會下雨」或給精確機率。**
- 氣壓趨勢目前不參與判斷，但持續顯示與記錄。
- 假資料與範例畫面只證明程式沒寫錯，**不證明預測有效**。不要把它們當成驗證結果。

## 韌體與開發環境

- 韌體用 Zephyr（上游 Zephyr + Zephyr SDK），在 WSL2 Ubuntu 24.04 開發，板子名稱是 `xiao_ble`（**不是** `xiao_nrf52840_plus`）。細節見 `docs/dev-environment.md`。
- 專案、Zephyr 工作區（`~/zephyrproject`）與 Claude Code 都在 WSL；不要把專案放到 `/mnt/c/` 底下。
- 每個新終端機先啟用虛擬環境：`source ~/zephyrproject/.venv/bin/activate`。
- 編譯專案韌體：`~/Storm-Charm` 不在 west 工作區內，先 `export ZEPHYR_BASE=~/zephyrproject/zephyr`，再 `west build -p always -b xiao_ble -d firmware/zephyr/<程式>/build firmware/zephyr/<程式>`。細節見 `docs/dev-environment.md` 4.1。
- **不要執行 `west update`。** 目前的 Zephyr 是開發中的主線，更新可能讓能動的環境壞掉；要更新之前，先記下現在的提交編號並告知使用者。
- 燒錄由使用者手動做：把 `<build 目錄>/zephyr/zephyr.uf2` 複製到 Windows，連按兩下 reset 進 bootloader，再拖進磁碟。不要使用 `west flash`。
- 目前由 USB 供電，**電池尚未接上**。不要建議在確認極性、量過短路之前接電池，也不要建議用板子以外的方式對電池充電。

## 慣例

- commit 訊息以前綴開頭：`firmware:`、`app:`、`docs:`。
- **不要自己執行 `git commit` 或 `git push`。** 完成一個段落後，只提供建議的 commit 訊息，由使用者自己 commit。
- 文件使用繁體中文；程式碼、註解與 commit 訊息使用英文。
- README 待辦清單的勾由使用者自己打，**不要替他勾**；更新 README 時要保留已有的勾。

## 工作方式

- 使用者提出想法或問題時，先討論並確認做法，再實作。只有使用者明確說「直接做」或「開始做」才直接動手。
- 不確定的事（硬體行為、第三方工具細節、官方文件寫法）要明講不確定，並指向官方文件，不要假裝知道。
