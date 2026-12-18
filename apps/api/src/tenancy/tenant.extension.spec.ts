import { describe, expect, it } from "vitest";
import {
  CrossTenantAccessError,
  TenantContextMissingError,
  UnscopedOperationError,
  enforceTenantScope,
} from "./tenant.extension";

const ORG = "org-1";

describe("enforceTenantScope", () => {
  it("passes global models through untouched (even without a tenant context)", () => {
    const args = { where: { id: "u1" } };
    const out = enforceTenantScope({
      model: "User",
      operation: "findUnique",
      args,
      organizationId: undefined,
    });
    expect(out).toBe(args);
  });

  it("throws when a tenant-scoped model has no organization in scope", () => {
    expect(() =>
      enforceTenantScope({
        model: "ApiKey",
        operation: "findMany",
        args: {},
        organizationId: undefined,
      }),
    ).toThrow(TenantContextMissingError);
  });

  it("injects organizationId into the where filter on reads", () => {
    const out = enforceTenantScope({
      model: "ApiKey",
      operation: "findMany",
      args: { where: { status: "ACTIVE" } },
      organizationId: ORG,
    }) as { where: Record<string, unknown> };
    expect(out.where.organizationId).toBe(ORG);
    expect(out.where.status).toBe("ACTIVE");
  });

  it("appends deletedAt: null for soft-deletable models on reads", () => {
    const out = enforceTenantScope({
      model: "ApiKey",
      operation: "findMany",
      args: {},
      organizationId: ORG,
    }) as { where: Record<string, unknown> };
    expect(out.where.organizationId).toBe(ORG);
    expect(out.where.deletedAt).toBeNull();
  });

  it("does not append deletedAt for non-soft-delete models", () => {
    const out = enforceTenantScope({
      model: "Invitation",
      operation: "findMany",
      args: {},
      organizationId: ORG,
    }) as { where: Record<string, unknown> };
    expect(out.where.organizationId).toBe(ORG);
    expect("deletedAt" in out.where).toBe(false);
  });

  it("stamps organizationId onto created rows", () => {
    const out = enforceTenantScope({
      model: "Invitation",
      operation: "create",
      args: { data: { email: "a@b.co" } },
      organizationId: ORG,
    }) as { data: Record<string, unknown> };
    expect(out.data.organizationId).toBe(ORG);
  });

  it("stamps each row of a createMany", () => {
    const out = enforceTenantScope({
      model: "Invitation",
      operation: "createMany",
      args: { data: [{ email: "a@b.co" }, { email: "c@d.co" }] },
      organizationId: ORG,
    }) as { data: Array<Record<string, unknown>> };
    expect(out.data.every((row) => row.organizationId === ORG)).toBe(true);
  });

  it("rejects a create carrying a foreign organizationId", () => {
    expect(() =>
      enforceTenantScope({
        model: "ApiKey",
        operation: "create",
        args: { data: { organizationId: "other-org", name: "k" } },
        organizationId: ORG,
      }),
    ).toThrow(CrossTenantAccessError);
  });

  it("rejects a read filtered by a foreign organizationId", () => {
    expect(() =>
      enforceTenantScope({
        model: "ApiKey",
        operation: "findMany",
        args: { where: { organizationId: "other-org" } },
        organizationId: ORG,
      }),
    ).toThrow(CrossTenantAccessError);
  });

  it("refuses by-unique-id operations that cannot carry a tenant filter", () => {
    for (const operation of ["findUnique", "update", "delete", "upsert"]) {
      expect(() =>
        enforceTenantScope({
          model: "ApiKey",
          operation,
          args: { where: { id: "k1" } },
          organizationId: ORG,
        }),
      ).toThrow(UnscopedOperationError);
    }
  });

  it("is deny-by-default: refuses any operation not on the allowlist", () => {
    for (const operation of [
      "findUniqueOrThrow",
      "updateManyRaw",
      "aggregateRaw",
      "somethingNew",
    ]) {
      expect(() =>
        enforceTenantScope({ model: "Customer", operation, args: {}, organizationId: ORG }),
      ).toThrow(UnscopedOperationError);
    }
  });

  it("allows and scopes every allowlisted operation", () => {
    for (const operation of [
      "findFirst",
      "findFirstOrThrow",
      "findMany",
      "count",
      "aggregate",
      "groupBy",
      "updateMany",
      "updateManyAndReturn",
      "deleteMany",
    ]) {
      const out = enforceTenantScope({
        model: "Call",
        operation,
        args: { where: {}, data: {} },
        organizationId: ORG,
      }) as { where: Record<string, unknown> };
      expect(out.where.organizationId).toBe(ORG);
    }
  });

  it("rejects moving rows to another tenant via organizationId in updateMany data", () => {
    for (const organizationId of ["other-org", ORG]) {
      expect(() =>
        enforceTenantScope({
          model: "Customer",
          operation: "updateMany",
          args: { where: { id: "c1" }, data: { organizationId } },
          organizationId: ORG,
        }),
      ).toThrow(CrossTenantAccessError);
    }
    expect(() =>
      enforceTenantScope({
        model: "Customer",
        operation: "updateManyAndReturn",
        args: { where: { id: "c1" }, data: { organization: { connect: { id: "other-org" } } } },
        organizationId: ORG,
      }),
    ).toThrow(CrossTenantAccessError);
  });

  it("still allows an ordinary updateMany", () => {
    const out = enforceTenantScope({
      model: "Customer",
      operation: "updateMany",
      args: { where: { id: "c1" }, data: { name: "A" } },
      organizationId: ORG,
    }) as { where: Record<string, unknown>; data: Record<string, unknown> };
    expect(out.where).toMatchObject({ id: "c1", organizationId: ORG, deletedAt: null });
    expect(out.data).toEqual({ name: "A" });
  });
});
