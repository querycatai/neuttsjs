# GNU ld 2.34 (the RISC-V cross toolchain in the build image) cannot parse the
# z* extensions in Clang 18's Tag_RISCV_arch attribute and aborts when merging
# .riscv.attributes.  ld skips inputs that have no attribute section, so
# remove it from the objects and archives before the final link.

foreach(dir IN ITEMS "${NEUTTS_BUILD_DIR}" "${NEUTTS_BIN_DIR}")
    if("${dir}" STREQUAL "" OR NOT IS_DIRECTORY "${dir}")
        continue()
    endif()
    file(GLOB_RECURSE files "${dir}/*.o" "${dir}/*.a")
    foreach(file IN LISTS files)
        execute_process(
            COMMAND "${NEUTTS_OBJCOPY}" -R .riscv.attributes "${file}"
            RESULT_VARIABLE result
            OUTPUT_QUIET ERROR_QUIET)
        if(NOT result EQUAL 0)
            message(FATAL_ERROR "${NEUTTS_OBJCOPY} failed on ${file}: ${result}")
        endif()
    endforeach()
endforeach()
