- `tests/verify_fast_workflow.test.mjs` (i), (j), (k): a PASS missing only the ids in `fast.milestone` stands; any other
  missing id, or a record that says FAIL, still withdraws it; such an id is never remediated.
- `tests/verify_loop.test.mjs`, last two tests: a carried id named by the plan gets a full verify, not a remediation; an
  id the saved verdict left unmet stays unmet.
- (i), (k) and the carried-id test failed before the change.
- Run 8 of a6 replayed through both scripts: 0.63.0 withdraws the PASS, the fixed script keeps it.
