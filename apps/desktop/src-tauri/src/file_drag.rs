//! Drag vault files out of the window onto other apps (Explorer, WeChat, …).

#[cfg(windows)]
mod platform {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use windows::core::{implement, BOOL};
    use windows::Win32::Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, S_OK};
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Ole::{DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, DROPEFFECT, DROPEFFECT_COPY};
    use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
    use windows::Win32::UI::Shell::{BHID_DataObject, Common, IShellItemArray, SHCreateShellItemArrayFromIDLists};

    #[implement(IDropSource)]
    struct DropSource;

    impl IDropSource_Impl for DropSource_Impl {
        fn QueryContinueDrag(&self, escape_pressed: BOOL, key_state: MODIFIERKEYS_FLAGS) -> windows::core::HRESULT {
            if escape_pressed.as_bool() {
                DRAGDROP_S_CANCEL
            } else if (key_state & MK_LBUTTON) == MODIFIERKEYS_FLAGS(0) {
                DRAGDROP_S_DROP
            } else {
                S_OK
            }
        }

        fn GiveFeedback(&self, _effect: DROPEFFECT) -> windows::core::HRESULT {
            DRAGDROP_S_USEDEFAULTCURSORS
        }
    }

    /// `ILCreateFromPathW` rejects the `\\?\` prefix that `canonicalize` produces.
    pub fn shell_path(path: &Path) -> Vec<u16> {
        let text = path.to_string_lossy();
        let stripped = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{rest}")
        } else if let Some(rest) = text.strip_prefix(r"\\?\") {
            rest.to_string()
        } else {
            text.into_owned()
        };
        OsStr::new(&stripped).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn item_id(path: &Path) -> Result<*mut Common::ITEMIDLIST, String> {
        let wide = shell_path(path);
        let pidl = unsafe { windows::Win32::UI::Shell::ILCreateFromPathW(windows::core::PCWSTR(wide.as_ptr())) };
        if pidl.is_null() {
            Err(format!("cannot drag {}", path.display()))
        } else {
            Ok(pidl)
        }
    }

    fn data_object(paths: &[std::path::PathBuf]) -> Result<windows::Win32::System::Com::IDataObject, String> {
        let mut ids = Vec::with_capacity(paths.len());
        for path in paths {
            match item_id(path) {
                Ok(pidl) => ids.push(pidl.cast_const()),
                Err(err) => {
                    for pidl in &ids {
                        unsafe { CoTaskMemFree(Some(*pidl as *const _)) };
                    }
                    return Err(err);
                }
            }
        }
        let array: IShellItemArray = unsafe { SHCreateShellItemArrayFromIDLists(&ids) }.map_err(|e| e.to_string())?;
        for pidl in &ids {
            unsafe { CoTaskMemFree(Some(*pidl as *const _)) };
        }
        unsafe { array.BindToHandler(None, &BHID_DataObject) }.map_err(|e| e.to_string())
    }

    pub fn start(paths: &[std::path::PathBuf]) -> Result<(), String> {
        unsafe { OleInitialize(None) }.map_err(|e| e.to_string())?;
        let data = data_object(paths)?;
        let source: IDropSource = DropSource.into();
        let mut effect = DROPEFFECT::default();
        unsafe { DoDragDrop(&data, &source, DROPEFFECT_COPY, &mut effect) }
            .ok()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn start(_paths: &[std::path::PathBuf]) -> Result<(), String> {
        Err("dragging files out is only available on Windows".to_string())
    }
}

/// Start an OS drag of existing absolute paths. Must run while the mouse button is still down.
pub fn start_os_file_drag(paths: Vec<String>) -> Result<(), String> {
    if paths.is_empty() {
        return Err("no files to drag".to_string());
    }
    if paths.len() > 64 {
        return Err("too many files to drag".to_string());
    }
    let mut resolved = Vec::with_capacity(paths.len());
    for raw in paths {
        let path = std::path::PathBuf::from(raw.trim());
        if !path.is_absolute() {
            return Err("drag path must be absolute".to_string());
        }
        let meta = std::fs::metadata(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        if !meta.is_file() && !meta.is_dir() {
            return Err(format!("cannot drag {}", path.display()));
        }
        resolved.push(path);
    }
    platform::start(&resolved)
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn strips_verbatim_prefix() {
        use super::platform::shell_path;
        use std::path::Path;
        let wide = shell_path(Path::new(r"\\?\C:\notes\a.md"));
        let text = String::from_utf16(&wide[..wide.len() - 1]).unwrap();
        assert_eq!(text, r"C:\notes\a.md");
        let unc = shell_path(Path::new(r"\\?\UNC\server\share\a.md"));
        let unc_text = String::from_utf16(&unc[..unc.len() - 1]).unwrap();
        assert_eq!(unc_text, r"\\server\share\a.md");
    }
}
