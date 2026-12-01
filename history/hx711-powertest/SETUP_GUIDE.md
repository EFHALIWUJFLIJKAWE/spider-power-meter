# PowerTest 开发环境部署指南

## 环境要求

- **操作系统**: Windows 10/11 (或 macOS/Linux)
- **VS Code**: 最新版本
- **Python**: 3.8+ (PlatformIO需要)
- **Git**: 可选（版本控制）

## 第一步：安装核心工具

### 1. 安装VS Code

如果还未安装，从 [code.visualstudio.com](https://code.visualstudio.com) 下载安装。

### 2. 安装PlatformIO IDE扩展

在VS Code中：
1. 打开Extensions (Ctrl+Shift+X)
2. 搜索 `PlatformIO IDE`
3. 点击Install
4. 等待安装完成并重启VS Code

### 3. 安装 Python 和依赖

```bash
# 检查Python版本
python --version  # 应为 3.8+

# 安装PlatformIO CLI (可选，PlatformIO IDE已包含)
pip install platformio
```

## 第二步：项目初始化

### 1. 打开项目

在VS Code中：
- File → Open Folder
- 选择 `<LOCAL_HOME>\Desktop\powertest`
- 当弹出"信任工作区"时，点击 "Trust"

### 2. PlatformIO初始化

首次打开项目时，PlatformIO会自动：
- 下载nRF52840工具链
- 安装Bluefruit库和其他依赖
- 生成`.pio`文件夹

这可能需要5-10分钟，请耐心等待。

查看进度：
- 点击底部的 PlatformIO 图标
- 或查看 Output 窗口

### 3. VSCode 智能感知配置

一旦`.pio`文件夹生成后：

```bash
# 生成编译数据库（用于启用智能感知）
pio run -e nice_nano_v2 --verbose
```

刷新VS Code (Ctrl+Shift+P → Reload Window) 后，C++智能感知应该可用。

## 第三步：连接硬件

### nice!nano 引脚图

```
           GND
            |
    ┌─────────────────┐
    │  nice!nano v2   │
    │                 │
    │ D1  D0  GND     │ USB
    │ TX  RX  RST     │
    │                 │
    │ D2(SDA)   D3(SCL)
    │ A0  A1  A2 A3(VBAT)
    │ D4  D5  D6  D7
    │ D8  D9  D10 D11
    │ D12 D13 D14 D15
    │ TX2 RX2 D18 D19
    │     GND         │
    └─────────────────┘
```

### 传感器接线

#### MPU6050 (I2C)

```
MPU6050        nice!nano
VCC    ----    3.3V
GND    ----    GND
SDA    ----    D2 (P0.17)
SCL    ----    D3 (P0.20)
INT    ----    D16 (可选)
```

**注意**: 需要10k欧上拉电阻！

#### HX711 应变传感器

```
HX711          nice!nano
VCC    ----    3.3V
GND    ----    GND
DT     ----    D4 (或其他数字引脚)
SCK    ----    D5 (或其他数字引脚)
```

编辑 `include/config.h` 修改引脚定义：
```cpp
#define HX711_DOUT_PIN 4   // 改为你的DT引脚
#define HX711_CLK_PIN  5   // 改为你的SCK引脚
```

#### 电池检测

```
nice!nano 内置LiPo连接器
- 通过模拟引脚A3自动检测
- 无需额外接线
```

## 第四步：构建测试

### 编译项目

**方法1: 使用VS Code任务**
```
Ctrl + Shift + B  →  选择 "PlatformIO: Build (nice_nano_v2)"
```

**方法2: 使用命令行**
```bash
cd <LOCAL_HOME>\Desktop\powertest
pio run -e nice_nano_v2
```

**预期输出**:
```
...
Building .pio/build/nice_nano_v2/firmware.elf
...
======================= [SUCCESS] ... =======================
```

### 常见编译错误

#### 错误: "找不到库"

```
解决:
1. PlatformIO → Libraries → Manage Libraries
2. 搜索并安装缺失的库
3. 或运行: pio lib install
```

#### 错误: "无法找到编译器"

```
解决:
1. 确保网络连接正常
2. PlatformIO会自动下载工具链
3. 如果失败，清理并重试:
   pio run -e nice_nano_v2 --target clean
   pio run -e nice_nano_v2
```

## 第五步：固件上传

### 进入引导加载程序

nice!nano 使用UF2引导加载程序。激活方法：

1. **双击复位按钮** (nice!nano上的小按钮)
2. 应该会看到LED闪烁，表示进入"NICENANO"驱动模式
3. 此时设备会作为USB驱动器显示

### 上传固件

**方法1: 使用VS Code**
```
终端 → 运行任务 → "PlatformIO: Upload (nice_nano_v2)"
```

**方法2: 使用命令行**
```bash
pio run -e nice_nano_v2 -t upload
```

**方法3: 手动拖放**
```
1. 双击复位按钮进入UF2引导
2. 复制 .pio/build/nice_nano_v2/firmware.uf2
3. 粘贴到 NICENANO 驱动器
4. 设备会自动复位并运行新固件
```

## 第六步：调试和监控

### 启用调试输出

编辑 `src/main.cpp`，取消注释：
```cpp
#define DEBUG        // 串口调试
#define BLE_LOGGING  // BLE日志
```

重新编译并上传。

### 查看串口输出

**方法1: VS Code任务**
```
终端 → 运行任务 → "PlatformIO: Monitor"
```

**方法2: 命令行**
```bash
pio device monitor --baud 115200
```

**预期输出**:
```
Initialization Complete. No SD Card.
Getting velocity...
Getting force...
...
```

## 第七步：传感器校准

### 标定应变传感器

1. 启用校准模式：
```cpp
#define CALIBRATE
```

2. 编译并上传

3. 运行校准程序（监控串口输出）

4. 根据提示：
   - 扣除皮重
   - 放置已知质量
   - 记录标定值

5. 更新 `config.h` 中的标定参数：
```cpp
#define LOAD_OFFSET xxxxx
#define HX711_MULT  xxxxxxxx
```

6. 禁用校准，重新编译上传

### 陀螺仪零点补偿

在无踩踏状态下记录陀螺仪输出，使用该值设置GYRO_OFFSET。

## 常见问题排查

### Q1: 无法识别设备
```
检查列表:
- 确保USB驱动程序已安装
- 运行: pio device list
- 尝试不同的USB端口和线缆
```

### Q2: 编译时找不到头文件
```
解决:
1. 删除 .pio 文件夹
2. 关闭VS Code
3. 重新打开VS Code
4. 等待PlatformIO重新初始化
```

### Q3: 上传失败（超时）
```
步骤:
1. 按住nice!nano按钮3秒进入UF2模式
2. 在命令行运行: pio run -e nice_nano_v2 -t upload -v
3. 如果还是失败，尝试擦除设备:
   pio run -e nice_nano_v2 -t erase
```

### Q4: BLE连接失败
```
检查:
- 确保 bleSetup() 正确初始化Bluefruit
- 检查设备名称是否为 "JrvsPwr"
- 查看串口调试输出中的错误信息
```

## 扩展开发

### 添加新功能

1. 在 `include/` 中创建新的头文件
2. 在 `src/main.cpp` 或新的 `.cpp` 文件中实现
3. 重建项目

### 使用额外的库

编辑 `platformio.ini`，添加到 `lib_deps`:
```ini
lib_deps =
    existing-library
    new-library-name @ ^1.2.3
```

### 调整编译选项

编辑 `platformio.ini` 中的 `build_flags`:
```ini
build_flags =
    -DNRF52840_XXAA
    -O2              # 优化级别
    -Wall -Wextra    # 更多警告
```

## 性能优化建议

### 1. 编译优化

```ini
build_flags = -O2  # O2 优化（平衡速度/大小）
```

### 2. 减少调试输出

禁用DEBUG和BLE_LOGGING宏以减少代码大小和RAM占用。

### 3. 硬件considerations

- nice!nano内置RAM仅256KB，注意缓冲区大小
- 使用 `F("")` 宏把字符串存储在闪存中而非RAM

## 下一步

1. ✅ 实现 `gyroSetup()` 和 `gyro_read()` 函数
2. ✅ 实现 `loadSetup()` 和 `load_read()` 函数  
3. ✅ 实现 `bleSetup()` 和 BLE功率服务
4. ✅ 进行传感器标定和功率计算测试
5. ✅ 优化功率计算算法准确性

## 资源链接

- [nRF52840 文档](https://infocenter.nordicsemi.com/index.jsp?topic=%2Fug_nrf52840_dk%2FUG%2Fnrf52840_DK_intro.html)
- [PlatformIO 文档](https://docs.platformio.org)
- [Adafruit Bluefruit 库](https://github.com/adafruit/Adafruit_nRF52_Arduino)
- [nice!nano 项目](https://nicekeyboards.com)

## 获取帮助

如遇问题，检查以下资源：
- PlatformIO 官方论坛
- nRF52840 开发者社区
- GitHub Issues（相关库的项目）
