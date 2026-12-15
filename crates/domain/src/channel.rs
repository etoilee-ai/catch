/// The installed application's channel is fixed at build time, never by its launch environment.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BuildChannel {
    Dev,
    Nightly,
    Internal,
    Stable,
}

impl BuildChannel {
    pub fn current() -> Self {
        match env!("CATCH_BUILD_CHANNEL") {
            "dev" => Self::Dev,
            "nightly" => Self::Nightly,
            "internal" => Self::Internal,
            "stable" => Self::Stable,
            _ => unreachable!("the build script validates the channel"),
        }
    }

    pub fn identifier(self) -> &'static str {
        match self {
            Self::Dev => "ai.etoilee.catch.dev",
            Self::Nightly => "ai.etoilee.catch.nightly",
            Self::Internal => "ai.etoilee.catch.internal",
            Self::Stable => "ai.etoilee.catch",
        }
    }

    pub fn product_name(self) -> &'static str {
        match self {
            Self::Dev => "Catch Dev",
            Self::Nightly => "Catch Nightly",
            Self::Internal => "Catch Internal",
            Self::Stable => "Catch",
        }
    }

    /// The CLI's name, which its file in the app's `bin/` carries: channels keep separate data, so
    /// each has its own command (ADR-0015 §2). `scripts/cli-command.ts` names the same files.
    pub fn command(self) -> &'static str {
        match self {
            Self::Dev => "catch-dev",
            Self::Nightly => "catch-nightly",
            Self::Internal => "catch-internal",
            Self::Stable => "catch",
        }
    }

    pub fn linux_directory(self) -> &'static str {
        match self {
            Self::Dev => "catch-dev",
            Self::Nightly => "catch-nightly",
            Self::Internal => "catch-internal",
            Self::Stable => "catch",
        }
    }
}
