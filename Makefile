# Thin wrapper. The work is in scripts/*.mjs, so it is the same from sh, cmd and PowerShell.

.PHONY: setup test lint e2e dev

setup test lint e2e dev:
	@node scripts/$@.mjs
