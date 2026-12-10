#[cfg(unix)]
fn main() {
    soreno_host::cli::main()
}

#[cfg(not(unix))]
fn main() {
    eprintln!("soreno-host: only Linux and macOS are supported.");
    std::process::exit(2)
}
