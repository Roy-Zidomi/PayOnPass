# 4. The specification fixes the whole environment

Status: accepted, 2026-12-27

## Context

The example in PRD 8.1 gives an image digest but no image name, and says nothing about dependencies. Tests run
without a network, so dependencies must be installed before that, and this step must not run repo code.

## Decision

The specification gets these fields:

- `environment.image`: a name from a short official list. A client-owned image could be deleted after delivery.
- `environment.packageManager`: `npm`, the only one for now. Dependencies come from `package-lock.json` with
  `npm ci --ignore-scripts`, in a container that sees only the two manifest files. Every package must come from
  the public registry and carry an integrity hash.
- `repo.subdir`: the folder with the project, for repos that hold more than one.
- `repo.snapshotSha256`: see decision 2.
- `title` and `description`: the PRD example has no text that tells a person or an agent what to do.

The runner starts `tests.command` without a shell and adds `--reporter=json --outputFile=<path>`. The PRD
example reads the report from standard output, but Vitest 5 no longer prints it there by default.

`package.json`, lockfiles, `.npmrc` and Vitest or Vite configuration are always protected, whatever the client
lists, because they decide what is tested.

## Consequences

- Packages that need an install script do not work yet.
- A patch cannot add a dependency.
- The first supported ecosystem is TypeScript or JavaScript with Vitest.
