gpt6.2astra自动审核更新版

# MinecraftCompass

这款 Minecraft 指南针使用 ESP32-S3 SuperMini 开发板。56 颗外接 WS2812 显示方向，按键在指北和 GPS 目标之间切换。手机连上设备热点后，可以保存一个目标、两个多边形围栏，并查看定位与围栏状态。固件使用 ESP-IDF 5.5.5 和 FreeRTOS。OneNET 云端 OTA 仍在开发中。

## 先看校准演示

下图来自固件实际使用的 C 估计器。演示让模拟设备忽快忽慢地水平转动，磁场含有固定偏移、两轴增益差和交叉耦合。估计器只收到带时间戳的三轴磁场。得到参数后，测试程序另外生成 360 个已知方向，每隔 1° 检查一次指向误差。图中的精度仅描述这组合成输入。

![不匀速转动回放。左图显示原始磁场椭圆和校正后的圆，右图显示独立航向扫描校正前后的误差。](docs/assets/calibration-demo.png)

在这条轨迹中，两圈于 19.78 秒时通过确认。上图 360 个方向的最大绝对误差从 38.40° 降至 0.04°。另一条慢转轨迹每圈用时 40 秒，在 78.02 秒时确认。静止带噪声 60 秒、在 70° 范围内往返 150 秒，两组均保持等待。

**本地运行，无需接板。** Windows 需要 ESP-IDF 5.5.5 和带 C/C++ 工具集的 Visual Studio。在 ESP-IDF PowerShell 中进入仓库根目录运行以下命令。已配置的 Visual Studio 开发者终端也可使用，或通过 `-VcVars` 指定自己的 `vcvars64.bat`。

```powershell
.\tests\host\run_tests.ps1 -IdfPath $env:IDF_PATH
.\build-host-tests\test_calibration.exe
```

Linux 需要 CMake、C 编译器和 ESP-IDF 源码。脚本会为主机测试启用 AddressSanitizer 和 UndefinedBehaviorSanitizer。

```sh
bash tests/host/run_tests.sh "$IDF_PATH"
./build-host-tests/test_calibration
```

演示逐行输出样本数、首次确认时间，以及独立角度扫描的最大误差。快转、慢转、不匀速转动和转到一半停顿，应当完成校准。静止带噪声、小弧来回摆动和固定航向的倾晃反例，应当显示 `waiting`。全部轨迹用确定性公式生成，采样率为 50 Hz。可以查看每一组的运动、时长和噪声，也可以导出绘图所用的数值。[回放与测试数据生成代码](tests/host/test_calibration.c)

<details>
<summary>查看 14 组轨迹的样本数和判定方式</summary>

| 输入场景 | 每组样本数 | 检查目标 |
|---|---:|---|
| 快转、慢转 | 900、9,000 | 每圈 3 秒和 40 秒都能确认 |
| 不匀速转、转动中途停顿 | 2,750、3,300 | 慢速扇区和停顿不会主导拟合 |
| 转动中偶发 XY 尖峰 | 2,700 | 剔除离群读数后仍能确认 |
| 周期性 Z 尖峰、上电首点 Z 尖峰 | 各 750 | 短干扰不会拖掉整轮校准 |
| 弱水平磁场下平转、板固定倾斜 5° 绕竖直轴转动 | 各 750 | 两种条件下均能确认，并检查同一持姿的留出航向 |
| 固定航向晃动，分别使用两种水平场强 | 各 2,250 | 45 秒内不能确认 |
| 静止噪声、70° 往返短弧、沿直线变化的磁场 | 3,000、7,500、4,500 | 全程不能确认 |

共 41,150 条合成观测。以不匀速轨迹的第一条为例，记录为 `CALCSV,20000,511.000,-4.000,260.000`。第一列是采样标记，第二列是启动后 20,000 微秒，后三列是磁力计 X、Y、Z 三轴原始读数，单位为毫高斯。参考角 0° 只由测试程序掌握。有效组须产出模型，且每次确认后的独立 360° 扫描最大误差小于 4°；反例只要确认一次就判失败。

</details>

```powershell
.\build-host-tests\test_calibration.exe --csv build-host-tests/sweep.csv
# 重画上图需要 Python 和 Matplotlib
python tools/plot_calibration_demo.py build-host-tests/sweep.csv docs/assets/calibration-demo.png
```

## 接线、构建与使用

这是原型机已经实测可用的接线。将 SuperMini 元件面朝向自己，USB-C 朝上。左排从上到下依次是 `TX`、`RX`、`1` 至 `7`。从左排第三个焊孔（GPIO1）开始，向下连续六个焊孔就是图中的六根信号线。

![SuperMini 正面接线图。GPIO1、2 共接磁力计和 OLED，GPIO3、4 交叉连接 GPS，GPIO5 接外置按键，GPIO6 接灯阵 DIN。](docs/assets/esp32-s3-supermini-wiring.svg)

断电接线，先将开发板和各模块的 GND 接在一起。将磁力计和 OLED 的两根 SDA 都接到 GPIO1，两根 SCL 都接到 GPIO2。图中实心圆点表示分支相连，弧线跨过处的两根线彼此独立。GPS 按箭头交叉接收发，灯阵从第一颗灯的 `DIN` 接入。各模块按各自额定电压供电，灯阵独立供电时也要与开发板共地。

| SuperMini 引脚 | 固件用途 | 外设端接线 |
|---|---|---|
| GPIO1（GP1） | I²C SDA | 同时接 HMC5883L 和 SSD1306 的 SDA |
| GPIO2（GP2） | I²C SCL | 同时接 HMC5883L 和 SSD1306 的 SCL |
| GPIO3（GP3） | UART2 TX，开发板发送 | 接 GPS 的 RX |
| GPIO4（GP4） | UART2 RX，开发板接收 | 接 GPS 的 TX |
| GPIO5（GP5） | 模式按键输入，低电平有效 | 接外置按键，按键另一端接 GND |
| GPIO6（GP6） | 灯阵数据输出 | 接 56 颗 WS2812 灯阵第一颗的 DIN |

板图上单列的 GP48 对应板载 RGB 灯。指南针外接灯阵的数据线接上表的 GP6。

<details>
<summary>对照原板丝印：展开 SuperMini 正反面引脚图</summary>

![ESP32-S3 SuperMini 商品页原图，包含板尺寸、正反面丝印与引脚标注](docs/assets/esp32-s3-supermini-pinout.jpeg)

</details>

OLED 为 128×64，I²C 地址为 `0x3C`。GPS 使用 9600、8N1。默认传感器安装偏角为 180°，当地磁偏角为 0°。安装朝向和部署地点不同，应分别调整这两项。灯光亮度、引脚和初始目标也在同一处配置。[板级配置](main/app_config.h)

在 VS Code 中打开包含顶层 `CMakeLists.txt`、`sdkconfig.defaults` 和 `main/` 的目录。在 ESP-IDF 5.5.5 终端运行以下命令，将 `PORT` 换成开发板串口。仓库已指定 ESP32-S3 并锁定托管组件版本。

```sh
idf.py build
idf.py -p PORT flash monitor
```

1. 上电时 OLED 短暂显示热点信息。手机连接 `MCCompass-XXXX`，默认密码为 `compass123`，随后打开 [设备配置页](http://192.168.4.1)。
2. 手工输入目标经纬度，或粘贴 WGS84 GeoJSON。目标使用 Point，围栏使用 Polygon，坐标顺序为 `[经度, 纬度]`。每个槽位单独保存到 NVS。[接口与样例](docs/GeoJSON接口说明.md)
3. 按下模式键切换 `NORTH` / `TARGET`。目标模式需要有效目标、新鲜 GPS 定位和磁力计数据。暂时无法给出方向时灯阵播放旋转动画。

试用手机配置页时，可以直接粘贴仓库内的样例。[目标坐标](docs/examples/target.geojson) · [北航校园围栏](docs/examples/beihang-fence.geojson) · [目标与围栏配置方案](docs/Target与电子围栏配置方案.md)

## 在板上做一次校准

让设备保持日常使用时的近水平姿态，绕竖直轴转两个完整的圈。可以快慢不均，也可以中途停一下。尽量远离会移动的磁体。看 OLED 最下面一行即可知道当前状态。

| OLED 示例 | 含义 |
|---|---|
| `level: turn 1/2 40%` | 正在收集第一圈的有效角度覆盖。百分比随可用轨迹变化。 |
| `level: turn 2/2 10%` | 第一圈已得到候选参数，正在用另一段独立数据确认。 |
| `saved: turn 1/2 0%` | 已加载历史校准供导航使用，本次开机仍可重新验证。 |
| `calibrated(12s)` | 本次开机已通过双圈验证。括号内是当前参数在本次开机中已应用的时长。 |

每圈需要连续覆盖约 350°。120 秒窗口、方向覆盖、椭圆形状和 Z 轴变化共同决定这圈能否采用；转过的时间或收集的点数本身不能完成校准。两圈独立拟合的偏移和变形必须一致。已有可信参数时，静止、往返小弧或短暂磁干扰会继续沿用原值。有效变化先作用于 RAM，后续写入由独立的五分钟节流和失败重试控制；节流期间断电会恢复上一组已写入的参数。

二维磁校准适用于近水平持板。仅凭磁力计无法在所有姿态和磁场中区分转向、倾斜与移动磁体，尤其是板面法向接近磁场方向时。固定倾角也可能让部分垂直磁场投影进水平偏移，校准时应尽量采用实际使用姿态。硬铁偏移和软铁形变的模型可参阅 [NXP AN5019](https://www.nxp.com/docs/en/application-note/AN5019.pdf)。

存储回归还复现了校准后改变持姿的情况。先水平校准，再以 5° 倾角转动，已有偏移得到保留；重新放平后，额外施加的 45 mG 固定偏移能够被识别并保存。[存储与持姿回归](tests/host/test_calibration_storage.c)

### 回放一次现场记录

在 `idf.py menuconfig` 的 **Minecraft Compass** 菜单启用 **Log raw calibration samples for offline replay**，重新构建、烧录并打开串口监视器。默认快捷键是先按 `Ctrl+T`，再按 `Ctrl+L` 开始或停止保存日志。记录一段静止或小幅摆动，再水平转两圈。主机工具可以直接读取这份日志。

```powershell
.\build-host-tests\test_calibration.exe --replay monitor.log
```

采样行按 `CALCSV,启动后微秒,X毫高斯,Y毫高斯,Z毫高斯` 排列。其他串口输出会跳过。回放报告哪些时刻得到了两圈一致的模型，方便将实机现象与合成演示对照。日常固件默认关闭采样日志。

## 按运行流程审阅代码

| 想检查的行为 | 入口 |
|---|---|
| 上电、队列、按键、传感器和导航任务的连接 | [main.c](main/main.c) |
| HMC5883L 就绪后读取新转换，超时后重配 | [板上采集任务](main/main.c) · [本地驱动](components/hmc5883l/hmc5883l.c) |
| 水平轨迹采样、拟合、倾晃筛选和两圈确认 | [calibration_fit.c](main/calibration_fit.c) |
| 启动时读取 v1 记录、替换 RAM 参数、限频写入 | [calibration.c](main/calibration.c) |
| GPS 报文、目标方位和跨北向的航向滤波 | [gps_rmc.c](main/gps_rmc.c) · [navigation.c](main/navigation.c) |
| GeoJSON 校验、围栏判定及手机配置 | [geo_config.c](main/geo_config.c) · [config_portal.c](main/config_portal.c) · [配置页](main/config_page.html) |
| 方向帧、失效动画、OLED 重连与灯带发送超时 | [ui_service.c](main/ui_service.c) · [ws2812.c](main/ws2812.c) |

主机测试覆盖校准回放、旧记录恢复与写入失败、导航和 GeoJSON。浏览器用例使用本地模拟设备，覆盖手机布局、两台客户端同时配置、断线恢复和草稿保护。已安装 Node.js、Playwright 和 Chrome 时，在仓库根目录运行 `node tools/test_config_page.mjs main/config_page.html`。可用 `COMPASS_BROWSER` 指定 Chrome 可执行文件。

### 外设失联时会怎样

| 情况 | 固件行为 |
|---|---|
| 指南针没有新读数 | 最新样本超过 500 ms 后，导航将其标记为过期。采集任务尝试重新配置磁力计，并跳过总线等待期间错过的轮询。 |
| 灯带发送没有完成 | UI 最多等待发送完成 40 ms。能安全终止该帧时会重试；无法确认通道已停止时停用灯带，OLED 和导航继续运行。 |
| OLED 缺席或连续三次刷新失败 | UI 每隔约 5 秒尝试重新探测和初始化。退避期间释放共享 I²C 总线。 |
| 正在保存校准值 | 导航读取已经发布的 RAM 快照。Linux 并发回归使用两个真实线程，把模拟 Flash 提交暂停，检查导航能在放行写入前读完新参数。 |

灯带直接使用 ESP-IDF 的 RMT 字节编码器。原先使用的 `led_strip` 3.0.3 在刷新时无限等待完成。现在发送期限由固件控制，项目负责维护 WS2812 位时序、GRB 顺序和帧间复位时间。[ESP-IDF 5.5.5 RMT 接口](https://docs.espressif.com/projects/esp-idf/en/v5.5.5/esp32s3/api-reference/peripherals/rmt.html)

这版固件的双圈校准和外设恢复已通过主机回归及 ESP32-S3 构建，尚待在上述原型机上复测。对照新版行为时，可按日常姿态水平转两圈，观察校准是否完成，再轻摆设备观察参数是否保持稳定。
