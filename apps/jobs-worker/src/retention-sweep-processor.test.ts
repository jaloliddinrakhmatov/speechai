import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LocalFsStorageProvider, resolveStorageKey } from "@ovozai/integrations";
import type { PrismaClient } from "@ovozai/database";
import type { StorageProvider } from "@ovozai/integrations";
import { processRetentionSweepJob } from "./retention-sweep-processor";

const NOW = new Date("2026-10-22T00:00:00.000Z");

function makeStorage(): StorageProvider {
  return {
    name: "mock",
    put: vi.fn().mockResolvedValue(undefined),
    getUrl: vi.fn().mockResolvedValue(null),
    delete: vi.fn().mockResolvedValue(undefined),
  };
}

describe("processRetentionSweepJob", () => {
  it("purges recordings + transcripts older than the policy and clears keys", async () => {
    const storage = makeStorage();
    const callFindMany = vi
      .fn()
      // recordings query
      .mockResolvedValueOnce([
        { id: "call-1", recordingObjectKey: "org/o1/calls/call-1/rec.opus" },
        { id: "call-2", recordingObjectKey: "org/o1/calls/call-2/rec.opus" },
      ])
      // transcripts query
      .mockResolvedValueOnce([{ id: "call-1" }, { id: "call-2" }]);
    const callUpdateMany = vi.fn().mockResolvedValue({ count: 2 });
    const transcriptFindMany = vi.fn().mockResolvedValue([{ id: "t-1" }, { id: "t-2" }]);
    const transcriptTurnDeleteMany = vi.fn().mockResolvedValue({ count: 9 });
    const transcriptDeleteMany = vi.fn().mockResolvedValue({ count: 2 });

    const prisma = {
      organization: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ recordingRetentionDays: 30, transcriptRetentionDays: 90 }),
      },
      call: { findMany: callFindMany, updateMany: callUpdateMany },
      transcript: { findMany: transcriptFindMany, deleteMany: transcriptDeleteMany },
      transcriptTurn: { deleteMany: transcriptTurnDeleteMany },
      callAnalysis: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    } as unknown as PrismaClient;

    const result = await processRetentionSweepJob(
      { prisma, storage, now: NOW },
      { organizationId: "o1" },
    );

    expect(storage.delete).toHaveBeenCalledTimes(2);
    expect(callUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["call-1", "call-2"] }, organizationId: "o1" },
      data: { recordingObjectKey: null },
    });
    expect(result.deletedRecordings).toBe(2);
    expect(result.deletedTranscripts).toBe(2);
    expect(result.deletedTranscriptTurns).toBe(9);
    // cutoffs are now - N days
    expect(result.recordingCutoff).toBe(new Date(NOW.getTime() - 30 * 86_400_000).toISOString());
    expect(result.transcriptCutoff).toBe(new Date(NOW.getTime() - 90 * 86_400_000).toISOString());
  });

  it("keeps the key (and doesn't count) a recording whose storage delete failed", async () => {
    const storage = makeStorage();
    (storage.delete as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("s3 down"));
    const callUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      organization: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ recordingRetentionDays: 30, transcriptRetentionDays: null }),
      },
      call: {
        findMany: vi.fn().mockResolvedValue([
          { id: "call-1", recordingObjectKey: "org/o1/calls/call-1/rec.opus" },
          { id: "call-2", recordingObjectKey: "org/o1/calls/call-2/rec.opus" },
        ]),
        updateMany: callUpdateMany,
      },
    } as unknown as PrismaClient;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await processRetentionSweepJob(
      { prisma, storage, now: NOW },
      { organizationId: "o1" },
    );
    errorSpy.mockRestore();

    expect(result.deletedRecordings).toBe(1);
    expect(callUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["call-1"] }, organizationId: "o1" },
      data: { recordingObjectKey: null },
    });
  });

  it("does nothing when the org has no retention policy", async () => {
    const storage = makeStorage();
    const callFindMany = vi.fn();
    const prisma = {
      organization: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ recordingRetentionDays: null, transcriptRetentionDays: null }),
      },
      call: { findMany: callFindMany, updateMany: vi.fn() },
      transcript: { findMany: vi.fn(), deleteMany: vi.fn() },
      transcriptTurn: { deleteMany: vi.fn() },
      callAnalysis: { deleteMany: vi.fn() },
    } as unknown as PrismaClient;

    const result = await processRetentionSweepJob(
      { prisma, storage, now: NOW },
      { organizationId: "o1" },
    );

    expect(callFindMany).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(result).toEqual({
      organizationId: "o1",
      recordingCutoff: null,
      transcriptCutoff: null,
      deletedRecordings: 0,
      deletedTranscripts: 0,
      deletedTranscriptTurns: 0,
    });
  });
});

describe("LocalFsStorageProvider path safety", () => {
  it("rejects keys that escape the base directory", () => {
    for (const key of ["../etc/passwd", "org/../../x", "/etc/passwd", "", "a\0b", "."]) {
      expect(() => resolveStorageKey("/srv/storage", key), key).toThrow();
    }
    expect(resolveStorageKey("/srv/storage", "org/o1/calls/c1/rec.txt")).toBe(
      "/srv/storage/org/o1/calls/c1/rec.txt",
    );
  });

  it("refuses traversal on put/delete/getUrl but works for normal keys", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ovozai-storage-test-"));
    try {
      const storage = new LocalFsStorageProvider(join(dir, "base"));
      await storage.put("org/o1/rec.txt", new TextEncoder().encode("hi"));
      expect(await readFile(join(dir, "base", "org/o1/rec.txt"), "utf8")).toBe("hi");
      await expect(storage.put("../escape.txt", new Uint8Array([1]))).rejects.toThrow(/escapes/);
      await expect(storage.delete("../../etc/hosts")).rejects.toThrow(/escapes/);
      await expect(storage.getUrl("../x")).rejects.toThrow(/escapes/);
      await storage.delete("org/o1/rec.txt");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
