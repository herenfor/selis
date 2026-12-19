#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BackendEdition {
    Core,
}

impl BackendEdition {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Core => "core",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BuildConfigError {
    MissingCoreFeature,
    InvalidExpectedEdition,
    MissingExpectedEdition,
}

impl std::fmt::Display for BuildConfigError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::MissingCoreFeature => {
                formatter.write_str("release builds require the core feature")
            }
            Self::InvalidExpectedEdition => {
                formatter.write_str("EPUB_READER_EXPECTED_EDITION must be core")
            }
            Self::MissingExpectedEdition => {
                formatter.write_str("release builds require EPUB_READER_EXPECTED_EDITION")
            }
        }
    }
}

/// Core is the only supported edition. Debug builds default to Core when no
/// feature is passed; release builds require both `--features core` and
/// `EPUB_READER_EXPECTED_EDITION=core`.
pub(crate) fn resolve_backend_edition(
    core_feature: bool,
    debug: bool,
    expected: Option<&str>,
) -> Result<BackendEdition, BuildConfigError> {
    if !debug && !core_feature {
        return Err(BuildConfigError::MissingCoreFeature);
    }
    let Some(expected) = expected.map(str::trim) else {
        return if debug {
            Ok(BackendEdition::Core)
        } else {
            Err(BuildConfigError::MissingExpectedEdition)
        };
    };
    if !expected.eq_ignore_ascii_case("core") {
        return Err(BuildConfigError::InvalidExpectedEdition);
    }
    Ok(BackendEdition::Core)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_feature_defaults_to_core_in_debug_and_requires_core_in_release() {
        assert_eq!(
            resolve_backend_edition(false, true, None).unwrap(),
            BackendEdition::Core
        );
        assert_eq!(
            resolve_backend_edition(true, true, None).unwrap(),
            BackendEdition::Core
        );
        assert_eq!(
            resolve_backend_edition(false, false, Some("core")),
            Err(BuildConfigError::MissingCoreFeature)
        );
    }

    #[test]
    fn release_requires_an_explicit_expected_edition() {
        assert_eq!(
            resolve_backend_edition(true, false, None),
            Err(BuildConfigError::MissingExpectedEdition)
        );
    }

    #[test]
    fn only_core_is_accepted_as_the_expected_edition() {
        assert_eq!(
            resolve_backend_edition(true, false, Some("ai")),
            Err(BuildConfigError::InvalidExpectedEdition)
        );
        assert_eq!(
            resolve_backend_edition(true, false, Some("preview")),
            Err(BuildConfigError::InvalidExpectedEdition)
        );
    }

    #[test]
    fn matching_expected_edition_is_accepted_case_insensitively() {
        assert_eq!(
            resolve_backend_edition(true, false, Some(" CORE ")).unwrap(),
            BackendEdition::Core
        );
    }
}
