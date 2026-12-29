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
#include <cwctype>
#include <deque>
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

#define MIKAZ_APP_VERSION "4.0.0"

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

        // Automatically extract .zip archive (or handle direct .rpf mod file)
        std::filesystem::path extLow = ToLowerWide(destPath.extension().wstring());
        bool isRpfDirect = (extLow == L".rpf");
        std::filesystem::path stem = destPath.stem();
        std::filesystem::path extractedDir = isRpfDirect ? destPath.parent_path() : (GetAppDataDir() / L"extracted" / stem);
        int extractedFiles = isRpfDirect ? 1 : 0;
        bool unzipped = isRpfDirect;
        if (!isRpfDirect && extLow == L".zip") {
            DispatchJsonToWebView("{\"type\":\"download_progress\",\"id\":\"" + JsonEscape(id) + "\",\"percent\":100,\"phase\":\"unzip\"}");
            unzipped = ExtractZipArchive(destPath, extractedDir, extractedFiles);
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

static std::string GetHardwarePcId() {
    DWORD serial = 0;
    if (GetVolumeInformationW(L"C:\\", nullptr, 0, &serial, nullptr, nullptr, nullptr, 0) && serial != 0) {
        char buf[16];
        snprintf(buf, sizeof(buf), "%04X-%04X", static_cast<unsigned int>((serial >> 16) & 0xFFFF), static_cast<unsigned int>(serial & 0xFFFF));
        return std::string(buf);
    }
    return "MIKAZ-PC01";
}

static std::string RunPowerShellCapture(const std::wstring& scriptUtf16) {
    // Base64 encode UTF-16LE for -EncodedCommand
    static const char b64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const auto* bytes = reinterpret_cast<const unsigned char*>(scriptUtf16.data());
    size_t len = scriptUtf16.size() * sizeof(wchar_t);
    std::string encoded;
    encoded.reserve(((len + 2) / 3) * 4);
    for (size_t i = 0; i < len; i += 3) {
        uint32_t v = bytes[i] << 16;
        if (i + 1 < len) v |= bytes[i + 1] << 8;
        if (i + 2 < len) v |= bytes[i + 2];
        encoded.push_back(b64[(v >> 18) & 0x3F]);
        encoded.push_back(b64[(v >> 12) & 0x3F]);
        encoded.push_back((i + 1 < len) ? b64[(v >> 6) & 0x3F] : '=');
        encoded.push_back((i + 2 < len) ? b64[v & 0x3F] : '=');
    }

    SECURITY_ATTRIBUTES sa = { sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE };
    HANDLE hRead = nullptr, hWrite = nullptr;
    if (!CreatePipe(&hRead, &hWrite, &sa, 0)) return "";
    SetHandleInformation(hRead, HANDLE_FLAG_INHERIT, 0);

    std::wstring cmd = L"powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand " + Utf8ToWide(encoded);
    std::vector<wchar_t> cmdBuf(cmd.begin(), cmd.end());
    cmdBuf.push_back(L'\0');

    STARTUPINFOW si = {};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
    si.wShowWindow = SW_HIDE;
    si.hStdOutput = hWrite;
    si.hStdError = hWrite;

    PROCESS_INFORMATION pi = {};
    BOOL ok = CreateProcessW(nullptr, cmdBuf.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi);
    CloseHandle(hWrite);

    std::string out;
    if (ok) {
        char buf[4096];
        DWORD read = 0;
        while (ReadFile(hRead, buf, sizeof(buf), &read, nullptr) && read > 0) {
            out.append(buf, read);
        }
        WaitForSingleObject(pi.hProcess, 15000);
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
    }
    CloseHandle(hRead);
    while (!out.empty() && (out.back() == '\r' || out.back() == '\n')) out.pop_back();
    return out;
}

static void HandleSelfUpdate(const std::string& id) {
    std::thread([id]() {
        ParsedUrl base = ParseBaseUrl(FIVEPACK_API_URL);
        std::wstring fullPath = base.basePath + L"/api/client/download";

        HINTERNET hSession = WinHttpOpen(L"MikazUpdater/4.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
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
        DWORD pid = GetCurrentProcessId();

        std::filesystem::path batPath = GetAppDataDir() / L"apply_update.bat";
        {
            std::ofstream bat(batPath, std::ios::binary | std::ios::trunc);
            bat << "@echo off\r\n"
                << ":waitloop\r\n"
                << "tasklist /FI \"PID eq " << pid << "\" 2>NUL | find /I \"" << pid << "\" >NUL\r\n"
                << "if %ERRORLEVEL%==0 (\r\n"
                << "  timeout /t 1 /nobreak >NUL\r\n"
                << "  goto waitloop\r\n"
                << ")\r\n"
                << "move /Y \"" << WideToUtf8(updateExe.wstring()) << "\" \"" << WideToUtf8(curPath) << "\" >NUL 2>&1\r\n"
                << "start \"\" \"" << WideToUtf8(curPath) << "\"\r\n"
                << "del \"%~f0\"\r\n";
        }

        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true}");
        Sleep(250);
        ShellExecuteW(nullptr, L"open", batPath.c_str(), nullptr, nullptr, SW_HIDE);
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
        DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"path\":\"" + JsonEscape(WideToUtf8(p.wstring())) + "\",\"exists\":" + (exists ? "true" : "false") + "}");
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
        DispatchJsonToWebView(
            "{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"version\":\"" MIKAZ_APP_VERSION "\",\"pcId\":\"" + JsonEscape(GetHardwarePcId()) + "\"}"
        );
        return;
    }
    if (action == "self_update") {
        HandleSelfUpdate(id);
        return;
    }
    if (action == "run_ps_json") {
        std::string script = ExtractJsonString(json, "script");
        std::thread([id, script]() {
            std::string out = RunPowerShellCapture(Utf8ToWide(script));
            DispatchJsonToWebView("{\"id\":\"" + JsonEscape(id) + "\",\"ok\":true,\"output\":\"" + JsonEscape(out) + "\"}");
        }).detach();
        return;
    }
    if (action == "get_system_metrics") {
        std::thread([id]() {
            MEMORYSTATUSEX mem = { sizeof(MEMORYSTATUSEX) };
            GlobalMemoryStatusEx(&mem);
            double totalGb = static_cast<double>(mem.ullTotalPhys) / (1024.0 * 1024.0 * 1024.0);
            double usedGb = static_cast<double>(mem.ullTotalPhys - mem.ullAvailPhys) / (1024.0 * 1024.0 * 1024.0);
            std::string psOut = RunPowerShellCapture(
                L"$c=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average;"
                L"$p=(Test-Connection 1.1.1.1 -Count 1 -Quiet -ErrorAction SilentlyContinue);"
                L"$ms=if($p){[math]::Round((Measure-Command{Test-Connection 1.1.1.1 -Count 1}).TotalMilliseconds)}else{18};"
                L"Write-Output \"$([int]$c)|$ms\""
            );
            int cpu = 12, ping = 14;
            size_t bar = psOut.find('|');
            if (bar != std::string::npos) {
                try { cpu = std::stoi(psOut.substr(0, bar)); } catch (...) {}
                try { ping = std::stoi(psOut.substr(bar + 1)); } catch (...) {}
            }
            char buf[256];
            snprintf(buf, sizeof(buf),
                "{\"id\":\"%s\",\"ok\":true,\"cpu\":%d,\"ramPct\":%lu,\"ramUsed\":%.1f,\"ramTotal\":%.1f,\"ping\":%d}",
                JsonEscape(id).c_str(), cpu, mem.dwMemoryLoad, usedGb, totalGb, ping);
            DispatchJsonToWebView(buf);
        }).detach();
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
