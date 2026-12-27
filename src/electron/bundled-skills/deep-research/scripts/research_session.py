#!/usr/bin/env python3
"""
Deep research session manager.
Tracks claims, sources, and resolutions across multi-phase research.

Usage:
    python research_session.py init "topic"
    python research_session.py add-claim <id> "claim text" "category"
    python research_session.py add-source <id> "url" "title" "snippet"
    python research_session.py resolve <id> <claim_num> "verified value" "verdict"
    python research_session.py report <id>
    python research_session.py list
"""

import json
import sys
from datetime import datetime
from pathlib import Path

SESSIONS_DIR = Path(__file__).parent / "sessions"
SESSIONS_DIR.mkdir(exist_ok=True)


def _session_path(session_id: str) -> Path:
    return SESSIONS_DIR / f"{session_id}.json"


def _load(session_id: str) -> dict:
    path = _session_path(session_id)
    if not path.exists():
        print(f"Error: Session '{session_id}' not found.")
        sys.exit(1)
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _save(session_id: str, data: dict):
    path = _session_path(session_id)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def cmd_init(topic: str):
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    session_id = f"research_{ts}"
    data = {
        "id": session_id,
        "topic": topic,
        "created": datetime.now().isoformat(),
        "claims": [],
        "sources": [],
        "search_log": [],
        "status": "planning",
    }
    _save(session_id, data)
    print(session_id)


def cmd_add_claim(session_id: str, claim_text: str, category: str = "general"):
    data = _load(session_id)
    num = len(data["claims"]) + 1
    data["claims"].append({
        "num": num,
        "text": claim_text,
        "category": category,
        "resolved": False,
        "verified_value": None,
        "verdict": None,
        "sources": [],
    })
    _save(session_id, data)
    print(f"Claim #{num} added: {claim_text}")


def cmd_add_source(session_id: str, url: str, title: str, snippet: str = ""):
    data = _load(session_id)
    data["sources"].append({
        "url": url,
        "title": title,
        "snippet": snippet,
        "added": datetime.now().isoformat(),
    })
    _save(session_id, data)
    print(f"Source added: {title}")


def cmd_log_search(session_id: str, query: str, results_count: int = 0, notes: str = ""):
    data = _load(session_id)
    data["search_log"].append({
        "query": query,
        "results_count": results_count,
        "notes": notes,
        "timestamp": datetime.now().isoformat(),
    })
    _save(session_id, data)


def cmd_resolve(session_id: str, claim_num: int, verified_value: str, verdict: str):
    data = _load(session_id)
    for claim in data["claims"]:
        if claim["num"] == claim_num:
            claim["resolved"] = True
            claim["verified_value"] = verified_value
            claim["verdict"] = verdict
            _save(session_id, data)
            print(f"Claim #{claim_num} resolved: {verdict}")
            return
    print(f"Error: Claim #{claim_num} not found.")


def cmd_link_source(session_id: str, claim_num: int, source_url: str):
    data = _load(session_id)
    for claim in data["claims"]:
        if claim["num"] == claim_num:
            claim["sources"].append(source_url)
            _save(session_id, data)
            print(f"Source linked to claim #{claim_num}")
            return
    print(f"Error: Claim #{claim_num} not found.")


def cmd_report(session_id: str):
    data = _load(session_id)
    lines = []
    lines.append(f"# Research Report: {data['topic']}")
    lines.append(f"")
    lines.append(f"*Session: {session_id}*")
    lines.append(f"*Created: {data['created']}*")
    lines.append(f"*Claims: {len(data['claims'])} | Sources: {len(data['sources'])} | Searches: {len(data['search_log'])}*")
    lines.append(f"")

    # Discrepancy table
    resolved = [c for c in data["claims"] if c["resolved"]]
    if resolved:
        lines.append("## Discrepancy Table")
        lines.append("")
        lines.append("| # | Claim | Researched Value | Verdict |")
        lines.append("|---|-------|-----------------|---------|")
        for c in resolved:
            lines.append(f"| {c['num']} | {c['text']} | {c['verified_value'] or 'N/A'} | {c['verdict'] or 'N/A'} |")
        lines.append("")

    # Unresolved claims
    unresolved = [c for c in data["claims"] if not c["resolved"]]
    if unresolved:
        lines.append("## Unresolved Claims")
        lines.append("")
        for c in unresolved:
            lines.append(f"- #{c['num']}: {c['text']}")
        lines.append("")

    # Search log
    if data["search_log"]:
        lines.append("## Search Log")
        lines.append("")
        for s in data["search_log"]:
            lines.append(f"- `{s['query']}` ({s['results_count']} results) {s.get('notes', '')}")
        lines.append("")

    # Sources
    if data["sources"]:
        lines.append("## Sources")
        lines.append("")
        for s in data["sources"]:
            lines.append(f"- [{s['title']}]({s['url']})")
        lines.append("")

    report = "\n".join(lines)
    print(report)


def cmd_list():
    sessions = sorted(SESSIONS_DIR.glob("*.json"))
    if not sessions:
        print("No research sessions found.")
        return
    for path in sessions:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        claims_total = len(data.get("claims", []))
        claims_resolved = sum(1 for c in data.get("claims", []) if c.get("resolved"))
        print(f"{data['id']}  |  {data['topic'][:50]}  |  claims: {claims_resolved}/{claims_total}  |  searches: {len(data.get('search_log', []))}")


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    cmd = sys.argv[1]

    if cmd == "init" and len(sys.argv) >= 3:
        cmd_init(sys.argv[2])
    elif cmd == "add-claim" and len(sys.argv) >= 4:
        cmd_add_claim(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else "general")
    elif cmd == "add-source" and len(sys.argv) >= 5:
        cmd_add_source(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] if len(sys.argv) > 5 else "")
    elif cmd == "log-search" and len(sys.argv) >= 4:
        cmd_log_search(sys.argv[2], sys.argv[3], int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4].isdigit() else 0, sys.argv[5] if len(sys.argv) > 5 else "")
    elif cmd == "resolve" and len(sys.argv) >= 5:
        cmd_resolve(sys.argv[2], int(sys.argv[3]), sys.argv[4], sys.argv[5])
    elif cmd == "link-source" and len(sys.argv) >= 5:
        cmd_link_source(sys.argv[2], int(sys.argv[3]), sys.argv[4])
    elif cmd == "report" and len(sys.argv) >= 3:
        cmd_report(sys.argv[2])
    elif cmd == "list":
        cmd_list()
    else:
        print(f"Unknown command or missing arguments: {cmd}")
        print(__doc__)
        sys.exit(1)


if __name__ == "__main__":
    main()
