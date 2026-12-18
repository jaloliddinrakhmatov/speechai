import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigService } from "@nestjs/config";
import type { JwtService } from "@nestjs/jwt";
import type { PrismaService } from "../prisma/prisma.service";
import type { RedisService } from "../redis/redis.service";
import { TokenService } from "./token.service";
import { buildRefreshToken, parseRefreshToken, sha256Hex } from "./crypto.util";

function future(): Date {
  return new Date(Date.now() + 60_000);
}

describe("TokenService", () => {
  const sessionCreate = vi.fn();
  const sessionFindUnique = vi.fn();
  const sessionUpdate = vi.fn();
  const sessionUpdateMany = vi.fn();
  const membershipFindFirst = vi.fn();
  const denySession = vi.fn();

  const prisma = {
    base: {
      session: {
        create: sessionCreate,
        findUnique: sessionFindUnique,
        update: sessionUpdate,
        updateMany: sessionUpdateMany,
      },
      membership: { findFirst: membershipFindFirst },
    },
  } as unknown as PrismaService;

  const jwt = { signAsync: vi.fn().mockResolvedValue("access.jwt.token") } as unknown as JwtService;
  const config = { get: vi.fn().mockReturnValue(undefined) } as unknown as ConfigService;
  const redis = { denySession } as unknown as RedisService;

  const service = new TokenService(jwt, config, prisma, redis);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("createSession persists a session and returns a session-bound refresh token", async () => {
    sessionCreate.mockResolvedValue({});
    const issued = await service.createSession({
      userId: "u1",
      organizationId: "org1",
      role: "OWNER",
    });

    expect(sessionCreate).toHaveBeenCalledTimes(1);
    const data = sessionCreate.mock.calls[0]![0].data as { id: string; tokenHash: string };
    expect(parseRefreshToken(issued.refreshToken)?.sessionId).toBe(data.id);
    expect(issued.accessToken).toBe("access.jwt.token");
    expect(issued.organizationId).toBe("org1");
  });

  it("rotateSession rejects a malformed token", async () => {
    await expect(service.rotateSession("garbage")).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("rotateSession rejects an unknown session", async () => {
    sessionFindUnique.mockResolvedValue(null);
    const { token } = buildRefreshToken("missing");
    await expect(service.rotateSession(token)).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("rotateSession rotates a valid token and re-resolves the live role", async () => {
    const { token, tokenHash } = buildRefreshToken("sess-1");
    sessionFindUnique.mockResolvedValue({
      id: "sess-1",
      userId: "u1",
      organizationId: "org1",
      tokenHash,
      status: "ACTIVE",
      expiresAt: future(),
    });
    membershipFindFirst.mockResolvedValue({ role: "ADMIN" });
    sessionUpdateMany.mockResolvedValue({ count: 1 });

    const issued = await service.rotateSession(token);
    // Rotation is a compare-and-swap on the presented hash.
    expect(sessionUpdateMany).toHaveBeenCalledTimes(1);
    const cas = sessionUpdateMany.mock.calls[0]![0] as {
      where: { id: string; tokenHash: string; status: string };
      data: { tokenHash: string; organizationId: string | null };
    };
    expect(cas.where).toMatchObject({ id: "sess-1", tokenHash, status: "ACTIVE" });
    expect(cas.data.tokenHash).toBe(sha256Hex(parseRefreshToken(issued.refreshToken)!.secret));
    expect(cas.data.organizationId).toBe("org1");
    // The live role lookup only counts memberships of live organizations.
    expect(membershipFindFirst.mock.calls[0]![0].where.organization).toEqual({
      deletedAt: null,
      status: "ACTIVE",
    });
    expect(issued.role).toBe("ADMIN");
    expect(issued.refreshToken).not.toBe(token);
    expect(sha256Hex(parseRefreshToken(issued.refreshToken)!.secret)).not.toBe(tokenHash);
  });

  it("rotateSession detects reuse of a rotated token and revokes the session", async () => {
    const { token } = buildRefreshToken("sess-2");
    sessionFindUnique.mockResolvedValue({
      id: "sess-2",
      userId: "u1",
      organizationId: "org1",
      tokenHash: sha256Hex("a-different-secret"),
      status: "ACTIVE",
      expiresAt: future(),
    });
    sessionUpdateMany.mockResolvedValue({ count: 1 });

    await expect(service.rotateSession(token)).rejects.toMatchObject({ code: "invalid_token" });
    expect(sessionUpdateMany).toHaveBeenCalledTimes(1);
    expect(sessionUpdateMany.mock.calls[0]![0].data.status).toBe("REVOKED");
    expect(denySession).toHaveBeenCalledWith("sess-2", expect.any(Number));
  });

  it("rotateSession demotes to orgless when the membership is gone", async () => {
    const { token, tokenHash } = buildRefreshToken("sess-3");
    sessionFindUnique.mockResolvedValue({
      id: "sess-3",
      userId: "u1",
      organizationId: "org1",
      tokenHash,
      status: "ACTIVE",
      expiresAt: future(),
    });
    membershipFindFirst.mockResolvedValue(null);
    sessionUpdateMany.mockResolvedValue({ count: 1 });

    const issued = await service.rotateSession(token);
    expect(issued.organizationId).toBeNull();
    expect(issued.role).toBeNull();
  });

  it("rotateSession treats a lost compare-and-swap (concurrent use) as reuse and revokes", async () => {
    const { token, tokenHash } = buildRefreshToken("sess-4");
    // Both concurrent requests read the same, still-current hash…
    sessionFindUnique.mockResolvedValue({
      id: "sess-4",
      userId: "u1",
      organizationId: "org1",
      tokenHash,
      status: "ACTIVE",
      expiresAt: future(),
    });
    membershipFindFirst.mockResolvedValue({ role: "OWNER" });
    // …but only the first swap matches; the second finds the hash already rotated.
    sessionUpdateMany
      .mockResolvedValueOnce({ count: 1 }) // winner's CAS
      .mockResolvedValueOnce({ count: 0 }) // loser's CAS
      .mockResolvedValueOnce({ count: 1 }); // loser's revoke

    const [first, second] = await Promise.allSettled([
      service.rotateSession(token),
      service.rotateSession(token),
    ]);
    const outcomes = [first, second].map((r) => r.status).sort();
    expect(outcomes).toEqual(["fulfilled", "rejected"]);
    const rejected = [first, second].find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "invalid_token" });
    expect(sessionUpdateMany.mock.calls[2]![0]).toMatchObject({
      where: { id: "sess-4", status: "ACTIVE" },
      data: { status: "REVOKED" },
    });
    expect(denySession).toHaveBeenCalledWith("sess-4", expect.any(Number));
    expect(sessionUpdate).not.toHaveBeenCalled();
  });

  it("issueForSession still rotates via update (switch-org / invite accept)", async () => {
    sessionUpdate.mockResolvedValue({});
    const issued = await service.issueForSession("sess-5", "u1", "org2", "MEMBER");
    expect(sessionUpdate).toHaveBeenCalledTimes(1);
    expect(sessionUpdate.mock.calls[0]![0].data.organizationId).toBe("org2");
    expect(parseRefreshToken(issued.refreshToken)?.sessionId).toBe("sess-5");
  });
});
