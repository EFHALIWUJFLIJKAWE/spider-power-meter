#pragma once

#include <cstddef>
#include <cstdint>

struct MockWire {
    void setPins(int, int) {}
    void begin() {}
    void setClock(unsigned long) {}
    void beginTransmission(uint8_t) {}
    void write(uint8_t) {}
    uint8_t endTransmission(bool = true) { return 4u; }
    size_t requestFrom(uint8_t, size_t, bool) { return 0u; }
    int read() { return -1; }
};
extern MockWire Wire;
