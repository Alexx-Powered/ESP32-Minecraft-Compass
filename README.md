gpt6.2astra自动审核更新版

# MinecraftCompass

用 ESP32-S3 SuperMini 和 56 颗 WS2812 做的 Minecraft 指南针。按一下按键就能切换模式。

- **指北（NORTH）**　红针指向磁北，室内没有 GPS 信号也能用。
- **寻目标（TARGET）**　在手机上设好目标，GPS 定位后，红针就指向那个位置。

## 指针什么时候会乱转？

下面演示的是寻目标模式。GPS 失去定位后，红针会忽快忽慢地转，有时还会反向。定位恢复后，它重新指向目标。动图用的是固件里的 56 灯画面。

![灯阵回放：红针指向目标，GPS 失去定位后乱转，恢复定位后重新指向目标。](docs/assets/compass-spin-demo.gif)

停用目标也会触发乱转。磁力计读数中断时，两种模式都会乱转。

## 手机配置

联网时打开[围栏工作台](https://alexxpowered.top/fence-studio/)，在地图上画多边形或放置 Target，再复制 GeoJSON 到指南针。[使用与部署说明](fence-studio/README.md)

上电后连接热点 `MCCompass-XXXX`，默认密码是 `compass123`，在浏览器打开 [192.168.4.1](http://192.168.4.1)。可以手填目标经纬度，或导入 WGS84 GeoJSON。配置页还能保存两个多边形围栏，显示当前位置在围栏内还是围栏外。目标和围栏断电后保留。[目标样例](docs/examples/target.geojson) · [围栏样例](docs/examples/beihang-fence.geojson)

## 校准

把指南针拿平，水平转两圈。OLED 底行显示当前是第几圈，通过后显示 `calibrated`。下次开机会沿用已保存的校准值。

下面是不匀速转动的模拟结果。左图是校准前后的水平磁场，右图是各个方向的指向误差。[运行校准 demo 或回放串口记录](docs/校准回放.md)

![不匀速转动的校准演示，显示水平磁场及 360 个方向的误差。](docs/assets/calibration-demo.png)

## 接线、构建与使用

将 SuperMini 元件面朝向自己，USB-C 朝上。从左排第三个焊孔起，连续六个孔是这台原型机用到的 GPIO1～GPIO6。

![SuperMini 接线图：GPIO1/2 共用 I²C，GPIO3/4 接 GPS，GPIO5 接按键，GPIO6 接灯阵。](docs/assets/esp32-s3-supermini-wiring.svg)

GPS 的 RX 接 GPIO3，TX 接 GPIO4。灯阵从第一颗的 DIN 接入，开发板和各模块共地。[原板引脚图](docs/assets/esp32-s3-supermini-pinout.jpeg) · [引脚与安装角度配置](main/app_config.h)

外壳沿指南针贴图的像素台阶收边，面盖用黑、灰、白三色叠印，56 颗灯各有一个隔光格。[外壳预览、3MF 和装配说明](hardware/enclosure/README.md)

在 ESP-IDF 5.5.5 终端进入工程目录，把 `PORT` 换成开发板串口。

```sh
idf.py build
idf.py -p PORT flash monitor
```

OneNET 云端 OTA 仍在开发中。
