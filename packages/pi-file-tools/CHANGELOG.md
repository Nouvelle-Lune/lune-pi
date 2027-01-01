# Changelog

All notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

## [0.1.0] - 2027-01-01

### Added

- **Check file tool options before execution.** Unknown fields, including those in individual edits, stop the call instead of silently changing its meaning. A valid `write` still replaces the entire file.
- **Report write sizes and edited line ranges.** The agent gets a short receipt without rereading the file or copying a diff into its context. Nested callers keep Pi's original success results.
