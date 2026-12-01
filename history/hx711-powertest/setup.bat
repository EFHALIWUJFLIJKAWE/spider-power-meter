@echo off
REM PowerTest Development Environment Setup for Windows
REM Automated setup script for nRF52840 nice!nano v2.0 project

echo.
echo ========================================
echo PowerTest Environment Setup
echo nRF52840 - nice!nano v2.0 Power Meter
echo ========================================
echo.

REM Check if Python is installed
python --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python not found!
    echo Please install Python 3.8+ from https://www.python.org
    exit /b 1
)

echo [OK] Python detected

REM Check if VS Code is installed
where code >nul 2>&1
if errorlevel 1 (
    echo [WARNING] VS Code not found in PATH
    echo Please install VS Code from https://code.visualstudio.com
    exit /b 1
)

echo [OK] VS Code detected

REM Install PlatformIO CLI
echo.
echo Installing PlatformIO CLI...
pip install platformio --upgrade

if errorlevel 1 (
    echo [ERROR] Failed to install PlatformIO
    exit /b 1
)

echo [OK] PlatformIO installed

REM Initialize PlatformIO
echo.
echo Initializing PlatformIO environment...
pio platform install nordicnrf52
pio board list | find "nice_nano_v2" >nul

if errorlevel 1 (
    echo [ERROR] Failed to setup nRF52 platform
    exit /b 1
)

echo [OK] nRF52 platform ready

REM Create project structure
echo.
echo Creating project directories...

if not exist ".pio" mkdir .pio
if not exist "include" mkdir include
if not exist "src" mkdir src
if not exist "lib" mkdir lib
if not exist ".vscode" mkdir .vscode

echo [OK] Directories created

REM Download dependencies
echo.
echo Downloading libraries... (this may take a few minutes)
pio lib install adafruit/Adafruit\ Bluefruit\ LE\ nRF52\ Library
pio lib install jrowberg/MPU6050
pio lib install bogde/HX711

echo.
echo ========================================
echo Setup Complete!
echo ========================================
echo.
echo Next steps:
echo 1. Open PowerTest folder in VS Code
echo 2. Install recommended extensions (prompt will appear)
echo 3. Connect nice!nano via USB
echo 4. Run: Ctrl+Shift+B to build
echo 5. Run task: PlatformIO: Upload to flash firmware
echo.
echo For more info, see README.md and SETUP_GUIDE.md
echo.
pause
