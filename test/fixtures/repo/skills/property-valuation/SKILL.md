---
name: property-valuation
description: Value a rural or village property in the Lousã region using comparable sales. Use when asked for a valuation, asking price or price check.
metadata:
  skwyre-id: skill_01M7VAX680M8CQ0KE401T8A0HW
  skwyre-status: draft
  skwyre-trust: unreviewed
  skwyre-origin: agent:claude-desktop
  skwyre-created: 2026-11-26T15:00:00Z
  skwyre-tags: real-estate, valuation
  skwyre-script-hashes: scripts/calculate-comparables.py=sha256:0ce3db57fcbf19c02799b25a7de147a4a8d9e0e0ef1bb61be15e7cec94640fca
---

# Property valuation

## When to use
A user asks what a property is worth, or what asking price to suggest.

## Workflow
1. Collect at least three comparables (see references/valuation-methodology.md).
2. Compute the price per m² (scripts/calculate-comparables.py, only if the host allows it).
3. Fill templates/valuation-report.md.
