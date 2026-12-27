//! The fonts installed on this computer, so Settings can offer them. Names only: no file paths
//! leave this module, and nothing is logged or audited.

use std::collections::BTreeMap;

use fontdb::{Database, FaceInfo, Stretch, Style};
use serde::Serialize;
use specta::Type;

use crate::db::{CommandError, ErrorCode};

#[derive(Debug, PartialEq, Serialize, Type)]
pub struct InstalledFont {
    family: String,
    /// The regular face is fixed-width.
    monospace: bool,
}

/// How far a face is from the regular one; the smallest wins.
type Distance = (bool, u16, u16);

fn distance(face: &FaceInfo) -> Distance {
    (
        face.style != Style::Normal,
        face.stretch
            .to_number()
            .abs_diff(Stretch::Normal.to_number()),
        face.weight.0.abs_diff(400),
    )
}

/// One entry per family, sorted ignoring case, from `(family, monospace, distance)` faces.
/// Leaves out blank names, "@" (vertical writing) and "." (hidden macOS fonts).
fn families<'a>(faces: impl Iterator<Item = (&'a str, bool, Distance)>) -> Vec<InstalledFont> {
    let mut found = BTreeMap::new();
    for (family, monospace, distance) in faces {
        let family = family.trim();
        if family.is_empty() || family.starts_with(['@', '.']) {
            continue;
        }
        let best = found
            .entry(family.to_lowercase())
            .or_insert((distance, family, monospace));
        if distance < best.0 {
            *best = (distance, family, monospace);
        }
    }
    found
        .into_values()
        .map(|(_, family, monospace)| InstalledFont {
            family: family.to_owned(),
            monospace,
        })
        .collect()
}

/// Windows variable fonts that a WebView only knows by an optical-size name, not the family's.
fn css_name(family: &str) -> &str {
    match family {
        "Segoe UI Variable" => "Segoe UI Variable Text",
        "Sitka" => "Sitka Text",
        other => other,
    }
}

/// Reads the system's and the current user's font folders.
fn scan() -> Vec<InstalledFont> {
    let mut db = Database::new();
    db.load_system_fonts();
    families(db.faces().filter_map(|face| {
        // fontdb puts the English (US) name first
        let (family, _) = face.families.first()?;
        Some((css_name(family), face.monospaced, distance(face)))
    }))
}

#[tauri::command]
#[specta::specta]
pub async fn list_fonts() -> Result<Vec<InstalledFont>, CommandError> {
    tokio::task::spawn_blocking(scan).await.map_err(|_| {
        CommandError::new(
            ErrorCode::FontsFailed,
            "Couldn't read the fonts on this computer. The included fonts still work.",
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const REGULAR: Distance = (false, 0, 0);
    const BOLD: Distance = (false, 0, 300);

    #[test]
    fn families_are_filtered_deduped_and_sorted() {
        let faces = [
            ("verdana", false, REGULAR),
            ("Arial", false, BOLD),
            ("@MS Gothic", true, REGULAR),
            (".SF NS", false, REGULAR),
            ("  ", false, REGULAR),
            ("Consolas", false, BOLD),
            ("consolas", true, REGULAR),
            ("Arial", false, REGULAR),
        ];
        let font = |family: &str, monospace| InstalledFont {
            family: family.into(),
            monospace,
        };
        assert_eq!(
            families(faces.into_iter()),
            [
                font("Arial", false),
                font("consolas", true),
                font("verdana", false),
            ]
        );
    }

    /// Prints what this machine has: `cargo test fonts -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn scan_this_computer() {
        let started = std::time::Instant::now();
        let fonts = scan();
        let took = started.elapsed();
        for font in &fonts {
            println!("{}\t{}", font.family, font.monospace);
        }
        println!("{} families in {took:?}", fonts.len());
    }
}
