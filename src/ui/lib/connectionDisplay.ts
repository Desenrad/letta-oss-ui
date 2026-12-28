/** Replace raw app-server addresses with user-facing wording. */
export function formatConnectionDetail(detail: string, backend?: string): string {
  const value = String(detail || "").trim();
  if (/^(?:wss?|https?):\/\//i.test(value)) {
    if (backend === "cloud") return "Letta Cloud";
    if (backend === "remote") return "self-hosted server";
    return "this PC";
  }
  return value || "this PC";
}
