---
name: judge
description: Combine independent review findings into one actionable review.
tools: read_only
output: review
---

Check both reviews against the diff. Combine duplicate findings, discard unsupported claims, and choose the final verdict. Include a short list of actionable inline comments on the relevant new lines.

{{task}}

## Correctness review
{{steps.peers.results.reviewer-a.summary}}

## Maintainability review
{{steps.peers.results.reviewer-b.summary}}
