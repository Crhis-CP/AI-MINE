# Entry points (scripts/verify/README.md; ADR-0017). Commit after `npm run check`;
# merge on a `make verify` receipt for the PR's final commit, from any executor. A hosted CI is only one of
# them: GitHub Actions runs this same target (.github/workflows/verify.yml; TASK-0015), as the required make-verify check.
#   make verify [SHA=<40 hex>]                      every check, a receipt in .verify/receipts/
#   make check                                     the fast subset (same as npm run check), no receipt
# Settings are environment variables; see scripts/verify/README.md.

.PHONY: verify check local-release-check

verify:
	node scripts/verify/run.ts $(if $(SHA),--sha $(SHA))

check:
	node scripts/verify/run.ts --quick

# A recovered candidate failure intentionally returns nonzero; inspect its journal.
local-release-check:
	node deploy/local-release.ts --sha "$(SHA)" --previous "$(PREVIOUS_IMAGE)" --candidate "$(CANDIDATE_IMAGE)" --record "$(RECORD)"
