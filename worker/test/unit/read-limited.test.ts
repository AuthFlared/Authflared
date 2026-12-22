import { describe, expect, it } from "vitest";
import { readLimited } from "../../src/lib/read-limited";

/** A body with no Content-Length that counts how many chunks were asked for. */
const endless = () => {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        state.pulled += 1;
        controller.enqueue(new Uint8Array(100));
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { state, body };
};

describe("readLimited", () => {
  it("reads a body up to the limit, from a request or a response", async () => {
    const text = async (bytes: Uint8Array | null) => bytes && new TextDecoder().decode(bytes);
    expect(await text(await readLimited(new Response("hello"), 5))).toBe("hello");
    expect(await text(await readLimited(new Request("http://a.test", { method: "POST", body: "hello" }), 5))).toBe(
      "hello",
    );
    expect(await readLimited(new Response(null), 5)).toHaveLength(0);
  });

  it("stops reading as soon as the limit is passed, instead of buffering everything first", async () => {
    const { state, body } = endless();
    expect(await readLimited(new Response(body), 250)).toBeNull();
    expect(state).toEqual({ pulled: 3, cancelled: true });
  });
});
