#pragma once
#include "Arduino.h"
struct MockFs { bool begin() { return false; } bool exists(const char*) { return false; } bool remove(const char*) { return false; } };
extern MockFs InternalFS;
namespace Adafruit_LittleFS_Namespace {
enum { FILE_O_READ, FILE_O_WRITE };
struct File {
    File(const char*, int, MockFs&) {}
    explicit operator bool() const { return false; }
    size_t size() { return 0u; }
    int read(void*, size_t) { return 0; }
    size_t write(const uint8_t*, size_t) { return 0u; }
    void close() {}
    void flush() {}
};
}
