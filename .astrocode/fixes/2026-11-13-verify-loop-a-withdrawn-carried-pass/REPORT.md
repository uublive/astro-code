verify loop: a withdrawn carried PASS with failing [] remediates the carried-only criterion (when plan ids include it) instead of forcing a full re-verify; tests/verify_loop.test.mjs stub plan ids ['C1'] hides it.

Seen again, in a second form, in the lean comparison (runs a1, 2026-12-28, and a6, 2026-12-31): a valid PASS was
withdrawn with "not every criterion was independently checked in a full run" because the one criterion the verifier
had been told to leave to the milestone full check was missing from its report.
