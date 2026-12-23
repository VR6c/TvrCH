use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use nih_plug::prelude::*;
use nih_plug_egui::egui::{self, Color32, RichText, Vec2};
use nih_plug_egui::resizable_window::ResizableWindow;
use nih_plug_egui::{create_egui_editor, widgets};

use crate::shared::Shared;
use crate::{PlayerParams, SyncModeParam};

const OK: Color32 = Color32::from_rgb(0x3d, 0xc4, 0x7e);
const WARN: Color32 = Color32::from_rgb(0xe0, 0xa4, 0x2c);
const BAD: Color32 = Color32::from_rgb(0xe0, 0x4f, 0x4f);

fn fmt_time(sec: f64) -> String {
    let s = sec.max(0.0) as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

pub fn create(params: Arc<PlayerParams>, shared: Arc<Shared>) -> Option<Box<dyn Editor>> {
    let state = params.editor_state.clone();
    let path_text = params.bundle_path.lock().map(|p| p.clone()).unwrap_or_default();

    create_egui_editor(
        state.clone(),
        path_text,
        |_, _| {},
        move |ctx, setter, path_text| {
            ctx.request_repaint_after(Duration::from_millis(100)); // keeps meters and status live
            ResizableWindow::new("tvr-player").min_size(Vec2::new(420.0, 300.0)).show(ctx, state.as_ref(), |ui| {
                let bundle = shared.bundle.load();
                let status = shared.status.lock().map(|s| s.clone()).unwrap_or_default();

                ui.horizontal(|ui| {
                    ui.heading("TVR Mashup Player");
                    if status.loading {
                        ui.label(RichText::new("loading…").color(WARN));
                    }
                });

                // --- Bundle location -------------------------------------------------------
                ui.horizontal(|ui| {
                    ui.label("Folder");
                    let r = ui.add(egui::TextEdit::singleline(path_text).hint_text("default: ~/Documents/TVR Mashup Studio/Plugin/current").desired_width(f32::INFINITY));
                    let apply = r.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
                    if apply {
                        if let Ok(mut p) = params.bundle_path.lock() {
                            *p = path_text.trim().to_string();
                        }
                        shared.force_reload.store(true, Ordering::Relaxed);
                    }
                });
                ui.horizontal(|ui| {
                    if ui.button("Reload").clicked() {
                        shared.force_reload.store(true, Ordering::Relaxed);
                    }
                    if ui.button("Use default folder").clicked() {
                        path_text.clear();
                        if let Ok(mut p) = params.bundle_path.lock() {
                            p.clear();
                        }
                        shared.force_reload.store(true, Ordering::Relaxed);
                    }
                    ui.label(RichText::new("Auto-reloads when the app sends a new bundle").weak());
                });
                if let Some(e) = &status.error {
                    ui.colored_label(BAD, e);
                }
                ui.separator();

                // --- Tempo / transport readout --------------------------------------------
                let Some(b) = bundle.as_ref() else {
                    ui.label("No bundle loaded. In TVR Mashup Studio use Mashup → “Send to plugin”.");
                    return;
                };
                let host = shared.host_tempo.load(Ordering::Relaxed) as f64;
                let mode = params.mode.value();
                ui.horizontal_wrapped(|ui| {
                    ui.label(format!("{} stems · {:.2} BPM · {}", b.lane_count(), b.target_bpm, fmt_time(b.duration_sec)));
                    let (txt, col) = if shared.playing.load(Ordering::Relaxed) {
                        (format!("▶ {}", fmt_time(shared.play_pos_sec.load(Ordering::Relaxed) as f64)), OK)
                    } else {
                        ("■ stopped".to_string(), Color32::GRAY)
                    };
                    ui.colored_label(col, txt);
                    if host > 0.0 {
                        ui.label(format!("host {host:.2} BPM"));
                    }
                });
                let ratio = if host > 0.0 { host / b.target_bpm } else { 1.0 };
                if mode != SyncModeParam::Native && (ratio - 1.0).abs() > 0.01 {
                    let pct = (ratio - 1.0) * 100.0;
                    if mode == SyncModeParam::Stretch {
                        let (col, extra) = if (ratio - 1.0).abs() > 0.25 { (WARN, " Large stretches can sound smeared; set the project closer to the bundle BPM for best quality.") } else { (Color32::GRAY, "") };
                        ui.colored_label(col, format!("Time-stretching {pct:+.1}% to match the host (pitch kept).{extra}"));
                    } else {
                        ui.colored_label(WARN, format!("Host tempo differs from the bundle: audio plays {pct:+.1}% faster and {:+.1} semitones. Set the project to {:.2} BPM to keep pitch.", 12.0 * ratio.log2(), b.target_bpm));
                    }
                }
                ui.horizontal(|ui| {
                    ui.label("Sync");
                    for (m, label) in [(SyncModeParam::Stretch, "Follow host, keep pitch"), (SyncModeParam::FollowHost, "Follow host, varispeed"), (SyncModeParam::Native, "Native speed")] {
                        if ui.selectable_label(params.mode.value() == m, label).clicked() {
                            setter.begin_set_parameter(&params.mode);
                            setter.set_parameter(&params.mode, m);
                            setter.end_set_parameter(&params.mode);
                        }
                    }
                });
                ui.separator();

                // --- Lanes ------------------------------------------------------------------
                egui::Grid::new("lanes").num_columns(5).spacing([8.0, 6.0]).show(ui, |ui| {
                    for (i, lane) in b.lanes.iter().enumerate() {
                        let Some(lane) = lane else { continue };
                        let lp = &params.lanes[i];
                        ui.label(&lane.label);
                        for (p, text) in [(&lp.mute, "M"), (&lp.solo, "S")] {
                            let on = p.value();
                            if ui.selectable_label(on, text).clicked() {
                                setter.begin_set_parameter(p);
                                setter.set_parameter(p, !on);
                                setter.end_set_parameter(p);
                            }
                        }
                        ui.add(widgets::ParamSlider::for_param(&lp.gain, setter).with_width(160.0));
                        let peak = util::gain_to_db(shared.peaks[i].load(Ordering::Relaxed));
                        ui.add(egui::ProgressBar::new(((peak + 60.0) / 60.0).clamp(0.0, 1.0)).desired_width(80.0));
                        ui.end_row();
                    }
                });
                ui.separator();
                ui.horizontal(|ui| {
                    ui.label("Master");
                    ui.add(widgets::ParamSlider::for_param(&params.master, setter));
                });
                ui.label(RichText::new("Mute/solo affect the Mix output. Use the “Mix + 8 stems” layout to route each stem to its own mixer track.").weak().small());
            });
        },
    )
}
