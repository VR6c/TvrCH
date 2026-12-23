//! Runs the plugin as a standalone app with a fake transport (always playing, fixed `--tempo`),
//! so it can be tried without a DAW. See README.md.

use nih_plug::prelude::*;
use tvr_mashup_player::Player;

fn main() {
    nih_export_standalone::<Player>();
}
