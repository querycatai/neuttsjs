cmake_minimum_required(VERSION 3.20)

# fib-addon entry: config.cmake selects the compiler/toolchain before project().
include(fib-addon/build_tools/cmake/config.cmake)

get_filename_component(name ${CMAKE_CURRENT_SOURCE_DIR} NAME)
project(${name} LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

file(GLOB_RECURSE src_list "${PROJECT_SOURCE_DIR}/src/*.c*")

# Create the .node target (also runs fib-addon option checks before the
# upstream runtime targets are configured).
include(fib-addon/common.cmake)

# Upstream NeuTTS Mini 1 runtime, linked statically into neuttsjs.node.
set(NEUTTS_SHARED OFF CACHE BOOL "" FORCE)
set(NEUTTS_CLI OFF CACHE BOOL "" FORCE)
set(NEUTTS_TESTS OFF CACHE BOOL "" FORCE)
set(NEUTTS_TELEMETRY_DEFAULT -1 CACHE STRING "" FORCE)
set(NEUTTS_CHINESE ON CACHE BOOL "" FORCE)
set(NEUTTS_JAPANESE ON CACHE BOOL "" FORCE)
if(NOT DEFINED CMAKE_OSX_DEPLOYMENT_TARGET AND APPLE)
    set(CMAKE_OSX_DEPLOYMENT_TARGET 13.0 CACHE STRING "" FORCE)
endif()
add_subdirectory(neutts/runtime runtime)

target_link_libraries(${name} neutts)

if(NOT MSVC)
    target_link_options(${name} PRIVATE -Wl,--gc-sections)
    if(UNIX AND NOT APPLE)
        target_link_options(${name} PRIVATE -Wl,--exclude-libs,ALL)
    endif()
endif()
