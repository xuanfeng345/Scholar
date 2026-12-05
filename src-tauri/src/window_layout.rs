use crate::store;
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

#[derive(Clone, Copy, Serialize, Deserialize)]
struct Layout {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

fn normal_layout(window: &WebviewWindow) -> Option<Layout> {
    if window.is_maximized().ok()? || window.is_minimized().ok()? {
        return None;
    }
    let position = window.outer_position().ok()?;
    let size = window.inner_size().ok()?;
    Some(Layout {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized: false,
    })
}

pub fn track(window: &WebviewWindow, root: PathBuf) {
    let stored = if root.join("scholar.sqlite").is_file() {
        store::db(&root).ok().and_then(|db| {
            let value: String = db
                .query_row(
                    "SELECT value FROM settings WHERE key='window.layout'",
                    [],
                    |row| row.get(0),
                )
                .ok()?;
            serde_json::from_str::<Layout>(&value).ok()
        })
    } else {
        None
    };
    let monitor = stored.and_then(|layout| {
        let center_x = layout.x.saturating_add((layout.width / 2) as i32);
        let center_y = layout.y.saturating_add((layout.height / 2) as i32);
        window
            .monitor_from_point(center_x.into(), center_y.into())
            .ok()
            .flatten()
    });
    if let Some(monitor) = monitor.or_else(|| window.primary_monitor().ok().flatten()) {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let default_width = (area.size.width as f64 * 0.80).round() as u32;
        let default_height = (area.size.height as f64 * 0.90).round() as u32;
        let width = stored
            .map_or(default_width, |saved| saved.width)
            .max((860.0 * scale).ceil() as u32)
            .min(area.size.width);
        let height = stored
            .map_or(default_height, |saved| saved.height)
            .max((580.0 * scale).ceil() as u32)
            .min(area.size.height);
        let spare_x = (area.size.width - width) as i32;
        let spare_y = (area.size.height - height) as i32;
        let x = stored
            .map_or(area.position.x + spare_x / 2, |saved| saved.x)
            .clamp(area.position.x, area.position.x + spare_x);
        let y = stored
            .map_or(area.position.y + spare_y / 2, |saved| saved.y)
            .clamp(area.position.y, area.position.y + spare_y);
        let _ = window.set_size(PhysicalSize::new(width, height));
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
    let last_normal = Mutex::new(normal_layout(window));
    if stored.is_some_and(|layout| layout.maximized) {
        let _ = window.maximize();
    }
    let tracked = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if let Some(layout) = normal_layout(&tracked) {
                *last_normal.lock().unwrap() = Some(layout);
            }
        }
        WindowEvent::CloseRequested { .. } => {
            if let Some(mut layout) = normal_layout(&tracked).or(*last_normal.lock().unwrap()) {
                layout.maximized = tracked.is_maximized().unwrap_or(false);
                if let (Ok(db), Ok(value)) = (store::db(&root), serde_json::to_string(&layout)) {
                    let _ = db.execute("INSERT INTO settings(key,value) VALUES('window.layout',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [value]);
                }
            }
        }
        _ => {}
    });
}
