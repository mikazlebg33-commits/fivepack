if(NOT DEFINED INPUT_HTML OR NOT DEFINED OUTPUT_HEADER)
  message(FATAL_ERROR "INPUT_HTML and OUTPUT_HEADER must be defined")
endif()

file(READ "${INPUT_HTML}" HTML_HEX HEX)
string(REGEX REPLACE "(..)" "0x\\1, " HTML_BYTES "${HTML_HEX}")

file(WRITE "${OUTPUT_HEADER}"
"#pragma once\n\nstatic const unsigned char APP_HTML[] = {\n  ${HTML_BYTES}\n};\n"
)
