use base64::Engine;
use serde::Serialize;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use walkdir::WalkDir;

const VIDEO_EXTS: &[&str] = &["mp4", "m4v", "webm", "mov", "ogv", "mkv", "avi"];
const AUDIO_EXTS: &[&str] = &["mp3", "m4a", "wav", "flac", "ogg", "aac"];

fn ext_of(p: &Path) -> String {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

fn mime_of(ext: &str) -> &'static str {
    match ext {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "aac" => "audio/aac",
        _ => "application/octet-stream",
    }
}

fn mtime_ms(md: &fs::Metadata) -> u64 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn skip_name(name: &str) -> bool {
    name.starts_with('.')
        || name == "__MACOSX"
        || name.eq_ignore_ascii_case("$RECYCLE.BIN")
        || name.eq_ignore_ascii_case("System Volume Information")
}

fn rel_dir(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .map(|r| r.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 3 <= b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Serialize, Clone)]
struct Entry {
    path: String,
    name: String,
    kind: String, // "video" | "audio"
    ext: String,
    dir: String,
    size: u64,
    mtime: u64,
}

fn scan(root: &str) -> Result<Vec<Entry>, String> {
    let rootp = PathBuf::from(root);
    if !rootp.is_dir() {
        return Err(format!("フォルダが見つかりません: {root}"));
    }
    let mut out = Vec::new();
    let walker = WalkDir::new(&rootp)
        .max_depth(10)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !skip_name(&e.file_name().to_string_lossy()));
    for e in walker.flatten() {
        if out.len() > 50_000 {
            break;
        }
        if !e.file_type().is_file() {
            continue;
        }
        let p = e.path();
        let ext = ext_of(p);
        let kind = if VIDEO_EXTS.contains(&ext.as_str()) {
            "video"
        } else if AUDIO_EXTS.contains(&ext.as_str()) {
            "audio"
        } else {
            continue;
        };
        let md = match e.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        out.push(Entry {
            path: p.to_string_lossy().to_string(),
            name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            kind: kind.into(),
            ext,
            dir: p.parent().map(|d| rel_dir(&rootp, d)).unwrap_or_default(),
            size: md.len(),
            mtime: mtime_ms(&md),
        });
    }
    Ok(out)
}

#[tauri::command]
async fn scan_library(root: String) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || scan(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct FileStat {
    exists: bool,
    is_dir: bool,
    size: u64,
    mtime: u64,
}

#[tauri::command]
fn stat_path(path: String) -> FileStat {
    match fs::metadata(&path) {
        Ok(m) => FileStat { exists: true, is_dir: m.is_dir(), size: m.len(), mtime: mtime_ms(&m) },
        Err(_) => FileStat { exists: false, is_dir: false, size: 0, mtime: 0 },
    }
}

#[derive(Serialize)]
struct DirEnt {
    name: String,
    is_dir: bool,
    size: u64,
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<DirEnt>, String> {
    let rd = fs::read_dir(&path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let md = e.metadata().ok();
        let is_dir = md.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = md.as_ref().map(|m| m.len()).unwrap_or(0);
        out.push(DirEnt { name, is_dir, size });
    }
    Ok(out)
}

/* ---------- HTTP Range streaming protocol for large video/audio files ---------- */
fn serve_media(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let raw_path = request.uri().path().trim_start_matches('/');
    let decoded = pct_decode(raw_path);
    let path = PathBuf::from(&decoded);

    let mut file = match fs::File::open(&path) {
        Ok(f) => f,
        Err(_) => {
            return tauri::http::Response::builder()
                .status(404)
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .unwrap();
        }
    };
    let len = match file.metadata() {
        Ok(m) => m.len(),
        Err(_) => {
            return tauri::http::Response::builder()
                .status(500)
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .unwrap();
        }
    };
    let mime = mime_of(&ext_of(&path));
    if len == 0 {
        return tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", mime)
            .header("Content-Length", "0")
            .header("Accept-Ranges", "bytes")
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap();
    }

    const MAX_CHUNK: u64 = 4 * 1024 * 1024;
    let range_hdr = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    if let Some(rh) = range_hdr {
        if let Some(spec) = rh.strip_prefix("bytes=") {
            let mut parts = spec.splitn(2, '-');
            let s_str = parts.next().unwrap_or("").trim();
            let e_str = parts.next().unwrap_or("").trim();
            let (start, end) = if s_str.is_empty() {
                let suffix = e_str.parse::<u64>().unwrap_or(0).min(len);
                (len.saturating_sub(suffix), len - 1)
            } else {
                let s = s_str.parse::<u64>().unwrap_or(0);
                let e = e_str
                    .parse::<u64>()
                    .ok()
                    .map(|v| v.min(len - 1))
                    .unwrap_or_else(|| (s + MAX_CHUNK - 1).min(len - 1));
                (s, e)
            };
            if start >= len || start > end {
                return tauri::http::Response::builder()
                    .status(416)
                    .header("Content-Range", format!("bytes */{len}"))
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Vec::new())
                    .unwrap();
            }
            let clamped_end = end.min(start + MAX_CHUNK - 1).min(len - 1);
            let count = (clamped_end - start + 1) as usize;
            let mut buf = vec![0u8; count];
            if file.seek(SeekFrom::Start(start)).is_ok() {
                let mut got = 0;
                while got < count {
                    match file.read(&mut buf[got..]) {
                        Ok(0) => break,
                        Ok(n) => got += n,
                        Err(_) => break,
                    }
                }
                buf.truncate(got);
                let actual_end = start + (got as u64).saturating_sub(1);
                return tauri::http::Response::builder()
                    .status(206)
                    .header("Content-Type", mime)
                    .header("Content-Length", got.to_string())
                    .header("Content-Range", format!("bytes {start}-{actual_end}/{len}"))
                    .header("Accept-Ranges", "bytes")
                    .header("Access-Control-Allow-Origin", "*")
                    .body(buf)
                    .unwrap();
            }
        }
    }

    // No Range header: send initial chunk or whole small file
    let count = (len.min(MAX_CHUNK)) as usize;
    let mut buf = vec![0u8; count];
    let mut got = 0;
    while got < count {
        match file.read(&mut buf[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(_) => break,
        }
    }
    buf.truncate(got);
    if (got as u64) < len {
        let end = (got as u64).saturating_sub(1);
        tauri::http::Response::builder()
            .status(206)
            .header("Content-Type", mime)
            .header("Content-Length", got.to_string())
            .header("Content-Range", format!("bytes 0-{end}/{len}"))
            .header("Accept-Ranges", "bytes")
            .header("Access-Control-Allow-Origin", "*")
            .body(buf)
            .unwrap()
    } else {
        tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", mime)
            .header("Content-Length", got.to_string())
            .header("Accept-Ranges", "bytes")
            .header("Access-Control-Allow-Origin", "*")
            .body(buf)
            .unwrap()
    }
}

/* ---------- MP3 / M4A embedded cover art + folder cover.jpg fallback ---------- */
fn synchsafe_u32(b: &[u8]) -> usize {
    (((b[0] as usize) & 0x7f) << 21)
        | (((b[1] as usize) & 0x7f) << 14)
        | (((b[2] as usize) & 0x7f) << 7)
        | ((b[3] as usize) & 0x7f)
}

fn be_u32(b: &[u8]) -> usize {
    ((b[0] as usize) << 24) | ((b[1] as usize) << 16) | ((b[2] as usize) << 8) | (b[3] as usize)
}

fn img_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if bytes.starts_with(b"RIFF") && bytes.len() > 12 && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    }
}

fn extract_id3_cover(path: &Path) -> Option<(&'static str, Vec<u8>)> {
    let mut f = fs::File::open(path).ok()?;
    let mut hdr = [0u8; 10];
    f.read_exact(&mut hdr).ok()?;
    if &hdr[0..3] != b"ID3" {
        return None;
    }
    let ver = hdr[3];
    let tag_size = synchsafe_u32(&hdr[6..10]).min(16 * 1024 * 1024);
    let mut buf = vec![0u8; tag_size];
    f.read_exact(&mut buf).ok()?;
    let mut pos = 0;
    // skip extended header if present
    if (hdr[5] & 0x40) != 0 && buf.len() >= 4 {
        let ext_sz = if ver >= 4 { synchsafe_u32(&buf[0..4]) } else { be_u32(&buf[0..4]) + 4 };
        pos = ext_sz.min(buf.len());
    }
    while pos + 10 <= buf.len() {
        let id = &buf[pos..pos + 4];
        if id[0] == 0 {
            break;
        }
        let fsz = if ver >= 4 { synchsafe_u32(&buf[pos + 4..pos + 8]) } else { be_u32(&buf[pos + 4..pos + 8]) };
        pos += 10;
        if fsz == 0 || pos + fsz > buf.len() {
            break;
        }
        if id == b"APIC" {
            let frame = &buf[pos..pos + fsz];
            if frame.len() < 4 {
                break;
            }
            let enc = frame[0];
            let mut i = 1;
            while i < frame.len() && frame[i] != 0 {
                i += 1;
            }
            i += 1; // null terminator of MIME
            if i >= frame.len() {
                break;
            }
            i += 1; // picture type
            // skip description (1-byte null for enc 0/3, 2-byte null for enc 1/2)
            if enc == 1 || enc == 2 {
                while i + 1 < frame.len() && !(frame[i] == 0 && frame[i + 1] == 0) {
                    i += 2;
                }
                i += 2;
            } else {
                while i < frame.len() && frame[i] != 0 {
                    i += 1;
                }
                i += 1;
            }
            if i < frame.len() {
                let img = frame[i..].to_vec();
                return Some((img_mime(&img), img));
            }
        }
        pos += fsz;
    }
    None
}

fn extract_mp4_cover(path: &Path) -> Option<(&'static str, Vec<u8>)> {
    let mut f = fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len().min(8 * 1024 * 1024) as usize;
    let mut buf = vec![0u8; len];
    let n = f.read(&mut buf).ok()?;
    buf.truncate(n);
    // Find "covr" atom followed by "data" atom
    let pos = buf.windows(4).position(|w| w == b"covr")?;
    let sub = &buf[pos + 4..];
    if sub.len() < 16 || &sub[4..8] != b"data" {
        return None;
    }
    let data_sz = be_u32(&sub[0..4]);
    if data_sz <= 16 || data_sz > sub.len() {
        return None;
    }
    let img = sub[16..data_sz].to_vec();
    if img.len() < 16 {
        return None;
    }
    Some((img_mime(&img), img))
}

fn folder_cover(path: &Path) -> Option<(&'static str, Vec<u8>)> {
    let dir = path.parent()?;
    for name in ["cover.jpg", "cover.jpeg", "cover.png", "folder.jpg", "folder.png"] {
        let p = dir.join(name);
        if let Ok(bytes) = fs::read(&p) {
            if bytes.len() > 16 && bytes.len() < 10 * 1024 * 1024 {
                return Some((img_mime(&bytes), bytes));
            }
        }
    }
    None
}

#[tauri::command]
async fn extract_cover(path: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        let ext = ext_of(&p);
        let found = if ext == "mp3" {
            extract_id3_cover(&p).or_else(|| folder_cover(&p))
        } else if ext == "m4a" || ext == "mp4" || ext == "m4v" {
            extract_mp4_cover(&p).or_else(|| folder_cover(&p))
        } else {
            folder_cover(&p)
        };
        Ok(found.map(|(mime, bytes)| {
            format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ---------- shared JSON store ---------- */
struct StoreState {
    data: Mutex<Option<serde_json::Value>>,
}

fn empty_store() -> serde_json::Value {
    serde_json::json!({"items": {}, "prefs": {}, "folders": []})
}

fn data_file(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.join("movieview-data.json"))
}

fn ensure_loaded(app: &AppHandle, st: &StoreState) -> Result<(), String> {
    let mut g = st.data.lock().map_err(|e| e.to_string())?;
    if g.is_none() {
        let f = data_file(app)?;
        let v = fs::read_to_string(&f)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(empty_store);
        *g = Some(v);
    }
    Ok(())
}

fn write_store(app: &AppHandle, v: &serde_json::Value) -> Result<(), String> {
    let f = data_file(app)?;
    let tmp = f.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &f).map_err(|e| e.to_string())
}

#[tauri::command]
fn store_load(app: AppHandle, st: tauri::State<'_, StoreState>) -> Result<Option<String>, String> {
    ensure_loaded(&app, &st)?;
    let g = st.data.lock().map_err(|e| e.to_string())?;
    Ok(g.as_ref().map(|v| v.to_string()))
}

#[derive(serde::Deserialize, Serialize, Clone)]
struct StoreOp {
    op: String,
    path: Vec<String>,
    #[serde(default)]
    value: serde_json::Value,
}

#[tauri::command]
async fn store_patch(app: AppHandle, st: tauri::State<'_, StoreState>, ops: Vec<StoreOp>) -> Result<(), String> {
    ensure_loaded(&app, &st)?;
    let snapshot = {
        let mut g = st.data.lock().map_err(|e| e.to_string())?;
        let root = g.get_or_insert_with(empty_store);
        for op in &ops {
            if op.path.is_empty() {
                continue;
            }
            if op.path.len() == 1 {
                if op.op == "set" {
                    root[&op.path[0]] = op.value.clone();
                }
                continue;
            }
            let top = &op.path[0];
            if !root[top].is_object() {
                root[top] = serde_json::json!({});
            }
            let obj = root[top].as_object_mut().unwrap();
            if op.op == "del" {
                obj.remove(&op.path[1]);
            } else {
                obj.insert(op.path[1].clone(), op.value.clone());
            }
        }
        root.clone()
    };
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || write_store(&app2, &snapshot))
        .await
        .map_err(|e| e.to_string())??;
    Ok(())
}

/* ---------- per-media clip memos & thumbnails ---------- */
fn note_path(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let safe: String = key.chars().filter(|c| c.is_ascii_alphanumeric()).take(64).collect();
    if safe.is_empty() {
        return Err("bad key".into());
    }
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("clips");
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.join(format!("{safe}.json")))
}

#[tauri::command]
fn note_get(app: AppHandle, key: String) -> Result<Option<String>, String> {
    let p = note_path(&app, &key)?;
    Ok(fs::read_to_string(&p).ok())
}

#[tauri::command]
fn note_put(app: AppHandle, key: String, json: String) -> Result<(), String> {
    let p = note_path(&app, &key)?;
    if json.is_empty() {
        let _ = fs::remove_file(&p);
        return Ok(());
    }
    let tmp = p.with_extension("tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

#[tauri::command]
fn notes_clear(app: AppHandle) -> Result<u32, String> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("clips");
    let mut n = 0;
    if let Ok(rd) = fs::read_dir(&d) {
        for e in rd.flatten() {
            if fs::remove_file(e.path()).is_ok() {
                n += 1;
            }
        }
    }
    Ok(n)
}

fn thumb_path(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let safe: String = key.chars().filter(|c| c.is_ascii_alphanumeric()).take(64).collect();
    if safe.is_empty() {
        return Err("bad key".into());
    }
    let d = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("thumbs");
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.join(format!("{safe}.jpg")))
}

#[tauri::command]
fn thumb_get(app: AppHandle, key: String) -> Result<Option<String>, String> {
    let p = thumb_path(&app, &key)?;
    Ok(fs::read(&p).ok().map(|b| base64::engine::general_purpose::STANDARD.encode(b)))
}

#[tauri::command]
fn thumb_put(app: AppHandle, key: String, b64: String) -> Result<(), String> {
    let p = thumb_path(&app, &key)?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()).map_err(|e| e.to_string())?;
    fs::write(p, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
fn thumb_del(app: AppHandle, key: String) -> Result<(), String> {
    let p = thumb_path(&app, &key)?;
    let _ = fs::remove_file(p);
    Ok(())
}

#[tauri::command]
fn thumbs_clear(app: AppHandle) -> Result<u32, String> {
    let d = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("thumbs");
    let mut n = 0;
    if let Ok(rd) = fs::read_dir(&d) {
        for e in rd.flatten() {
            if fs::remove_file(e.path()).is_ok() {
                n += 1;
            }
        }
    }
    Ok(n)
}

static DIALOG_OPEN: AtomicBool = AtomicBool::new(false);

struct DialogGuard;
impl Drop for DialogGuard {
    fn drop(&mut self) {
        DIALOG_OPEN.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    if DIALOG_OPEN.swap(true, Ordering::SeqCst) {
        return None;
    }
    let _guard = DialogGuard;
    let mut dlg = app.dialog().file().set_title("動画・音声のフォルダを選択");
    if let Some(w) = app.get_webview_window("main") {
        dlg = dlg.set_parent(&w);
    }
    dlg.blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
async fn pick_files(app: AppHandle) -> Vec<String> {
    if DIALOG_OPEN.swap(true, Ordering::SeqCst) {
        return Vec::new();
    }
    let _guard = DialogGuard;
    let mut dlg = app
        .dialog()
        .file()
        .set_title("動画・音声ファイルを開く")
        .add_filter("動画・音声", &["mp4", "m4v", "webm", "mov", "ogv", "mkv", "avi", "mp3", "m4a", "wav", "flac", "ogg", "aac"])
        .add_filter("すべてのファイル", &["*"]);
    if let Some(w) = app.get_webview_window("main") {
        dlg = dlg.set_parent(&w);
    }
    dlg.blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

fn file_args(args: &[String]) -> Vec<String> {
    args.iter().skip(1).filter(|a| !a.starts_with('-') && Path::new(a).exists()).cloned().collect()
}

#[tauri::command]
fn initial_files() -> Vec<String> {
    let args: Vec<String> = std::env::args().collect();
    file_args(&args)
}

#[tauri::command]
fn reveal_path(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("invalid url".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
async fn download_and_run_installer(url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/nagamine-rgb/movieview/releases/download/") || !url.ends_with(".exe") {
        return Err("許可されていないURLです".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let fname = url.rsplit('/').next().unwrap_or("MovieView-setup.exe");
        let safe: String = fname.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_').collect();
        let dst = std::env::temp_dir().join(if safe.ends_with(".exe") { safe } else { "MovieView-setup.exe".into() });
        let mut cmd = std::process::Command::new("curl.exe");
        cmd.args(["-fsSL", "-o", dst.to_string_lossy().as_ref(), &url]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let st = cmd.status().map_err(|e| format!("ダウンロードに失敗しました: {e}"))?;
        if !st.success() || !dst.exists() {
            return Err("インストーラーのダウンロードに失敗しました".into());
        }
        std::process::Command::new(&dst).spawn().map_err(|e| format!("インストーラーの起動に失敗しました: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn move_file(src: String, dest_dir: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let src_p = PathBuf::from(&src);
        let dst_dir = PathBuf::from(&dest_dir);
        if !src_p.exists() {
            return Err(format!("移動元のファイルが見つかりません: {src}"));
        }
        if !dst_dir.is_dir() {
            return Err(format!("移動先フォルダが見つかりません: {dest_dir}"));
        }
        let fname = src_p.file_name().ok_or_else(|| "ファイル名を取得できません".to_string())?;
        let dst_p = dst_dir.join(fname);
        if src_p == dst_p {
            return Ok(dst_p.to_string_lossy().to_string());
        }
        if dst_p.exists() {
            return Err(format!("移動先に同名のファイルが既に存在します: {}", fname.to_string_lossy()));
        }
        if let Err(e) = fs::rename(&src_p, &dst_p) {
            if src_p.is_file() {
                fs::copy(&src_p, &dst_p).map_err(|ce| format!("移動に失敗しました: {ce}"))?;
                fs::remove_file(&src_p).map_err(|re| format!("元ファイルの削除に失敗しました: {re}"))?;
            } else {
                return Err(format!("移動に失敗しました: {e}"));
            }
        }
        Ok(dst_p.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        if !p.exists() {
            return Err(format!("ファイルが見つかりません: {path}"));
        }
        trash::delete(&p).map_err(|e| format!("ゴミ箱への移動に失敗しました: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let files = file_args(&argv);
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            if !files.is_empty() {
                let _ = app.emit("open-files", serde_json::json!({"files": files}));
            }
        }))
        .manage(StoreState { data: Mutex::new(None) })
        .register_uri_scheme_protocol("media", |_ctx, req| serve_media(req))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            scan_library,
            stat_path,
            list_dir,
            extract_cover,
            store_load,
            store_patch,
            note_get,
            note_put,
            notes_clear,
            thumb_get,
            thumb_put,
            thumb_del,
            thumbs_clear,
            pick_folder,
            pick_files,
            move_file,
            delete_path,
            initial_files,
            reveal_path,
            app_version,
            open_url,
            download_and_run_installer
        ])
        .run(tauri::generate_context!())
        .expect("error while running MovieView");
}
