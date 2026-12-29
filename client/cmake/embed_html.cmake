if(NOT DEFINED INPUT_FILE OR NOT DEFINED OUTPUT_HEADER OR NOT DEFINED VAR_NAME)
  message(FATAL_ERROR "INPUT_FILE, OUTPUT_HEADER and VAR_NAME must be defined")
endif()

file(READ "${INPUT_FILE}" FILE_HEX HEX)
string(REGEX REPLACE "(..)" "0x\\1, " FILE_BYTES "${FILE_HEX}")

file(WRITE "${OUTPUT_HEADER}"
"#pragma once\n\nstatic const unsigned char ${VAR_NAME}[] = {\n  ${FILE_BYTES}\n};\n"
)
