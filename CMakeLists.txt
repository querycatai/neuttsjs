cmake_minimum_required(VERSION 3.20)

# fib-addon entry: config.cmake selects the compiler/toolchain before project().
include(fib-addon/build_tools/cmake/config.cmake)

get_filename_component(name ${CMAKE_CURRENT_SOURCE_DIR} NAME)
project(${name} LANGUAGES C CXX)

# Upstream's runtime/CMakeLists.txt forces the static MSVC runtime
# (CMAKE_MSVC_RUNTIME_LIBRARY MultiThreaded) for libneutts and its dependencies.
# The addon links libneutts statically, so it must compile with the same runtime
# or lld-link fails with:
#   error: /failifmismatch: mismatch detected for 'RuntimeLibrary'
# fib-addon also targets the static runtime on Windows (-D_LIB / libcmt).
if(MSVC)
    set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreaded)
endif()

file(GLOB_RECURSE src_list "${PROJECT_SOURCE_DIR}/src/*.c*")

# Create the .node target (also runs fib-addon option checks before the
# upstream runtime targets are configured).
include(fib-addon/common.cmake)

# Only override upstream defaults the addon needs.
set(NEUTTS_CLI OFF CACHE BOOL "" FORCE)
set(NEUTTS_TELEMETRY_DEFAULT -1 CACHE STRING "" FORCE)

# Keep release artifacts portable: upstream's GGML_NATIVE default enables
# -march=native (or MSVC's host SIMD probe), which makes binaries depend on the
# runner CPU and fails under clang 18 on AVX-512 runners (avx512vlbwintrin.h
# requires evex512).  GGML_NATIVE OFF selects the AVX2/FMA/F16C baseline.
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)

# The old LoongArch cross GCC (loong64 image) lacks the -mlsx/-mlasx flags.
if(BUILD_ARCH STREQUAL "loong64")
    set(GGML_LASX OFF CACHE BOOL "" FORCE)
    set(GGML_LSX OFF CACHE BOOL "" FORCE)
endif()

# fib-addon passes cross compiler flags without setting CMake's system processor;
# map BUILD_ARCH so ggml selects the target backend and skips host-native probes.
if(NOT APPLE AND NOT WIN32)
    set(_neutts_arch_map
        x64 x86_64 ia32 i686 arm armv7l arm64 aarch64
        ppc64 ppc64le riscv64 riscv64 loong64 loongarch64 loong64ow loongarch64 mips64 mips64)
    list(FIND _neutts_arch_map "${BUILD_ARCH}" _neutts_arch_idx)
    if(NOT _neutts_arch_idx EQUAL -1)
        math(EXPR _neutts_arch_idx "${_neutts_arch_idx} + 1")
        list(GET _neutts_arch_map ${_neutts_arch_idx} CMAKE_SYSTEM_PROCESSOR)
    endif()
    if(NOT BUILD_ARCH STREQUAL "x64")
        set(CMAKE_CROSSCOMPILING TRUE)
    endif()
    if(BUILD_ARCH STREQUAL "ia32")
        add_compile_options(-msse2 -mfpmath=sse)
    endif()
endif()

# Apply the pinned-upstream source fixes (see tools/patch-upstream.cmake).
include(${CMAKE_CURRENT_SOURCE_DIR}/tools/patch-upstream.cmake)

add_subdirectory(neutts/runtime runtime)

# Windows ARM64's size_t is unsigned long long; open_jtalk's StringBuffer only
# enables its unsigned-long-long stream operator on non-Windows platforms or
# VS2010's x64 check, making os_ << size_t ambiguous.
if(WIN32 AND BUILD_ARCH STREQUAL "arm64")
    target_compile_definitions(neutts_openjtalk PRIVATE HAVE_UNSIGNED_LONG_LONG_INT)
endif()

target_link_libraries(${name} neutts)

# The RISC-V build image's GNU ld 2.34 cannot merge Clang 18's z* extension
# attributes; strip .riscv.attributes from inputs before linking the addon.
if(NOT APPLE AND NOT WIN32 AND BUILD_ARCH STREQUAL "riscv64")
    find_program(NEUTTS_RISCV_OBJCOPY
        NAMES riscv64-linux-gnu-objcopy llvm-objcopy-18 llvm-objcopy objcopy
        REQUIRED)
    add_custom_command(TARGET ${name} PRE_LINK
        COMMAND ${CMAKE_COMMAND}
            -DNEUTTS_OBJCOPY=${NEUTTS_RISCV_OBJCOPY}
            -DNEUTTS_BUILD_DIR=${CMAKE_BINARY_DIR}
            -DNEUTTS_BIN_DIR=${BT_BIN_DIR}
            -P ${CMAKE_CURRENT_SOURCE_DIR}/tools/strip-riscv-attributes.cmake
        VERBATIM)
endif()

if(UNIX AND NOT APPLE)
    target_link_options(${name} PRIVATE -Wl,--gc-sections -Wl,--exclude-libs,ALL)
endif()
