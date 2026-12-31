import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VaultService } from "./service.js";
import { InMemoryVaultAdapter } from "./testing/in-memory-adapter.js";

describe("VaultService office binary I/O", () => {
  let vault: VaultService;
  let adapter: InMemoryVaultAdapter;

  beforeEach(async () => {
    vault = new VaultService();
    adapter = new InMemoryVaultAdapter();
    await vault.mount(adapter);
  });

  afterEach(async () => {
    await vault.unmount();
  });

  it("rejects text read/write for office files and allows binary I/O", async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    await vault.writeBinary("docs/a.docx", bytes);

    await expect(vault.read("docs/a.docx")).rejects.toThrow(/binary I\/O/);
    await expect(vault.write("docs/a.docx", "nope", true)).rejects.toThrow(/binary I\/O/);
    expect(await vault.readBinary("docs/a.docx")).toEqual(bytes);
  });
});
