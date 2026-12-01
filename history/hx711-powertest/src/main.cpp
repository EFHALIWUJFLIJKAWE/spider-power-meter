/**
 * Main - Optimized for nRF52840 ProMicro (nice!nano v2.0)
 * Architecture: Single-sided Strain Gauge (Force * 2)
 * SD Logging Removed
 */
 
#include <Wire.h>
#include <bluefruit.h>

#include "MPU6050.h"
#include "HX711.h"

// ================= 功率计核心参数配置 =================
//#define DEBUG
//#define BLE_LOGGING
//#define CALIBRATE

// 曲柄长度 (单位: 米)
#define CRANK_RADIUS 0.1725

// 这里的参数需要根据你实际的拉力计标定结果进行调整
#define LOAD_OFFSET 255904.f
#define HX711_MULT  -2466.8989547
#define GYRO_OFFSET -31

// 如果踩踏时功率显示为负数，请将 -1 改为 1
#define HOOKEDUPLOADBACKWARDS -1
#define DEV_NAME "JrvsPwr"

// ================= 硬件引脚定义 (针对 nice!nano) =================

// nice!nano v2 电池测量引脚映射到 A3 (内部 P0.04)
#define VBATPIN A3 

// nice!nano 蓝色指示灯 (内部 P0.15)
#define LED_PIN LED_BUILTIN 

// ================= 其他常量定义 =================

// 采样循环延迟 (ms)
#define LOOP_DELAY 70

// 最小更新频率 (ms)
#define MIN_UPDATE_FREQ 1500

MPU6050 gyro;
HX711 load;

// 函数声明
void gyroSetup();
void loadSetup();
void bleSetup();
float getNormalAvgVelocity(float dps);
double getAvgForce(double force);
float getCircularVelocity(float avgDps);
void blePublishLog(const char* format, ...);
void blePublishPower(int16_t power, uint16_t totalCrankRevs, long timeNow);
void blePublishBatt(uint8_t batt);

void setup() {
  // ProMicro 默认 I2C 引脚: SDA(P0.17/D2), SCL(P0.20/D3)
  Wire.begin();
  Serial.begin(115200);

  // 初始化传感器和蓝牙 (这些函数需在对应的 .cpp/.h 中实现)
  gyroSetup();
  loadSetup();
  bleSetup();

  pinMode(LED_PIN, OUTPUT);

#ifdef DEBUG
  Serial.println(F("Initialization Complete. No SD Card."));
#endif
}

void loop() {
  static const float MIN_DOUBLE = -100000.f;
  static const float MAX_DOUBLE = 100000.f;

  static float dps = 0.f;
  static float avgDps = 0.f;
  static uint16_t totalCrankRevs = 0;
  static double force = 0.f;
  static double avgForce = 0.f;
  static double maxForce = MIN_DOUBLE;
  static double minForce = MAX_DOUBLE;
  static long lastUpdate = millis();
  static long lastInfrequentUpdate = millis();
  static int16_t numPolls = 0;

  // 获取角速度 (度/秒)
  dps = getNormalAvgVelocity(dps);
  avgDps += dps;

  // 获取负载单元 (HX711) 压力
  force = getAvgForce(force);
  
  // 采样极值处理
  if (force > maxForce) maxForce = force;
  if (force < minForce) minForce = force;
  avgForce += force;

  numPolls += 1;

#ifdef BLE_LOGGING
  blePublishLog("F%.1f|%.1f %d", (float)force, dps, numPolls);
#endif

  if (Bluefruit.connected()) {
    long timeNow = millis();
    long timeSinceLastUpdate = timeNow - lastUpdate;
    bool pedaling = false;
    
    // 判断是否到达更新时间 (基于踩踏频率)
    if (timeSinceLastUpdate > updateTime(dps, &pedaling) && numPolls > 2) {
      
      // 计算平均角速度
      avgDps = avgDps / numPolls;
      
      // 去除采样极值后的平均压力
      avgForce = (avgForce - minForce - maxForce) / (numPolls - 2);

      // 将角速度转换为圆周线速度 (m/s)
      float mps = getCircularVelocity(avgDps);

      // 计算功率
      int16_t power = calcPower(mps, avgForce);

#ifdef DEBUG
      Serial.print(F("Pwr: ")); Serial.println(power);
#endif

      if (pedaling) {
        totalCrankRevs += 1;
      }
      
      // 发送 BLE 功率数据
      blePublishPower(power, totalCrankRevs, timeNow);

      // 重置循环变量
      lastUpdate = timeNow;
      numPolls = 1;
      avgDps = 0;
      avgForce = 0;
      maxForce = MIN_DOUBLE;
      minForce = MAX_DOUBLE;

      // 电池检测 (每 5 分钟更新一次)
      if ((timeNow - lastInfrequentUpdate) > (1000 * 60 * 5)) {
        blePublishBatt(checkBatt());
        lastInfrequentUpdate = timeNow;
      }
    }
  }

  delay(LOOP_DELAY);
}

/**
 * 计算功率 (单侧贴片逻辑)
 * 公式: 功率 = 2 * (力 * 速度)
 */
int16_t calcPower(double footSpeed, double force) {
  // 单侧传感器，结果乘以 2 估算双腿总功率
  return (int16_t)(2.0 * force * footSpeed);
}

/**
 * 电池电量检测 (针对 nice!nano v2.0 分压电阻优化)
 */
uint8_t checkBatt() {     
    float measuredvbat = analogRead(VBATPIN);
    
    // nice!nano v2 分压换算系数约为 1.403 (2M / (806k + 2M))
    measuredvbat *= 1.403;  
    measuredvbat *= 3.3;  // 参考电压 3.3V
    measuredvbat /= 1024; // 10 位精度

    if (measuredvbat > 4.1) return 100;
    if (measuredvbat > 3.9) return 90;
    if (measuredvbat > 3.7) return 70;
    if (measuredvbat > 3.5) return 40;
    if (measuredvbat > 3.3) return 20;
    return 5;
}

/**
 * 计算更新间隔
 */
float updateTime(float dps, bool *pedaling) {
  float del = min(MIN_UPDATE_FREQ, 1000.f * (360.f / dps));
  if (del < MIN_UPDATE_FREQ) {
      *pedaling = true;
  }
  return (del - (0.5 * (LOOP_DELAY + 30)));
}

// ================= 传感器初始化函数 (需完成实现) =================

void gyroSetup() {
#ifdef DEBUG
  Serial.println(F("Initializing MPU6050..."));
#endif
  // TODO: 实现MPU6050初始化
  // gyro.initialize();
  // if (!gyro.testConnection()) {
  //   Serial.println(F("MPU6050 connection failed!"));
  // }
}

void loadSetup() {
#ifdef DEBUG
  Serial.println(F("Initializing HX711..."));
#endif
  // TODO: 实现HX711初始化和校准
  // load.begin(DOUT_PIN, CLK_PIN);
  // load.set_offset(LOAD_OFFSET);
  // load.set_scale(HX711_MULT);
}

void bleSetup() {
#ifdef DEBUG
  Serial.println(F("Initializing Bluefruit..."));
#endif
  // TODO: 实现Bluefruit初始化
  // Bluefruit.begin();
  // Bluefruit.setName(DEV_NAME);
}

float getNormalAvgVelocity(float dps) {
#ifdef DEBUG
  Serial.println(F("Getting velocity..."));
#endif
  // TODO: 从MPU6050读取角速度
  return 0.0f;
}

double getAvgForce(double force) {
#ifdef DEBUG
  // Serial.println(F("Getting force..."));
#endif
  // TODO: 从HX711读取压力
  return 0.0;
}

float getCircularVelocity(float avgDps) {
  // 圆周线速度 = 角速度 * 半径
  // 首先将角度每秒转换为弧度每秒
  float rps = avgDps / 360.0f;  // revolutions per second
  float radPerSec = rps * 2.0f * PI;  // radians per second
  float mps = radPerSec * CRANK_RADIUS;  // meters per second
  return mps;
}

void blePublishLog(const char* format, ...) {
  // TODO: 实现BLE日志发送
#ifdef DEBUG
  Serial.print(F("BLE Log: "));
  // va_list args;
  // va_start(args, format);
  // vprintf(format, args);
  // va_end(args);
  Serial.println();
#endif
}

void blePublishPower(int16_t power, uint16_t totalCrankRevs, long timeNow) {
  // TODO: 实现功率数据BLE发送
#ifdef DEBUG
  Serial.print(F("Power: ")); Serial.print(power);
  Serial.print(F(" W, Revs: ")); Serial.println(totalCrankRevs);
#endif
}

void blePublishBatt(uint8_t batt) {
  // TODO: 实现电池电量BLE发送
#ifdef DEBUG
  Serial.print(F("Battery: ")); Serial.print(batt); Serial.println(F("%"));
#endif
}
