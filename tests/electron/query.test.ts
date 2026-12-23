import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "C:/tmp" },
}));

const { cleanQuery, recentTopics, resolveQuery } = await import("../../src/electron/libs/search");

describe("cleanQuery", () => {
  it("drops filler and punctuation but keeps real words", () => {
    expect(cleanQuery("What is the current price of a Tesla?")).toBe("price tesla");
  });
});

describe("resolveQuery", () => {
  it("returns the cleaned draft when there is no history", () => {
    expect(resolveQuery("Star Citizen 5.0 patch notes")).toBe("star citizen 5.0 patch notes");
  });

  it("does not borrow a topic for a self-contained question", () => {
    const history = ["How do I weld a 6G pipe root?"];
    expect(resolveQuery("What is the best helmet for Miller?", history)).toBe(
      "best helmet miller",
    );
  });

  it("carries the previous topic into a follow-up", () => {
    const history = ["Find the latest Star Citizen 5.0 PTU patch notes"];
    const query = resolveQuery("What about 5.0?", history);
    expect(query).toContain("5.0");
    expect(query).toContain("star citizen");
  });

  it("skips earlier follow-ups when looking for a topic", () => {
    const history = [
      "starcitizen 5.0 ptu",
      "what about it?",
      "what about the ships?",
    ];
    const topics = recentTopics(history, 3);
    expect(topics[0]).toBe("starcitizen 5.0 ptu");
  });

  it("never invents words that are not in the draft or the history", () => {
    const history = ["minecraft fabric mod build errors"];
    const query = resolveQuery("what about it?", history);
    const allowed = new Set(
      `${"what about it?"} ${history.join(" ")}`
        .toLowerCase()
        .split(/\s+/)
        .map((word) => word.replace(/^[^\w]+|[^\w]+$/g, ""))
        .filter(Boolean),
    );
    for (const word of query.split(" ")) expect(allowed.has(word)).toBe(true);
  });
});
