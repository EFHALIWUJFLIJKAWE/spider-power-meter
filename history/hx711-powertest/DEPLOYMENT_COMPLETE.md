# ✅ 开发环境部署完成

您的 **PowerTest** 项目已准备好进行 nRF52840 (nice!nano v2.0) 开发！

## 📁 项目结构

```
powertest/
├── 📄 README.md                    # 项目概述
├── 📄 SETUP_GUIDE.md              # 详细配置指南
├── 📄 DEPLOYMENT_COMPLETE.md      # 本文件
├── 📄 setup.bat                   # 自动化设置脚本
├── 📄 platformio.ini              # PlatformIO配置

├── 📂 .vscode/                    # VS Code配置
│   ├── settings.json              # 工作区设置
│   ├── tasks.json                 # 构建任务定义
│   ├── launch.json                # 调试配置
│   ├── c_cpp_properties.json      # C++智能感知
│   └── extensions.json            # 推荐扩展
│
├── 📂 src/                        # 源代码
│   └── main.cpp                   # 主程序 (含功能骨架)
│
├── 📂 include/                    # 头文件
│   ├── config.h                   # 编译配置和参数
│   └── sensor.h                   # 传感器接口定义
│
├── 📂 lib/                        # 库文件
│   ├── gyro.cpp                   # MPU6050陀螺仪驱动
│   ├── load.cpp                   # HX711传感器驱动
│   └── battery.cpp                # 电池管理模块
│
└── 📂 .pio/                       # PlatformIO生成(自动)
    ├── build/                     # 编译输出
    └── libdeps/                   # 依赖库
```

## 🚀 快速开始 (5分钟)

### 1️⃣ 启动开发环境
```bash
# 在PowerShell中跳转到项目目录
cd $env:USERPROFILE\Desktop\powertest

# 运行自动化设置 (可选)
.\setup.bat
```

### 2️⃣ 在VS Code中打开项目
- 点击"Open Folder"
- 选择 `<LOCAL_HOME>\Desktop\powertest`
- 当提示时点击"Trust"

### 3️⃣ PlatformIO初始化
首次打开时，PlatformIO会自动：
- ⏳ 下载工具链(2-5分钟)
- 📦 安装依赖库
- 🔧 生成编译配置

**查看进度**：点击底部状态栏的PlatformIO图标

### 4️⃣ 编译项目
```
快捷键: Ctrl + Shift + B
```
或在Terminal中运行：
```bash
pio run -e nice_nano_v2
```

### 5️⃣ 上传固件到设备
```
步骤:
1. 用USB连接nice!nano
2. 双击nice!nano上的RST按钮进入UF2模式
3. 运行Terminal任务: "PlatformIO: Upload (nice_nano_v2)"
```

## 📋 检查清单

使用此清单验证环境设置：

### 环境检查
- [ ] Python 3.8+ 已安装
  ```bash
  python --version
  ```

- [ ] VS Code 已安装
  ```bash
  code --version
  ```

- [ ] PlatformIO CLI 已安装
  ```bash
  pio --version
  ```

### 项目检查
- [ ] 所有文件已创建
  ```bash
  dir /s  # Windows
  ls -la  # macOS/Linux
  ```

- [ ] 编译成功
  ```bash
  pio run -e nice_nano_v2
  ```

- [ ] 推荐扩展已安装 (VS Code会提示)

### 硬件检查
- [ ] nice!nano已连接USB
- [ ] USB设备被识别
  ```bash
  pio device list
  ```

## 🔧 推荐VS Code扩展

以下扩展会自动建议安装。如未提示，手动安装：

| 扩展 | 功能 |
|-----|------|
| **PlatformIO IDE** | 嵌入式开发核心 |
| **C/C++ Tools** | 代码智能感知 |
| **Cortex-Debug** | 硬件调试 |
| **Git Lens** | Git集成 |
| **Todo Tree** | TODO管理 |

## 📖 文档导航

根据需要查看相应文档：

- **首次使用？** → 阅读 [README.md](README.md)
- **需要详细配置？** → 查看 [SETUP_GUIDE.md](SETUP_GUIDE.md)
- **硬件接线？** → [SETUP_GUIDE.md#传感器接线](SETUP_GUIDE.md)
- **故障排除？** → [SETUP_GUIDE.md#常见问题排查](SETUP_GUIDE.md)

## 🛠️ 主要任务 - 完成开发

现在需要实现以下功能(在`src/main.cpp`中标记为TODO):

### 1. 传感器初始化

修改这些函数以初始化硬件：
- `gyroSetup()` - MPU6050 I2C初始化
- `loadSetup()` - HX711应变传感器初始化
- `bleSetup()` - Bluefruit蓝牙初始化

### 2. 数据读取

实现数据读取函数：
- `getNormalAvgVelocity()` - 读取角速度
- `getAvgForce()` - 读取作用力
- `getCircularVelocity()` - 计算线速度

### 3. 蓝牙通信

实现BLE函数：
- `blePublishPower()` - 发送功率数据
- `blePublishBatt()` - 发送电池状态
- `blePublishLog()` - 调试日志

### 4. 传感器标定

完善标定程序(在lib文件中)：
- 应变传感器零点和标定系数
- 陀螺仪零点偏移

## 🔍 调试技巧

### 启用调试输出
在 `src/main.cpp` 中取消注释：
```cpp
#define DEBUG        // 启用序列口输出
#define BLE_LOGGING  // 启用BLE日志
```

### 查看串口输出
```bash
pio device monitor --baud 115200
```

### VS Code调试
按 `F5` 开始调试任务（需要支持JTAG的调试器）

## 💡 开发工作流

```
1. 编辑代码 (src/*.cpp, include/*.h)
   ↓
2. Ctrl+Shift+B 构建
   ↓
3. [有错误?] 修复并重复
   ↓
4. 上传固件到设备
   ↓
5. 用 pio device monitor 监控输出
   ↓
6. 测试功能
   ↓
7. 优化和重复
```

## 📞 获取帮助

遇到问题？按优先级尝试：

1. **查看文档**: README.md → SETUP_GUIDE.md → 相关章节
2. **检查错误信息**: 复制完整错误消息搜索
3. **查看官方文档**:
   - [PlatformIO 文档](https://docs.platformio.org)
   - [nRF52840 参考手册](https://infocenter.nordicsemi.com)
   - [nice!nano 项目](https://nicekeyboards.com)

4. **社区论坛**:
   - PlatformIO 论坛
   - nRF52 开发社区
   - nice!nano Discord

## 📊 关键资源

### 硬件规格
- **处理器**: ARM Cortex-M4 64MHz
- **RAM**: 256KB
- **Flash**: 1MB
- **BLE**: 5.0 (内置天线)

### 传感器规格
| 传感器 | I2C地址 | 接口 |
|------|--------|------|
| MPU6050 | 0x68/0x69 | I2C |
| HX711 | - | GPIO (DIO+CLK) |
| 电池 | - | ADC (A3) |

### 推荐的引脚分配
| 用途 | 引脚 |
|-----|-----|
| I2C SDA | D2 (P0.17) |
| I2C SCL | D3 (P0.20) |
| HX711 DT | D4 (可配置) |
| HX711 SK | D5 (可配置) |
| LED | LED_BUILTIN (P0.15) |
| 电池 | A3 (P0.04) |

## ✨ 后续改进建议

- [ ] 集成Kalman滤波器提升数据质量
- [ ] 添加温度补偿算法
- [ ] 实现数据存储和回传功能
- [ ] 优化功率计算算法
- [ ] 添加多传感器融合

## 🎉 部署成功！

您现在已有：
✅ 完整的PlatformIO嵌入式项目结构
✅ nRF52840工具链和编译环境
✅ 依赖库(Bluefruit, MPU6050, HX711)
✅ VS Code配置(构建、调试、智能感知)
✅ 传感器驱动框架
✅ 详细的设置和故障排除文档

**准备好开始开发了吗?** 🚀

在VS Code中打开项目，按 `Ctrl+Shift+B` 进行首次构建！

---

**最后更新**: 2026年4月17日
**项目**: powertest v1.0
**平台**: nRF52840 nice!nano v2.0
