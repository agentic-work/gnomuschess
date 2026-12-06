//! Gnomus Chess, Rust terminal port: a rules engine, an alpha-beta engine, and AI coding agent CLIs as
//! opponents. `ports/SPEC.md` is the contract shared with the other ports; `src/chess.js` is the reference.
#![forbid(unsafe_code)]

pub mod agents;
pub mod chess;
pub mod cli;
pub mod engine;
pub mod game;
