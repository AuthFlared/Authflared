/** An R2Bucket look-alike that keeps objects in memory. Covers the subset the Worker uses. */
export function createTestBucket(options: { failPuts?: boolean } = {}) {
  const objects = new Map<string, Uint8Array>();
  const bytesOf = (value: unknown): Uint8Array =>
    typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value as ArrayBuffer);
  const bucket = {
    async put(key: string, value: unknown) {
      if (options.failPuts) throw new Error("R2 is unavailable");
      objects.set(key, bytesOf(value));
      return {};
    },
    async head(key: string) {
      return objects.has(key) ? { key } : null;
    },
    async get(key: string) {
      const data = objects.get(key);
      if (!data) return null;
      return {
        text: async () => new TextDecoder().decode(data),
        json: async () => JSON.parse(new TextDecoder().decode(data)),
        arrayBuffer: async () => data.buffer,
      };
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects };
}
