cmake_minimum_required(VERSION 3.20)

project(spider_power_meter_firmware C)

set(CMAKE_C_STANDARD 99)
set(CMAKE_C_STANDARD_REQUIRED ON)

add_library(spm_core
    drivers/accel.c
    drivers/ads1220.c
    drivers/battery.c
    drivers/strain_adc.c
    power_meter/calibration.c
    power_meter/calibration_session.c
    power_meter/cadence_calc.c
    power_meter/filters.c
    power_meter/imu_cadence.c
    power_meter/factory_calibration.c
    power_meter/power_calc.c
    power_meter/signal_pipeline.c
    power_meter/torque_calc.c
    power_meter/zero_capture.c
    storage/settings_storage.c
    wireless/ant_bpwr.c
    wireless/ble_cps.c
    wireless/spm_protocol.c
)

target_include_directories(spm_core PUBLIC
    app
    drivers
    power_meter
    storage
    wireless
)

if(NOT WIN32)
    target_link_libraries(spm_core PUBLIC m)
endif()

add_executable(spm_sim app/main.c)
target_link_libraries(spm_sim PRIVATE spm_core)

add_executable(spm_core_tests tests/test_power_meter_core.c)
target_link_libraries(spm_core_tests PRIVATE spm_core)

enable_testing()
add_test(NAME spm_core_tests COMMAND spm_core_tests)
