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

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

file(GLOB_RECURSE src_list "${PROJECT_SOURCE_DIR}/src/*.c*")

# Create the .node target (also runs fib-addon option checks before the
# upstream runtime targets are configured).
include(fib-addon/common.cmake)

# The addon links the runtime statically; don't build the upstream CLI target.
set(NEUTTS_CLI OFF CACHE BOOL "" FORCE)
set(NEUTTS_TESTS OFF CACHE BOOL "" FORCE)
set(NEUTTS_TELEMETRY_DEFAULT -1 CACHE STRING "" FORCE)
set(NEUTTS_CHINESE ON CACHE BOOL "" FORCE)
set(NEUTTS_JAPANESE ON CACHE BOOL "" FORCE)

# ggml's ARM native feature probe emits -mcpu=native, which 32-bit ARM GCC
# rejects and clang-cl rejects on Windows ARM64. Use the generic baseline on
# ARM targets instead (the build's own -march flags still apply).
if(BUILD_ARCH MATCHES "^(arm|arm64)$" OR (WIN32 AND CMAKE_SYSTEM_PROCESSOR MATCHES "ARM"))
    set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
endif()

# Upstream NeuTTS 2.0.1's IcuNumber.h uses int64_t without including <cstdint>;
# libstdc++ on Linux does not provide it through <string>. Apply the one-line fix
# to the submodule in place so the build works without forking upstream.
set(icunumber_h "${CMAKE_CURRENT_SOURCE_DIR}/neutts/runtime/src/runtime/text/include/normaliser/base/resources/IcuNumber.h")
if(EXISTS "${icunumber_h}")
    file(READ "${icunumber_h}" icunumber_h_text)
    string(FIND "${icunumber_h_text}" "#include <cstdint>" icunumber_has_cstdint)
    if(icunumber_has_cstdint EQUAL -1)
        string(REPLACE "#include <string>" "#include <cstdint>\n#include <string>" icunumber_h_text "${icunumber_h_text}")
        file(WRITE "${icunumber_h}" "${icunumber_h_text}")
    endif()
endif()

# Cross targets (iOS, Android, Windows ARM64) cannot execute the target-built
# icupkg that trims ICU's data at build time. Use the trimmed ICU 78.3 data
# checked in under tools/icu instead, patching upstream's ICU CMakeLists to skip
# building/running icupkg when it is present.
set(icu_cmake "${CMAKE_CURRENT_SOURCE_DIR}/neutts/runtime/cmake/icu/CMakeLists.txt")
set(icu_prebuilt "${CMAKE_CURRENT_SOURCE_DIR}/tools/icu/icudt78l.dat")
if(EXISTS "${icu_prebuilt}" AND EXISTS "${icu_cmake}")
    file(READ "${icu_cmake}" icu_cmake_text)
    string(FIND "${icu_cmake_text}" "NEUTTS_PREBUILT_ICU_DATA" icu_cmake_patched)
    if(icu_cmake_patched EQUAL -1)
        set(neutts_icu_old [=[set(NEUTTS_ICU_DATA ${CMAKE_CURRENT_BINARY_DIR}/icudt78l.dat)
set(items ${CMAKE_CURRENT_BINARY_DIR}/items)
file(MAKE_DIRECTORY ${items})
add_custom_command(OUTPUT ${NEUTTS_ICU_DATA}
    COMMAND neutts_icupkg -x ${CMAKE_CURRENT_SOURCE_DIR}/data.lst -d ${items} ${src}/data/in/icudt78l.dat
    COMMAND neutts_icupkg -tl -a ${CMAKE_CURRENT_SOURCE_DIR}/data.lst -s ${items} new ${NEUTTS_ICU_DATA}
    DEPENDS neutts_icupkg data.lst VERBATIM)
add_custom_target(neutts_icu_dat DEPENDS ${NEUTTS_ICU_DATA})]=])
        set(neutts_icu_new [=[# NEUTTS_PREBUILT_ICU_DATA: patched by neuttsjs, see the top-level CMakeLists.txt.
if(EXISTS "${CMAKE_SOURCE_DIR}/tools/icu/icudt78l.dat")
    set(NEUTTS_ICU_DATA "${CMAKE_SOURCE_DIR}/tools/icu/icudt78l.dat")
    add_custom_target(neutts_icu_dat)
else()
    set(NEUTTS_ICU_DATA ${CMAKE_CURRENT_BINARY_DIR}/icudt78l.dat)
    set(items ${CMAKE_CURRENT_BINARY_DIR}/items)
    file(MAKE_DIRECTORY ${items})
    add_custom_command(OUTPUT ${NEUTTS_ICU_DATA}
        COMMAND neutts_icupkg -x ${CMAKE_CURRENT_SOURCE_DIR}/data.lst -d ${items} ${src}/data/in/icudt78l.dat
        COMMAND neutts_icupkg -tl -a ${CMAKE_CURRENT_SOURCE_DIR}/data.lst -s ${items} new ${NEUTTS_ICU_DATA}
        DEPENDS neutts_icupkg data.lst VERBATIM)
    add_custom_target(neutts_icu_dat DEPENDS ${NEUTTS_ICU_DATA})
endif()]=])
        string(REPLACE "${neutts_icu_old}" "${neutts_icu_new}" icu_cmake_text "${icu_cmake_text}")
        file(WRITE "${icu_cmake}" "${icu_cmake_text}")
    endif()
endif()

# 32-bit Windows C objects use the _icudt78_dat symbol (leading underscore);
# the upstream data.c.in only emits the unprefixed name on Windows.
set(icu_data_c_in "${CMAKE_CURRENT_SOURCE_DIR}/neutts/runtime/cmake/icu/data.c.in")
if(EXISTS "${icu_data_c_in}")
    file(READ "${icu_data_c_in}" icu_data_c_in_text)
    string(FIND "${icu_data_c_in_text}" "!defined(_WIN64)" icu_data_c_in_patched)
    if(icu_data_c_in_patched EQUAL -1)
        set(neutts_icu_data_old [=[#elif defined(_WIN32)
#define SECTION ".section .rdata,\"dr\"\n"
#define SYMBOL "icudt78_dat"]=])
        set(neutts_icu_data_new [=[#elif defined(_WIN32)
#define SECTION ".section .rdata,\"dr\"\n"
#if !defined(_WIN64)
#define SYMBOL "_icudt78_dat"
#else
#define SYMBOL "icudt78_dat"
#endif]=])
        string(REPLACE "${neutts_icu_data_old}" "${neutts_icu_data_new}" icu_data_c_in_text "${icu_data_c_in_text}")
        file(WRITE "${icu_data_c_in}" "${icu_data_c_in_text}")
    endif()
endif()

# ggml uses the 64-bit-only _pdep_u64 intrinsic whenever BMI2 is enabled, which
# fails on 32-bit x86 targets where -march=native can still define __BMI2__.
# Restrict those paths to 64-bit x86; the existing fallback code handles 32-bit.
set(ggml_x86_quants "${CMAKE_CURRENT_SOURCE_DIR}/neutts/runtime/third_party/ggml/src/ggml-cpu/arch/x86/quants.c")
if(EXISTS "${ggml_x86_quants}")
    file(READ "${ggml_x86_quants}" ggml_x86_quants_text)
    string(FIND "${ggml_x86_quants_text}" "defined(__BMI2__) && (defined(__x86_64__) || defined(_M_X64))" ggml_bmi2_patched)
    if(ggml_bmi2_patched EQUAL -1)
        string(REPLACE "#ifdef __BMI2__" "#if defined(__BMI2__) && (defined(__x86_64__) || defined(_M_X64))" ggml_x86_quants_text "${ggml_x86_quants_text}")
        file(WRITE "${ggml_x86_quants}" "${ggml_x86_quants_text}")
    endif()
endif()

add_subdirectory(neutts/runtime runtime)

# Windows ARM64's size_t is unsigned long long; open_jtalk's StringBuffer only
# enables its unsigned-long-long stream operator on non-Windows platforms or
# VS2010's x64 check, making os_ << size_t ambiguous.
if(WIN32 AND CMAKE_SYSTEM_PROCESSOR MATCHES "ARM")
    target_compile_definitions(neutts_openjtalk PRIVATE HAVE_UNSIGNED_LONG_LONG_INT)
endif()

target_link_libraries(${name} neutts)

if(NOT MSVC AND NOT APPLE)
    target_link_options(${name} PRIVATE -Wl,--gc-sections)
    if(UNIX)
        target_link_options(${name} PRIVATE -Wl,--exclude-libs,ALL)
    endif()
endif()
