#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <commdlg.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <tlhelp32.h>
#include <winhttp.h>
#include <wrl.h>
#include <WebView2.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cwctype>
#include <deque>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "ui_bundle.h"
#include "miniz.h"
#include "logo_bundle.h"
#include "banner_bundle.h"
#include "app_config.h"

#ifndef FIVEPACK_API_URL
#define FIVEPACK_API_URL "http://localhost:3000"
#endif

#define MIKAZ_APP_VERSION "4.4.1"
#define MIKAZ_COPYDATA_DEEPLINK 0x4D4B5A31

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
static std::string g_pendingDeepLink;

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

static bool ExtractJsonBool(const std::string& json, const std::string& key, bool defaultVal = false) {
    std::string pattern = "\"" + key + "\"";
    size_t pos = json.find(pattern);
    if (pos == std::string::npos) return defaultVal;
    pos = json.find(':', pos + pattern.size());
    if (pos == std::string::npos) return defaultVal;
    pos++;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t' || json[pos] == '\r' || json[pos] == '\n')) pos++;
    if (json.compare(pos, 4, "true") == 0) return true;
    if (json.compare(pos, 5, "false") == 0) return false;
    return defaultVal;
}

static std::wstring ToLowerWide(std::wstring s) {
    std::transform(s.begin(), s.end(), s.begin(), [](wchar_t ch) {
        return static_cast<wchar_t>(std::towlower(ch));
    });
    return s;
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

static std::filesystem::path GetLocalAppDataRoot() {
    PWSTR path = nullptr;
    std::filesystem::path base;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &path))) {
        base = path;
        CoTaskMemFree(path);
    } else {
        base = std::filesystem::temp_directory_path();
    }
    return base;
}

static std::filesystem::path GetAppDataDir() {
    std::filesystem::path dir = GetLocalAppDataRoot() / L"Mikaz";
    std::error_code ec;
    std::filesystem::create_directories(dir, ec);
    return dir;
}

static bool IsFiveMRunning() {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return false;
    PROCESSENTRY32W pe = {};
    pe.dwSize = sizeof(pe);
    bool running = false;
    if (Process32FirstW(snap, &pe)) {
        do {
            std::wstring exe = ToLowerWide(pe.szExeFile);
            if (exe == L"fivem.exe" || exe == L"fivem_gtaprocess.exe" || exe.rfind(L"fivem_b", 0) == 0) {
                running = true;
                break;
            }
        } while (Process32NextW(snap, &pe));
    }
    CloseHandle(snap);
    return running;
}

static void RegisterMikazProtocol() {
    wchar_t exePath[MAX_PATH] = {};
    if (GetModuleFileNameW(nullptr, exePath, MAX_PATH) == 0) return;

    HKEY hKey = nullptr;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Classes\\mikaz", 0, nullptr, 0, KEY_WRITE, nullptr, &hKey, nullptr) == ERROR_SUCCESS) {
        const wchar_t* desc = L"URL:Mikaz Pack Protocol";
        RegSetValueExW(hKey, nullptr, 0, REG_SZ, reinterpret_cast<const BYTE*>(desc), static_cast<DWORD>((wcslen(desc) + 1) * sizeof(wchar_t)));
        RegSetValueExW(hKey, L"URL Protocol", 0, REG_SZ, reinterpret_cast<const BYTE*>(L""), sizeof(wchar_t));
        RegCloseKey(hKey);
    }
    if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Classes\\mikaz\\shell\\open\\command", 0, nullptr, 0, KEY_WRITE, nullptr, &hKey, nullptr) == ERROR_SUCCESS) {
        std::wstring cmd = L"\"" + std::wstring(exePath) + L"\" \"%1\"";
        RegSetValueExW(hKey, nullptr, 0, REG_SZ, reinterpret_cast<const BYTE*>(cmd.c_str()), static_cast<DWORD>((cmd.size() + 1) * sizeof(wchar_t)));
        RegCloseKey(hKey);
    }
}

static std::string ExtractDeepLinkFromCmdLine(const std::wstring& cmdLine) {
    std::string utf8 = WideToUtf8(cmdLine);
    size_t pos = utf8.find("mikaz://");
    if (pos == std::string::npos) return "";
    size_t end = utf8.find_first_of(" \"\t\r\n", pos);
    return end == std::string::npos ? utf8.substr(pos) : utf8.substr(pos, end - pos);
}

static bool HasSavedBackup() {
    std::error_code ec;
    std::filesystem::path b = GetAppDataDir() / L"backup";
    return std::filesystem::exists(b / L"data", ec) || std::filesystem::exists(b / L"mods", ec);
}

static std::filesystem::path GetDefaultFiveMAppDir() {
    return GetLocalAppDataRoot() / L"FiveM" / L"FiveM.app";
}

static std::filesystem::path GetConfiguredFiveMAppDir() {
    std::filesystem::path cfg = GetAppDataDir() / L"fivem_path.txt";
    std::error_code ec;
    if (std::filesystem::exists(cfg, ec)) {
        std::ifstream in(cfg, std::ios::binary);
        std::ostringstream ss;
        ss << in.rdbuf();
        std::string raw = ss.str();
        while (!raw.empty() && (raw.back() == '\r' || raw.back() == '\n' || raw.back() == ' ')) raw.pop_back();
        if (!raw.empty()) {
            std::filesystem::path custom = Utf8ToWide(raw);
            if (std::filesystem::exists(custom, ec)) return custom;
        }
    }
    return GetDefaultFiveMAppDir();
}

static std::filesystem::path UnwrapPackRoot(std::filesystem::path root) {
    std::error_code ec;
    for (int depth = 0; depth < 4; ++depth) {
        std::vector<std::filesystem::path> dirs;
        bool hasFiles = false;
        for (const auto& entry : std::filesystem::directory_iterator(root, ec)) {
            if (entry.is_regular_file(ec)) {
                hasFiles = true;
                break;
            }
            if (entry.is_directory(ec)) {
                std::wstring low = ToLowerWide(entry.path().filename().wstring());
                if (low == L"data" || low == L"mods" || low == L"citizen" || low == L"plugins" || low == L"reshade-shaders") {
                    return root;
                }
                dirs.push_back(entry.path());
            }
        }
        if (hasFiles || dirs.size() != 1) break;
        root = dirs[0];
    }
    return root;
}

static std::filesystem::path FindSubdirBFS(const std::filesystem::path& root, const std::wstring& targetLower,
                                          const std::vector<std::wstring>& skipDirs) {
    std::error_code ec;
    std::deque<std::pair<std::filesystem::path, int>> q;
    q.push_back({root, 0});
    while (!q.empty()) {
        auto [cur, depth] = q.front();
        q.pop_front();
        if (depth > 4) continue;
        for (const auto& entry : std::filesystem::directory_iterator(cur, ec)) {
            if (!entry.is_directory(ec)) continue;
            std::wstring nameLow = ToLowerWide(entry.path().filename().wstring());
            if (nameLow == targetLower) return entry.path();
            if (std::find(skipDirs.begin(), skipDirs.end(), nameLow) == skipDirs.end()) {
                q.push_back({entry.path(), depth + 1});
            }
        }
    }
    return {};
}

static std::filesystem::path FindPackDataDir(const std::filesystem::path& root) {
    std::error_code ec;
    auto citizenData = root / L"citizen" / L"common" / L"data";
    if (std::filesystem::is_directory(citizenData, ec)) return citizenData;
    return FindSubdirBFS(root, L"data", {L"mods", L"plugins", L"reshade-shaders"});
}

static std::filesystem::path FindPackModsDir(const std::filesystem::path& root) {
    return FindSubdirBFS(root, L"mods", {L"citizen", L"plugins", L"reshade-shaders"});
}

static std::vector<std::filesystem::path> FindPackIniFiles(const std::filesystem::path& root) {
    std::vector<std::filesystem::path> out;
    std::error_code ec;
    std::deque<std::pair<std::filesystem::path, int>> q;
    q.push_back({root, 0});
    while (!q.empty()) {
        auto [cur, depth] = q.front();
        q.pop_front();
        if (depth > 3) continue;
        for (const auto& entry : std::filesystem::directory_iterator(cur, ec)) {
            if (entry.is_regular_file(ec)) {
                if (ToLowerWide(entry.path().extension().wstring()) == L".ini") {
                    out.push_back(entry.path());
                }
            } else if (entry.is_directory(ec)) {
                std::wstring nameLow = ToLowerWide(entry.path().filename().wstring());
                if (nameLow != L"data" && nameLow != L"mods" && nameLow != L"citizen" && nameLow != L"shaders" && nameLow != L"textures") {
                    q.push_back({entry.path(), depth + 1});
                }
            }
        }
    }
    return out;
}

static std::vector<std::filesystem::path> FindRootRpfFiles(const std::filesystem::path& root) {
    std::vector<std::filesystem::path> out;
    std::error_code ec;
    for (const auto& entry : std::filesystem::recursive_directory_iterator(root, ec)) {
        if (entry.is_regular_file(ec) && ToLowerWide(entry.path().extension().wstring()) == L".rpf") {
            out.push_back(entry.path());
        }
    }
    return out;
}

static bool IsPreviewStubArchive(const std::filesystem::path& extractedDir) {
    std::error_code ec;
    auto manifest = extractedDir / L"mikaz-manifest.json";
    if (!std::filesystem::exists(manifest, ec)) return false;
    std::ifstream in(manifest, std::ios::binary);
    std::ostringstream ss;
    ss << in.rdbuf();
    std::string content = ss.str();
    return content.find("\"isPreviewStub\": true") != std::string::npos ||
           content.find("\"isPreviewStub\":true") != std::string::npos;
}

static bool CopyDirectoryContents(const std::filesystem::path& srcDir, const std::filesystem::path& dstDir, std::error_code& ec) {
    std::filesystem::create_directories(dstDir, ec);
    if (ec) return false;
    std::filesystem::copy(
        srcDir,
        dstDir,
        std::filesystem::copy_options::recursive | std::filesystem::copy_options::overwrite_existing,
        ec
    );
    return !ec;
}

static void BackupFolderBeforeReplace(const std::filesystem::path& src, const std::wstring& slotName) {
    std::error_code ec;
    if (!std::filesystem::exists(src, ec)) return;
    std::filesystem::path dst = GetAppDataDir() / L"backup" / slotName;
    std::filesystem::remove_all(dst, ec);
    CopyDirectoryContents(src, dst, ec);
}

static bool ExtractZipArchive(const std::filesystem::path& zipPath, const std::filesystem::path& destDir, int& outFileCount) {
    std::error_code ec;
    std::filesystem::remove_all(destDir, ec);
    std::filesystem::create_directories(destDir, ec);

    mz_zip_archive zip = {};
    if (!mz_zip_reader_init_file(&zip, WideToUtf8(zipPath.wstring()).c_str(), 0)) {
        return false;
    }

    outFileCount = 0;
    mz_uint numFiles = mz_zip_reader_get_num_files(&zip);
    std::filesystem::path canonicalDest = std::filesystem::weakly_canonical(destDir, ec);

    for (mz_uint i = 0; i < numFiles; i++) {
        mz_zip_archive_file_stat st = {};
        if (!mz_zip_reader_file_stat(&zip, i, &st)) continue;

        std::string entryName(st.m_filename);
        if (entryName.empty()) continue;

        std::filesystem::path relPath = std::filesystem::u8path(entryName).lexically_normal();
        if (relPath.is_absolute()) continue;
        bool hasParentRef = false;
        for (const auto& part : relPath) {
            if (part == L"..") {
                hasParentRef = true;
                break;
            }
        }
        if (hasParentRef) continue;

        std::filesystem::path targetPath = destDir / relPath;
        if (mz_zip_reader_is_file_a_directory(&zip, i)) {
            std::filesystem::create_directories(targetPath, ec);
            continue;
        }

        std::filesystem::create_directories(targetPath.parent_path(), ec);
        if (mz_zip_reader_extract_to_file(&zip, i, WideToUtf8(targetPath.wstring()).c_str(), 0)) {
            outFileCount++;
        }
    }

    mz_zip_reader_end(&zip);
    return outFileCount > 0;
}

static void HandleHttpRequest(const std::string& id, const std::string& method, const std::string& path,
                              const std::string& body, const std::string& token) {
    std::thread([id, method, path, body, token]() {
        ParsedUrl base = ParseBaseUrl(FIVEPACK_API_URL);
        std::wstring fullPath = base.basePath + Utf8ToWide(path);
        std::wstring wMethod = Utf8ToWide(method.empty() ? "GET" : method);

        HINTERNET hSession = WinHttpOpen(L"Mikaz/4.1", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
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

        HINTERNET hSession = WinHttpOpen(L"Mikaz/4.1", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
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

        // Automatically extract .zip archive (even if filename ended in .rar after server conversion) or handle direct .rpf mod file
        std::filesystem::path extLow = ToLowerWide(destPath.extension().wstring());
        bool isRpfDirect = (extLow == L".rpf");
        bool isZipMagic = false;
        if (!isRpfDirect && std::filesystem::exists(destPath, ec)) {
            std::ifstream hdrIn(destPath, std::ios::binary);
            char sig[4] = {};
            if (hdrIn.read(sig, 4)) {
                isZipMagic = (sig[0] == 'P' && sig[1] == 'K');
            }
        }
        std::filesystem::path stem = destPath.stem();
        std::filesystem::path extractedDir = isRpfDirect ? destPath.parent_path() : (GetAppDataDir() / L"extracted" / stem);
        int extractedFiles = isRpfDirect ? 1 : 0;
        bool unzipped = isRpfDirect;
        if (!isRpfDirect && (extLow == L".zip" || isZipMagic)) {
            DispatchJsonToWebView("{\"type\":\"download_progress\",\"id\":\"" + JsonEscape(id) + "\",\"percent\":100,\"phase\":\"unzip\"}");
            unzipped = ExtractZipArchive(destPath, extractedDir, extractedFiles);
        }
        if (!isRpfDirect && (!unzipped || extractedFiles == 0 || !std::filesystem::exists(extractedDir, ec))) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Format d'archive non supporté ou archive vide (.zip / .rar converti requis).\"}");
            return;
        }

        bool isPreviewStub = !isRpfDirect && IsPreviewStubArchive(extractedDir);
        std::filesystem::path packRoot = isRpfDirect ? extractedDir : UnwrapPackRoot(extractedDir);
        bool hasDataDir = !isRpfDirect && !isPreviewStub && !FindPackDataDir(packRoot).empty();
        bool hasModsContent = isRpfDirect || (!isPreviewStub && (!FindPackModsDir(packRoot).empty() || !FindRootRpfFiles(packRoot).empty()));
        auto iniFiles = (isRpfDirect || isPreviewStub) ? std::vector<std::filesystem::path>{} : FindPackIniFiles(packRoot);

        std::ostringstream iniNames;
        for (size_t i = 0; i < iniFiles.size(); ++i) {
            if (i > 0) iniNames << ", ";
            iniNames << WideToUtf8(iniFiles[i].filename().wstring());
        }

        std::ostringstream done;
        done << "{\"id\":\"" << JsonEscape(id) << "\",\"ok\":true,\"savedPath\":\""
             << JsonEscape(WideToUtf8(destPath.wstring())) << "\",\"extractedPath\":\""
             << JsonEscape(WideToUtf8(isRpfDirect ? destPath.wstring() : extractedDir.wstring())) << "\",\"unzipped\":"
             << (unzipped ? "true" : "false") << ",\"isRpfDirect\":" << (isRpfDirect ? "true" : "false")
             << ",\"extractedFiles\":" << extractedFiles
             << ",\"isPreviewStub\":" << (isPreviewStub ? "true" : "false")
             << ",\"foundData\":" << (hasDataDir ? "true" : "false")
             << ",\"foundMods\":" << (hasModsContent ? "true" : "false")
             << ",\"foundIniCount\":" << iniFiles.size()
             << ",\"foundIniNames\":\"" << JsonEscape(iniNames.str()) << "\""
             << ",\"bytes\":" << received << "}";
        DispatchJsonToWebView(done.str());
    }).detach();
}

static void HandleApplyPack(const std::string& id, const std::string& extractedPathUtf8,
                            const std::string& category, bool applyData, bool applyMods,
                            bool deleteOldMods, bool applyIni) {
    std::thread([id, extractedPathUtf8, category, applyData, applyMods, deleteOldMods, applyIni]() {
        std::filesystem::path extractedDir = Utf8ToWide(extractedPathUtf8);
        std::error_code ec;
        if (extractedPathUtf8.empty() || !std::filesystem::exists(extractedDir, ec)) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Dossier extrait introuvable.\"}");
            return;
        }

        bool isDirectRpf = std::filesystem::is_regular_file(extractedDir, ec) &&
                           ToLowerWide(extractedDir.extension().wstring()) == L".rpf";

        if (!isDirectRpf && IsPreviewStubArchive(extractedDir)) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"previewOnly\":true,\"summary\":\"Pack d'aperçu sans archive .zip réelle (aucun fichier FiveM modifié).\"}");
            return;
        }

        std::filesystem::path fiveMApp = GetConfiguredFiveMAppDir();
        if (!std::filesystem::exists(fiveMApp, ec)) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Dossier FiveM.app introuvable à : " + JsonEscape(WideToUtf8(fiveMApp.wstring())) + "\"}");
            return;
        }

        if (isDirectRpf) {
            std::filesystem::path targetMods = fiveMApp / L"mods";
            if (deleteOldMods && std::filesystem::exists(targetMods, ec)) {
                std::filesystem::remove_all(targetMods, ec);
                if (ec) {
                    DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de supprimer l'ancien dossier mods (ferme FiveM).\"}");
                    return;
                }
            }
            std::filesystem::create_directories(targetMods, ec);
            std::filesystem::copy_file(extractedDir, targetMods / extractedDir.filename(), std::filesystem::copy_options::overwrite_existing, ec);
            if (ec) {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Erreur lors de la copie du .rpf vers FiveM.app\\\\mods.\"}");
                return;
            }
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"previewOnly\":false,\"summary\":\"Mod .rpf installé directement dans FiveM.app\\\\mods\"}");
            return;
        }

        std::filesystem::path packRoot = UnwrapPackRoot(extractedDir);
        std::vector<std::string> appliedActions;

        // 1. Replace Data in <FiveM.app>\citizen\common\data
        if (applyData) {
            std::filesystem::path srcData = FindPackDataDir(packRoot);
            if (!srcData.empty()) {
                std::filesystem::path targetData = fiveMApp / L"citizen" / L"common" / L"data";
                if (std::filesystem::exists(targetData, ec)) {
                    BackupFolderBeforeReplace(targetData, L"data");
                    std::filesystem::remove_all(targetData, ec);
                    if (ec) {
                        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de supprimer l'ancien data (ferme FiveM avant d'installer).\"}");
                        return;
                    }
                }
                if (!CopyDirectoryContents(srcData, targetData, ec)) {
                    DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Erreur lors de la copie du nouveau dossier data.\"}");
                    return;
                }
                appliedActions.push_back("Data remplacé dans citizen\\common\\data");
            }
        }

        // 2. Replace (or install) Mods in <FiveM.app>\mods
        if (applyMods || category == "mods") {
            std::filesystem::path srcMods = FindPackModsDir(packRoot);
            std::filesystem::path targetMods = fiveMApp / L"mods";

            if (!srcMods.empty()) {
                if (deleteOldMods && std::filesystem::exists(targetMods, ec)) {
                    BackupFolderBeforeReplace(targetMods, L"mods");
                    std::filesystem::remove_all(targetMods, ec);
                    if (ec) {
                        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de supprimer l'ancien dossier mods (ferme FiveM avant d'installer).\"}");
                        return;
                    }
                }
                if (!CopyDirectoryContents(srcMods, targetMods, ec)) {
                    DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Erreur lors de la copie du dossier mods.\"}");
                    return;
                }
                appliedActions.push_back(deleteOldMods ? "Anciens mods supprimés et remplacés" : "Mods ajoutés dans FiveM.app\\mods");
            } else if (category == "mods") {
                auto rpfFiles = FindRootRpfFiles(packRoot);
                if (!rpfFiles.empty()) {
                    if (deleteOldMods && std::filesystem::exists(targetMods, ec)) {
                        std::filesystem::remove_all(targetMods, ec);
                        if (ec) {
                            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de supprimer l'ancien dossier mods (ferme FiveM).\"}");
                            return;
                        }
                    }
                    std::filesystem::create_directories(targetMods, ec);
                    for (const auto& rpf : rpfFiles) {
                        std::filesystem::copy_file(rpf, targetMods / rpf.filename(), std::filesystem::copy_options::overwrite_existing, ec);
                        if (ec) {
                            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Erreur copie mod .rpf vers FiveM.app\\mods.\"}");
                            return;
                        }
                    }
                    appliedActions.push_back("Fichiers .rpf installés dans FiveM.app\\mods");
                }
            }
        }

        // 3. Auto-detect .ini files and copy them into <FiveM.app>\plugins
        if (applyIni) {
            auto iniFiles = FindPackIniFiles(packRoot);
            if (!iniFiles.empty()) {
                std::filesystem::path targetPlugins = fiveMApp / L"plugins";
                std::filesystem::create_directories(targetPlugins, ec);
                int copiedCount = 0;
                for (const auto& ini : iniFiles) {
                    std::filesystem::copy_file(ini, targetPlugins / ini.filename(), std::filesystem::copy_options::overwrite_existing, ec);
                    if (!ec) copiedCount++;
                }
                appliedActions.push_back(std::to_string(copiedCount) + " fichier(s) .ini installé(s) dans plugins");
            }
        }

        std::string summary;
        for (size_t i = 0; i < appliedActions.size(); ++i) {
            if (i > 0) summary += " • ";
            summary += appliedActions[i];
        }
        if (summary.empty()) {
            summary = "Archive extraite (aucun élément correspondant coché/trouvé).";
        }

        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"previewOnly\":false,\"summary\":\"" + JsonEscape(summary) + "\",\"fiveMPath\":\"" + JsonEscape(WideToUtf8(fiveMApp.wstring())) + "\"}");
    }).detach();
}

static void HandleSelfUpdate(const std::string& id) {
    std::thread([id]() {
        ParsedUrl base = ParseBaseUrl(FIVEPACK_API_URL);
        std::wstring fullPath = base.basePath + L"/api/client/download";

        HINTERNET hSession = WinHttpOpen(L"Mikaz/4.1", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!hSession) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"WinHTTP init error\"}");
            return;
        }
        DWORD redirPolicy = WINHTTP_OPTION_REDIRECT_POLICY_ALWAYS;
        WinHttpSetOption(hSession, WINHTTP_OPTION_REDIRECT_POLICY, &redirPolicy, sizeof(redirPolicy));

        HINTERNET hConnect = WinHttpConnect(hSession, base.host.c_str(), base.port, 0);
        DWORD flags = base.https ? WINHTTP_FLAG_SECURE : 0;
        HINTERNET hRequest = hConnect ? WinHttpOpenRequest(hConnect, L"GET", fullPath.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags) : nullptr;
        if (!hRequest || !WinHttpSendRequest(hRequest, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) || !WinHttpReceiveResponse(hRequest, nullptr)) {
            if (hRequest) WinHttpCloseHandle(hRequest);
            if (hConnect) WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Téléchargement de la mise à jour impossible\"}");
            return;
        }

        wchar_t lenBuf[64] = {};
        DWORD lenBufSize = sizeof(lenBuf);
        uint64_t totalBytes = 0;
        if (WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX, lenBuf, &lenBufSize, WINHTTP_NO_HEADER_INDEX)) {
            totalBytes = _wcstoui64(lenBuf, nullptr, 10);
        }

        std::filesystem::path updateExe = GetAppDataDir() / L"Mikaz_update.exe";
        std::ofstream out(updateExe, std::ios::binary | std::ios::trunc);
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
                    DispatchJsonToWebView("{\"type\":\"update_progress\",\"id\":\"" + JsonEscape(id) + "\",\"percent\":" + std::to_string(pct) + "}");
                }
            } else {
                break;
            }
        }
        out.close();
        WinHttpCloseHandle(hRequest);
        WinHttpCloseHandle(hConnect);
        WinHttpCloseHandle(hSession);

        if (received < 100000) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Fichier de mise à jour invalide.\"}");
            return;
        }

        wchar_t curPath[MAX_PATH] = {};
        GetModuleFileNameW(nullptr, curPath, MAX_PATH);
        std::wstring oldPath = std::wstring(curPath) + L".old";

        if (!MoveFileExW(curPath, oldPath.c_str(), MOVEFILE_REPLACE_EXISTING)) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de préparer le remplacement de Mikaz.exe.\"}");
            return;
        }
        if (!MoveFileExW(updateExe.c_str(), curPath, MOVEFILE_REPLACE_EXISTING | MOVEFILE_COPY_ALLOWED)) {
            MoveFileExW(oldPath.c_str(), curPath, MOVEFILE_REPLACE_EXISTING);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de copier la mise à jour.\"}");
            return;
        }

        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
        Sleep(250);
        ShellExecuteW(nullptr, L"open", curPath, nullptr, nullptr, SW_SHOWNORMAL);
        PostMessageW(g_hwnd, WM_CLOSE, 0, 0);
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
    if (action == "apply_pack") {
        HandleApplyPack(
            id,
            ExtractJsonString(json, "extractedPath"),
            ExtractJsonString(json, "category"),
            ExtractJsonBool(json, "applyData", false),
            ExtractJsonBool(json, "applyMods", false),
            ExtractJsonBool(json, "deleteOldMods", true),
            ExtractJsonBool(json, "applyIni", false)
        );
        return;
    }
    if (action == "get_fivem_info") {
        std::filesystem::path p = GetConfiguredFiveMAppDir();
        std::error_code ec;
        bool exists = std::filesystem::exists(p, ec);
        bool hasBackup = HasSavedBackup();
        bool fivemRunning = IsFiveMRunning();
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"path\":\"" + JsonEscape(WideToUtf8(p.wstring())) + "\",\"exists\":" + (exists ? "true" : "false") + ",\"hasBackup\":" + (hasBackup ? "true" : "false") + ",\"fiveMRunning\":" + (fivemRunning ? "true" : "false") + "}");
        return;
    }
    if (action == "restore_backup") {
        std::thread([id]() {
            std::filesystem::path fiveMApp = GetConfiguredFiveMAppDir();
            std::filesystem::path b = GetAppDataDir() / L"backup";
            std::error_code ec;
            if (!std::filesystem::exists(fiveMApp, ec)) {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"FiveM.app introuvable.\"}");
                return;
            }
            int restored = 0;
            if (std::filesystem::exists(b / L"data", ec)) {
                std::filesystem::path targetData = fiveMApp / L"citizen" / L"common" / L"data";
                std::filesystem::remove_all(targetData, ec);
                if (CopyDirectoryContents(b / L"data", targetData, ec)) restored++;
            }
            if (std::filesystem::exists(b / L"mods", ec)) {
                std::filesystem::path targetMods = fiveMApp / L"mods";
                std::filesystem::remove_all(targetMods, ec);
                if (CopyDirectoryContents(b / L"mods", targetMods, ec)) restored++;
            }
            if (restored == 0) {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Aucun backup disponible.\"}");
            } else {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"summary\":\"Ancien pack restauré depuis le backup.\"}");
            }
        }).detach();
        return;
    }
    if (action == "clear_fivem_cache") {
        std::thread([id]() {
            std::filesystem::path fiveMApp = GetConfiguredFiveMAppDir();
            std::error_code ec;
            int cleared = 0;
            for (const wchar_t* sub : { L"cache", L"server-cache-priv" }) {
                std::filesystem::path c = fiveMApp / L"data" / sub;
                if (std::filesystem::exists(c, ec)) {
                    std::filesystem::remove_all(c, ec);
                    if (!ec) cleared++;
                }
            }
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"cleared\":" + std::to_string(cleared) + "}");
        }).detach();
        return;
    }
    if (action == "launch_fivem") {
        std::filesystem::path fiveMApp = GetConfiguredFiveMAppDir();
        std::filesystem::path fiveMExe = fiveMApp.parent_path() / L"FiveM.exe";
        std::error_code ec;
        if (std::filesystem::exists(fiveMExe, ec)) {
            ShellExecuteW(nullptr, L"open", fiveMExe.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        } else {
            ShellExecuteW(nullptr, L"open", L"fivem://", nullptr, nullptr, SW_SHOWNORMAL);
        }
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
        return;
    }
    if (action == "save_prefs") {
        std::string prefs = ExtractJsonString(json, "prefs");
        std::filesystem::path pPath = GetAppDataDir() / L"prefs.json";
        std::ofstream out(pPath, std::ios::binary | std::ios::trunc);
        out.write(prefs.data(), static_cast<std::streamsize>(prefs.size()));
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
        return;
    }
    if (action == "load_prefs") {
        std::filesystem::path pPath = GetAppDataDir() / L"prefs.json";
        std::string prefs = "{}";
        if (std::filesystem::exists(pPath)) {
            std::ifstream in(pPath, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            if (!ss.str().empty()) prefs = ss.str();
        }
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"prefs\":\"" + JsonEscape(prefs) + "\"}");
        return;
    }
    if (action == "pick_local_pack_file") {
        wchar_t buf[MAX_PATH] = {};
        OPENFILENAMEW ofn = {};
        ofn.lStructSize = sizeof(ofn);
        ofn.hwndOwner = g_hwnd;
        ofn.lpstrFilter = L"Packs FiveM (*.zip;*.rar;*.7z;*.rpf)\0*.zip;*.rar;*.7z;*.rpf\0Tous les fichiers\0*.*\0";
        ofn.lpstrFile = buf;
        ofn.nMaxFile = MAX_PATH;
        ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
        if (GetOpenFileNameW(&ofn)) {
            std::filesystem::path p(buf);
            std::error_code ec;
            uintmax_t sz = std::filesystem::file_size(p, ec);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"path\":\"" + JsonEscape(WideToUtf8(p.wstring())) + "\",\"name\":\"" + JsonEscape(WideToUtf8(p.filename().wstring())) + "\",\"size\":" + std::to_string(sz) + "}");
        } else {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"cancelled\":true}");
        }
        return;
    }
    if (action == "pick_local_images") {
        std::vector<wchar_t> buf(32768, L'\0');
        OPENFILENAMEW ofn = {};
        ofn.lStructSize = sizeof(ofn);
        ofn.hwndOwner = g_hwnd;
        ofn.lpstrFilter = L"Images (*.png;*.jpg;*.jpeg;*.webp)\0*.png;*.jpg;*.jpeg;*.webp\0";
        ofn.lpstrFile = buf.data();
        ofn.nMaxFile = static_cast<DWORD>(buf.size());
        ofn.Flags = OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_ALLOWMULTISELECT | OFN_EXPLORER | OFN_NOCHANGEDIR;
        if (GetOpenFileNameW(&ofn)) {
            std::vector<std::string> paths;
            std::wstring first(buf.data());
            const wchar_t* p = buf.data() + first.size() + 1;
            if (*p == L'\0') {
                paths.push_back(WideToUtf8(first));
            } else {
                while (*p != L'\0' && paths.size() < 3) {
                    std::wstring fname(p);
                    paths.push_back(WideToUtf8((std::filesystem::path(first) / fname).wstring()));
                    p += fname.size() + 1;
                }
            }
            std::ostringstream arr;
            arr << "[";
            for (size_t i = 0; i < paths.size(); i++) {
                if (i > 0) arr << ",";
                arr << "\"" << JsonEscape(paths[i]) << "\"";
            }
            arr << "]";
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"paths\":" + arr.str() + "}");
        } else {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"cancelled\":true}");
        }
        return;
    }
    if (action == "save_local_pack") {
        std::string localId = "lp_" + std::to_string(GetTickCount64());
        std::string name = ExtractJsonString(json, "name");
        std::string version = ExtractJsonString(json, "version");
        std::string desc = ExtractJsonString(json, "description");
        std::string filePathUtf8 = ExtractJsonString(json, "filePath");
        std::string img0 = ExtractJsonString(json, "img0");
        std::string img1 = ExtractJsonString(json, "img1");
        std::string img2 = ExtractJsonString(json, "img2");
        bool hasMods = ExtractJsonBool(json, "hasMods", true);
        bool hasData = ExtractJsonBool(json, "hasData", false);
        bool hasReshade = ExtractJsonBool(json, "hasReshade", false);

        std::filesystem::path srcFile = Utf8ToWide(filePathUtf8);
        std::error_code ec;
        if (name.empty() || !std::filesystem::exists(srcFile, ec)) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Nom ou fichier invalide.\"}");
            return;
        }

        std::filesystem::path baseDir = GetAppDataDir() / L"local_packs";
        std::filesystem::path packDir = baseDir / Utf8ToWide(localId);
        std::filesystem::create_directories(packDir, ec);

        std::filesystem::path dstFile = packDir / srcFile.filename();
        std::filesystem::copy_file(srcFile, dstFile, std::filesystem::copy_options::overwrite_existing, ec);
        if (ec) {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de copier le fichier en local.\"}");
            return;
        }

        std::vector<std::string> savedImgs;
        int imgIdx = 0;
        for (const std::string& imgUtf8 : { img0, img1, img2 }) {
            if (imgUtf8.empty()) continue;
            std::filesystem::path srcImg = Utf8ToWide(imgUtf8);
            if (std::filesystem::exists(srcImg, ec)) {
                std::wstring outName = L"preview_" + std::to_wstring(imgIdx++) + srcImg.extension().wstring();
                std::filesystem::copy_file(srcImg, packDir / outName, std::filesystem::copy_options::overwrite_existing, ec);
                if (!ec) savedImgs.push_back(WideToUtf8(outName));
            }
        }

        uintmax_t sz = std::filesystem::file_size(dstFile, ec);
        double mb = static_cast<double>(sz) / (1024.0 * 1024.0);
        char szBuf[32];
        snprintf(szBuf, sizeof(szBuf), "%.2f Mo", mb);

        std::ostringstream item;
        item << "{\"id\":\"" << JsonEscape(localId) << "\""
             << ",\"name\":\"" << JsonEscape(name) << "\""
             << ",\"version\":\"" << JsonEscape(version.empty() ? "v1.0" : version) << "\""
             << ",\"description\":\"" << JsonEscape(desc) << "\""
             << ",\"fileName\":\"" << JsonEscape(WideToUtf8(srcFile.filename().wstring())) << "\""
             << ",\"filePath\":\"" << JsonEscape(WideToUtf8(dstFile.wstring())) << "\""
             << ",\"sizeLabel\":\"" << szBuf << "\""
             << ",\"hasMods\":" << (hasMods ? "true" : "false")
             << ",\"hasData\":" << (hasData ? "true" : "false")
             << ",\"hasReshade\":" << (hasReshade ? "true" : "false")
             << ",\"publishedStatus\":\"local\""
             << ",\"images\":[";
        for (size_t i = 0; i < savedImgs.size(); i++) {
            if (i > 0) item << ",";
            item << "\"" << JsonEscape(savedImgs[i]) << "\"";
        }
        item << "]}";

        std::filesystem::path idxPath = baseDir / L"index.json";
        std::string existing = "[]";
        if (std::filesystem::exists(idxPath, ec)) {
            std::ifstream in(idxPath, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            if (!ss.str().empty() && ss.str()[0] == '[') existing = ss.str();
        }
        std::string updated;
        if (existing == "[]" || existing.size() <= 2) {
            updated = "[" + item.str() + "]";
        } else {
            updated = "[" + item.str() + "," + existing.substr(1);
        }
        std::ofstream out(idxPath, std::ios::binary | std::ios::trunc);
        out.write(updated.data(), static_cast<std::streamsize>(updated.size()));

        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
        return;
    }
    if (action == "list_local_packs") {
        std::filesystem::path idxPath = GetAppDataDir() / L"local_packs" / L"index.json";
        std::error_code ec;
        std::string content = "[]";
        if (std::filesystem::exists(idxPath, ec)) {
            std::ifstream in(idxPath, std::ios::binary);
            std::ostringstream ss;
            ss << in.rdbuf();
            if (!ss.str().empty() && ss.str()[0] == '[') content = ss.str();
        }
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"packs\":" + content + "}");
        return;
    }
    if (action == "save_local_packs_index") {
        std::string packsJson = ExtractJsonString(json, "packsJson");
        std::string delId = ExtractJsonString(json, "deleteId");
        std::filesystem::path baseDir = GetAppDataDir() / L"local_packs";
        std::error_code ec;
        std::filesystem::create_directories(baseDir, ec);
        if (!delId.empty()) {
            std::filesystem::remove_all(baseDir / Utf8ToWide(delId), ec);
        }
        std::filesystem::path idxPath = baseDir / L"index.json";
        std::ofstream out(idxPath, std::ios::binary | std::ios::trunc);
        out.write(packsJson.data(), static_cast<std::streamsize>(packsJson.size()));
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
        return;
    }
    if (action == "prepare_local_pack") {
        std::string filePathUtf8 = ExtractJsonString(json, "filePath");
        std::thread([id, filePathUtf8]() {
            std::filesystem::path src = Utf8ToWide(filePathUtf8);
            std::error_code ec;
            if (!std::filesystem::exists(src, ec)) {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Fichier local introuvable.\"}");
                return;
            }
            std::wstring ext = ToLowerWide(src.extension().wstring());
            if (ext == L".rpf") {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"extractedPath\":\"" + JsonEscape(filePathUtf8) + "\",\"isRpfDirect\":true,\"foundMods\":true,\"foundData\":false,\"foundIniCount\":0}");
                return;
            }
            if (ext != L".zip") {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Pour installer en 1 clic sur ton PC, utilise un fichier .zip ou .rpf (le .rar est accepté pour publier en ligne).\"}");
                return;
            }
            std::filesystem::path extractDir = GetAppDataDir() / L"temp_extract";
            int count = 0;
            if (!ExtractZipArchive(src, extractDir, count)) {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Impossible de décompresser l'archive .zip.\"}");
                return;
            }
            std::filesystem::path packRoot = UnwrapPackRoot(extractDir);
            bool foundData = !FindPackDataDir(packRoot).empty();
            bool foundMods = !FindPackModsDir(packRoot).empty() || !FindRootRpfFiles(packRoot).empty();
            auto inis = FindPackIniFiles(packRoot);
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"extractedPath\":\"" + JsonEscape(WideToUtf8(extractDir.wstring())) + "\",\"extractedFiles\":" + std::to_string(count) + ",\"foundData\":" + (foundData ? "true" : "false") + ",\"foundMods\":" + (foundMods ? "true" : "false") + ",\"foundIniCount\":" + std::to_string(inis.size()) + "}");
        }).detach();
        return;
    }
    if (action == "publish_local_pack") {
        std::string token = ExtractJsonString(json, "token");
        std::string name = ExtractJsonString(json, "name");
        std::string version = ExtractJsonString(json, "version");
        std::string desc = ExtractJsonString(json, "description");
        std::string filePathUtf8 = ExtractJsonString(json, "filePath");
        std::string localId = ExtractJsonString(json, "localId");
        std::string img0 = ExtractJsonString(json, "img0");
        std::string img1 = ExtractJsonString(json, "img1");
        std::string img2 = ExtractJsonString(json, "img2");
        bool hasMods = ExtractJsonBool(json, "hasMods", true);
        bool hasData = ExtractJsonBool(json, "hasData", false);
        bool hasReshade = ExtractJsonBool(json, "hasReshade", false);

        std::thread([id, token, name, version, desc, filePathUtf8, localId, img0, img1, img2, hasMods, hasData, hasReshade]() {
            std::filesystem::path src = Utf8ToWide(filePathUtf8);
            std::error_code ec;
            if (!std::filesystem::exists(src, ec)) {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Fichier du pack introuvable.\"}");
                return;
            }

            std::string boundary = "----MikazBoundary7d9e3f2a";
            std::string body;
            auto addField = [&](const std::string& k, const std::string& v) {
                body += "--" + boundary + "\r\n";
                body += "Content-Disposition: form-data; name=\"" + k + "\"\r\n\r\n" + v + "\r\n";
            };
            auto addFile = [&](const std::string& field, const std::filesystem::path& p, const std::string& mime) {
                if (!std::filesystem::exists(p, ec)) return;
                std::ifstream f(p, std::ios::binary);
                std::ostringstream ss;
                ss << f.rdbuf();
                std::string bytes = ss.str();
                body += "--" + boundary + "\r\n";
                body += "Content-Disposition: form-data; name=\"" + field + "\"; filename=\"" + WideToUtf8(p.filename().wstring()) + "\"\r\n";
                body += "Content-Type: " + mime + "\r\n\r\n";
                body.append(bytes);
                body += "\r\n";
            };

            addField("name", name);
            addField("version", version.empty() ? "v1.0" : version);
            addField("description", desc);
            addField("hasMods", hasMods ? "true" : "false");
            addField("hasData", hasData ? "true" : "false");
            addField("hasReshade", hasReshade ? "true" : "false");
            addField("submitNow", "true");
            addFile("packFile", src, "application/octet-stream");

            std::filesystem::path packDir = GetAppDataDir() / L"local_packs" / Utf8ToWide(localId);
            for (const std::string& img : { img0, img1, img2 }) {
                if (!img.empty()) addFile("previewImages", packDir / Utf8ToWide(img), "image/jpeg");
            }
            body += "--" + boundary + "--\r\n";

            ParsedUrl base = ParseBaseUrl(FIVEPACK_API_URL);
            std::wstring fullPath = base.basePath + L"/api/my-packs";
            HINTERNET hSession = WinHttpOpen(L"Mikaz/4.3", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
            if (!hSession) { DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Erreur WinHTTP\"}"); return; }
            HINTERNET hConnect = WinHttpConnect(hSession, base.host.c_str(), base.port, 0);
            if (!hConnect) { WinHttpCloseHandle(hSession); DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Serveur inaccessible\"}"); return; }
            DWORD flags = base.https ? WINHTTP_FLAG_SECURE : 0;
            HINTERNET hRequest = WinHttpOpenRequest(hConnect, L"POST", fullPath.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, flags);
            std::wstring headers = L"Content-Type: multipart/form-data; boundary=" + Utf8ToWide(boundary) + L"\r\n";
            if (!token.empty()) headers += L"Authorization: Bearer " + Utf8ToWide(token) + L"\r\n";

            BOOL sent = hRequest && WinHttpSendRequest(
                hRequest, headers.c_str(), static_cast<DWORD>(headers.size()),
                const_cast<char*>(body.data()), static_cast<DWORD>(body.size()), static_cast<DWORD>(body.size()), 0
            );
            if (!sent || !WinHttpReceiveResponse(hRequest, nullptr)) {
                if (hRequest) WinHttpCloseHandle(hRequest);
                WinHttpCloseHandle(hConnect);
                WinHttpCloseHandle(hSession);
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Échec de l'envoi vers le serveur.\"}");
                return;
            }
            DWORD statusCode = 0, ssz = sizeof(statusCode);
            WinHttpQueryHeaders(hRequest, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &ssz, WINHTTP_NO_HEADER_INDEX);
            std::string resp;
            DWORD avail = 0;
            while (WinHttpQueryDataAvailable(hRequest, &avail) && avail > 0) {
                std::string chunk(avail, '\0');
                DWORD read = 0;
                if (WinHttpReadData(hRequest, chunk.data(), avail, &read) && read > 0) resp.append(chunk.data(), read);
            }
            WinHttpCloseHandle(hRequest);
            WinHttpCloseHandle(hConnect);
            WinHttpCloseHandle(hSession);

            if (statusCode >= 200 && statusCode < 300) {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
            } else {
                std::string err = ExtractJsonString(resp, "error");
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"" + JsonEscape(err.empty() ? "Erreur lors de la publication." : err) + "\"}");
            }
        }).detach();
        return;
    }
    if (action == "choose_fivem_dir") {
        BROWSEINFOW bi = {};
        bi.hwndOwner = g_hwnd;
        bi.lpszTitle = L"Sélectionne ton dossier FiveM.app (ex: AppData\\Local\\FiveM\\FiveM.app)";
        bi.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE;
        PIDLIST_ABSOLUTE pidl = SHBrowseForFolderW(&bi);
        if (pidl) {
            wchar_t chosen[MAX_PATH] = {};
            if (SHGetPathFromIDListW(pidl, chosen)) {
                std::filesystem::path p(chosen);
                std::error_code ec;
                if (std::filesystem::exists(p / L"FiveM.app", ec)) {
                    p = p / L"FiveM.app";
                }
                std::string utf8 = WideToUtf8(p.wstring());
                std::ofstream out(GetAppDataDir() / L"fivem_path.txt", std::ios::binary | std::ios::trunc);
                out.write(utf8.data(), static_cast<std::streamsize>(utf8.size()));
                bool exists = std::filesystem::exists(p, ec);
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"path\":\"" + JsonEscape(utf8) + "\",\"exists\":" + (exists ? "true" : "false") + "}");
            } else {
                DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"error\":\"Dossier invalide\"}");
            }
            CoTaskMemFree(pidl);
        } else {
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":false,\"cancelled\":true}");
        }
        return;
    }
    if (action == "get_app_info") {
        std::string dl = g_pendingDeepLink;
        g_pendingDeepLink.clear();
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"version\":\"" MIKAZ_APP_VERSION "\",\"deepLink\":\"" + JsonEscape(dl) + "\"}");
        return;
    }
    if (action == "self_update") {
        HandleSelfUpdate(id);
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

        case WM_COPYDATA: {
            auto* cds = reinterpret_cast<COPYDATASTRUCT*>(lParam);
            if (cds && cds->dwData == MIKAZ_COPYDATA_DEEPLINK && cds->lpData && cds->cbData > 0) {
                std::string url(static_cast<const char*>(cds->lpData), cds->cbData);
                if (!url.empty() && url.back() == '\0') url.pop_back();
                if (g_webview) {
                    DispatchJsonToWebView("{\"event\":\"deep_link\",\"url\":\"" + JsonEscape(url) + "\"}");
                } else {
                    g_pendingDeepLink = url;
                }
                SetForegroundWindow(hwnd);
            }
            return TRUE;
        }

        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR lpCmdLine, int nCmdShow) {
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    wchar_t selfPath[MAX_PATH] = {};
    if (GetModuleFileNameW(nullptr, selfPath, MAX_PATH) > 0) {
        DeleteFileW((std::wstring(selfPath) + L".old").c_str());
    }
    RegisterMikazProtocol();

    if (lpCmdLine) {
        g_pendingDeepLink = ExtractDeepLinkFromCmdLine(lpCmdLine);
    }

    const wchar_t* CLASS_NAME = L"FivePackWindowClass";
    if (!g_pendingDeepLink.empty()) {
        HWND existing = FindWindowW(CLASS_NAME, nullptr);
        if (existing) {
            COPYDATASTRUCT cds = {};
            cds.dwData = MIKAZ_COPYDATA_DEEPLINK;
            cds.cbData = static_cast<DWORD>(g_pendingDeepLink.size() + 1);
            cds.lpData = const_cast<char*>(g_pendingDeepLink.c_str());
            SendMessageW(existing, WM_COPYDATA, 0, reinterpret_cast<LPARAM>(&cds));
            ShowWindow(existing, SW_RESTORE);
            SetForegroundWindow(existing);
            return 0;
        }
    }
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

                            std::filesystem::path localPacksDir = GetAppDataDir() / L"local_packs";
                            std::filesystem::create_directories(localPacksDir, ec);

                            ComPtr<ICoreWebView2_3> webview3;
                            if (SUCCEEDED(g_webview.As(&webview3)) && webview3) {
                                webview3->SetVirtualHostNameToFolderMapping(
                                    L"mikaz.local",
                                    uiDir.c_str(),
                                    COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW
                                );
                                webview3->SetVirtualHostNameToFolderMapping(
                                    L"mikaz.localpacks",
                                    localPacksDir.c_str(),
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
