#[cfg(unix)]
fn main() {
    soreno_host::cli::main()
}

#[cfg(not(unix))]
fn main() {
    eprintln!("soreno-host : seuls Linux et macOS sont pris en charge.");
    std::process::exit(2)
}
