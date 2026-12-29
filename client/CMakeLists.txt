cmake_minimum_required(VERSION 3.20)
project(FivePack LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

set(FIVEPACK_API_URL "https://fivepack-web-production.up.railway.app" CACHE STRING "Base URL of the FivePack server")
set(WEBVIEW2_DIR "" CACHE PATH "Path to extracted Microsoft.Web.WebView2 NuGet package")

if(NOT WEBVIEW2_DIR)
  message(FATAL_ERROR "Please set -DWEBVIEW2_DIR=<path to Microsoft.Web.WebView2>")
endif()

set(GENERATED_DIR "${CMAKE_CURRENT_BINARY_DIR}/generated")
file(MAKE_DIRECTORY "${GENERATED_DIR}")

file(WRITE "${GENERATED_DIR}/app_config.h"
"#pragma once\n#define FIVEPACK_API_URL \"${FIVEPACK_API_URL}\"\n"
)

add_custom_command(
  OUTPUT "${GENERATED_DIR}/ui_bundle.h"
  COMMAND "${CMAKE_COMMAND}"
    -DINPUT_HTML=${CMAKE_CURRENT_SOURCE_DIR}/ui/app.html
    -DOUTPUT_HEADER=${GENERATED_DIR}/ui_bundle.h
    -P "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/ui/app.html" "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_html.cmake"
  COMMENT "Embedding FivePack UI HTML into ui_bundle.h"
)

add_executable(FivePack WIN32
  src/main.cpp
  "${GENERATED_DIR}/ui_bundle.h"
  "${GENERATED_DIR}/app_config.h"
)

target_include_directories(FivePack PRIVATE
  "${GENERATED_DIR}"
  "${WEBVIEW2_DIR}/build/native/include"
)

target_link_libraries(FivePack PRIVATE
  "${WEBVIEW2_DIR}/build/native/x64/WebView2LoaderStatic.lib"
  winhttp
  shell32
  ole32
  oleaut32
  shlwapi
  advapi32
  user32
  gdi32
  dwmapi
)
