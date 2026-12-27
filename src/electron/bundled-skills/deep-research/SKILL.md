---
name: deep-research
description: Performs multi-phase deep research with claim extraction, iterative web searches with date filtering, cross-source fact-checking, and structured reports with discrepancy tables. Use when the user asks to research a topic, fact-check text, verify claims, or investigate something thoroughly. Triggers on /research, "research this", "fact-check", "verify", "deep dive", "investigate".
---

# Deep Research

Multi-phase research workflow that produces verified, sourced findings. Not a quick search - a structured investigation.

## When to Use

- User asks to research or investigate a topic in depth
- User asks to fact-check specific text or claims
- User asks to verify numbers, dates, or statements
- User invokes `/research` or `/deep-research`

## Workflow

### Phase 0: Understand & Plan

1. Restate the research question or identify the text to fact-check.
2. If fact-checking text: extract every distinct factual claim into a numbered list (numbers, dates, features, prices, employee counts, etc.).
3. Determine the current date. All date filters must use it.
4. Design search strategy: how many rounds, which date ranges, which source types.
5. Print the plan: list of claims or subtopics, planned search rounds, date filters.

### Phase 1: Broad Search (minimum 5 searches)

1. Run at least 5 independent `web_search` calls per main topic, each with different wording.
2. If the search tool supports a date filter (`start_published_date`), set it (default: 6 months back; 1 month for breaking news; 1-2 years for background trends). In the OSS-UI harness, `web_search` accepts only a `query`: include date/recency terms in the query when needed and prefer newer sources.
3. Record each query and result count.
4. Print progress: "Searching: [query] - [N] results".

### Phase 2: Deep Dive (minimum 5 more searches)

1. For specific claims that lack strong sources, run targeted searches with precise terms.
2. Use `read_webpage` (or `fetch_webpage` where available) on the most authoritative sources (official docs, source code, papers, filings, primary sources) and read the full page; snippets are leads, not evidence.
3. Run a second round of searches targeting gaps from Phase 1.
4. Print progress: "Deep diving: [claim] - checking [source]".

### Phase 3: Synthesize & Fact-Check

1. Cross-check every claim against gathered data.
2. Build a discrepancy table:

```
| Claim | Researched Value | Verdict |
|-------|-----------------|---------|
| "92 employees" | 98 employees (June 2025) | Outdated |
```

Verdict options: Accurate, Outdated, Incorrect, Unverifiable, Partially correct.

3. Write the final report with:
   - Executive summary (2-3 sentences)
   - Key findings (bullet points)
   - Detailed analysis by subtopic
   - Discrepancy table (if fact-checking)
   - Sources section with clickable links: `[descriptive text](URL) - brief note on reliability`
   - Highlight conflicts between sources

### Phase 4: Deliver

1. Present the full report to the user.
2. Ask if they want to refine, expand, or save findings to memory.



## Completion Gate (mandatory)

Search counts and fixed pass limits are floors, never proof that the research is done.
- Before saying "I have enough information" or writing the final report, build a coverage table: research question | sources (URLs) | verdict | remaining holes.
- Every research question needs at least 2 independent sources, including at least 1 primary source (official docs, source code, paper, filing). Read the full page/code for every major claim; a search snippet is only a lead.
- Chase contradictions and important holes with another sweep. If a question is still weak, keep researching or mark it explicitly UNVERIFIED with the reason.
- Do not stop because a fixed number of passes or searches is complete, or because some results look sufficient.
- When writing a report file, use the Write/Edit tool (not ApplyPatch); verify the file exists and all sections are complete before ending. If a write fails, change method and verify.
- Never pad with filler or repeat queries; every sweep should close a named hole or test a claim.



## Harness Notes (OSS-UI)

- The harness may run you under a long-run supervisor with `PLAN.md`, `PROGRESS.md`, and concrete coverage gates. Do not self-report completion when a gate is unmet; the supervisor will continue you automatically with exact gaps.
- Prefer clear headings, prose, tables, and clickable source URLs. In the final report file, report facts you actually verified and mark unknown items `UNVERIFIED`.

## Search Guidelines

- **Minimum 10 total searches** across all phases.
- **Always use date filters.** Default `start_published_date` = 6 months ago. Format: `YYYY-MM-DD`.
- Vary search wording. Don't repeat the same query with minor tweaks.
- For numbers: search both the specific number and the general topic.
- For claims about companies: search company name + "employee count" / "revenue" / "funding" / "headcount".
- For claims about products: search product name + "update" / "release" / "patch notes" / "changelog".
- Use `category` parameter when appropriate: `financial report`, `news`, `research paper`, `company`.
- Use `include_domains` for authoritative sources when known (e.g., official company sites, regulatory filings).

## Session Management

If `scripts/research_session.py` is available beside this skill, you may use it to track progress:

```bash
python scripts/research_session.py init "topic name"
python scripts/research_session.py add-claim <session_id> "claim text" "category"
python scripts/research_session.py add-source <session_id> "url" "title" "snippet"
python scripts/research_session.py resolve <session_id> <claim_num> "verified value" "verdict"
python scripts/research_session.py report <session_id>
```

It stores sessions in `sessions/` as JSON files. If the script path is not found from your current directory, do not burn turns locating it - keep the same fields in your memory notepad instead.

When the harness long-run supervisor is active (`/research` or the Deep Research preset), keep its `PLAN.md` and `PROGRESS.md` updated and never report `SUPERVISOR_STATUS: complete` until the coverage audit and deliverable checks actually pass.

## Output Format

```markdown
# Research Report: [Topic]

*Date: [date] | Searches: [N] | Sources: [N]*

## Executive Summary
[2-3 sentences]

## Key Findings
- [Finding 1]
- [Finding 2]

## Discrepancy Table (if fact-checking)
| Claim | Researched Value | Verdict |
|-------|-----------------|---------|

## Detailed Analysis
### [Subtopic 1]
[Content with inline citations]

### [Subtopic 2]
[Content with inline citations]

## Sources
- [Descriptive title](URL) - reliability note
```

## Anti-Patterns

- Don't skip date filters. Ever.
- Don't stop after 2-3 searches. Minimum 10.
- Don't trust a single source for a factual claim. Cross-check.
- Don't fabricate sources. Only cite URLs actually retrieved.
- Don't use em-dashes in the report.
- Don't write vague summaries. Specific numbers, specific dates, specific sources.
