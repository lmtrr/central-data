const WANTED_OPEN_FILES: u64 = 10_240;

/// macOS starts an app with a limit of 256 open files. Each saved table and each connection uses one.
pub fn raise_limit() -> std::io::Result<u64> {
    rlimit::increase_nofile_limit(WANTED_OPEN_FILES)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MACOS_APP_LIMIT: u64 = 256;

    #[test]
    fn the_limit_of_a_macos_app_becomes_large_enough_for_many_saved_tables() {
        let (_, hard) = rlimit::Resource::NOFILE.get().unwrap();
        rlimit::Resource::NOFILE.set(MACOS_APP_LIMIT, hard).unwrap();
        assert_eq!(raise_limit().unwrap(), WANTED_OPEN_FILES.min(hard));
    }
}
