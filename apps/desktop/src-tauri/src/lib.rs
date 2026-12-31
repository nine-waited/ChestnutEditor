use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::Emitter;

#[cfg(windows)]
mod windows_http;
mod file_drag;
#[cfg(windows)]
mod office;

#[derive(Clone, Serialize, Deserialize)]
struct PinImagePayload {
    src: String,
    alt: String,
}

fn pin_image_payloads() -> &'static Mutex<HashMap<String, PinImagePayload>> {
    static STORE: OnceLock<Mutex<HashMap<String, PinImagePayload>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
fn store_pin_image_payload(id: String, src: String, alt: Option<String>) -> Result<(), String> {
    let mut map = pin_image_payloads().lock().map_err(|e| e.to_string())?;
    map.insert(
        id,
        PinImagePayload {
            src,
            alt: alt.unwrap_or_default(),
        },
    );
    Ok(())
}

#[tauri::command]
fn take_pin_image_payload(id: String) -> Result<PinImagePayload, String> {
    let mut map = pin_image_payloads().lock().map_err(|e| e.to_string())?;
    map.remove(&id)
        .ok_or_else(|| "pin payload not found".to_string())
}

#[derive(Serialize)]
struct VaultEntry {
    path: String,
    name: String,
    kind: String,
    size: Option<u64>,
    #[serde(rename = "mtimeMs")]
    mtime_ms: Option<u64>,
}

fn normalize_rel(path: &str) -> Result<PathBuf, String> {
    let mut out = PathBuf::new();
    for comp in Path::new(path).components() {
        match comp {
            Component::Normal(p) => out.push(p),
            Component::ParentDir => return Err("path traversal".into()),
            Component::RootDir | Component::Prefix(_) => return Err("absolute path".into()),
            Component::CurDir => {}
        }
    }
    Ok(out)
}

fn resolve(root: &str, rel: &str) -> Result<PathBuf, String> {
    let base = PathBuf::from(root);
    let rel = normalize_rel(rel)?;
    Ok(base.join(rel))
}

fn home_dir() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        std::env::var("USERPROFILE")
            .map(PathBuf::from)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        std::env::var("HOME")
            .map(PathBuf::from)
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn default_vault_path() -> Result<String, String> {
    let path = home_dir()?.join(".chestnut");
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn pick_vault_folder(
    app: tauri::AppHandle,
    default_path: Option<String>,
) -> Result<String, String> {
    use tauri_plugin_dialog::DialogExt;

    let mut dialog = app.dialog().file();
    if let Some(default_path) = default_path {
        let path = PathBuf::from(default_path);
        let start = if path.is_dir() {
            path.canonicalize().unwrap_or(path)
        } else {
            path.parent()
                .filter(|p| p.is_dir())
                .map(|p| p.canonicalize().unwrap_or_else(|_| p.to_path_buf()))
                .unwrap_or(path)
        };
        if start.is_dir() {
            dialog = dialog.set_directory(start);
        }
    }

    let folder = dialog
        .blocking_pick_folder()
        .ok_or_else(|| "cancelled".to_string())?;
    let path = folder.into_path().map_err(|e| e.to_string())?;
    if !path.is_dir() {
        return Err("not a directory".to_string());
    }
    Ok(path.to_string_lossy().replace('\\', "/"))
}

fn path_has_extension(path: &Path, ext: &str) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

#[tauri::command]
fn pick_markdown_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let files = app
        .dialog()
        .file()
        .add_filter("Markdown / Excel / ZIP", &["md", "xlsx", "zip"])
        .add_filter("Markdown", &["md"])
        .add_filter("Excel", &["xlsx"])
        .add_filter("ZIP", &["zip"])
        .blocking_pick_files()
        .ok_or_else(|| "cancelled".to_string())?;

    let mut paths = Vec::new();
    for file in files {
        let path = file.into_path().map_err(|e| e.to_string())?;
        if path_has_extension(&path, "md")
            || path_has_extension(&path, "zip")
            || (path_has_extension(&path, "xlsx")
                && !path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("~$")))
        {
            paths.push(path.to_string_lossy().replace('\\', "/"));
        }
    }
    if paths.is_empty() {
        return Err("no import file selected".to_string());
    }
    Ok(paths)
}

#[derive(Serialize)]
struct FsEntry {
    name: String,
    kind: String,
}

#[tauri::command]
fn list_directory(path: String) -> Result<Vec<FsEntry>, String> {
    let target = PathBuf::from(&path);
    if !target.is_dir() {
        return Err(format!("not a directory: {}", path));
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&target).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let meta = entry.metadata().map_err(|e| e.to_string())?;
        entries.push(FsEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            kind: if meta.is_dir() {
                "directory"
            } else {
                "file"
            }
            .into(),
        });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

#[tauri::command]
fn vault_read_text(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_read_binary(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_write_text(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = format!("{}.tmp", path);
    fs::write(&tmp, &content).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_write_binary(path: String, content: Vec<u8>) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = format!("{}.tmp", path);
    fs::write(&tmp, &content).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_delete(path: String) -> Result<(), String> {
    trash::delete(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_rename(from: String, to: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&to).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(&from, &to).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_mkdir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_exists(path: String) -> Result<bool, String> {
    Ok(Path::new(&path).exists())
}

#[derive(Clone, Serialize)]
struct VaultFsChange {
    path: String,
}

struct VaultWatchState {
    watcher: Option<RecommendedWatcher>,
}

fn vault_watch_state() -> &'static Mutex<VaultWatchState> {
    static STORE: OnceLock<Mutex<VaultWatchState>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(VaultWatchState { watcher: None }))
}

fn strip_windows_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

fn vault_relative_posix(root: &Path, file: &Path) -> Option<String> {
    let root_n = strip_windows_prefix(&fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()));
    let file_n = strip_windows_prefix(&fs::canonicalize(file).unwrap_or_else(|_| file.to_path_buf()));
    let rel = file_n.strip_prefix(&root_n).ok()?;
    let posix = rel.to_string_lossy().replace('\\', "/");
    if posix.is_empty() {
        return None;
    }
    Some(posix)
}

fn should_emit_vault_watch_path(rel: &str) -> bool {
    if rel.ends_with(".tmp") {
        return false;
    }
    rel.split('/').all(|part| {
        !matches!(
            part,
            ".git" | ".chestnut" | ".obsidian" | ".boke" | "node_modules"
        )
    })
}

#[tauri::command]
fn watch_vault_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err("not a directory".into());
    }
    let mut state = vault_watch_state().lock().map_err(|e| e.to_string())?;
    state.watcher = None;

    let emit_root = root.clone();
    let mut watcher = RecommendedWatcher::new(
        move |res: Result<notify::Event, notify::Error>| {
            let Ok(event) = res else { return };
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            for changed in event.paths {
                let Some(rel) = vault_relative_posix(&emit_root, &changed) else {
                    continue;
                };
                if !should_emit_vault_watch_path(&rel) {
                    continue;
                }
                let _ = app.emit("vault-fs-change", VaultFsChange { path: rel });
            }
        },
        notify::Config::default(),
    )
    .map_err(|e| e.to_string())?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    state.watcher = Some(watcher);
    Ok(())
}

#[tauri::command]
fn unwatch_vault_folder() -> Result<(), String> {
    let mut state = vault_watch_state().lock().map_err(|e| e.to_string())?;
    state.watcher = None;
    Ok(())
}

#[tauri::command]
fn vault_list(root: String, dir: String) -> Result<Vec<VaultEntry>, String> {
    let target = if dir.is_empty() {
        PathBuf::from(&root)
    } else {
        resolve(&root, &dir)?
    };
    let mut entries = Vec::new();
    let read_dir = fs::read_dir(&target).map_err(|e| e.to_string())?;
    for entry in read_dir {
        let entry = entry.map_err(|e| e.to_string())?;
        let meta = entry.metadata().map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        let rel = if dir.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", dir.replace('\\', "/"), name)
        };
        entries.push(VaultEntry {
            path: rel,
            name,
            kind: if meta.is_dir() { "directory" } else { "file" }.into(),
            size: if meta.is_file() {
                Some(meta.len())
            } else {
                None
            },
            mtime_ms: meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64),
        });
    }
    entries.sort_by(|a, b| {
        if a.kind != b.kind {
            return a.kind.cmp(&b.kind);
        }
        a.name.cmp(&b.name)
    });
    Ok(entries)
}

#[cfg(target_os = "windows")]
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

fn open_path_in_explorer(path: PathBuf) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("path not found: {}", path.display()));
    }
    let path = strip_verbatim_prefix(path.canonicalize().map_err(|e| e.to_string())?);

    #[cfg(not(target_os = "windows"))]
    {
        if path.is_file() {
            opener::reveal(&path).map_err(|e| e.to_string())?;
        } else {
            opener::open(&path).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    open_in_windows_explorer(&path)
}

#[cfg(target_os = "windows")]
fn open_in_windows_explorer(path: &Path) -> Result<(), String> {
    use std::process::Command;

    // Folder open uses `explorer <path>` and works reliably. File `/select,` parsing
    // is brittle on Windows, so reveal files by opening their parent directory instead.
    let target = if path.is_file() {
        path.parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(path)
    } else {
        path
    };

    Command::new("explorer")
        .arg(target)
        .spawn()
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
fn open_vault_folder(path: String) -> Result<(), String> {
    open_path_in_explorer(PathBuf::from(path))
}

/// Open http(s) URLs in the OS default browser.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("only http(s) urls are allowed".into());
    }
    if trimmed.contains(['\n', '\r', '\0']) {
        return Err("invalid url".into());
    }
    opener::open(trimmed).map_err(|e| e.to_string())
}

const GITHUB_RELEASES_URLS: &[&str] = &[
    "https://fastly.jsdelivr.net/gh/nine-waited/ChestnutEditor@main/resources/chestnut-editor-releases.json",
    "https://gitcode.com/Nineee999/ChestnutResources/releases/download/app-meta/chestnut-editor-releases.json",
    "https://ghproxy.net/https://raw.githubusercontent.com/nine-waited/ChestnutEditor/main/resources/chestnut-editor-releases.json",
    "https://gh-proxy.com/https://raw.githubusercontent.com/nine-waited/ChestnutEditor/main/resources/chestnut-editor-releases.json",
    "https://cdn.jsdelivr.net/gh/nine-waited/ChestnutEditor@main/resources/chestnut-editor-releases.json",
    "https://api.github.com/repos/nine-waited/ChestnutEditor/releases?per_page=30",
    "https://gh-proxy.com/https://api.github.com/repos/nine-waited/ChestnutEditor/releases?per_page=30",
];

const DOWNLOAD_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const GH_PROXY_NET_PREFIX: &str = "https://ghproxy.net/";

fn curl_command() -> std::process::Command {
    #[cfg(windows)]
    let bin = "curl.exe";
    #[cfg(not(windows))]
    let bin = "curl";
    let mut cmd = std::process::Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.arg("--ssl-no-revoke");
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn curl_client_args(url: &str) -> Vec<String> {
    let mut args = vec!["-A".into(), DOWNLOAD_UA.into(), "--compressed".into()];
    if url.contains("gitcode") {
        // GitCode Huawei WAF: HEAD is always 401. Do not send a cookie jar or
        // `--proxy-user :` — empty SSPI credentials can be attached as
        // Authorization on the origin, making every host return 401.
        args.extend([
            "-e".into(),
            "https://gitcode.com/".into(),
            "-H".into(),
            "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8".into(),
            "-H".into(),
            "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8".into(),
        ]);
    }
    let github_api = url.contains("api.github.com")
        && !url.contains("gitcode")
        && !url.contains("gh-proxy")
        && !url.contains("ghproxy")
        && !url.contains("jsdelivr");
    if github_api {
        args.extend([
            "-H".into(),
            "Accept: application/vnd.github+json".into(),
            "-H".into(),
            "X-GitHub-Api-Version: 2022-11-28".into(),
        ]);
    }
    args
}

fn apply_curl_client_args(cmd: &mut std::process::Command, url: &str) {
    cmd.args(curl_client_args(url));
}

fn extra_headers_for(url: &str) -> Vec<(&'static str, &'static str)> {
    if url.contains("gitcode") {
        vec![
            ("Referer", "https://gitcode.com/"),
            ("Accept", "*/*"),
            ("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8"),
        ]
    } else if url.contains("api.github.com")
        && !url.contains("gitcode")
        && !url.contains("gh-proxy")
        && !url.contains("ghproxy")
        && !url.contains("jsdelivr")
    {
        vec![
            ("Accept", "application/vnd.github+json"),
            ("X-GitHub-Api-Version", "2022-11-28"),
        ]
    } else {
        vec![]
    }
}

fn reqwest_get_text(url: &str, ignore_env_proxy: bool) -> Result<String, String> {
    let mut builder = reqwest::blocking::Client::builder()
        .user_agent(DOWNLOAD_UA)
        .gzip(true)
        .timeout(std::time::Duration::from_secs(20))
        .connect_timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::limited(8));
    if ignore_env_proxy {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|e| format!("{url}: {e}"))?;
    let mut req = client.get(url);
    for (key, value) in extra_headers_for(url) {
        req = req.header(key, value);
    }
    let resp = req.send().map_err(|e| format!("{url}: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let diagnostics = ["server", "via", "www-authenticate", "proxy-authenticate"]
            .into_iter()
            .filter_map(|name| {
                resp.headers()
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .map(|value| format!("{name}={value}"))
            })
            .collect::<Vec<_>>()
            .join(", ");
        return Err(if diagnostics.is_empty() {
            format!("{url}: HTTP {status}")
        } else {
            format!("{url}: HTTP {status} ({diagnostics})")
        });
    }
    resp.text().map_err(|e| format!("{url}: {e}"))
}

fn curl_get_text(url: &str) -> Result<String, String> {
    let mut errors = Vec::new();
    #[cfg(windows)]
    match windows_http::get_text(url, DOWNLOAD_UA, &extra_headers_for(url)) {
        Ok(body) => return Ok(body),
        Err(err) => errors.push(err),
    }
    match reqwest_get_text(url, true) {
        Ok(body) => return Ok(body),
        Err(err) => errors.push(err),
    }
    #[cfg(not(windows))]
    match reqwest_get_text(url, false) {
        Ok(body) => return Ok(body),
        Err(err) => errors.push(err),
    }
    Err(if errors.is_empty() {
        format!("{url}: request failed")
    } else {
        errors.join(" | ")
    })
}

fn curl_get_bytes(url: &str) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    match windows_http::get_bytes(url, DOWNLOAD_UA, &extra_headers_for(url)) {
        Ok(body) => return Ok(body),
        Err(_) => {}
    }
    let mut cmd = curl_command();
    cmd.args([
        "-L",
        "--fail",
        "-sS",
        "--retry",
        "2",
        "--connect-timeout",
        "15",
        "--max-time",
        "45",
        "--max-filesize",
        "20971520",
    ]);
    apply_curl_client_args(&mut cmd, url);
    cmd.arg(url);
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let output = cmd.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("{url}: http download failed")
        } else {
            format!("{url}: {err}")
        });
    }
    Ok(output.stdout)
}

/// Download http(s) bytes outside the WebView so CORS-blocked images can still be copied.
#[tauri::command]
fn fetch_http_bytes(url: String) -> Result<Vec<u8>, String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("only http(s) urls are allowed".into());
    }
    if trimmed.contains(['\n', '\r', '\0']) {
        return Err("invalid url".into());
    }
    curl_get_bytes(trimmed)
}

/// Fetch GitHub release JSON. WebView cannot call api.github.com (CORS).
#[tauri::command]
fn fetch_app_github_releases() -> Result<String, String> {
    let mut errors = Vec::new();
    for url in GITHUB_RELEASES_URLS {
        match curl_get_text(url) {
            Ok(body) => {
                if body.trim_start().starts_with('[') {
                    return Ok(body);
                }
                errors.push(format!("{url}: unexpected response"));
            }
            Err(err) => errors.push(err),
        }
    }
    Err(if errors.is_empty() {
        "github request failed".into()
    } else {
        errors.join(" | ")
    })
}

const GITHUB_INSTALLER_PREFIX: &str =
    "https://github.com/nine-waited/ChestnutEditor/releases/download/";
const GITCODE_INSTALLER_PREFIX: &str =
    "https://gitcode.com/Nineee999/ChestnutResources/releases/download/";
const GH_PROXY_PREFIX: &str = "https://gh-proxy.com/";

fn installer_file_name_ok(name: &str) -> bool {
    let trimmed = name.trim();
    let lower = trimmed.to_ascii_lowercase();
    !trimmed.is_empty()
        && !trimmed.contains(['/', '\\', '\n', '\r', '\0', ' '])
        && !trimmed.contains("..")
        && lower.starts_with("chestnut_")
        && lower.ends_with("_x64-setup.exe")
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

fn installer_tag_ok(tag: &str) -> bool {
    !tag.is_empty()
        && tag
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

fn github_installer_url_inner(url: &str) -> Option<&str> {
    let trimmed = url.trim();
    if trimmed.contains(['\n', '\r', '\0', ' ', '\'', '"']) {
        return None;
    }
    let inner = trimmed.strip_prefix(GH_PROXY_PREFIX).unwrap_or(trimmed);
    let prefix = if inner.starts_with(GITHUB_INSTALLER_PREFIX) {
        GITHUB_INSTALLER_PREFIX
    } else if inner.starts_with(GITCODE_INSTALLER_PREFIX) {
        GITCODE_INSTALLER_PREFIX
    } else {
        return None;
    };
    let rest = inner.get(prefix.len()..)?;
    let mut parts = rest.split('/');
    let tag = parts.next()?;
    let file = parts.next()?;
    if parts.next().is_some() || !installer_tag_ok(tag) || !installer_file_name_ok(file) {
        return None;
    }
    Some(inner)
}

fn installer_download_urls(url: &str) -> Result<Vec<String>, String> {
    let inner = github_installer_url_inner(url).ok_or_else(|| "installer url is not allowed".to_string())?;
    let file = inner.rsplit('/').next().unwrap_or("");
    let rest = inner.rsplit_once('/').map(|(head, _)| head).unwrap_or("");
    let tag = rest.rsplit('/').next().unwrap_or("");
    if tag.is_empty() || file.is_empty() {
        return Err("installer url is not allowed".into());
    }
    let github = format!("{GITHUB_INSTALLER_PREFIX}{tag}/{file}");
    let gitcode = format!("{GITCODE_INSTALLER_PREFIX}{tag}/{file}");
    Ok(vec![
        gitcode,
        format!("{GH_PROXY_NET_PREFIX}{github}"),
        format!("{GH_PROXY_PREFIX}{github}"),
        github,
    ])
}

fn looks_like_windows_pe(path: &Path) -> bool {
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 2];
    file.read_exact(&mut magic).is_ok() && magic == *b"MZ"
}

fn installer_download_path(app: &tauri::AppHandle, file_name: &str) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("updates");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(file_name))
}

fn download_app_installer_sync(app: &tauri::AppHandle, url: &str, file_name: &str) -> Result<(), String> {
    if !installer_file_name_ok(file_name) {
        return Err("installer file name is not allowed".into());
    }
    let urls = installer_download_urls(url)?;
    let inner = github_installer_url_inner(url).ok_or_else(|| "installer url is not allowed".to_string())?;
    let url_file = inner.rsplit('/').next().unwrap_or("");
    if url_file != file_name {
        return Err("installer file name does not match url".into());
    }
    let dest = installer_download_path(app, file_name)?;
    let tmp = dest.with_file_name(format!("{file_name}.part"));
    emit_download_progress(app, "app-installer-download-progress", "installer", 0, 0);
    let mut last_err = String::from("download failed");
    for candidate in urls {
        if let Err(err) = download_native_first_url_to_file(
            app,
            "installer",
            &candidate,
            &tmp,
            "app-installer-download-progress",
            0,
        ) {
            last_err = err;
            let _ = fs::remove_file(&tmp);
            continue;
        }
        if !looks_like_windows_pe(&tmp) {
            last_err = "downloaded file is not a Windows installer".into();
            let _ = fs::remove_file(&tmp);
            continue;
        }
        let meta = fs::metadata(&tmp).map_err(|e| e.to_string())?;
        if meta.len() < 1_000_000 {
            last_err = "downloaded installer is too small".into();
            let _ = fs::remove_file(&tmp);
            continue;
        }
        if meta.len() > 45 * 1024 * 1024 {
            last_err = "downloaded installer is too large".into();
            let _ = fs::remove_file(&tmp);
            continue;
        }
        if dest.exists() {
            fs::remove_file(&dest).map_err(|e| e.to_string())?;
        }
        fs::rename(&tmp, &dest).map_err(|e| e.to_string())?;
        emit_download_progress(
            app,
            "app-installer-download-progress",
            "installer",
            meta.len(),
            meta.len(),
        );
        opener::open(&dest).map_err(|e| e.to_string())?;
        return Ok(());
    }
    Err(last_err)
}

/// Download the GitHub Windows installer and open it so the user can update.
#[tauri::command]
async fn download_and_open_app_installer(
    app: tauri::AppHandle,
    url: String,
    file_name: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || download_app_installer_sync(&app, &url, &file_name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn reveal_vault_entry(vault_root: String, entry_path: Option<String>) -> Result<(), String> {
    let path = match entry_path.filter(|entry| !entry.is_empty()) {
        Some(rel) => resolve(&vault_root, &rel)?,
        None => PathBuf::from(vault_root),
    };
    open_path_in_explorer(path)
}

const DROPEFFECT_COPY: u32 = 1;
const DROPEFFECT_MOVE: u32 = 2;

#[cfg(windows)]
fn preferred_drop_effect_format() -> Result<u32, String> {
    clipboard_win::raw::register_format("Preferred DropEffect")
        .map(|fmt| fmt.get())
        .ok_or_else(|| "register Preferred DropEffect failed".into())
}

#[cfg(windows)]
fn write_preferred_drop_effect(cut: bool) -> Result<(), String> {
    let fmt = preferred_drop_effect_format()?;
    let effect = if cut { DROPEFFECT_MOVE } else { DROPEFFECT_COPY };
    // `raw::set` empties the clipboard first and would wipe CF_HDROP.
    clipboard_win::raw::set_without_clear(fmt, effect.to_le_bytes().as_slice())
        .map_err(|code| format!("set Preferred DropEffect: {code}"))
}

#[cfg(windows)]
fn read_preferred_drop_effect_is_cut() -> bool {
    let Ok(fmt) = preferred_drop_effect_format() else {
        return false;
    };
    let mut buf = [0u8; 4];
    match clipboard_win::raw::get(fmt, &mut buf) {
        Ok(n) if n >= 4 => u32::from_le_bytes(buf) == DROPEFFECT_MOVE,
        _ => false,
    }
}

/// Put absolute file paths on the OS clipboard as CF_HDROP so Explorer can paste them.
/// `cut` writes Preferred DropEffect=MOVE so Explorer / in-app paste will move.
#[tauri::command]
fn clipboard_write_files(paths: Vec<String>, cut: Option<bool>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use clipboard_win::{formats, Clipboard, Setter};

        if paths.is_empty() {
            return Err("no files to copy".into());
        }

        let mut native_paths = Vec::with_capacity(paths.len());
        for path in &paths {
            let pb = PathBuf::from(path);
            if !pb.exists() {
                return Err(format!("path not found: {path}"));
            }
            let native = pb
                .canonicalize()
                .map_err(|e| format!("canonicalize {path}: {e}"))?;
            let mut s = native.to_string_lossy().to_string();
            // Strip Windows extended path prefix so shell paste stays compatible.
            if let Some(stripped) = s.strip_prefix(r"\\?\") {
                s = stripped.to_string();
            }
            native_paths.push(s);
        }

        let _clip = Clipboard::new_attempts(10).map_err(|code| format!("open clipboard: {code}"))?;
        formats::FileList
            .write_clipboard(&native_paths)
            .map_err(|code| format!("clipboard write files failed: {code}"))?;
        write_preferred_drop_effect(cut.unwrap_or(false))?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (paths, cut);
        Err("copying files to the clipboard is only supported on Windows".into())
    }
}

fn strip_extended_path_prefix(path: String) -> String {
    if let Some(stripped) = path.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        path
    }
}

/// Read absolute file/folder paths from the OS clipboard (CF_HDROP). Empty when none.
#[tauri::command]
fn clipboard_read_files() -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        use clipboard_win::{formats, Clipboard, Getter};

        let _clip = match Clipboard::new_attempts(10) {
            Ok(clip) => clip,
            Err(_) => return Ok(Vec::new()),
        };
        let mut paths = Vec::<String>::new();
        match formats::FileList.read_clipboard(&mut paths) {
            Ok(_) => Ok(paths
                .into_iter()
                .map(strip_extended_path_prefix)
                .filter(|p| !p.is_empty())
                .collect()),
            Err(_) => Ok(Vec::new()),
        }
    }

    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}

/// True when the OS clipboard file list is a Cut (Preferred DropEffect = MOVE).
#[tauri::command]
fn clipboard_files_are_cut() -> Result<bool, String> {
    #[cfg(windows)]
    {
        use clipboard_win::Clipboard;

        let _clip = match Clipboard::new_attempts(10) {
            Ok(clip) => clip,
            Err(_) => return Ok(false),
        };
        Ok(read_preferred_drop_effect_is_cut())
    }

    #[cfg(not(windows))]
    {
        Ok(false)
    }
}

#[tauri::command]
fn clipboard_clear() -> Result<(), String> {
    #[cfg(windows)]
    {
        use clipboard_win::Clipboard;

        let _clip = Clipboard::new_attempts(10).map_err(|code| format!("open clipboard: {code}"))?;
        clipboard_win::empty().map_err(|code| format!("empty clipboard: {code}"))
    }

    #[cfg(not(windows))]
    {
        Ok(())
    }
}

fn remove_path_recursive(path: &Path) -> Result<(), String> {
    if path.is_dir() {
        fs::remove_dir_all(path).map_err(|e| e.to_string())
    } else {
        fs::remove_file(path).map_err(|e| e.to_string())
    }
}

/// Move absolute files/folders into `dest_dir`. Returns absolute paths of created entries.
#[tauri::command]
fn move_paths_into_dir(sources: Vec<String>, dest_dir: String) -> Result<Vec<String>, String> {
    let dest = PathBuf::from(&dest_dir);
    if !dest.is_dir() {
        return Err(format!("not a directory: {dest_dir}"));
    }
    let mut created = Vec::new();
    for source in sources {
        let src = PathBuf::from(&source);
        if !src.exists() {
            return Err(format!("path not found: {source}"));
        }
        if src.is_dir() && is_same_or_into(&src, &dest) {
            return Err("cannot paste a folder into itself or its subfolder".into());
        }
        let name = src
            .file_name()
            .ok_or_else(|| format!("invalid path: {source}"))?;
        let target = unique_copy_dest(&dest, name);
        if fs::rename(&src, &target).is_err() {
            copy_path_recursive(&src, &target)?;
            remove_path_recursive(&src)?;
        }
        let mut s = target.to_string_lossy().to_string();
        s = strip_extended_path_prefix(s);
        created.push(s.replace('\\', "/"));
    }
    Ok(created)
}

fn unique_copy_dest(dir: &Path, file_name: &std::ffi::OsStr) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("item");
    let ext = Path::new(file_name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    for n in 2..10_000 {
        let next = dir.join(format!("{stem}-{n}{ext}"));
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{stem}-copy{ext}"))
}

fn copy_path_recursive(src: &Path, dest: &Path) -> Result<(), String> {
    if src.is_dir() {
        fs::create_dir_all(dest).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name();
            copy_path_recursive(&entry.path(), &dest.join(name))?;
        }
        Ok(())
    } else {
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::copy(src, dest).map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn is_same_or_into(src: &Path, dest_dir: &Path) -> bool {
    let Ok(src_canon) = src.canonicalize() else {
        return false;
    };
    let Ok(dest_canon) = dest_dir.canonicalize() else {
        return false;
    };
    if src_canon == dest_canon {
        return true;
    }
    dest_canon.starts_with(&src_canon)
}

/// Copy absolute files/folders into `dest_dir`. Returns absolute paths of created entries.
#[tauri::command]
fn copy_paths_into_dir(sources: Vec<String>, dest_dir: String) -> Result<Vec<String>, String> {
    let dest = PathBuf::from(&dest_dir);
    if !dest.is_dir() {
        return Err(format!("not a directory: {dest_dir}"));
    }
    let mut created = Vec::new();
    for source in sources {
        let src = PathBuf::from(&source);
        if !src.exists() {
            return Err(format!("path not found: {source}"));
        }
        if src.is_dir() && is_same_or_into(&src, &dest) {
            return Err("cannot paste a folder into itself or its subfolder".into());
        }
        let name = src
            .file_name()
            .ok_or_else(|| format!("invalid path: {source}"))?;
        let target = unique_copy_dest(&dest, name);
        if path_has_extension(&src, "xlsx") && src.is_file() {
            // Reserve the name atomically: another import can win after unique_copy_dest.
            let mut input = fs::File::open(&src).map_err(|e| e.to_string())?;
            let mut output = fs::File::create_new(&target).map_err(|e| e.to_string())?;
            if let Err(err) = std::io::copy(&mut input, &mut output) {
                drop(output);
                let _ = fs::remove_file(&target);
                return Err(err.to_string());
            }
        } else {
            copy_path_recursive(&src, &target)?;
        }
        let mut s = target.to_string_lossy().to_string();
        s = strip_extended_path_prefix(s);
        created.push(s.replace('\\', "/"));
    }
    Ok(created)
}

#[test]
fn excel_import_preserves_bytes_and_existing_workbook() {
    let root = std::env::temp_dir().join(format!("chestnut-xlsx-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let source = root.join("统计 表.XLSX");
    let dest = root.join("vault");
    fs::create_dir(&dest).unwrap();
    let bytes = b"PK\x03\x04\x00\xff\xfe";
    fs::write(&source, bytes).unwrap();
    let existing = dest.join("统计 表.XLSX");
    fs::write(&existing, b"original").unwrap();
    let created = copy_paths_into_dir(
        vec![source.to_string_lossy().into_owned()],
        dest.to_string_lossy().into_owned(),
    )
    .unwrap();
    assert_eq!(Path::new(&created[0]), dest.join("统计 表-2.XLSX"));
    assert_eq!(fs::read(&created[0]).unwrap(), bytes);
    assert_eq!(fs::read(existing).unwrap(), b"original");
    assert_eq!(fs::read(source).unwrap(), bytes);
    fs::remove_dir_all(root).unwrap();
}

#[tauri::command]
fn vault_asset_url(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(data_url_for(&path, &bytes))
}

fn data_url_for(path: &str, bytes: &[u8]) -> String {
    let mime = match Path::new(path).extension().and_then(|e| e.to_str()) {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        Some("ttf") | Some("otf") => "font/ttf",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("js") | Some("mjs") => "text/javascript",
        Some("css") => "text/css",
        Some("json") => "application/json",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        _ => "application/octet-stream",
    };
    format!("data:{};base64,{}", mime, STANDARD.encode(bytes))
}

fn plugin_id_ok(id: &str) -> bool {
    let mut chars = id.chars();
    matches!(chars.next(), Some('a'..='z' | 'A'..='Z' | '0'..='9'))
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

fn app_plugins_dir() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe
        .parent()
        .ok_or_else(|| "missing executable directory".to_string())?
        .join("plugins");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn plugin_rel_path(plugin_id: &str, rel: &str) -> Result<PathBuf, String> {
    if !plugin_id_ok(plugin_id) {
        return Err("invalid plugin id".into());
    }
    let rel = normalize_rel(rel)?;
    if rel.as_os_str().is_empty() {
        return Err("empty path".into());
    }
    Ok(app_plugins_dir()?.join(plugin_id).join(rel))
}

#[derive(Clone, Serialize, Deserialize)]
struct AppPluginManifest {
    id: String,
    name: String,
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    main: Option<String>,
    #[serde(rename = "minAppVersion", skip_serializing_if = "Option::is_none")]
    min_app_version: Option<String>,
}

#[tauri::command]
fn app_plugins_path() -> Result<String, String> {
    Ok(app_plugins_dir()?.to_string_lossy().replace('\\', "/"))
}

#[tauri::command]
fn list_app_plugins() -> Result<Vec<AppPluginManifest>, String> {
    let root = app_plugins_dir()?;
    let mut out = Vec::new();
    let read_dir = match fs::read_dir(&root) {
        Ok(v) => v,
        Err(_) => return Ok(out),
    };
    for entry in read_dir {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            continue;
        }
        let manifest_path = entry.path().join("manifest.json");
        let Ok(raw) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        if let Ok(manifest) = serde_json::from_str::<AppPluginManifest>(&raw) {
            out.push(manifest);
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[tauri::command]
fn app_plugin_read_text(plugin_id: String, rel_path: String) -> Result<String, String> {
    let path = plugin_rel_path(&plugin_id, &rel_path)?;
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn app_plugin_write_text(plugin_id: String, rel_path: String, content: String) -> Result<(), String> {
    let path = plugin_rel_path(&plugin_id, &rel_path)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&path, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn app_plugin_asset_url(plugin_id: String, rel_path: String) -> Result<String, String> {
    let path = plugin_rel_path(&plugin_id, &rel_path)?;
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(data_url_for(&path.to_string_lossy(), &bytes))
}

#[tauri::command]
fn uninstall_app_plugin(plugin_id: String) -> Result<(), String> {
    if !plugin_id_ok(&plugin_id) {
        return Err("invalid plugin id".into());
    }
    let root = app_plugins_dir()?;
    let dest = root.join(&plugin_id);
    if dest.parent() != Some(root.as_path()) {
        return Err("invalid plugin path".into());
    }
    if dest.exists() {
        fs::remove_dir_all(&dest).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn install_app_plugin_zip(bytes: Vec<u8>) -> Result<AppPluginManifest, String> {
    install_app_plugin_zip_bytes(bytes)
}

#[tauri::command]
fn install_app_plugin_zip_path(path: String) -> Result<AppPluginManifest, String> {
    if !path.to_ascii_lowercase().ends_with(".zip") {
        return Err("need a .zip plugin pack".into());
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    install_app_plugin_zip_bytes(bytes)
}

#[tauri::command]
fn pick_and_install_app_plugin_zip(app: tauri::AppHandle) -> Result<AppPluginManifest, String> {
    use tauri_plugin_dialog::DialogExt;

    let file = app
        .dialog()
        .file()
        .add_filter("Plugin zip", &["zip"])
        .blocking_pick_file()
        .ok_or_else(|| "cancelled".to_string())?;
    let path = file
        .into_path()
        .map_err(|e| e.to_string())?;
    if path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("zip"))
        != Some(true)
    {
        return Err("need a .zip plugin pack".into());
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    install_app_plugin_zip_bytes(bytes)
}

fn install_app_plugin_zip_bytes(bytes: Vec<u8>) -> Result<AppPluginManifest, String> {
    use std::io::{Cursor, Read};
    use zip::ZipArchive;

    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let mut names = Vec::new();
    for i in 0..archive.len() {
        let file = archive.by_index(i).map_err(|e| e.to_string())?;
        names.push(file.name().replace('\\', "/"));
    }
    let manifest_name = names
        .iter()
        .filter(|n| n.to_ascii_lowercase().ends_with("manifest.json") && !n.ends_with('/'))
        .min_by_key(|n| n.matches('/').count())
        .cloned()
        .ok_or_else(|| "zip is missing manifest.json".to_string())?;
    let prefix = match manifest_name.rsplit_once('/') {
        Some((dir, _)) => format!("{dir}/"),
        None => String::new(),
    };
    let manifest_index = names
        .iter()
        .position(|n| n == &manifest_name)
        .ok_or_else(|| "zip is missing manifest.json".to_string())?;
    let mut manifest_raw = String::new();
    {
        let mut file = archive.by_index(manifest_index).map_err(|e| e.to_string())?;
        file.read_to_string(&mut manifest_raw)
            .map_err(|e| e.to_string())?;
    }
    let manifest: AppPluginManifest =
        serde_json::from_str(&manifest_raw).map_err(|e| format!("invalid manifest: {e}"))?;
    if !plugin_id_ok(&manifest.id) {
        return Err("invalid plugin id".into());
    }
    let dest = app_plugins_dir()?.join(&manifest.id);
    if dest.exists() {
        fs::remove_dir_all(&dest).map_err(|e| e.to_string())?;
    }
    fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| e.to_string())?;
        if file.is_dir() {
            continue;
        }
        let name = file.name().replace('\\', "/");
        if prefix.is_empty() {
            if name.contains("..") {
                return Err("invalid zip path".into());
            }
        } else if !name.starts_with(&prefix) {
            continue;
        }
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            name[prefix.len()..].to_string()
        };
        if rel.is_empty() || rel.ends_with('/') {
            continue;
        }
        let rel_buf = normalize_rel(&rel)?;
        let out_path = dest.join(&rel_buf);
        if !out_path.starts_with(&dest) {
            return Err("invalid zip path".into());
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = fs::File::create(&out_path).map_err(|e| e.to_string())?;
        std::io::copy(&mut file, &mut out).map_err(|e| e.to_string())?;
    }

    let main = manifest.main.clone().unwrap_or_else(|| "main.js".into());
    if !dest.join(&main).is_file() {
        return Err(format!("zip is missing {main}"));
    }
    Ok(manifest)
}

const GITCODE_XIAOLAI_URL: &str = "https://gitcode.com/Nineee999/ChestnutResources/releases/download/1.0.0/Xiaolai-Regular.ttf";
const GITCODE_YOZAI_URL: &str = "https://gitcode.com/Nineee999/ChestnutResources/releases/download/1.0.0/Yozai-Regular.ttf";
const GITCODE_CAT_URL: &str = "https://gitcode.com/Nineee999/ChestnutResources/releases/download/1.0.0/chestnut-cat-1.0.0.zip";

const XIAOLAI_URLS: &[&str] = &[
    "https://ghproxy.net/https://github.com/lxgw/kose-font/releases/download/v3.126/Xiaolai-Regular.ttf",
    "https://github.com/lxgw/kose-font/releases/download/v3.126/Xiaolai-Regular.ttf",
    "https://github.com/lxgw/kose-font/releases/latest/download/Xiaolai-Regular.ttf",
    "https://gh-proxy.com/https://github.com/lxgw/kose-font/releases/download/v3.126/Xiaolai-Regular.ttf",
];

const YOZAI_URLS: &[&str] = &[
    "https://ghproxy.net/https://github.com/lxgw/yozai-font/releases/download/v0.868/Yozai-Regular.ttf",
    "https://github.com/lxgw/yozai-font/releases/download/v0.868/Yozai-Regular.ttf",
    "https://github.com/lxgw/yozai-font/releases/latest/download/Yozai-Regular.ttf",
    "https://gh-proxy.com/https://github.com/lxgw/yozai-font/releases/download/v0.868/Yozai-Regular.ttf",
];

fn curl_get_text_quick(url: &str) -> Result<String, String> {
    let mut cmd = curl_command();
    cmd.args([
        "-L",
        "--fail",
        "-sS",
        "--connect-timeout",
        "4",
        "--max-time",
        "8",
        "-A",
        DOWNLOAD_UA,
        url,
    ]);
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let output = cmd.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("geo lookup failed".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn json_quoted_field<'a>(body: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("\"{key}\":\"");
    let start = body.find(&needle)? + needle.len();
    let rest = body.get(start..)?;
    let end = rest.find('"')?;
    Some(&rest[..end])
}

/// Parse common geo responses. `None` means this body is not a usable geo payload.
fn geo_body_is_china(body: &str) -> Option<bool> {
    let lower = body.to_ascii_lowercase();
    if let Some(idx) = lower.find("loc=") {
        let at_line_start = idx == 0 || lower.as_bytes().get(idx - 1) == Some(&b'\n');
        if at_line_start {
            let rest = &lower[idx + 4..];
            let code: String = rest.chars().take(2).collect();
            if code.len() == 2 && code.chars().all(|c| c.is_ascii_alphabetic()) {
                return Some(code == "cn");
            }
        }
    }
    for key in ["countrycode", "country_code"] {
        if let Some(val) = json_quoted_field(&lower, key) {
            if val.len() == 2 && val.chars().all(|c| c.is_ascii_alphabetic()) {
                return Some(val == "cn");
            }
        }
    }
    if let Some(val) = json_quoted_field(&lower, "country") {
        if val == "cn" || val == "china" {
            return Some(true);
        }
        if val.len() == 2 && val.chars().all(|c| c.is_ascii_alphabetic()) {
            return Some(false);
        }
    }
    if lower.contains("\"procode\":\"999999\"") {
        return Some(false);
    }
    if let Some(pro) = json_quoted_field(body, "pro").or_else(|| json_quoted_field(&lower, "pro")) {
        if !pro.is_empty() && pro != "保留" {
            return Some(true);
        }
    }
    if body.contains("来自于：中国") || body.contains("来自于:中国") || body.contains("来自于： 中国")
    {
        return Some(true);
    }
    None
}

fn detect_china_public_ip() -> bool {
    static CACHED: OnceLock<bool> = OnceLock::new();
    *CACHED.get_or_init(|| {
        const PROBES: &[&str] = &[
            "https://whois.pconline.com.cn/ipJson.jsp?json=true",
            "https://www.cloudflare.com/cdn-cgi/trace",
            "http://ip-api.com/json/?fields=status,countryCode",
        ];
        for url in PROBES {
            if let Ok(body) = curl_get_text_quick(url) {
                if let Some(is_cn) = geo_body_is_china(&body) {
                    return is_cn;
                }
            }
        }
        false
    })
}

fn with_gitcode_mirror(gitcode: &'static str, github: &[&'static str]) -> Vec<&'static str> {
    let mut urls = Vec::with_capacity(github.len() + 1);
    if detect_china_public_ip() {
        urls.push(gitcode);
        urls.extend_from_slice(github);
    } else {
        urls.extend_from_slice(github);
        urls.push(gitcode);
    }
    urls
}

fn ui_font_id_ok(id: &str) -> bool {
    matches!(id, "xiaolai" | "yozai")
}

fn ui_font_urls(id: &str) -> Result<Vec<&'static str>, String> {
    match id {
        "xiaolai" => Ok(with_gitcode_mirror(GITCODE_XIAOLAI_URL, XIAOLAI_URLS)),
        "yozai" => Ok(with_gitcode_mirror(GITCODE_YOZAI_URL, YOZAI_URLS)),
        _ => Err("unknown font".into()),
    }
}

fn app_fonts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("fonts");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn ui_font_file(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if !ui_font_id_ok(id) {
        return Err("unknown font".into());
    }
    Ok(app_fonts_dir(app)?.join(format!("{id}.ttf")))
}

fn looks_like_font(magic: &[u8]) -> bool {
    magic.len() >= 4
        && matches!(
            &magic[0..4],
            b"\x00\x01\x00\x00" | b"OTTO" | b"true" | b"wOFF" | b"ttcf"
        )
}

fn ui_font_file_ready(path: &Path) -> bool {
    use std::io::Read;
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if meta.len() <= 1_000_000 {
        return false;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).is_ok() && looks_like_font(&magic)
}

fn ui_font_expected_bytes(id: &str) -> u64 {
    match id {
        "xiaolai" => 22_220_806,
        "yozai" => 15_605_374,
        _ => 0,
    }
}

#[derive(Clone, Serialize)]
struct UiFontDownloadProgress {
    id: String,
    received: u64,
    total: u64,
}

fn emit_download_progress(app: &tauri::AppHandle, event: &str, id: &str, received: u64, total: u64) {
    let _ = app.emit(
        event,
        UiFontDownloadProgress {
            id: id.to_string(),
            received,
            total,
        },
    );
}

fn emit_font_progress(app: &tauri::AppHandle, id: &str, received: u64, total: u64) {
    emit_download_progress(
        app,
        "ui-font-download-progress",
        id,
        received,
        if total == 0 {
            ui_font_expected_bytes(id)
        } else {
            total
        },
    );
}

fn parse_curl_size(s: &str) -> Option<u64> {
    let s = s.trim();
    let (num, mul) = if let Some(rest) = s.strip_suffix(['M', 'm']) {
        (rest, 1024u64 * 1024)
    } else if let Some(rest) = s.strip_suffix(['K', 'k']) {
        (rest, 1024)
    } else if let Some(rest) = s.strip_suffix(['G', 'g']) {
        (rest, 1024 * 1024 * 1024)
    } else if s.chars().all(|c| c.is_ascii_digit()) {
        return s.parse().ok();
    } else {
        return None;
    };
    let n: f64 = num.parse().ok()?;
    Some((n * mul as f64).round() as u64)
}

fn parse_curl_progress(line: &str) -> Option<(u64, u64)> {
    if line.contains("Total") || line.contains("Average") || line.contains("Dload") {
        return None;
    }
    let parts: Vec<&str> = line.split_whitespace().collect();
    if parts.len() < 4 {
        return None;
    }
    let total = parse_curl_size(parts[1])?;
    let received = parse_curl_size(parts[3])?;
    if total == 0 {
        return None;
    }
    Some((received, total))
}

fn pump_curl_progress(app: &tauri::AppHandle, event: &str, id: &str, mut stderr: impl Read) -> String {
    let mut buf = Vec::new();
    let mut byte = [0u8; 1];
    let mut last_err = String::new();
    loop {
        match stderr.read(&mut byte) {
            Ok(0) => break,
            Ok(_) => {
                if byte[0] == b'\r' || byte[0] == b'\n' {
                    if buf.is_empty() {
                        continue;
                    }
                    let line = String::from_utf8_lossy(&buf).into_owned();
                    buf.clear();
                    if line.starts_with("curl:") {
                        last_err = line;
                    } else if let Some((received, total)) = parse_curl_progress(&line) {
                        emit_download_progress(app, event, id, received, total);
                    }
                } else {
                    buf.push(byte[0]);
                    if buf.len() > 2048 {
                        buf.clear();
                    }
                }
            }
            Err(_) => break,
        }
    }
    last_err
}

fn download_native_first_url_to_file(
    app: &tauri::AppHandle,
    id: &str,
    url: &str,
    dest: &Path,
    progress_event: &str,
    expected_total: u64,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        match windows_http::get_bytes_with_progress(
            url,
            DOWNLOAD_UA,
            &extra_headers_for(url),
            |received| {
                emit_download_progress(app, progress_event, id, received, expected_total)
            },
        ) {
            Ok(bytes) => {
                fs::write(dest, &bytes).map_err(|e| e.to_string())?;
                emit_download_progress(
                    app,
                    progress_event,
                    id,
                    bytes.len() as u64,
                    bytes.len() as u64,
                );
                return Ok(());
            }
            Err(native_err) => {
                return download_url_to_file(app, id, url, dest, progress_event)
                    .map_err(|curl_err| format!("{native_err} | {curl_err}"));
            }
        }
    }
    #[cfg(not(windows))]
    download_url_to_file(app, id, url, dest, progress_event)
}

fn download_url_to_file(
    app: &tauri::AppHandle,
    id: &str,
    url: &str,
    dest: &Path,
    progress_event: &str,
) -> Result<(), String> {
    let dest_str = dest.to_str().ok_or_else(|| "invalid download path".to_string())?;
    let mut cmd = curl_command();
    cmd.args([
        "-L",
        "--fail",
        "--retry",
        "2",
        "--connect-timeout",
        "30",
        "--max-time",
        "600",
        "-o",
        dest_str,
    ]);
    apply_curl_client_args(&mut cmd, url);
    cmd.arg(url);
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let progress_err = if let Some(stderr) = child.stderr.take() {
        pump_curl_progress(app, progress_event, id, stderr)
    } else {
        String::new()
    };
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() {
        return Ok(());
    }
    if progress_err.is_empty() {
        Err(format!("{url}: download failed"))
    } else {
        Err(format!("{url}: {progress_err}"))
    }
}

fn download_ui_font_sync(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    emit_font_progress(app, id, 0, ui_font_expected_bytes(id));
    let urls = ui_font_urls(id)?;
    let dest = ui_font_file(app, id)?;
    let tmp = dest.with_extension("ttf.part");
    let mut last_err = String::from("download failed");
    for url in urls {
        if let Err(err) = download_native_first_url_to_file(
            app,
            id,
            url,
            &tmp,
            "ui-font-download-progress",
            ui_font_expected_bytes(id),
        ) {
            last_err = err;
            let _ = fs::remove_file(&tmp);
            continue;
        }
        if !ui_font_file_ready(&tmp) {
            last_err = "downloaded file is not a valid font".into();
            let _ = fs::remove_file(&tmp);
            continue;
        }
        if dest.exists() {
            fs::remove_file(&dest).map_err(|e| e.to_string())?;
        }
        fs::rename(&tmp, &dest).map_err(|e| e.to_string())?;
        if let Ok(meta) = fs::metadata(&dest) {
            emit_font_progress(app, id, meta.len(), meta.len());
        }
        return Ok(());
    }
    Err(last_err)
}

#[tauri::command]
fn list_ui_fonts(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for id in ["xiaolai", "yozai"] {
        if ui_font_file_ready(&ui_font_file(&app, id)?) {
            out.push(id.to_string());
        }
    }
    Ok(out)
}

#[tauri::command]
async fn ui_font_asset_url(app: tauri::AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = ui_font_file(&app, &id)?;
        if !ui_font_file_ready(&path) {
            return Err("font is not installed".into());
        }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        Ok(data_url_for(&path.to_string_lossy(), &bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn download_ui_font(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if !ui_font_id_ok(&id) {
        return Err("unknown font".into());
    }
    tauri::async_runtime::spawn_blocking(move || download_ui_font_sync(&app, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn uninstall_ui_font(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let path = ui_font_file(&app, &id)?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

const CUSTOM_UI_FONT_MAX_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Serialize)]
struct CustomUiFont {
    id: String,
    name: String,
}

fn custom_fonts_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app_fonts_dir(app)?.join("custom");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn custom_font_ext_ok(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("ttf") || e.eq_ignore_ascii_case("otf"))
        == Some(true)
}

/// TrueType / OpenType only; collections and web fonts are not loadable via FontFace here.
fn looks_like_sfnt(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && matches!(&bytes[0..4], b"\x00\x01\x00\x00" | b"OTTO" | b"true")
}

fn custom_font_file(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || !custom_font_ext_ok(Path::new(id))
    {
        return Err("invalid font id".into());
    }
    Ok(custom_fonts_dir(app)?.join(id))
}

fn custom_font_entry(path: &Path) -> Option<CustomUiFont> {
    let id = path.file_name()?.to_str()?.to_string();
    let name = path.file_stem()?.to_str()?.to_string();
    Some(CustomUiFont { id, name })
}

fn custom_font_file_ok(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).is_ok() && looks_like_sfnt(&magic)
}

fn sanitize_font_stem(stem: &str) -> String {
    let cleaned: String = stem
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.').trim();
    if trimmed.is_empty() {
        "font".into()
    } else {
        trimmed.to_string()
    }
}

#[tauri::command]
fn list_custom_ui_fonts(app: tauri::AppHandle) -> Result<Vec<CustomUiFont>, String> {
    let dir = custom_fonts_dir(&app)?;
    let mut out: Vec<CustomUiFont> = fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| path.is_file() && custom_font_ext_ok(path) && custom_font_file_ok(path))
        .filter_map(|path| custom_font_entry(&path))
        .collect();
    out.sort_by_key(|font| font.name.to_lowercase());
    Ok(out)
}

#[tauri::command]
fn pick_and_import_custom_ui_font(app: tauri::AppHandle) -> Result<CustomUiFont, String> {
    use tauri_plugin_dialog::DialogExt;

    let file = app
        .dialog()
        .file()
        .add_filter("Font", &["ttf", "otf"])
        .blocking_pick_file()
        .ok_or_else(|| "cancelled".to_string())?;
    let src = file.into_path().map_err(|e| e.to_string())?;
    if !custom_font_ext_ok(&src) {
        return Err("need a .ttf or .otf font".into());
    }
    let bytes = fs::read(&src).map_err(|e| e.to_string())?;
    if bytes.len() > CUSTOM_UI_FONT_MAX_BYTES {
        return Err("font file is larger than 64 MB".into());
    }
    if !looks_like_sfnt(&bytes) {
        return Err("not a TrueType/OpenType font".into());
    }

    let stem = sanitize_font_stem(src.file_stem().and_then(|s| s.to_str()).unwrap_or("font"));
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("ttf")
        .to_ascii_lowercase();
    let dir = custom_fonts_dir(&app)?;
    let mut dest = dir.join(format!("{stem}.{ext}"));
    let mut n = 2;
    while dest.exists() {
        dest = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
    custom_font_entry(&dest).ok_or_else(|| "invalid font file name".into())
}

#[tauri::command]
async fn custom_ui_font_asset_url(app: tauri::AppHandle, id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = custom_font_file(&app, &id)?;
        if !custom_font_file_ok(&path) {
            return Err("font is not installed".into());
        }
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        Ok(data_url_for(&path.to_string_lossy(), &bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn remove_custom_ui_font(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let path = custom_font_file(&app, &id)?;
    if path.exists() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

const CHESTNUT_CAT_URLS: &[&str] = &[
    "https://ghproxy.net/https://github.com/nine-waited/ChestnutCat/releases/download/v1.0.0/chestnut-cat-1.0.0.zip",
    "https://github.com/nine-waited/ChestnutCat/releases/download/v1.0.0/chestnut-cat-1.0.0.zip",
    "https://gh-proxy.com/https://github.com/nine-waited/ChestnutCat/releases/download/v1.0.0/chestnut-cat-1.0.0.zip",
];

fn downloadable_plugin_id_ok(id: &str) -> bool {
    id == "chestnut-cat"
}

fn plugin_download_urls(id: &str) -> Result<Vec<&'static str>, String> {
    match id {
        "chestnut-cat" => Ok(with_gitcode_mirror(GITCODE_CAT_URL, CHESTNUT_CAT_URLS)),
        _ => Err("unknown plugin".into()),
    }
}

fn plugin_expected_bytes(id: &str) -> u64 {
    match id {
        "chestnut-cat" => 19_135_103,
        _ => 0,
    }
}

fn emit_plugin_progress(app: &tauri::AppHandle, id: &str, received: u64, total: u64) {
    emit_download_progress(
        app,
        "app-plugin-download-progress",
        id,
        received,
        if total == 0 {
            plugin_expected_bytes(id)
        } else {
            total
        },
    );
}

fn plugin_download_part(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("plugin-downloads");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{id}.zip.part")))
}

/// Removed by the NSIS uninstaller (not on updates), so a reinstall shows the tour again.
fn onboarding_marker(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("onboarding-done"))
}

#[tauri::command]
fn onboarding_done(app: tauri::AppHandle) -> Result<bool, String> {
    Ok(onboarding_marker(&app)?.exists())
}

/// OS drag of absolute paths. Runs on the UI thread so the shell can take the mouse button.
#[tauri::command]
fn start_file_drag(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(file_drag::start_os_file_drag(paths));
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

#[tauri::command]
fn onboarding_mark_done(app: tauri::AppHandle) -> Result<(), String> {
    let marker = onboarding_marker(&app)?;
    if let Some(dir) = marker.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(&marker, b"1").map_err(|e| e.to_string())
}

fn looks_like_zip(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).is_ok() && magic == *b"PK\x03\x04"
}

fn download_app_plugin_sync(app: &tauri::AppHandle, id: &str) -> Result<AppPluginManifest, String> {
    emit_plugin_progress(app, id, 0, plugin_expected_bytes(id));
    let urls = plugin_download_urls(id)?;
    let tmp = plugin_download_part(app, id)?;
    let mut last_err = String::from("download failed");
    for url in urls {
        if let Err(err) = download_native_first_url_to_file(
            app,
            id,
            url,
            &tmp,
            "app-plugin-download-progress",
            plugin_expected_bytes(id),
        ) {
            last_err = err;
            let _ = fs::remove_file(&tmp);
            continue;
        }
        if !looks_like_zip(&tmp) {
            last_err = "downloaded file is not a valid plugin zip".into();
            let _ = fs::remove_file(&tmp);
            continue;
        }
        let bytes = match fs::read(&tmp) {
            Ok(v) => v,
            Err(err) => {
                last_err = err.to_string();
                let _ = fs::remove_file(&tmp);
                continue;
            }
        };
        let _ = fs::remove_file(&tmp);
        let manifest = install_app_plugin_zip_bytes(bytes)?;
        if manifest.id != id {
            let _ = uninstall_app_plugin(manifest.id.clone());
            return Err("unexpected plugin id".into());
        }
        let expected = plugin_expected_bytes(id);
        emit_plugin_progress(app, id, expected, expected);
        return Ok(manifest);
    }
    Err(last_err)
}

#[tauri::command]
async fn download_app_plugin(app: tauri::AppHandle, id: String) -> Result<AppPluginManifest, String> {
    if !downloadable_plugin_id_ok(&id) {
        return Err("unknown plugin".into());
    }
    tauri::async_runtime::spawn_blocking(move || download_app_plugin_sync(&app, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
const TOGGLE_SOURCE_EVENT: &str = "chestnut-toggle-source";
#[cfg(windows)]
const VK_TAB: u32 = 0x09;
#[cfg(windows)]
const VK_CONTROL: i32 = 0x11;
#[cfg(windows)]
const VK_SHIFT: i32 = 0x10;
#[cfg(windows)]
const VK_MENU: i32 = 0x12;

#[cfg(windows)]
extern "system" {
    fn GetKeyState(n_virt_key: i32) -> i16;
}

#[cfg(windows)]
fn win_key_down(vk: i32) -> bool {
    (unsafe { GetKeyState(vk) }) < 0
}

/// WebView2 otherwise eats Ctrl+Tab as a browser accelerator. Handle only that chord
/// so Ctrl+F / Ctrl+R still reach the browser.
#[cfg(windows)]
fn intercept_ctrl_tab_for_source_toggle(
    app: tauri::AppHandle,
    webview: tauri::webview::PlatformWebview,
) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        },
        AcceleratorKeyPressedEventHandler,
    };

    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_sender, args| {
        if let Some(args) = args {
            let mut key = 0u32;
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND(0);
            if unsafe { args.VirtualKey(&mut key) }.is_err() {
                return Ok(());
            }
            if unsafe { args.KeyEventKind(&mut kind) }.is_err() {
                return Ok(());
            }
            if key != VK_TAB || kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                return Ok(());
            }
            if win_key_down(VK_CONTROL) && !win_key_down(VK_SHIFT) && !win_key_down(VK_MENU) {
                let _ = unsafe { args.SetHandled(true) };
                let _ = app.emit(TOGGLE_SOURCE_EVENT, ());
            }
        }
        Ok(())
    }));
    let mut token = 0i64;
    let _ = unsafe { webview.controller().add_AcceleratorKeyPressed(&handler, &mut token) };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            #[cfg(windows)]
            {
                use tauri::Manager;
                if let Some(window) = app.get_webview_window("main") {
                    window.on_window_event(|event| {
                        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                            if !office::release() {
                                api.prevent_close();
                            }
                        }
                    });
                    let handle = app.handle().clone();
                    let _ = window.with_webview(move |webview| {
                        intercept_ctrl_tab_for_source_toggle(handle, webview);
                    });
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(windows)]
            office::office_preview,
            default_vault_path,
            pick_vault_folder,
            pick_markdown_files,
            list_directory,
            open_vault_folder,
            open_url,
            fetch_http_bytes,
            fetch_app_github_releases,
            download_and_open_app_installer,
            reveal_vault_entry,
            clipboard_write_files,
            clipboard_read_files,
            clipboard_files_are_cut,
            clipboard_clear,
            copy_paths_into_dir,
            move_paths_into_dir,
            vault_read_text,
            vault_read_binary,
            vault_write_text,
            vault_write_binary,
            vault_delete,
            vault_rename,
            vault_mkdir,
            vault_exists,
            watch_vault_folder,
            unwatch_vault_folder,
            vault_list,
            vault_asset_url,
            app_plugins_path,
            list_app_plugins,
            app_plugin_read_text,
            app_plugin_write_text,
            app_plugin_asset_url,
            install_app_plugin_zip,
            install_app_plugin_zip_path,
            pick_and_install_app_plugin_zip,
            uninstall_app_plugin,
            download_app_plugin,
            list_ui_fonts,
            ui_font_asset_url,
            download_ui_font,
            uninstall_ui_font,
            list_custom_ui_fonts,
            pick_and_import_custom_ui_font,
            custom_ui_font_asset_url,
            remove_custom_ui_font,
            store_pin_image_payload,
            take_pin_image_payload,
            onboarding_done,
            onboarding_mark_done,
            start_file_drag,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod geo_tests {
    use super::geo_body_is_china;

    #[test]
    fn china_from_cloudflare_trace() {
        assert_eq!(
            geo_body_is_china("ip=1.2.3.4\nloc=CN\ntls=TLSv1.3\n"),
            Some(true)
        );
        assert_eq!(
            geo_body_is_china("ip=1.2.3.4\nloc=US\ntls=TLSv1.3\n"),
            Some(false)
        );
    }

    #[test]
    fn china_from_ip_api() {
        assert_eq!(
            geo_body_is_china("{\"status\":\"success\",\"countryCode\":\"CN\"}"),
            Some(true)
        );
        assert_eq!(
            geo_body_is_china("{\"status\":\"success\",\"countryCode\":\"DE\"}"),
            Some(false)
        );
    }

    #[test]
    fn china_from_pconline() {
        assert_eq!(
            geo_body_is_china("{\"ip\":\"1.2.3.4\",\"pro\":\"广东省\",\"proCode\":\"440000\",\"addr\":\"广东省深圳市 电信\"}"),
            Some(true)
        );
        assert_eq!(
            geo_body_is_china("{\"ip\":\"8.8.8.8\",\"pro\":\"\",\"proCode\":\"999999\",\"addr\":\"美国\"}"),
            Some(false)
        );
    }
}

#[cfg(test)]
mod installer_url_tests {
    use super::{github_installer_url_inner, installer_download_urls};

    #[test]
    fn allows_github_and_gitcode_installer_urls() {
        let github = "https://github.com/nine-waited/ChestnutEditor/releases/download/v0.9.4/Chestnut_0.9.4_x64-setup.exe";
        let gitcode = "https://gitcode.com/Nineee999/ChestnutResources/releases/download/v0.9.4/Chestnut_0.9.4_x64-setup.exe";
        assert!(github_installer_url_inner(github).is_some());
        assert!(github_installer_url_inner(gitcode).is_some());
        let urls = installer_download_urls(github).expect("urls");
        assert_eq!(urls[0], gitcode);
        assert!(urls[1].starts_with("https://ghproxy.net/https://github.com/"));
        assert!(urls[2].starts_with("https://gh-proxy.com/https://github.com/"));
        assert_eq!(urls[3], github);
    }

    #[test]
    fn rejects_unknown_hosts() {
        assert!(github_installer_url_inner(
            "https://evil.example/Chestnut_0.9.4_x64-setup.exe"
        )
        .is_none());
    }
}

#[cfg(test)]
mod curl_client_tests {
    use super::curl_client_args;

    #[test]
    fn never_sends_cookie_jar_or_auto_referer() {
        let gitcode = curl_client_args(
            "https://gitcode.com/Nineee999/ChestnutResources/releases/download/app-meta/chestnut-editor-releases.json",
        );
        assert!(!gitcode.iter().any(|a| {
            a == "-b" || a == "-c" || a == ";auto" || a == "--proxy-user" || a == "--proxy-anyauth"
        }));
        assert!(gitcode.contains(&"--compressed".to_string()));
        assert!(gitcode.contains(&"https://gitcode.com/".to_string()));
    }

    #[test]
    fn github_api_keeps_accept_header() {
        let args = curl_client_args("https://api.github.com/repos/nine-waited/ChestnutEditor/releases");
        assert!(args.windows(2).any(|w| w[0] == "-H" && w[1].contains("application/vnd.github+json")));
    }
}
