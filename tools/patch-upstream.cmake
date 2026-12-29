# Configure-time patches for the pinned upstream submodules (neutts and ggml).
# They are idempotent and keep CI on the unmodified upstream commits.

function(neutts_patch_file path marker old new)
    if(NOT EXISTS "${path}")
        return()
    endif()
    file(READ "${path}" text)
    string(FIND "${text}" "${marker}" found)
    if(NOT found EQUAL -1)
        return()
    endif()
    string(FIND "${text}" "${old}" has_old)
    if(has_old EQUAL -1)
        return()
    endif()
    string(REPLACE "${old}" "${new}" text "${text}")
    file(WRITE "${path}" "${text}")
endfunction()

get_filename_component(root "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)

# IcuNumber.h uses int64_t without <cstdint>; libstdc++ does not get it from <string>.
neutts_patch_file(
    "${root}/neutts/runtime/src/runtime/text/include/normaliser/base/resources/IcuNumber.h"
    "#include <cstdint>" "#include <string>" "#include <cstdint>\n#include <string>")

# Cross targets cannot run the target-built icupkg; use the checked-in trimmed
# ICU data instead when it is present.
if(EXISTS "${root}/tools/icu/icudt78l.dat")
    set(icu_old [=[set(NEUTTS_ICU_DATA ${CMAKE_CURRENT_BINARY_DIR}/icudt78l.dat)
set(items ${CMAKE_CURRENT_BINARY_DIR}/items)
file(MAKE_DIRECTORY ${items})
add_custom_command(OUTPUT ${NEUTTS_ICU_DATA}
    COMMAND neutts_icupkg -x ${CMAKE_CURRENT_SOURCE_DIR}/data.lst -d ${items} ${src}/data/in/icudt78l.dat
    COMMAND neutts_icupkg -tl -a ${CMAKE_CURRENT_SOURCE_DIR}/data.lst -s ${items} new ${NEUTTS_ICU_DATA}
    DEPENDS neutts_icupkg data.lst VERBATIM)
add_custom_target(neutts_icu_dat DEPENDS ${NEUTTS_ICU_DATA})]=])
    set(icu_new [=[# NEUTTS_PREBUILT_ICU_DATA: patched by neuttsjs, see tools/patch-upstream.cmake.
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
    neutts_patch_file("${root}/neutts/runtime/cmake/icu/CMakeLists.txt"
        "NEUTTS_PREBUILT_ICU_DATA" "${icu_old}" "${icu_new}")
endif()

# 32-bit Windows C objects need the leading underscore in _icudt78_dat.
neutts_patch_file(
    "${root}/neutts/runtime/cmake/icu/data.c.in" "!defined(_WIN64)"
    [=[#elif defined(_WIN32)
#define SECTION ".section .rdata,\"dr\"\n"
#define SYMBOL "icudt78_dat"]=]
    [=[#elif defined(_WIN32)
#define SECTION ".section .rdata,\"dr\"\n"
#if !defined(_WIN64)
#define SYMBOL "_icudt78_dat"
#else
#define SYMBOL "icudt78_dat"
#endif]=])

# ggml's _pdep_u64 path needs 64-bit x86; the 32-bit fallback is already there.
neutts_patch_file(
    "${root}/neutts/runtime/third_party/ggml/src/ggml-cpu/arch/x86/quants.c"
    "defined(__BMI2__) && (defined(__x86_64__) || defined(_M_X64))"
    "#ifdef __BMI2__"
    "#if defined(__BMI2__) && (defined(__x86_64__) || defined(_M_X64))")

# LLVM's RISC-V assembler requires explicit tail/mask policies on vsetvli.
set(riscv_quants "${root}/neutts/runtime/third_party/ggml/src/ggml-cpu/arch/riscv/quants.c")
if(EXISTS "${riscv_quants}")
    file(READ "${riscv_quants}" riscv_quants_text)
    set(riscv_quants_before "${riscv_quants_text}")
    string(REGEX REPLACE
        [=[("vseti?vli zero, [^,"]+, e[0-9]+, m[0-9]+)([^,])]=]
        "\\1, ta, ma\\2" riscv_quants_text "${riscv_quants_text}")
    if(NOT riscv_quants_text STREQUAL riscv_quants_before)
        file(WRITE "${riscv_quants}" "${riscv_quants_text}")
    endif()
endif()

# llamafile's NEON FP16 load intrinsics are not available on ARMv7 NEON.
set(llamafile_sgemm "${root}/neutts/runtime/third_party/ggml/src/ggml-cpu/llamafile/sgemm.cpp")
neutts_patch_file("${llamafile_sgemm}"
    "#if !defined(_MSC_VER) && defined(__ARM_FP) && (__ARM_FP & 2)"
    "#if !defined(_MSC_VER)"
    "#if !defined(_MSC_VER) && defined(__ARM_FP) && (__ARM_FP & 2)")
neutts_patch_file("${llamafile_sgemm}"
    "#elif defined(__ARM_NEON) && !defined(_MSC_VER) && defined(__ARM_FP)"
    "#elif defined(__ARM_NEON) && !defined(_MSC_VER)"
    "#elif defined(__ARM_NEON) && !defined(_MSC_VER) && defined(__ARM_FP) && (__ARM_FP & 2)")
