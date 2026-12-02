# Changelog

All notable changes to ChatSpark will be documented
in this file.

## [Unreleased]

### Added
- Project documentation for coding agents.
- AGENTS.md with development guidelines.

### Changed
- Preserve typed frontend API failure details, including retry timing, while keeping existing error displays and session redirects.

### Fixed

### Security
- Require current conversation membership for REST message operations and realtime chat events.
- Validate reply targets against the parent conversation and hide legacy cross-conversation reply references.
- Apply bidirectional message blocking to REST and socket sends and restrict realtime delivery to current members.

## [Version] - YYYY-MM-DD

### Added
- New features.

### Changed
- Changes to existing functionality.

### Fixed
- Bug fixes.

### Removed
- Removed functionality.

### Security
- Security improvements.