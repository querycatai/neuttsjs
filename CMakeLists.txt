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

add_subdirectory(neutts/runtime runtime)

target_link_libraries(${name} neutts)

if(NOT MSVC AND NOT APPLE)
    target_link_options(${name} PRIVATE -Wl,--gc-sections)
    if(UNIX)
        target_link_options(${name} PRIVATE -Wl,--exclude-libs,ALL)
    endif()
endif()
