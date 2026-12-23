#!/usr/bin/env python3
"""Pre-commit guard for the OSS-UI fork.

Blocks commits containing secrets, local state/memory, or personal media that
does not belong in a shareable repository. Override only deliberately with
ALLOW_MEDIA_COMMIT=1 for media files; never override secrets via env.
"""
import os, re, subprocess, sys

ROOT = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True).stdout.strip()

def git(*args, text=True):
    return subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=text)

staged = git("diff", "--cached", "--name-only", "--diff-filter=ACMR").stdout.splitlines()
if not staged:
    sys.exit(0)

FORBIDDEN_NAMES = {
    ".env", "settings.json", "settings.local.json", "portal_config.json",
    "auth.json", "refresh_token", "cookies", "login data", "local state",
    "credentials.json", "secrets.json", "id_rsa", "id_ed25519",
}
FORBIDDEN_EXTS = {
    ".pem", ".key", ".pfx", ".p12", ".kdbx", ".gguf", ".safetensors", ".onnx",
    ".sqlite", ".db", ".sqlite3", ".log", ".har", ".pcap",
}
MEDIA_EXTS = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".heic", ".tif", ".tiff",
    ".mp4", ".mov", ".avi", ".mkv", ".webm", ".wav", ".mp3", ".m4a", ".ogg",
}
ALLOWED_MEDIA_PREFIXES = ("public/", "docs/images/", "src/ui/assets/", "tests/fixtures/")
FORBIDDEN_PATH_SEGMENTS = (".letta", ".searxng", "memory-worktrees", "conversations", "transcripts")

SECRET_PATTERNS = [
    ("OpenAI-style key", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    ("Brave API key", re.compile(r"\bBSA[A-Za-z0-9_-]{20,}\b")),
    ("GitHub token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b")),
    ("Letta API key", re.compile(r"\bsk-let-[A-Za-z0-9_-]{10,}\b")),
    ("private key block", re.compile(r"BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY")),
    ("literal bearer token", re.compile(r"Bearer\s+[A-Za-z0-9._-]{24,}")),
    ("personal Windows profile path", re.compile(r"C:\\Users\\(?:PC|Desenrad)\\b", re.I)),
]

errors = []
allow_media = os.environ.get("ALLOW_MEDIA_COMMIT") == "1"
for path in staged:
    low = path.lower()
    name = os.path.basename(low)
    ext = os.path.splitext(low)[1]
    parts = low.split("/")
    if name in FORBIDDEN_NAMES or (name.startswith(".env.") and name != ".env.example"):
        errors.append(f"{path}: local settings/env file must never be committed")
        continue
    if ext in FORBIDDEN_EXTS:
        errors.append(f"{path}: secret/state/model/log file type {ext} must not be committed")
        continue
    if any(part in FORBIDDEN_PATH_SEGMENTS for part in parts[:-1]):
        errors.append(f"{path}: local memory/conversation state must not be committed")
        continue
    if ext in MEDIA_EXTS and not allow_media and not any(path.startswith(prefix) for prefix in ALLOWED_MEDIA_PREFIXES):
        errors.append(f"{path}: personal media outside approved asset folders (set ALLOW_MEDIA_COMMIT=1 only if intentional)")
        continue
    data = git("show", f":{path}", text=False).stdout
    if not data or b"\x00" in data[:8000]:
        continue
    text = data.decode("utf-8", errors="replace")
    for label, rx in SECRET_PATTERNS:
        if rx.search(text):
            errors.append(f"{path}: looks like a secret ({label}) — remove it before committing")

if errors:
    print("Commit blocked by .githooks/pre-commit:")
    for line in errors:
        print("  -", line)
    print("Fix the staged files (use git reset HEAD <file>) and try again.")
    sys.exit(1)
