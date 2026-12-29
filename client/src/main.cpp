#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <winhttp.h>
#include <wrl.h>
#include <WebView2.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "ui_bundle.h"
#include "logo_bundle.h"
#include "banner_bundle.h"
#include "app_config.h"

#ifndef FIVEPACK_API_URL
#define FIVEPACK_API_URL "http://localhost:3000"
#endif

#ifndef DWMWA_WINDOW_CORNER_PREFERENCE
#define DWMWA_WINDOW_CORNER_PREFERENCE 33
#endif
#ifndef DWMWCP_ROUND
#define DWMWCP_ROUND 2
#endif

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

constexpr UINT WM_WEBVIEW_DISPATCH = WM_APP + 1;

static HWND g_hwnd = nullptr;
static ComPtr<ICoreWebView2Controller> g_controller;
static ComPtr<ICoreWebView2> g_webview;

static std::wstring Utf8ToWide(const std::string& str) {
    if (str.empty()) return L"";
    int needed = MultiByteToWideChar(CP_UTF8, 0, str.data(), static_cast<int>(str.size()), nullptr, 0);
    std::wstring out(needed, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, str.data(), static_cast<int>(str.size()), out.data(), needed);
    return out;
}

static std::string WideToUtf8(const std::wstring& wstr) {
    if (wstr.empty()) return "";
    int needed = WideCharToMultiByte(CP_UTF8, 0, wstr.data(), static_cast<int>(wstr.size()), nullptr, 0, nullptr, nullptr);
    std::string out(needed, '\0');
    WideCharToMultiByte(CP_UTF8, 0, wstr.data(), static_cast<int>(wstr.size()), out.data(), needed, nullptr, nullptr);
    return out;
}

static std::string JsonEscape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 16);
    for (unsigned char c : s) {
        switch (c) {
            case '\"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out;
}

// Lightweight JSON string field extractor for flat bridge messages from JS
static std::string ExtractJsonString(const std::string& json, const std::string& key) {
    std::string pattern = "\"" + key + "\"";
    size_t pos = json.find(pattern);
    if (pos == std::string::npos) return "";
    pos = json.find(':', pos + pattern.size());
    if (pos == std::string::npos) return "";
    pos++;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\r' || json[pos] == '\n')) pos++;
    if (pos >= json.size() || json[pos] != '\"') return "";
    pos++;
    std::string out;
    while (pos < json.size()) {
        char c = json[pos++];
        if (c == '\"') break;
        if (c == '\\' && pos < json.size()) {
            char esc = json[pos++];
            switch (esc) {
                case '\"': out += '\"'; break;
                case '\\': out += '\\'; break;
                case '/': out += '/'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                default: out += esc; break;
            }
        } else {
            out += c;
        }
    }
    return out;
}

static void DispatchJsonToWebView(const std::string& json) {
    if (!g_hwnd) return;
    auto* payload = new std::string(json);
    if (!PostMessageW(g_hwnd, WM_WEBVIEW_DISPATCH, 0, reinterpret_cast<LPARAM>(payload))) {
        delete payload;
    }
}

struct ParsedUrl {
    bool https = true;
    std::wstring host;
    INTERNET_PORT port = 443;
    std::wstring basePath;
};

static ParsedUrl ParseBaseUrl(const std::string& raw) {
    ParsedUrl res;
    std::string s = raw;
    if (s.rfind("https://", 0) == 0) {
        res.https = true;
        res.port = INTERNET_DEFAULT_HTTPS_PORT;
        s = s.substr(8);
    } else if (s.rfind("http://", 0) == 0) {
        res.https = false;
        res.port = INTERNET_DEFAULT_HTTP_PORT;
        s = s.substr(7);
    }
    size_t slash = s.find('/');
    std::string hostPort = (slash == std::string::npos) ? s : s.substr(0, slash);
    std::string path = (slash == std::string::npos) ? "" : s.substr(slash);
    if (!path.empty() && path.back() == '/') path.pop_back();
    size_t colon = hostPort.find(':');
    if (colon != std::string::npos) {
        res.host = Utf8ToWide(hostPort.substr(0, colon));
        res.port = static_cast<INTERNET_PORT>(std::stoi(hostPort.substr(colon + 1)));
    } else {
        res.host = Utf8ToWide(hostPort);
    }
    res.basePath = Utf8ToWide(path);
    return res;
}

static std::filesystem::path GetAppDataDir() {
    PWSTR path = nullptr;
    std::filesystem::path base;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &path))) {
        base = path;
        CoTaskMemFree(path);
    } else {
        base = std::filesystem::temp_directory_path();
    }
    std::filesystem::path dir = base / L"Mikaz";
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    return dir;
}

static bool ExtractZipArchive(const std::filesystem::path& zipPath, const std::filesystem::path& destDir, int& outFileCount) {
    std::error_code ec;
    std::filesystem::remove_all(destDir, ec);
    std::filesystem::create_directories(destDir, ec);

    std::wstring cmd = L"tar.exe -xf \"" + zipPath.wstring() + L"\" -C \"" + destDir.wstring() + L"\"";
    STARTUPINFOW si = {};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    PROCESS_INFORMATION pi = {};

    std::vector<wchar_t> cmdBuf(cmd.begin(), cmd.end());
    cmdBuf.push_back(L'\0');

    BOOL ok = CreateProcessW(nullptr, cmdBuf.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
    if (!ok) return false;

    WaitForSingleObject(pi.hProcess, 120000);
    DWORD exitCode = 1;
    GetExitCodeProcess(pi.hProcess, &exitCode);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);

    if (exitCode != 0) return false;

    outFileCount = 0;
    for (const auto& entry : std::filesystem::recursive_directory_iterator(destDir, ec)) {
        if (entry.is_regular_file()) outFileCount++;
    }
    return true;
}

static void HandleHttpRequest(const std::string& id, const std::string& method, const std::string& path,
                              const std::string& body, const std::string& token) {
    std::thread([id, method, path, body, token]() {
        ParsedUrl base = ParseBaseUrl(FIVEPACK_API_URL);
        std::wstring fullPath = base.basePath + Utf8ToWide(path);
        std::wstring wMethod = Utf8ToWide(method.empty() ? "GET" : method);

        HINTERNET hSession = WinHttpOpen(L"FivePack/1.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!hSession) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible d'initialiser WinHTTP\"}");
            return;
        }
        HINTERNET hConnect = WinHttpConnect(hSession, base.host.c_str(), base.port, 0);
        if (!hConnect) {
            WinHttpCloseHandle(hSession);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Serveur FivePack inaccessible\"}");
            return;
        }

        DWORD flags = base.https ? WINHTTP_FLAG_SECURE : 0;
        HINTERNET hRequest = WinHttpOpenRequest(hConnect, wMethod.c_str(), fullPath.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
        if (!hRequest) {
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Requête HTTP invalide\"}");
            return;
        }

        std::wstring headers = L"Content-Type: application/json\r\n";
        if (!token.empty()) {
            headers += L"Authorization: Bearer " + Utf8ToWide(token) + L"\r\n";
        }

        BOOL sent = WinHttpSendRequest(
            hRequest,
            headers.c_str(),
            static_cast<DWORD>(headers.size()),
            body.empty() ? WINHTTP_NO_REQUEST_DATA : const_cast<char*>(body.data()),
            static_cast<DWORD>(body.size()),
            static_cast<DWORD>(body.size()),
            0
        );

        if (!sent || !WinHttpReceiveResponse(hRequest, nullptr)) {
            WinHttpCloseHandle(hRequest);
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Échec de connexion au serveur\"}");
            return;
        }

        DWORD statusCode = 0;
        DWORD statusSize = sizeof(statusCode);
        WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize, WINHTTP_NO_HEADER_INDEX);

        std::string respBody;
        DWORD avail = 0;
        while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
            std::vector<char> buf(avail);
            DWORD read = 0;
            if (WinHttpReadData(hRequest, buf.data(), avail, &read) && read > 0) {
                respBody.append(buf.data(), read);
            } else {
                break;
            }
        }

        WinHttpCloseHandle(hRequest);
        WinHttpCloseHandle(hConnect);
        WinHttpCloseHandle(hSession);

        std::ostringstream oss;
        oss << "{\"id\":\"" << JsonEscape(id) << "\",\"ok\":true,\"status\":" << statusCode
            << ",\"body\":\"" << JsonEscape(respBody) << "\"}";
        DispatchJsonToWebView(oss.str());
    }).detach();
}

static void HandleDownloadPack(const std::string& id, const std::string& path,
                               const std::string& token, const std::string& fileName) {
    std::thread([id, path, token, fileName]() {
        ParsedUrl base = ParseBaseUrl(FIVEPACK_API_URL);
        std::wstring fullPath = base.basePath + Utf8ToWide(path);

        HINTERNET hSession = WinHttpOpen(L"FivePack/1.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!hSession) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Erreur WinHTTP\"}");
            return;
        }
        HINTERNET hConnect = WinHttpConnect(hSession, base.host.c_str(), base.port, 0);
        if (!hConnect) {
            WinHttpCloseHandle(hSession);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Serveur inaccessible\"}");
            return;
        }

        DWORD flags = base.https ? WINHTTP_FLAG_SECURE : 0;
        HINTERNET hRequest = WinHttpOpenRequest(hConnect, L"GET", fullPath.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
        std::wstring headers;
        if (!token.empty()) {
            headers = L"Authorization: Bearer " + Utf8ToWide(token) + L"\r\n";
        }

        if (!hRequest || !WinHttpSendRequest(hRequest, headers.empty() ? WINHTTP_NO_ADDITIONAL_HEADERS : headers.c_str(),
                                             headers.empty() ? 0 : static_cast<DWORD>(headers.size()),
                                             WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
            !WinHttpReceiveResponse(hRequest, nullptr)) {
            if (hRequest) WinHttpCloseHandle(hRequest);
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de télécharger le pack\"}");
            return;
        }

        DWORD statusCode = 0;
        DWORD statusSize = sizeof(statusCode);
        WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize, WINHTTP_NO_HEADER_INDEX);
        if (statusCode >= 400) {
            WinHttpCloseHandle(hRequest);
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Accès refusé ou pack introuvable\"}");
            return;
        }

        wchar_t lenBuf[64] = {};
        DWORD lenBufSize = sizeof(lenBuf);
        uint64_t totalBytes = 0;
        if (WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX, lenBuf, &lenBufSize, WINHTTP_NO_HEADER_INDEX)) {
            totalBytes = _wcstoui64(lenBuf, nullptr, 10);
        }

        std::filesystem::path packsDir = GetAppDataDir() / L"packs";
        std::error_code ec;
        std::filesystem::create_directories(packsDir, ec);
        std::string safeName = fileName.empty() ? "pack.zip" : fileName;
        std::filesystem::path destPath = packsDir / Utf8ToWide(safeName);

        std::ofstream out(destPath, std::ios::binary);
        uint64_t received = 0;
        int lastPct = -1;
        DWORD avail = 0;
        while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
            std::vector<char> buf(std::min<DWORD>(avail, 65536));
            DWORD read = 0;
            if (WinHttpReadData(hRequest, buf.data(), static_cast<DWORD>(buf.size()), &read) && read > 0) {
                out.write(buf.data(), read);
                received += read;
                int pct = totalBytes > 0 ? static_cast<int>((received * 100) / totalBytes) : 50;
                if (pct != lastPct) {
                    lastPct = pct;
                    std::ostringstream prog;
                    prog << "{\"type\":\"download_progress\",\"id\":\"" << JsonEscape(id)
                         << "\",\"percent\":" << pct << ",\"received\":" << received << "}";
                    DispatchJsonToWebView(prog.str());
                }
            } else {
                break;
            }
        }
        out.close();

        WinHttpCloseHandle(hRequest);
        WinHttpCloseHandle(hConnect);
        WinHttpCloseHandle(hSession);

        // Automatically extract .zip archive so the user never deals with raw .zip files
        std::filesystem::path stem = destPath.stem();
        std::filesystem::path extractedDir = GetAppDataDir() / L"extracted" / stem;
        int extractedFiles = 0;
        bool unzipped = false;
        if (destPath.extension() == L".zip" || destPath.extension() == L".ZIP") {
            DispatchJsonToWebView("{\"type\":\"download_progress\",\"id\":\"" + JsonEscape(id) + "\",\"percent\":100,\"phase\":\"unzip\"}");
            unzipped = ExtractZipArchive(destPath, extractedDir, extractedFiles);
        }

        std::ostringstream done;
        done << "{\"id\":\"" << JsonEscape(id) << "\",\"ok\":true,\"savedPath\":\""
             << JsonEscape(WideToUtf8(destPath.wstring())) << "\",\"extractedPath\":\""
             << JsonEscape(WideToUtf8(extractedDir.wstring())) << "\",\"unzipped\":"
             << (unzipped ? "true" : "false") << ",\"extractedFiles\":" << extractedFiles
             << ",\"bytes\":" << received << "}";
        DispatchJsonToWebView(done.str());
    }).detach();
}

static void HandleWebMessage(const std::string& json) {
    std::string action = ExtractJsonString(json, "action");
    std::string id = ExtractJsonString(json, "id");

    if (action == "window_drag") {
        ReleaseCapture();
        SendMessageW(g_hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
        return;
    }
    if (action == "window_minimize") {
        ShowWindow(g_hwnd, SW_MINIMIZE);
        return;
    }
    if (action == "window_close") {
        PostMessageW(g_hwnd, WM_CLOSE, 0, 0);
        return;
    }
    if (action == "open_external") {
        std::string subPath = ExtractJsonString(json, "path");
        std::string url = std::string(FIVEPACK_API_URL) + subPath;
        ShellExecuteW(nullptr, L"open", Utf8ToWide(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        return;
    }
    if (action == "http_request") {
        HandleHttpRequest(
            id,
            ExtractJsonString(json, "method"),
            ExtractJsonString(json, "path"),
            ExtractJsonString(json, "body"),
            ExtractJsonString(json, "token")
        );
        return;
    }
    if (action == "download_pack") {
        HandleDownloadPack(
            id,
            ExtractJsonString(json, "path"),
            ExtractJsonString(json, "token"),
            ExtractJsonString(json, "fileName")
        );
        return;
    }
    if (action == "save_token") {
        std::string token = ExtractJsonString(json, "token");
        std::filesystem::path tokPath = GetAppDataDir() / L"session.tok";
        if (token.empty()) {
            std::error_code ec;
            std::filesystem::remove(tokPath, ec);
        } else {
            std::ofstream out(tokPath, std::ios::binary | std::ios::trunc);
            out.write(token.data(), static_cast<std::streamsize>(token.size()));
        }
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
        return;
    }
    if (action == "load_token") {
        std::filesystem::path tokPath = GetAppDataDir() / L"session.tok";
        std::string token;
        if (std::filesystem::exists(tokPath)) {
            std::ifstream in(tokPath, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            token = ss.str();
        }
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"token\":\"" + JsonEscape(token) + "\"}");
    }
}

static LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
        case WM_SIZE:
            if (g_controller) {
                RECT bounds;
                GetClientRect(hwnd, &bounds);
                g_controller->put_Bounds(bounds);
            }
            return 0;

        case WM_WEBVIEW_DISPATCH: {
            auto* payload = reinterpret_cast<std::string*>(lParam);
            if (payload) {
                if (g_webview) {
                    std::wstring wjson = Utf8ToWide(*payload);
                    g_webview->PostWebMessageAsJson(wjson.c_str());
                }
                delete payload;
            }
            return 0;
        }

        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int nCmdShow) {
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    const wchar_t* CLASS_NAME = L"FivePackWindowClass";
    WNDCLASSEXW wc = {};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = WndProc;
    wc.hInstance = hInstance;
    wc.lpszClassName = CLASS_NAME;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = CreateSolidBrush(RGB(11, 9, 10));
    RegisterClassExW(&wc);

    int width = 1220;
    int height = 780;
    int screenW = GetSystemMetrics(SM_CXSCREEN);
    int screenH = GetSystemMetrics(SM_CYSCREEN);
    int x = (screenW - width) / 2;
    int y = (screenH - height) / 2;

    g_hwnd = CreateWindowExW(
        0,
        CLASS_NAME,
        L"Mikaz — Gestionnaire de Packs FiveM",
        WS_POPUP | WS_MINIMIZEBOX | WS_SYSMENU,
        x, y, width, height,
        nullptr, nullptr, hInstance, nullptr
    );
    if (!g_hwnd) return 1;

    DWORD cornerPref = DWMWCP_ROUND;
    DwmSetWindowAttribute(g_hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, &cornerPref, sizeof(cornerPref));

    ShowWindow(g_hwnd, nCmdShow);
    UpdateWindow(g_hwnd);

    std::filesystem::path webViewData = GetAppDataDir() / L"WebView2";
    CreateCoreWebView2EnvironmentWithOptions(
        nullptr,
        webViewData.c_str(),
        nullptr,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [](HRESULT result, ICoreWebView2Environment* env) -> HRESULT {
                if (FAILED(result) || !env) {
                    MessageBoxW(
                        g_hwnd,
                        L"Microsoft Edge WebView2 Runtime est requis pour exécuter FivePack.",
                        L"FivePack",
                        MB_ICONERROR
                    );
                    PostQuitMessage(1);
                    return result;
                }

                env->CreateCoreWebView2Controller(
                    g_hwnd,
                    Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                        [](HRESULT res, ICoreWebView2Controller* controller) -> HRESULT {
                            if (FAILED(res) || !controller) return res;
                            g_controller = controller;
                            g_controller->get_CoreWebView2(&g_webview);

                            ComPtr<ICoreWebView2Settings> settings;
                            if (SUCCEEDED(g_webview->get_Settings(&settings)) && settings) {
                                settings->put_AreDefaultContextMenusEnabled(FALSE);
                                settings->put_AreDevToolsEnabled(FALSE);
                                settings->put_IsStatusBarEnabled(FALSE);
                            }

                            RECT bounds;
                            GetClientRect(g_hwnd, &bounds);
                            g_controller->put_Bounds(bounds);

                            g_webview->add_WebMessageReceived(
                                Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                                    [](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
                                        LPWSTR msgRaw = nullptr;
                                        if (SUCCEEDED(args->TryGetWebMessageAsString(&msgRaw)) && msgRaw) {
                                            HandleWebMessage(WideToUtf8(msgRaw));
                                            CoTaskMemFree(msgRaw);
                                        }
                                        return S_OK;
                                    }
                                ).Get(),
                                nullptr
                            );

                            std::filesystem::path uiDir = GetAppDataDir() / L"ui";
                            std::error_code ec;
                            std::filesystem::create_directories(uiDir, ec);
                            std::filesystem::path htmlPath = uiDir / L"index.html";
                            {
                                std::ofstream htmlOut(htmlPath, std::ios::binary | std::ios::trunc);
                                htmlOut.write(reinterpret_cast<const char*>(APP_HTML), sizeof(APP_HTML));
                            }
                            std::filesystem::path logoPath = uiDir / L"mikaz-logo.webp";
                            {
                                std::ofstream logoOut(logoPath, std::ios::binary | std::ios::trunc);
                                logoOut.write(reinterpret_cast<const char*>(MIKAZ_LOGO_WEBP), sizeof(MIKAZ_LOGO_WEBP));
                            }
                            std::filesystem::path bannerPath = uiDir / L"mikaz-banner.webp";
                            {
                                std::ofstream bannerOut(bannerPath, std::ios::binary | std::ios::trunc);
                                bannerOut.write(reinterpret_cast<const char*>(MIKAZ_BANNER_WEBP), sizeof(MIKAZ_BANNER_WEBP));
                            }

                            ComPtr<ICoreWebView2_3> webview3;
                            if (SUCCEEDED(g_webview.As(&webview3)) && webview3) {
                                webview3->SetVirtualHostNameToFolderMapping(
                                    L"mikaz.local",
                                    uiDir.c_str(),
                                    COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW
                                );
                                g_webview->Navigate(L"https://mikaz.local/index.html");
                            } else {
                                std::string htmlUtf8(reinterpret_cast<const char*>(APP_HTML), sizeof(APP_HTML));
                                g_webview->NavigateToString(Utf8ToWide(htmlUtf8).c_str());
                            }
                            return S_OK;
                        }
                    ).Get()
                );
                return S_OK;
            }
        ).Get()
    );

    MSG msg = {};
    while (GetMessageW(&msg, nullptr, 0, 0)) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    CoUninitialize();
    return static_cast<int>(msg.wParam);
}
