#pragma once
#include <cstddef>
#include <cstdint>
#include <cmath>
using std::isfinite;
#define LOW 0
#define HIGH 1
#define OUTPUT 1
#define INPUT 0
#define LED_BUILTIN 13
#define HEX 16
#define taskENTER_CRITICAL() ((void)0)
#define taskEXIT_CRITICAL() ((void)0)
extern uint32_t mock_us;
inline uint32_t millis() { return mock_us / 1000u; }
inline uint32_t micros() { return mock_us; }
inline void pinMode(int, int) {}
inline void digitalWrite(int, int) {}
inline int digitalRead(int) { return 0; }
inline void delayMicroseconds(uint32_t us) { mock_us += us; }
inline void analogReadResolution(int) {}
inline uint16_t analogRead(int) { return 1000u; }
struct MockSerial {
    void begin(int) {}
    template<typename... T> void print(T...) {}
    template<typename... T> void println(T...) {}
};
extern MockSerial Serial;
struct MockPower { uint32_t RESETREAS = 0u; };
extern MockPower mock_power;
#define NRF_POWER (&mock_power)
