@echo off

REM The addon repositories are single CMake projects: the entry script of the
REM addon platform (fib-addon) calls the shared build driver, which configures
REM and builds the project of this directory in one pass:
REM
REM   build.cmd x64 release -j8

cd /d "%~dp0"

REM The NeuTTS runtime requires clang-cl on Windows, while fib-addon\scripts\build.cmd
REM forces the MSVC toolset (BUILD_WITH_MSVC=1).  Select the ClangCL toolset
REM through the build driver's extra CMake args instead.
set "BUILD_CMAKE_EXTRA_ARGS=-T ClangCL %BUILD_CMAKE_EXTRA_ARGS%"

call "fib-addon\scripts\build.cmd" %*
