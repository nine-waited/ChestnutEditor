//! Windows-only read-only preview. All HWND operations run on the main window thread.
use std::{
    cell::RefCell,
    mem::{size_of, zeroed},
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    process::{Child, Command},
    ptr::null_mut,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, INVALID_HANDLE_VALUE, LPARAM, RECT},
    System::{Diagnostics::ToolHelp::*, Threading::*},
    UI::{HiDpi::*, WindowsAndMessaging::*},
};

#[derive(serde::Deserialize, Clone, Copy, PartialEq)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

struct Preview {
    key: String,
    launcher: Child,
    started: Instant,
    file: String,
    exe: PathBuf,
    mounted: Option<Mounted>,
}

struct Mounted {
    pid: u32,
    hwnd: HWND,
    slot: HWND,
    style: u32,
    original: RECT,
    bounds: Option<Bounds>,
}

thread_local! {
    static PREVIEW: RefCell<Option<Preview>> = const { RefCell::new(None) };
}

fn document(root: &str, path: &str) -> Result<PathBuf, String> {
    let root = Path::new(root).canonicalize().map_err(|_| "invalid")?;
    let file = root
        .join(super::normalize_rel(path)?)
        .canonicalize()
        .map_err(|_| "invalid")?;
    let ext = file
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    if !file.starts_with(&root)
        || !file.is_file()
        || !matches!(ext.as_str(), "docx" | "xlsx" | "pptx")
    {
        return Err("invalid".into());
    }
    Ok(super::strip_windows_prefix(&file))
}

// A launcher may hand off to an existing instance. Never adopt a window by title alone.
fn editors() -> Result<Vec<(u32, u32)>, String> {
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Err("unavailable".into());
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = Vec::new();
        let mut ok = Process32FirstW(snapshot, &mut entry);
        while ok != 0 {
            let end = entry
                .szExeFile
                .iter()
                .position(|v| *v == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
            if name.eq_ignore_ascii_case("editors.exe")
                || name.eq_ignore_ascii_case("DesktopEditors.exe")
            {
                found.push((entry.th32ProcessID, entry.th32ParentProcessID));
            }
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        Ok(found)
    }
}

fn same_binary(pid: u32, exe: &Path) -> bool {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
        }
        let mut path = [0u16; 1024];
        let mut n = path.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut n);
        CloseHandle(process);
        if ok == 0 {
            return false;
        }
        let path = PathBuf::from(std::ffi::OsString::from_wide(&path[..n as usize]));
        path == exe || path == exe.with_file_name("editors.exe")
    }
}

fn owner(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut pid);
    }
    pid
}

fn matches_title(hwnd: HWND, file: &str) -> bool {
    let mut buf = [0u16; 1024];
    let n = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n as usize]).contains(file)
}

unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
    let (pid, windows) = &mut *(data as *mut (u32, Vec<HWND>));
    if owner(hwnd) == *pid && IsWindowVisible(hwnd) != 0 && GetParent(hwnd).is_null() {
        windows.push(hwnd);
    }
    1
}

impl Preview {
    fn candidate(&self) -> Option<(HWND, u32)> {
        let launcher = self.launcher.id();
        for (pid, parent) in editors().ok()? {
            if (pid != launcher && parent != launcher) || !same_binary(pid, &self.exe) {
                continue;
            }
            let mut found = (pid, Vec::<HWND>::new());
            unsafe {
                EnumWindows(Some(collect), &mut found as *mut _ as LPARAM);
            }
            if let [hwnd] = found.1.as_slice() {
                if matches_title(*hwnd, &self.file) {
                    return Some((*hwnd, pid));
                }
            }
        }
        None
    }
}

impl Mounted {
    unsafe fn attach(main: HWND, hwnd: HWND, pid: u32) -> Option<Self> {
        let mut original = zeroed();
        if owner(hwnd) != pid
            || IsZoomed(hwnd) != 0
            || IsIconic(hwnd) != 0
            || IsHungAppWindow(hwnd) != 0
            || !GetParent(hwnd).is_null()
            || GetWindowRect(hwnd, &mut original) == 0
            || AreDpiAwarenessContextsEqual(
                GetWindowDpiAwarenessContext(main),
                GetWindowDpiAwarenessContext(hwnd),
            ) == 0
        {
            return None;
        }
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        if style == 0 || style & WS_CHILD != 0 {
            return None;
        }
        // A clipping sibling of WebView2, not a DOM element. Office may hide its new parent.
        let slot = CreateWindowExW(
            0,
            windows_sys::w!("STATIC"),
            std::ptr::null(),
            WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            0,
            0,
            1,
            1,
            main,
            null_mut(),
            null_mut(),
            std::ptr::null(),
        );
        if slot.is_null() {
            return None;
        }
        let frame =
            WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;
        if SetWindowLongW(hwnd, GWL_STYLE, ((style & !frame) | WS_CHILD) as i32) == 0 {
            DestroyWindow(slot);
            return None;
        }
        SetParent(hwnd, slot);
        if GetParent(hwnd) != slot {
            SetWindowLongW(hwnd, GWL_STYLE, style as i32);
            DestroyWindow(slot);
            return None;
        }
        Some(Self {
            pid,
            hwnd,
            slot,
            style,
            original,
            bounds: None,
        })
    }

    unsafe fn layout(&mut self, bounds: Option<Bounds>) -> bool {
        if owner(self.hwnd) != self.pid || GetParent(self.hwnd) != self.slot {
            return false;
        }
        let Some(b) = bounds else {
            ShowWindow(self.slot, SW_HIDE);
            self.bounds = None;
            return true;
        };
        if self.bounds == bounds && IsWindowVisible(self.slot) != 0 {
            return true;
        }
        let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        if SetWindowPos(self.slot, HWND_TOP, b.x, b.y, b.width, b.height, flags) == 0
            || SetWindowPos(
                self.hwnd,
                HWND_TOP,
                0,
                0,
                b.width,
                b.height,
                flags | SWP_FRAMECHANGED,
            ) == 0
        {
            return false;
        }
        self.bounds = bounds;
        true
    }

    unsafe fn release(&self, close: bool, file: &str) -> bool {
        if owner(self.hwnd) == self.pid && GetParent(self.hwnd) == self.slot {
            if SetParent(self.hwnd, null_mut()) != self.slot {
                return false;
            }
            SetWindowLongW(self.hwnd, GWL_STYLE, self.style as i32);
            let r = self.original;
            SetWindowPos(
                self.hwnd,
                null_mut(),
                r.left,
                r.top,
                r.right - r.left,
                r.bottom - r.top,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
            );
            // Never terminate a process or dismiss a native confirmation dialog.
            if close
                && GetWindowLongW(self.hwnd, GWL_STYLE) as u32 & WS_DISABLED == 0
                && matches_title(self.hwnd, file)
            {
                PostMessageW(self.hwnd, WM_CLOSE, 0, 0);
            }
        }
        DestroyWindow(self.slot);
        true
    }
}

pub fn release() -> bool {
    PREVIEW.with(|state| {
        let Ok(mut state) = state.try_borrow_mut() else {
            return false;
        };
        if let Some(s) = state.as_ref() {
            if let Some(m) = &s.mounted {
                if !unsafe { m.release(true, &s.file) } {
                    return false;
                }
            }
        }
        *state = None;
        true
    })
}

#[derive(serde::Deserialize)]
pub struct Request {
    action: String,
    key: String,
    root: Option<String>,
    path: Option<String>,
    bounds: Option<Bounds>,
}

fn dispatch(main: HWND, req: Request) -> Result<&'static str, String> {
    PREVIEW.with(|state| {
        let mut state = state.try_borrow_mut().map_err(|_| "busy")?;
        if req.action == "open" {
            if state.is_some() {
                return Err("busy".into());
            }
            let file = document(
                req.root.as_deref().ok_or("invalid")?,
                req.path.as_deref().ok_or("invalid")?,
            )?;
            let exe = PathBuf::from(std::env::var_os("ProgramFiles").ok_or("missing")?)
                .join(r"ONLYOFFICE\DesktopEditors\DesktopEditors.exe");
            if !exe.is_file() {
                return Err("missing".into());
            }
            let external = !editors()?.is_empty();
            let mut command = Command::new(&exe);
            command.arg(format!("--view={}", file.display()));
            if !external {
                command.arg("--single-window-app");
            }
            let launcher = command.spawn().map_err(|_| "unavailable")?;
            if external {
                return Ok("external");
            }
            *state = Some(Preview {
                key: req.key,
                launcher,
                started: Instant::now(),
                file: file.file_name().unwrap().to_string_lossy().into_owned(),
                exe,
                mounted: None,
            });
            return Ok("loading");
        }
        let s = state
            .as_mut()
            .filter(|s| s.key == req.key)
            .ok_or("closed")?;
        if req.action == "close" {
            drop(state);
            return if release() {
                Ok("closed")
            } else {
                Err("unavailable".into())
            };
        }
        if req.action != "layout" {
            return Err("invalid".into());
        }
        if s.mounted.is_none() {
            if let Some((hwnd, pid)) = s.candidate() {
                s.mounted = unsafe { Mounted::attach(main, hwnd, pid) };
            } else if s.started.elapsed() < Duration::from_secs(15) {
                return Ok("loading");
            }
            if s.mounted.is_none() {
                *state = None;
                return Ok("external");
            }
        }
        let bounds = req
            .bounds
            .filter(|b| b.width > 0 && b.height > 0 && b.x >= 0 && b.y >= 0);
        if !unsafe { s.mounted.as_mut().unwrap().layout(bounds) } {
            drop(state);
            release();
            return Ok("closed");
        }
        Ok("ready")
    })
}

#[tauri::command]
pub async fn office_preview(
    window: tauri::WebviewWindow,
    request: Request,
) -> Result<&'static str, String> {
    if window.label() != "main" {
        return Err("invalid".into());
    }
    let main = window.hwnd().map_err(|_| "unavailable")?.0 as usize;
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let _ = tx.try_send(dispatch(main as HWND, request));
        })
        .map_err(|_| "unavailable")?;
    rx.recv().await.ok_or("unavailable")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    #[test]
    fn reject_non_documents_and_traversal() {
        assert!(document(".", "Cargo.toml").is_err());
        assert!(document(".", "../example.docx").is_err());
        assert!(document(".", r"C:\outside.xlsx").is_err());
    }

    // Opt-in only. A real WebView2 sibling and ONLYOFFICE, without opening a user vault.
    #[test]
    #[ignore = "requires a generated probe-*.docx in TEMP/chestnut-office-p0 and ONLYOFFICE closed"]
    fn office_smoke() {
        assert!(editors().unwrap().is_empty());
        let root = std::env::temp_dir().join("chestnut-office-p0");
        let name = std::env::var("CHESTNUT_OFFICE_FIXTURE").unwrap();
        assert!(name.starts_with("probe-") && !name.contains(['/', '\\']));
        let file = root.join(&name);
        let before = std::fs::read(&file).unwrap();
        let mut context = tauri::generate_context!();
        let config = &mut context.config_mut().app.windows[0];
        config.url = tauri::WebviewUrl::External("about:blank".parse().unwrap());
        config.title = "Chestnut / Office read-only smoke".into();
        let app = tauri::Builder::default()
            .any_thread()
            .build(context)
            .unwrap();
        let (ready, wait) = std::sync::mpsc::channel::<tauri::WebviewWindow>();
        let handle = app.handle().clone();
        let worker = std::thread::spawn(move || {
            let window = wait.recv().unwrap();
            let send = |action: &str, bounds| {
                tauri::async_runtime::block_on(office_preview(
                    window.clone(),
                    Request {
                        action: action.into(),
                        key: "smoke".into(),
                        bounds,
                        root: Some(root.to_string_lossy().into_owned()),
                        path: Some(name.clone()),
                    },
                ))
            };
            let result = (|| -> Result<(), String> {
                if send("open", None)? != "loading" {
                    return Err("expected cold launch".into());
                }
                let mut b = Bounds {
                    x: 20,
                    y: 80,
                    width: 900,
                    height: 520,
                };
                loop {
                    std::thread::sleep(Duration::from_millis(250));
                    match send("layout", Some(b))? {
                        "loading" => continue,
                        "ready" => break,
                        other => return Err(other.into()),
                    }
                }
                let mut hwnd = 0usize;
                for width in [900, 680, 0, 800] {
                    b.width = width;
                    let bounds = (width > 0).then_some(b);
                    send("layout", bounds)?;
                    std::thread::sleep(Duration::from_millis(800));
                    send("layout", bounds)?;
                    let (tx, rx) = std::sync::mpsc::channel();
                    window
                        .run_on_main_thread(move || {
                            PREVIEW.with(|s| {
                                if let Some(m) =
                                    s.borrow().as_ref().and_then(|s| s.mounted.as_ref())
                                {
                                    unsafe {
                                        let mut r = zeroed();
                                        GetWindowRect(m.hwnd, &mut r);
                                        let _ = tx.send((
                                            m.hwnd as usize,
                                            IsWindowVisible(m.hwnd) != 0,
                                            r.right - r.left,
                                            r.bottom - r.top,
                                        ));
                                    }
                                }
                            })
                        })
                        .unwrap();
                    let (id, visible, w, h) = rx
                        .recv_timeout(Duration::from_secs(3))
                        .map_err(|_| "lost window")?;
                    println!("Office HWND {id}: {w}x{h} visible={visible}");
                    if hwnd != 0 && hwnd != id
                        || visible != (width > 0)
                        || visible && (w != width || h != b.height)
                    {
                        return Err("unexpected viewport".into());
                    }
                    hwnd = id;
                }
                Ok(())
            })();
            let _ = send("close", None);
            handle.exit(0);
            result
        });
        app.run_return(move |app, event| {
            if matches!(event, tauri::RunEvent::Ready) {
                ready.send(app.get_webview_window("main").unwrap()).unwrap();
            }
        });
        worker.join().unwrap().unwrap();
        for _ in 0..40 {
            if editors().unwrap().is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        assert!(editors().unwrap().is_empty());
        assert!(std::fs::read(file).unwrap() == before);
    }
}
