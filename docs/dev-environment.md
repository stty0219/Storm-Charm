# Storm Charm — 韌體開發環境（Zephyr，WSL2）

記錄這套環境怎麼建起來、日常怎麼用、踩過哪些坑，之後換電腦或重裝時照著做。

狀態標示：**【已驗證】** 實際執行過且成功；**【待查】** 尚未確認或有疑問。

---

## 1. 環境總覽

| 項目 | 內容 |
|---|---|
| 主機 | Windows 11 |
| 開發環境 | WSL2，Ubuntu 24.04.4 LTS |
| WSL2 核心 | 6.6.87.2-microsoft-standard-WSL2 |
| CMake | 3.28.3 |
| Python | 3.12.3 |
| Git | 2.43.0 |
| Zephyr SDK | 1.0.1（`sdk_version` 檔確認），只安裝 `arm-zephyr-eabi` 工具鏈 |
| west | v1.5.0 |
| Zephyr 原始碼 | 位於 `~/zephyrproject/zephyr`，`git describe` 為 `v4.5.0-2961-g7cd4b562b30`（見第 7 節） |
| Python 虛擬環境 | `~/zephyrproject/.venv` |
| 板子（Zephyr 名稱） | `xiao_ble`（Seeed XIAO nRF52840） |

專案與工作目錄都放在 WSL 的家目錄底下，不放在 `/mnt/c/`，否則編譯會慢很多。

## 2. 建置步驟（【已驗證】）

以下依 Zephyr 官方 Getting Started（Ubuntu）進行，指令與版本以官方文件為準，這裡是這次實際做過的順序。

### 2.1 系統套件

```bash
sudo apt update
sudo apt install --no-install-recommends git cmake ninja-build gperf \
  ccache dfu-util device-tree-compiler wget python3-dev python3-venv python3-tk \
  xz-utils file make gcc gcc-multilib g++-multilib libsdl2-dev libmagic1
```

**先 `apt update` 再安裝。** 第一次直接安裝時，部分套件出現 `404 Not Found`（本機套件索引已過期），更新索引後重裝就成功。

### 2.2 虛擬環境、west、原始碼

```bash
python3 -m venv ~/zephyrproject/.venv
source ~/zephyrproject/.venv/bin/activate
pip install west

west init ~/zephyrproject
cd ~/zephyrproject
west update

west zephyr-export
west packages pip --install
```

### 2.3 Zephyr SDK

```bash
cd ~/zephyrproject/zephyr
west sdk install -t arm-zephyr-eabi
```

- 不加 `-t` 會安裝所有架構的工具鏈，要下載好幾 GB；nRF52840 只需要 ARM 的 `arm-zephyr-eabi`。
- 版本由 `zephyr/SDK_VERSION` 決定，不自行指定，才能和原始碼配對。
- 安裝位置預設為 `~/zephyr-sdk-1.0.1`。SDK 目錄的 `gnu/` 底下除了 `arm-zephyr-eabi`，也看到 `aarch64-zephyr-elf`，原因不明，對編譯沒有影響。【待查】

### 2.4 確認板子名稱

```bash
west boards | grep -i xiao
```

輸出中有 `xiao_ble`（XIAO nRF52840）和 `xiao_nrf52840_plus`。**後者是 XIAO nRF52840 Plus，是另一塊板子，不是這塊。**

## 3. 第一個驗證：blinky（【已驗證】）

```bash
cd ~/zephyrproject/zephyr
west build -p always -b xiao_ble samples/basic/blinky
cp build/zephyr/zephyr.uf2 /mnt/c/Users/USER/Desktop/
```

再燒錄（見第 5 節），板上 LED 開始閃爍，代表工具鏈、編譯、燒錄整條路徑都通。

## 4. 日常開發流程

1. 在 Windows 開 VS Code，左下角 `><` 選 **Connect to WSL**；或在 WSL 終端機進入資料夾後輸入 `code .`。
2. 開啟 WSL 內的資料夾，確認左下角顯示 `WSL: Ubuntu-24.04`。
3. 開終端機，**啟用虛擬環境**（提示字元前要有 `(.venv)`）：

   ```bash
   source ~/zephyrproject/.venv/bin/activate
   ```

   `which west` 的路徑應在 `~/zephyrproject/.venv/bin/` 底下，找不到或路徑不對，就是忘了啟用。
4. 編譯、複製、燒錄，循環開發。

可在 `~/.bashrc` 加別名省事：

```bash
alias zenv='source ~/zephyrproject/.venv/bin/activate'
```

VS Code 是否能在開新終端機時自動啟用 venv，尚未確認。【待查】

### 4.1 編譯專案自己的韌體（【已驗證】）

專案的 Zephyr 程式放在 repo 的 `~/Storm-Charm/firmware/zephyr/` 底下，不放進 `~/zephyrproject`（官方稱為 freestanding application）。每個程式是一個資料夾：

| 檔案 | 用途 |
|---|---|
| `CMakeLists.txt` | 宣告這是 Zephyr 程式、要編哪些 `.c` |
| `prj.conf` | Kconfig 設定（開哪些功能，例如 `CONFIG_SENSOR=y`） |
| `app.overlay` | devicetree 補充（例如 BME280 接在哪條 I2C、位址多少） |
| `src/main.c` | 程式本體 |

`~/Storm-Charm` 不在 west 工作區裡，直接執行 `west build` 會出現 `unknown command "build"`。先設定 `ZEPHYR_BASE` 指向 Zephyr 原始碼即可：

```bash
source ~/zephyrproject/.venv/bin/activate
export ZEPHYR_BASE=~/zephyrproject/zephyr
cd ~/Storm-Charm
west build -p always -b xiao_ble -d firmware/zephyr/bme280_read/build firmware/zephyr/bme280_read
```

- `-d` 指定編譯輸出的資料夾，放在程式自己的資料夾底下；`.gitignore` 已排除 `build/`。
- 產出：`firmware/zephyr/bme280_read/build/zephyr/zephyr.uf2`，燒錄方式見第 5 節。

**BME280 驗證程式**（`firmware/zephyr/bme280_read/`）：用 Zephyr 內建的 BME280 驅動（`bosch,bme280`），位址 `0x76`，接在 `xiao_i2c`（D4 = SDA、D5 = SCL，與 Arduino `Wire` 相同）；設定與 Arduino 版相同（forced mode、1× 取樣、不開濾波）。每 2 秒輸出一行 `ms,temperature_C,humidity_pct,pressure_hPa`，格式與 `firmware/arduino/bme280_read` 相同。已在實機燒錄、讀得到數值。

**看輸出**：`xiao_ble` 預設把 console（`printk`）接到 USB CDC ACM 序列埠。燒錄後板子重開，Windows 會出現一個 COM 埠（USB VID `2fe3`，號碼可能和跑 Arduino 時不同），用 Arduino IDE 的 Serial Monitor 或 PuTTY 開啟即可。

## 5. 燒錄方式

目前**手動拖檔案**，不使用 `west flash`：

1. 連按兩下板子的 reset 鍵，進入 UF2 bootloader，電腦出現一個磁碟。
2. 把 `zephyr.uf2` 拖進磁碟，**磁碟裡原有的檔案都不用動**（`INFO_UF2.TXT`、`CURRENT.UF2` 等）。
3. 磁碟自動消失、板子重啟，開始跑新程式。

說明：

- 檔案要先從 WSL 複製到 Windows，因為在 WSL 裡看不到 bootloader 掛出來的磁碟。
- `west flash` 需要除錯器，或在 WSL2 中存取板子的 USB 環境，目前兩者都沒有，所以不使用。這是推測。【待查】
- 據我所知，bootloader 放在 flash 受保護的區域，拖入新韌體只會覆蓋應用程式，不會動到它。燒進 Zephyr 韌體後，板子上原本的 Arduino 程式就被取代了，之後隨時可以用同樣方式燒回。
- 之後想要一指令燒錄，可評估 SWD 除錯器或 WSL2 的 USB 穿透（`usbipd`），不是現在需要的。

## 6. 踩過的坑

| 狀況 | 原因與處理 |
|---|---|
| `apt install` 出現 `404 Not Found` | 套件索引過期，先 `sudo apt update` 再裝 |
| 網路上有一份依賴清單含 `python2`、`python-yaml` | 舊版清單，在 Ubuntu 24.04 上不適用，建置環境一律以 Zephyr 官方 Getting Started 為準 |
| 開新終端機找不到 `west` | 沒有啟用虛擬環境，先 `source ~/zephyrproject/.venv/bin/activate` |
| 把 `xiao_nrf52840_plus` 當成自己的板子 | 那是 Plus 版，這塊板子是 `xiao_ble` |
| 在 `~/Storm-Charm` 執行 `west build` 出現 `unknown command "build"` | 目前目錄不在 west 工作區裡，先 `export ZEPHYR_BASE=~/zephyrproject/zephyr`（見 4.1） |
| Arduino IDE 編譯報 `exec: "python": executable file not found` | 與 Zephyr 環境無關，是 Windows 端需要有 `python` 在 PATH 中（見 README 實測紀錄） |

## 7. 版本紀錄（【已驗證】）

| 項目 | 指令 | 結果 |
|---|---|---|
| west | `west --version` | v1.5.0 |
| Zephyr 原始碼 | `git -C ~/zephyrproject/zephyr describe --tags` | `v4.5.0-2961-g7cd4b562b30` |
| Zephyr SDK | `cat ~/zephyr-sdk-1.0.1/sdk_version` | 1.0.1 |

`v4.5.0-2961-g7cd4b562b30` 的意思是：從標籤 `v4.5.0` 之後又有 2961 個提交，目前停在提交 `7cd4b562b30`。這表示 `west init` 預設拉到的是**開發中的主線**，不是正式發布版。主線會持續更新，之後重新 `west update` 可能拿到不同的程式碼，所以：

- 這個提交編號就是目前這套能動的組合，先記下來。
- 之後想讓環境可重現，可以改成固定在某個正式發布版本（做法要看官方文件，例如在 manifest 指定版本），不要一直追主線。【待查】

## 8. 日後可以改進

- 把環境寫成 Dockerfile，加上固定版本的 west manifest，放進 repo，讓換電腦或多年後回頭都能重建同樣的環境。【尚未做】
- ~~專案韌體如何讓 west 找到 Zephyr 工作區~~：已解決，設定 `ZEPHYR_BASE`，見 4.1。
- ~~`.uf2` 是否為這塊板子預設的輸出~~：是。板子設定檔 `boards/seeed/xiao_ble/xiao_ble_defconfig` 有 `CONFIG_BUILD_OUTPUT_UF2=y`。
- 每次開終端機都要設 `ZEPHYR_BASE`，可評估寫進別名或 `~/.bashrc`。【尚未做】