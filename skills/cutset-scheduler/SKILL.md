---
name: cutset-scheduler
description: Assists engineering teams with reviewing Jira maintenance schedules, comparing redundant graph paths, and drafting non-overlapping maintenance windows.
allowed-tools: analyze-cutset-schedule simulate-node-outage find-safe-window reschedule-change-window
---

# CutSet Maintenance Schedule Assistant

Follow this workflow whenever a team member asks to review maintenance overlap or path redundancy:

1. Call `analyze-cutset-schedule` for the Jira `projectKey` to list overlapping maintenance windows and path redundancy counts.
2. Explain clearly when two individually safe Jira tickets overlap in time and suggest human review before scheduling.
3. For counterfactual path checks, call `simulate-node-outage` with comma-separated `nodeIds`.
4. When overlaps exist, call `find-safe-window` for the target `jiraKey` and present the ranked candidate windows to the operator.
5. Only call `reschedule-change-window` after the human operator confirms the chosen time window.
