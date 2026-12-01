# specode English documentation

[README](../../README.en.md) | [README（日本語）](../../README.md)

This is the entry point to the specode documentation. Read in the order below depending on what you want to do.

```mermaid
flowchart LR
  start["New to specode"] --> c1["1. Concepts & terms"]
  c1 --> c2["2. Tutorial"]
  c2 --> daily["Daily work"]
  daily --> c3["3. Usage guide"]
  daily --> c4["4. GitHub Actions"]
  daily --> c5["5. Deep Path"]
  lookup["Looking something up"] --> c6["6. Configuration reference"]
  lookup --> c7["7. Troubleshooting"]
  lookup --> c8["8. Integrations"]
```

## New to specode

| Document | Contents | Time |
| --- | --- | --- |
| [1. specode concepts and terms](./concepts.md) | What this tool protects, and the meaning of words like "spec", "lock", and "escape hatch" | 5 min |
| [2. Getting started with specode (tutorial)](./getting-started.md) | Build a small sample, find a violation, and fix it | 10 min |

## Daily use

| Document | Contents |
| --- | --- |
| [3. Usage guide](./guide.md) | Adopting specode in an existing project, how to use `check`, the workflow for changing a spec, working with AI agents |
| [4. Using GitHub Actions](./github-actions.md) | Setting up automatic checks on every PR, with the result posted as a Decision Card |
| [5. Heavy verification (Deep Path)](./deep-path.md) | Runtime evidence, mutation testing, heterogeneous-model audit, auto-remediation, impact and overview analysis |

## Looking something up

| Document | Contents |
| --- | --- |
| [6. Configuration reference](./configuration.md) | Every `specode.yaml` field and its default |
| [7. Troubleshooting](./troubleshooting.md) | Cause and fix for each error code, plus FAQ |
| [8. Integrations](./integrations.md) | Using specode with agents, linters, SDD tools, and non-GitHub CI |

The English [README](../../README.en.md) covers finer behavior in detail (GitHub API error handling, merge queue specifics, and more).
