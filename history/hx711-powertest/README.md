# PowerTest - Bike Power Meter for nRF52840 (nice!nano v2.0)

功率计项目，基于nRF52840微控制器、MPU6050陀螺仪和HX711应变传感器。

## 硬件配置

### 微控制器
- **型号**: nRF52840（nice!nano v2.0）
- **特性**: 蓝牙5.0, 内置电池管理, 低功耗

### 传感器
- **MPU6050**: 6轴陀螺仪+加速度计 (I2C地址: 0x68)
- **HX711**: 24位模拟数字转换器（称重传感器驱动）
- **电池电压检测**: 通过A3引脚的分压电阻测量

### 硬件引脚映射

| 功能 | nRF52840引脚 | nice!nano引脚 |
|---|---|---|
| I2C SDA | P0.17 | D2 |
| I2C SCL | P0.20 | D3 |
| LED (蓝) | P0.15 | LED_BUILTIN |
| 电池检测 | P0.04 | A3 |
| HX711 DT | - | 需定义 |
| HX711 SCK | - | 需定义 |

## 项目结构

```
powertest/
├── platformio.ini          # PlatformIO项目配置
├── README.md              # 项目说明
├── .gitignore             # Git忽略文件
├── .vscode/               # VS Code配置
│   ├── settings.json      # 工作区设置
│   ├── tasks.json         # 构建任务
│   ├── launch.json        # 调试配置
│   └── c_cpp_properties.json  # C++智能感知
├── src/
│   └── main.cpp           # 主程序
├── include/               # 头文件（需创建）
│   └── config.h          # 配置头文件
├── lib/                   # 本地库（需创建）
└── .pio/                  # PlatformIO生成文件（自动）
```

## 依赖库

项目自动下载并管理以下库：

- **Adafruit Bluefruit LE nRF52 Library** - 蓝牙通信
- **MPU6050** - 陀螺仪驱动
- **HX711** - 应变传感器驱动
- **Wire** - I2C通信

## 快速开始

### 1. 安装环境

```bash
# 安装PlatformIO CLI（如果还没安装）
pip install platformio

# 或使用VS Code的PlatformIO IDE扩展
# Extensions → 搜索 "PlatformIO IDE"
```

### 2. 构建项目

```bash
# 方法1: 在VS Code中
# - 按 Ctrl+Shift+B 或
# - Terminal → Run Build Task → "PlatformIO: Build (nice_nano_v2)"

# 方法2: 命令行
pio run -e nice_nano_v2
```

### 3. 上传固件

```bash
# 确保nice!nano已通过USB连接
# 需要先进入UF2引导loader（双击复位按钮）

pio run -e nice_nano_v2 -t upload
```

### 4. 调试输出

```bash
# 监控串口输出
pio device monitor --baud 115200

# 或在VS Code中运行调试监控任务
```

## 功能说明

### 核心功能

1. **传感器数据采集**
   - 角速度：从MPU6050读取（单位：°/s）
   - 作用力：从HX711读取（加权传感器数据）

2. **功率计算**
   - 单侧传感器架构，自动乘以2估算总功率
   - 公式：功率(W) = 2 × 力(N) × 速度(m/s)

3. **蓝牙传输**
   - 定期发送功率数据
   - 电池电量检测（每5分钟更新）
   - 支持踩踏频率自适应更新

4. **电池管理**
   - nice!nano v2内置LiPo电池充电管理
   - 自动检测和报告电量百分比

## 配置参数

编辑 [src/main.cpp](src/main.cpp) 中的常数定义进行调整：

```cpp
#define CRANK_RADIUS 0.1725  // 曲柄长度(米)
#define LOAD_OFFSET 255904.f // HX711零点偏移
#define HX711_MULT -2466.8989547  // HX711标定系数
#define GYRO_OFFSET -31  // 陀螺仪零点偏移
#define LOOP_DELAY 70  // 采样循环延迟(ms)
#define MIN_UPDATE_FREQ 1500  // 最小更新频率(ms)
```

## 调试模式

启用调试输出，编辑源代码取消注释：

```cpp
#define DEBUG        // 启用串口调试输出
#define BLE_LOGGING  // 启用BLE日志传输
#define CALIBRATE    // 启用传感器标定模式
```

## 常见问题

### 1. 编译错误找不到库
```
解决：运行 pio run 时会自动下载依赖，或手动运行 pio lib install
```

### 2. 上传失败
```
确保：
- nice!nano已连接USB
- 设备被识别为COM口
- 先进入UF2引导loader（双击复位按钮）
- 运行 pio device list 查看可用端口
```

### 3. I2C通信失败
```
检查：
- 引脚连接（SDA: D2, SCL: D3）
- 上拉电阻（通常需要10k欧）
- MPU6050 I2C地址（默认0x68）
```

### 4. HX711读值异常
```
解决步骤：
1. 启用 #define CALIBRATE
2. 运行校准程序
3. 更新 LOAD_OFFSET 和 HX711_MULT
4. 禁用 #define CALIBRATE 并重新编译
```

## 接下来的步骤

1. 实现传感器初始化函数（gyroSetup, loadSetup）
2. 实现蓝牙通信函数（bleSetup, blePublish*）
3. 标定应变传感器和陀螺仪
4. 测试功率计算的准确性

## 相关资源

- [nRF52840文档](https://infocenter.nordicsemi.com/)
- [nice!nano文档](https://nicekeyboards.com/)
- [MPU6050库文档](https://github.com/jrowberg/i2cdevlib)
- [HX711库文档](https://github.com/bogde/HX711)
- [PlatformIO文档](https://docs.platformio.org/)

## 许可证

MIT License

## 作者

PowerTest Project
