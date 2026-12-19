# CutSet — 4D Temporal N+1 Redundancy & Blackout Cut-Set Simulator for Atlassian

> **Codegeist 2026 Submission · Category: Apps for Specialized Industries**  
> **Bonus Targets:** Best Agents (Rovo Agent + Skill) · Best Atlassian MCP App (`rovo:mcp`) · Best Teamwork Graph Integration  
> **Theme:** *Build with context. Ship with confidence.*

## Install Live on Jira & Confluence

1. **[1-Click Install CutSet on Your Jira & Confluence Cloud Site (Atlassian Forge)](https://developer.atlassian.com/console/install/2948d831-a399-49b2-8109-7e1ffeb040d6?signature=AYABeAELkjFB7N7s0nn1pjhUtJAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYVa1ryogM6dM2yq8BFnzfwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKh3LHdd%2F02rDfd9vQIBEIA7pP0bw%2BGWk3Ut1yN0hBeBo7iwendyA9HyVovajKd63jT3jwTjRzAas9cVLAU5tpVfMtXyaCvMk%2FyaZBkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgG7ztgJHaw1ZCzzLZzE1jT6AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM5S%2FnECwv0Plc8v5LAgEQgDtLR%2Fa5nyFn9AqTgho1PqTcQtHHnpV7c8EaTx5uWpsaKPLZEYKRnZrbtk2r64HE%2BaCdvuOise%2FozQ92LAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZUNZCgb65UuJspc87NEh4EAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzsHFeElcMVtthPqv4CARCAO4BSXVR7FWwPul2Z5smwMPBKgRR6cvULTj6Qi51Fkabi%2BrQb3AZYoeu9ydaYK9E864%2BZa32oKAplWv9rAgAAAAAMAAAQAAAAAAAAAAAAAAAAANeIhqsEo46EMhf7yMXsokP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKSY5FdJ3UelGMaTQ6z0FKYg%2FYJADAIY71gOu6DwFjuU5pnQdr8RGX5%2FPTBotZBxuHjXkq1e5cAz3bcWhw2TpOzkD4%3D&product=confluence&product=jira)**
2. Open any **Jira project** -> click **CutSet Simulator** in the project tab bar (`More` menu if collapsed).
3. Click **`⚡ Seed Jira + Confluence`** to create real sample Change Requests + a living Confluence Topology Spec, watch **Play 24h Sweep** reveal the `03:30 UTC` N-0 blackout (`29/100`), click nodes to inject unplanned faults, and click **`⚡ Auto-Resolve Blackout`** (`82/100`) to sync back to Jira.

---

## The Untouched Problem: "Individually Safe, Jointly Fatal" Maintenance Windows

Critical infrastructure teams across **AI Data Centers, Regional Power Grids, Hospital Clinical Facilities, Telecom Backbones, and Active-Active Cloud SRE** approve Change Requests in Jira one ticket at a time:

1. **Ticket `CHG-101`** takes **UPS Bank A** offline **02:00–04:00 UTC**.  
   *Single-ticket review passes:* Train B keeps all workloads alive (`N+0` margin).
2. **Ticket `CHG-108`** takes **Core Spine Switch B** offline **03:00–05:00 UTC**.  
   *Single-ticket review ALSO passes:* Train A is online on paper.
3. **Hidden Joint Collapse (`03:00–04:00 UTC`):**  
   The two overlapping windows form an **N-0 Blackout Cut-Set** `{CHG-101, CHG-108}`, severing **all vertex-disjoint paths** to Tier-0 workloads (`AI Training Cluster H200`, `Prod Inference Gateway`, `ICU Life Support`).

No existing Atlassian Marketplace or Forge app models **temporal graph min-cuts across overlapping maintenance windows**. **CutSet** solves this natively on **Atlassian Forge** with zero external servers.

---

## Architecture & Atlassian Capabilities Used

| Layer | Implementation | Forge Module / API |
| :--- | :--- | :--- |
| **4D Graph Min-Cut Engine** | Exact Menger's Theorem vertex-splitting Edmonds-Karp max-flow + event-driven temporal sweep-line + backward-elimination minimal cut-set attribution + conflict-free window solver | Pure TypeScript (`src/core/cutsetSolver.ts`) |
| **Control Room UI** | Interactive 4-layer SVG Topology Canvas, click-to-fault-inject simulator, 24h playhead time scrubber & Gantt swimlanes, 1-click Auto-Solver & Seeder | `jira:projectPage` (Custom UI React + Vite + `@forge/bridge`) |
| **Jira Issue Redundancy Gate** | Per-ticket node targeting, UTC window editor, live Workflow Validator preview, and 1-click safe rescheduling | `jira:issuePanel` (`@forge/bridge`) |
| **Fail-Closed Transition Blocker** | Blocks transitioning a Change Request to `Scheduled` if overlapping maintenance collapses downstream `N+1` redundancy to `N-0` | `jira:workflowValidator` (`src/forge/workflowValidator.ts`) |
| **Rovo Agent & Skill** | Natural-language cut-set detection, multi-node failure counterfactuals, and conflict-free rescheduling | `rovo:agent` + `rovo:skill` + `action` |
| **Atlassian MCP Server** | Exposes `analyze-cutset-schedule`, `simulate-node-outage`, `find-safe-window`, and `reschedule-change-window` to Cursor, Claude Code, and Rovo Studio | `rovo:mcp` |
| **Confluence & Teamwork Graph** | Bi-directional Confluence XHTML Storage topology specs + `requestTeamworkGraph` work-item & dev-artifact enrichment with graceful sandbox fallback | Confluence v2 REST + `api.asUser().requestTeamworkGraph` |

---

## Quick Setup & Deployment (Forge CLI)

### 1. Prerequisites
* Node.js `>= 22.23.4` or `>= 24.22.1` (recommended for latest `@forge/cli@16.2.0`; runs cleanly on `24.21.0+` with `@forge/cli@14.2.0+`).
* An Atlassian **Forge Demo Site** with Enterprise Jira, Confluence, and Rovo enabled:
  ```powershell
  forge settings set usage-analytics false
  forge login
  forge site provision
  ```

### 2. Local Build & Test
```powershell
cd c:\Yashs_Project\cutset
npm install
npm run test
npm run build
```

### 3. Register, Deploy & Install on Your Demo Site
```powershell
forge register "CutSet"
forge deploy
forge install --demo-site
```
*(Select **Jira** first, then also install on **Confluence** if prompted for Confluence sync.)*

### 4. Enable `rovo:mcp` Tools for External MCP Clients (Important!)
By default, Forge MCP tools are disabled per site. To test with external MCP clients (Cursor / Claude Code):
1. Open `admin.atlassian.com` → **Apps** → **Sites** → **[Your Site]** → **Connected apps** → **CutSet** → **Details**
2. Scroll to **Tools** and toggle ON **Expose tools to MCP-compatible apps**.

---

## Judge Quick-Test Flow (2 Minutes)
1. Open any Jira project on the installed site and click **CutSet Simulator** in the left project sidebar.
2. Click **`⚡ Seed Jira + Confluence`** in the top bar (creates live Jira Change issues + publishes a live Confluence Topology Spec page).
3. Scrub the **24h Time Slider** or click **`⚡ Jump to Blackout`** to watch `CHG-101` + `CHG-108` collapse all 3 workloads from green `2/2 N+1` to crimson `0/2 N-0 BLACKOUT`.
4. Click any infrastructure node on the SVG canvas to test **unplanned fault injection** on top of scheduled maintenance.
5. Click **`🔍 Find Safe Slot for CHG-108`** → click **`✓ Apply`** to reschedule the Jira ticket, post an auditable Jira comment, and push the Resilience Score above 80/100.
6. Switch presets (**AI Data Center**, **Hospital Trauma Wing**, **Cloud Payments Active-Active**) or open a seeded Jira ticket (`CHG-108`) to inspect the **CutSet Redundancy Gate** issue panel.

---

## 3.5-Minute YouTube Demo Script
* **0:00–0:30 (The Hook):** Show `CHG-101` and `CHG-108` passing individual review—then scrub the CutSet Timeline Slider to `03:15 UTC` as the entire data center graph turns crimson `N-0 BLACKOUT`.
* **0:30–1:30 (Live Control Room & Fault Injection):** Explain Menger vertex-disjoint max-flow + click an intermediate node to demonstrate counterfactual failure + switch to **Hospital Trauma Wing** to show vertical versatility.
* **1:30–2:30 (Jira + Confluence + Teamwork Graph + Issue Gate):** Click **`⚡ Seed Jira + Confluence`**, open the created Jira ticket's **CutSet Redundancy Gate** panel, and show the Confluence Topology Spec page.
* **2:30–3:15 (Rovo Agent + MCP + Auto-Solver):** Ask **CutSet Reliability Agent** in Rovo Chat to find and apply the earliest zero-blackout window, then verify Resilience Score jumps and the blackout disappears.
* **3:15–3:30 (Close):** 100% Forge-native (`Runs on Atlassian`), deterministic solver + Rovo + MCP + Teamwork Graph.
