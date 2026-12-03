# 围栏工作台

用浏览器在 OpenFreeMap 地图上绘制围栏和目标点，为 Minecraft 指南针生成 GeoJSON。页面可部署至 GitHub Pages，地图编辑和导出在本地执行。浏览计数可单独接入 Cloudflare Workers Free。

[打开正式工作台](https://alexxpowered.top/fence-studio/)

## 使用

1. 手机联网打开工作台。搜索学校、地址或粘贴 WGS84 坐标，顺序为 **经度, 纬度**。例如输入“北航”可直接定位学院路校区。地址搜索结果用于移动视图。
2. 点底部「绘制围栏」，沿实际边界点选顶点，再点「完成」。属性面板支持命名、编辑和复制。编辑时可拖动顶点，或拖动边线中点插入顶点。设置独立目标时，点「放置目标点」，拖动地图找到目的地，轻点该处即可放置。放好后，直接轻点地图上的新位置即可移动目标。拖动地图可平移视野；绘制或编辑围栏时，地图操作只作用于围栏。启动时的北航示例仅作参考，可用图层开关隐藏。
3. 保持「指南针 · WGS84」，复制 GeoJSON。连接设备热点，打开设备配置页，将数据粘贴到围栏 1、围栏 2 或 Target 栏并应用。每份分别复制。离开网页前保存所需数据。

指南针使用 3–16 个顶点的简单多边形、一个闭合外环、经纬跨度各不超过 2°，名称最多 128 个 UTF-8 字节，每次导入最多 3072 字节。通用 WGS84 导出供其他 GIS 工具使用；高德回放选项仅执行本地近似坐标转换。设备导出和 Target 始终使用地图拾取的 WGS84 经纬度。

## 运行和发布

点页面右上角的「底图风格」可以对着当前围栏切换地图。五张预览图均取自北京什刹海。浏览器会记住个人选择，点「跟随站点默认」可恢复站点设置。初始默认是公园绿（Liberty）。

| 底图 | 发布时的值 |
| --- | --- |
| 素描灰 | `positron` |
| 公园绿 | `liberty` |
| 明亮街道 | `bright` |
| 峡湾蓝 | `fiord` |
| 午夜黑 | `dark` |

站主可在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Variables** 中设置 `FENCE_DEFAULT_STYLE`。发布工作流的 **default_style** 保持 `repository` 即可沿用该设置，也可在运行工作流时为本次发布选择其他样式。下次发布生效，已有个人偏好的访客继续使用自己的选择。本地构建也支持同名环境变量。

在本目录用 Node.js 24 运行：

```sh
npm ci --ignore-scripts
npm test
npm run build
npm start
```

打开 http://127.0.0.1:8080/ 。所有网页资源使用相对路径，产物也能挂在 GitHub 项目子路径下。构建会生成 Leaflet 与 MapLibre 浏览器文件、独立的 `config.js`、地图 worker、示例围栏 GeoJSON，并附带对应许可证。

运行浏览器验收时将 `COMPASS_BROWSER` 设为本机 Chrome 或 Edge 可执行文件的路径，构建后执行 `npm run test:browser`。该测试会把网页生成的两种 GeoJSON 都送入固件自带的配置页，用模拟设备接口接收，覆盖手机布局和计数服务中断。

正式站由 [Alexx-Powered/alexxpowered-site](https://github.com/Alexx-Powered/alexxpowered-site) 的 GitHub Pages 发布。在干净的构建目录生成静态文件，把产物放入主站 `main` 分支的 `fence-studio/` 并提交，即可更新正式地址。

如需让指南针仓库独立托管另一份站点，可在该仓库的 **Settings → Pages → Source** 选择 **GitHub Actions**，再在 **Actions → Publish fence studio to Pages → Run workflow** 选择默认分支运行。该工作流只部署至运行它的仓库。

## 浏览次数

正式站的计数器使用独立 Worker `fence-studio-view-counter` 和 D1 数据库 `fence-studio-views`。重建主站版本时，在运行 `npm run build` 的环境设置 `FENCE_COUNTER_URL=https://fence-studio-view-counter.hxr-working.workers.dev/api/view`。允许来源为 `https://alexxpowered.top`，数据库只累计总次数。

部署[独立计数 Worker 与 D1](counter/README.md) 后，将完整 HTTPS 地址（含 `/api/view`）设为 GitHub 仓库 **Actions variable** `FENCE_COUNTER_URL`，重新运行发布工作流。Worker 的允许来源填写实际 Pages 页面的 origin，如 `https://alexx-powered.github.io`，项目路径不属于 origin。也可以使用代理域名下的同源 Worker 路由。此地址是公开配置。请将数据库凭证留在 Cloudflare。

首次接入时，在 `counter/` 安装依赖后执行 `npx wrangler d1 create fence-studio-views`。将返回的数据库名和 ID 填入 `wrangler.jsonc`，同时设置 `ALLOWED_ORIGINS`。再执行 `npx wrangler d1 migrations apply fence-studio-views --remote` 初始化计数表，最后执行 `npm run deploy` 并使用返回的 Worker 地址。这几步需要你希望承载计数器的 Cloudflare 账户。

每次加载页面仅发送一次空 POST，成功后显示累计浏览次数；刷新也会计数。同一次页面访问中的拖动、搜索、编辑、导出不计数。统计接口不可用时页面忽略本次统计。构建时不提供地址则关闭计数。

这个数字表示请求次数，可以被脚本刷高。为了控制成本，使用 Workers Free 与 D1 免费额度，保留超额时停止计数的行为。来源白名单只约束浏览器跨域访问。若以前单独发布过高德代理，切换完成后还需在原托管平台下线旧代理、停用专用 Key，才能关闭旧站的调用入口。[Workers 限额](https://developers.cloudflare.com/workers/platform/limits/) · [D1 计费](https://developers.cloudflare.com/d1/platform/pricing/)

## 地图与搜索服务

- 五套矢量底图均使用 OpenFreeMap，无需注册或 API Key。适配器优先显示地图数据提供的中文名称，缺少中文字段时保留原标签。底图与样式预览标注 OpenFreeMap、OpenMapTiles 与 OpenStreetMap。[OpenFreeMap](https://openfreemap.org/) · [官方样式](https://openfreemap.org/quick_start/) · [OpenMapTiles 名称字段](https://openmaptiles.org/docs/schema/)
- 浏览器不支持 WebGL、OpenFreeMap 样式/瓦片持续报错或初始化超时后，会自动切换 OSM 官方标准瓦片 `https://tile.openstreetmap.org/{z}/{x}/{y}.png`，并通过页面状态提示用户。OSM 底图保留署名、Referer 和浏览器正常缓存；请勿预取或用该服务制作离线地图包。公共服务有公平使用限制，无可用性保证。[OSM 瓦片使用政策](https://operations.osmfoundation.org/policies/tiles/)
- 构建将 `docs/examples/beihang-fence.geojson` 作为单独资源复制到发布目录。它仅供界面开关显示为参考图层，不会自动装入用户围栏、Target、编辑状态或导出数据。
- 地名仅在点击搜索时发给 Photon。经纬度与内置校区名称在本地处理。同一标签页缓存已取得的查询结果。公共 Photon 适合适量访问，大流量部署应换成可承担该流量的兼容实例。构建前设置 `FENCE_SEARCH_URL` 为兼容实例的 HTTPS 搜索路径；设置为空字符串即可仅保留本地搜索。[Photon 使用说明](https://github.com/komoot/photon#search-api)
- 围栏名称和顶点不发送到统计接口。瓦片服务会看到所浏览的地图范围，外部地名服务会收到手动提交的查询。公共站发布者应按实际运营地区核对地图服务适用要求。
