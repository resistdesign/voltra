# Report the combined candidate buffer peak in PR #441

- [x] Account for the active batch and candidates retained by both viable traversals.
- [x] Verify the combined peak with a deterministic interleaved query and confirm its results and continuation.
- [x] Run the build and specs and update the existing PR.

The interleaved regression records a 19-candidate peak from an eight-candidate active batch, five staged ordered rows, and six retained exact candidates. It verifies both pages and the winning strategy. All 16 ordered-set specs passed.

The package build and all 1,140 core and native specs passed.
