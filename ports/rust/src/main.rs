//! The `gnomuschess` command; everything it does lives in the library.
#![forbid(unsafe_code)]

use std::process::ExitCode;

fn main() -> ExitCode {
    // `env::args` panics on an argument that is not Unicode; lossy decoding turns it into U+FFFD, so it fails
    // as a bad FEN or a usage error with exit 2 like in every other port.
    let args: Vec<String> = std::env::args_os().skip(1).map(|arg| arg.to_string_lossy().into_owned()).collect();
    gnomuschess::cli::run(&args)
}
