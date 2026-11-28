# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| 1.x | ✅ |

## Reporting a Vulnerability

specode is a CI-time security guardrail — a bypass of its checks (spec-lock
forgery, escape-hatch evasion, governance weakening, command injection) is a
security issue and we treat it as such.

**Please do not open a public issue for vulnerabilities.**

- Report via GitHub private vulnerability reporting:
  <https://github.com/rrr-www/specode/security/advisories/new>
- Or open a draft advisory and describe: the reproduction diff, the expected
  violation, and the observed (incorrect) result.

We aim to acknowledge within 72 hours and ship a fix or documented workaround
within 14 days for confirmed bypasses. When the fix lands, we credit reporters
in the release notes unless they prefer anonymity.

## Scope Notes

- Threats that require write access to the target repository (e.g., a
  maintainer weakening their own `specode.yaml` on the default branch) are
  out of scope — governance protections apply to *pull-request-time* changes.
- `specode.yaml` `mode: observe` intentionally reports violations without
  blocking; that is by design, not a bypass.
