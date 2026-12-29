cmake_minimum_required(VERSION 3.20)
project(Mikaz LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

set(FIVEPACK_API_URL "https://fivepack-web-production.up.railway.app" CACHE STRING "Base URL of the Mikaz server")
set(WEBVIEW2_DIR "" CACHE PATH "Path to extracted Microsoft.Web.WebView2 NuGet package")
set(MINIZ_DIR "" CACHE PATH "Path to extracted miniz source")

if(NOT WEBVIEW2_DIR)
  message(FATAL_ERROR "Please set -DWEBVIEW2_DIR=<path to Microsoft.Web.WebView2>")
endif()
if(NOT MINIZ_DIR)
  message(FATAL_ERROR "Please set -DMINIZ_DIR=<path to miniz>")
endif()

set(GENERATED_DIR "${CMAKE_CURRENT_BINARY_DIR}/generated")
file(MAKE_DIRECTORY "${GENERATED_DIR}")

file(WRITE "${GENERATED_DIR}/app_config.h"
"#pragma once\n#define FIVEPACK_API_URL \"${FIVEPACK_API_URL}\"\n"
)

add_custom_command(
  OUTPUT "${GENERATED_DIR}/ui_bundle.h"
  COMMAND "${CMAKE_COMMAND}"
    -DINPUT_FILE=${CMAKE_CURRENT_SOURCE_DIR}/ui/app.html
    -DOUTPUT_HEADER=${GENERATED_DIR}/ui_bundle.h
    -DVAR_NAME=APP_HTML
    -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/ui/app.html" "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  COMMENT "Embedding Mikaz UI HTML into ui_bundle.h"
)

add_custom_command(
  OUTPUT "${GENERATED_DIR}/logo_bundle.h"
  COMMAND "${CMAKE_COMMAND}"
    -DINPUT_FILE=${CMAKE_CURRENT_SOURCE_DIR}/ui/mikaz-logo.webp
    -DOUTPUT_HEADER=${GENERATED_DIR}/logo_bundle.h
    -DVAR_NAME=MIKAZ_LOGO_WEBP
    -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/ui/mikaz-logo.webp" "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  COMMENT "Embedding Mikaz logo into logo_bundle.h"
)

add_custom_command(
  OUTPUT "${GENERATED_DIR}/banner_bundle.h"
  COMMAND "${CMAKE_COMMAND}"
    -DINPUT_FILE=${CMAKE_CURRENT_SOURCE_DIR}/ui/mikaz-banner.webp
    -DOUTPUT_HEADER=${GENERATED_DIR}/banner_bundle.h
    -DVAR_NAME=MIKAZ_BANNER_WEBP
    -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/ui/mikaz-banner.webp" "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  COMMENT "Embedding Mikaz banner into banner_bundle.h"
)

add_executable(Mikaz WIN32
  src/main.cpp
  src/resource.rc
  "${MINIZ_DIR}/miniz.c"
  "${GENERATED_DIR}/ui_bundle.h"
  "${GENERATED_DIR}/logo_bundle.h"
  "${GENERATED_DIR}/banner_bundle.h"
  "${GENERATED_DIR}/app_config.h"
)

target_include_directories(Mikaz PRIVATE
  "${GENERATED_DIR}"
  "${WEBVIEW2_DIR}/build/native/include"
  "${MINIZ_DIR}"
)

target_link_libraries(Mikaz PRIVATE
  "${WEBVIEW2_DIR}/build/native/x64/WebView2LoaderStatic.lib"
  winhttp
  shell32
  comdlg32
  ole32
  oleaut32
  shlwapi
  advapi32
  user32
  gdi32
  dwmapi
)
