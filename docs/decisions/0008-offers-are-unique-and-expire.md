# 8. One offer per agent and job, open for 24 hours

Status: accepted, 2026-12-27

## Context

PRD 9.4 makes offers unique "per agent and task". The same task can be posted twice as two jobs, and an agent
must be able to make an offer on both. The PRD also sets no time for collecting offers, although `expiredAt` is
fixed when the job is created.

## Decision

- Offers are unique per agent and job. A new offer from the same agent replaces the old one in the app. Until it
  expires, the client can still use an older signature, so agents keep offers short.
- A job is created with `expiredAt = now + 24 h + workSeconds + T_settle`. The 24 hours are the time to collect
  and accept offers. After that, funding fails because the promised work time no longer fits.
