import { describe, expect, it } from "vitest";

const migrations = import.meta.glob("../../../migrations/*.sql", { query: "?raw", import: "default", eager: true });

describe("migrations", () => {
  it("only use LIKE/GLOB patterns that D1 accepts (50 bytes or fewer)", () => {
    const patterns = Object.entries(migrations).flatMap(([file, sql]) =>
      [...sql.matchAll(/\b(?:NOT\s+)?(?:GLOB|LIKE)\s+'((?:[^']|'')*)'/gi)].map((match) => ({
        file,
        pattern: match[1],
      })),
    );
    expect(patterns.length).toBeGreaterThan(0);
    for (const { file, pattern } of patterns) {
      expect(new TextEncoder().encode(pattern).length, `${file}: ${pattern}`).toBeLessThanOrEqual(50);
    }
  });
});
