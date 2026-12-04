import { describe, expect, it, vi } from "vitest";
import {
  type DisposableCustody,
  disposableCustody,
} from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SecretAppServices } from "./appServices";
import { RootKeys } from "./custody";
import { ProtectedSecrets } from "./protected";
import { openSecretHome } from "./recoveryHome";
import { SecretRequests } from "./requests";
import { SecretVault } from "./vault";

// Intent: an app service that keeps two hidden values under one label at the
// same moment, such as two MCP sign-ins for one server, keeps both: each gets
// its own reference and neither write replaces the other's value
// (docs/secrets.md, "App services").
const LABEL = "Notes sign-in";
const FIRST = "invented-notes-refresh-first";
const SECOND = "invented-notes-refresh-second";

async function services() {
  const dir = scratchDir("secrets-app-services-");
  const custody = disposableCustody();
  const backend = await ProtectedSecrets.open({
    dir,
    custody,
    initialize: true,
    environment: () => ({}),
    authentication: { available: async () => true, confirm: async () => true },
  });
  expect(backend.availability).toBe("available");
  const owner = { protected: backend, requests: new SecretRequests(backend) };
  const app = new SecretAppServices({
    options: { changed: () => {} },
    ready: async () => owner,
    now: Date.now,
    owner: () => owner,
    track: () => {},
    offerUse: async () => {},
    deciding: new Map(),
  });
  return { app, backend, dir, custody };
}

/** The value sealed under `ref`, read from the home on disk as recovery reads it. */
async function valueAt(dir: string, custody: DisposableCustody, ref: string) {
  const home = await openSecretHome(dir, custody);
  if (typeof home === "string") throw new Error(home);
  const keys = await RootKeys.open(home.custody, { initialize: false, hasRecords: true });
  if (typeof keys === "string") throw new Error(keys);
  try {
    return (await new SecretVault(home.dir, keys).open(ref))?.value.toString("utf8");
  } finally {
    keys.destroy();
  }
}

describe("an app service's hidden keeps", () => {
  it("gives two keeps that overlap under one label their own references and values", async () => {
    const { app, backend, dir, custody } = await services();
    const refs = await Promise.all([
      app.keepHidden({ label: LABEL, value: Buffer.from(FIRST) }),
      app.keepHidden({ label: LABEL, value: Buffer.from(SECOND) }),
    ]);
    const [first, second] = refs;
    if (!first || !second) throw new Error(`A keep was refused: ${JSON.stringify(refs)}`);
    expect(first).not.toBe(second);
    expect(await valueAt(dir, custody, first)).toBe(FIRST);
    expect(await valueAt(dir, custody, second)).toBe(SECOND);
    const entries = await backend.metadata();
    expect(
      entries.map(({ ref, label, version, discoverable }) => ({
        ref,
        label,
        version,
        discoverable,
      })),
    ).toEqual(
      expect.arrayContaining([
        { ref: first, label: LABEL, version: 1, discoverable: false },
        { ref: second, label: LABEL, version: 1, discoverable: false },
      ]),
    );
    expect(entries).toHaveLength(2);
  });

  it("keeps a reference it handed out from a keep that overlaps before that reference is written", async () => {
    // The Google sign-in's move asks for its reference, records it, then keeps the value under it.
    const { app, dir, custody } = await services();
    const moving = await app.reference(LABEL);
    if (!moving) throw new Error("No reference.");
    const other = await app.keepHidden({ label: LABEL, value: Buffer.from(SECOND) });
    expect(other).toBeDefined();
    expect(other).not.toBe(moving);
    expect(await app.keepHidden({ ref: moving, label: LABEL, value: Buffer.from(FIRST) })).toBe(
      moving,
    );
    expect(await valueAt(dir, custody, moving)).toBe(FIRST);
    expect(await valueAt(dir, custody, other as string)).toBe(SECOND);
    expect(await app.reference(LABEL)).not.toBe(moving);
  });

  it("never replaces a secret the captain adds under the reference it picked before its write", async () => {
    const { app, backend, dir, custody } = await services();
    const captains = "invented-captain-notes-token";
    const read = backend.metadata.bind(backend);
    // The captain's own save lands between the keep's read of the entries and its write.
    vi.spyOn(backend, "metadata").mockImplementationOnce(async () => {
      const before = await read();
      await backend.putSecret("notes-sign-in", LABEL, Buffer.from(captains), {
        discoverable: true,
        expectedVersion: 0,
        expectedRevision: null,
      });
      return before;
    });
    const kept = await app.keepHidden({ label: LABEL, value: Buffer.from(FIRST) });
    expect(kept).toBeDefined();
    expect(kept).not.toBe("notes-sign-in");
    expect(await valueAt(dir, custody, "notes-sign-in")).toBe(captains);
    expect(await valueAt(dir, custody, kept as string)).toBe(FIRST);
    const entries = await read();
    expect(entries.find((entry) => entry.ref === "notes-sign-in")).toMatchObject({
      discoverable: true,
      version: 1,
    });
    expect(entries.find((entry) => entry.ref === kept)).toMatchObject({
      discoverable: false,
      version: 1,
    });
  });
});
