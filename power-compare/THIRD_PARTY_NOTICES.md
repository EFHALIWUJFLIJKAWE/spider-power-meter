# 第三方依赖

实际固定版本见 `package.json` 与 `package-lock.json`；原始许可证保留在对应 npm 包中。

- `@garmin/fitsdk` 21.218.0：Garmin International，FIT Protocol License，见 `node_modules/@garmin/fitsdk/LICENSE.txt`。<https://github.com/garmin/fit-javascript-sdk>
- `echarts` 6.1.0：Apache-2.0。<https://github.com/apache/echarts>
- `lucide` 1.66.0：ISC。<https://github.com/lucide-icons/lucide>
- `papaparse` 5.7.0：MIT。<https://github.com/mholt/PapaParse>
- 开发工具 `vite` 8.3.5：MIT。<https://github.com/vitejs/vite>
- 桌面运行环境 `electron` 45.2.1：MIT；随 Electron 分发的 Chromium 等组件另有各自许可，参见软件目录中的 LICENSE/第三方许可文件。<https://github.com/electron/electron>
- 打包工具 `electron-builder` 26.18.0：MIT，仅用于构建，不随应用运行。<https://github.com/electron-userland/electron-builder>

本软件没有包含或导入 FIT//COMPARE、DCR Analyzer、GoldenCheetah 的实现代码。研究目录中的第三方发布页面快照不是新的应用源码或授权声明；对外发布时请排除研究快照，并审阅各依赖及其传递依赖的许可/NOTICE 要求。本文件不替代原始许可证或商业发布的许可检查。
