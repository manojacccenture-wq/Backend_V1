import { describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  invalidateUserTenantContextCache,
  invalidateTenantContextCaches,
} from "../src/modules/global/products/services/product.service.js";

/**
 * Creates a lightweight in-memory mock Redis client supporting
 * scanIterator, del, get, and isOpen.
 */
const createMockRedis = (initialKeys = []) => {
  const store = new Map(initialKeys.map((k) => [k, JSON.stringify({ cached: true })]));
  const deletedCalls = [];

  return {
    isOpen: true,
    store,
    deletedCalls,
    async *scanIterator({ MATCH }) {
      const escaped = MATCH.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      const re = new RegExp(`^${escaped}$`);
      const matched = [...store.keys()].filter((k) => re.test(k));
      if (matched.length > 0) yield matched;
    },
    async del(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      deletedCalls.push(list);
      let count = 0;
      for (const k of list) {
        if (store.delete(k)) count++;
      }
      return count;
    },
  };
};

const createMockMembershipModel = (rows = []) => ({
  find(filter) {
    const targetTenantId = filter.tenantId?.toString();
    const matched = rows.filter(
      (r) =>
        r.tenantId?.toString() === targetTenantId &&
        (filter.isActive === undefined || r.isActive === filter.isActive)
    );
    return {
      select() {
        return {
          async lean() {
            return matched;
          },
        };
      },
    };
  },
});

describe("Redis context cache invalidation", () => {
  const userA = new mongoose.Types.ObjectId().toString();
  const userB = new mongoose.Types.ObjectId().toString();
  const otherUser = new mongoose.Types.ObjectId().toString();
  const inactiveUser = new mongoose.Types.ObjectId().toString();
  const tenantA = new mongoose.Types.ObjectId().toString();
  const otherTenant = new mongoose.Types.ObjectId().toString();

  it("invalidateUserTenantContextCache deletes both tenant key and :global key", async () => {
    const redis = createMockRedis([
      `ctx:${userA}:${tenantA}`,
      `ctx:${userA}:global`,
      `ctx:${userA}:${otherTenant}`,
      `ctx:${otherUser}:global`,
    ]);

    const count = await invalidateUserTenantContextCache(userA, tenantA, {
      redisClient: redis,
    });

    assert.equal(count, 2);
    assert.equal(redis.store.has(`ctx:${userA}:${tenantA}`), false);
    assert.equal(redis.store.has(`ctx:${userA}:global`), false);
    // Unrelated tenant & unrelated user remain intact
    assert.equal(redis.store.has(`ctx:${userA}:${otherTenant}`), true);
    assert.equal(redis.store.has(`ctx:${otherUser}:global`), true);
  });

  it("invalidateUserTenantContextCache deduplicates when tenantId is null or 'global'", async () => {
    const redis = createMockRedis([`ctx:${userA}:global`, `ctx:${otherUser}:global`]);

    const countNull = await invalidateUserTenantContextCache(userA, null, {
      redisClient: redis,
    });
    assert.equal(countNull, 1);
    assert.deepEqual(redis.deletedCalls[0], [`ctx:${userA}:global`]);
    assert.equal(redis.store.has(`ctx:${otherUser}:global`), true);

    const countGlobal = await invalidateUserTenantContextCache(userA, "global", {
      redisClient: redis,
    });
    assert.equal(countGlobal, 1);
    assert.deepEqual(redis.deletedCalls[1], [`ctx:${userA}:global`]);
  });

  it("invalidateUserTenantContextCache returns 0 safely when Redis is closed or userId missing", async () => {
    const closedRedis = { isOpen: false, del() { throw new Error("should not call"); } };
    assert.equal(
      await invalidateUserTenantContextCache(userA, tenantA, { redisClient: closedRedis }),
      0
    );
    const openRedis = createMockRedis([`ctx:${otherUser}:global`]);
    assert.equal(
      await invalidateUserTenantContextCache("", tenantA, { redisClient: openRedis }),
      0
    );
    assert.equal(openRedis.store.size, 1);
  });

  it("invalidateTenantContextCaches deletes tenant keys and :global keys of active members only", async () => {
    const redis = createMockRedis([
      `ctx:${userA}:${tenantA}`,
      `ctx:${userA}:global`,
      `ctx:${userB}:${tenantA}`,
      `ctx:${userB}:global`,
      `ctx:${inactiveUser}:global`,
      `ctx:${otherUser}:${otherTenant}`,
      `ctx:${otherUser}:global`,
    ]);

    const MembershipModel = createMockMembershipModel([
      { tenantId: tenantA, userId: userA, isActive: true },
      { tenantId: tenantA, userId: userB, isActive: true },
      { tenantId: tenantA, userId: inactiveUser, isActive: false },
      { tenantId: otherTenant, userId: otherUser, isActive: true },
    ]);

    const count = await invalidateTenantContextCaches(tenantA, {
      redisClient: redis,
      MembershipModel,
    });

    assert.equal(count, 4);
    assert.equal(redis.store.has(`ctx:${userA}:${tenantA}`), false);
    assert.equal(redis.store.has(`ctx:${userA}:global`), false);
    assert.equal(redis.store.has(`ctx:${userB}:${tenantA}`), false);
    assert.equal(redis.store.has(`ctx:${userB}:global`), false);
    // Inactive member and unrelated tenant/user caches remain untouched
    assert.equal(redis.store.has(`ctx:${inactiveUser}:global`), true);
    assert.equal(redis.store.has(`ctx:${otherUser}:${otherTenant}`), true);
    assert.equal(redis.store.has(`ctx:${otherUser}:global`), true);
  });

  it("invalidateTenantContextCaches still clears tenant-specific keys if member lookup fails", async () => {
    const redis = createMockRedis([
      `ctx:${userA}:${tenantA}`,
      `ctx:${otherUser}:${otherTenant}`,
    ]);
    const brokenMembership = {
      find() {
        throw new Error("DB not initialized");
      },
    };

    const count = await invalidateTenantContextCaches(tenantA, {
      redisClient: redis,
      MembershipModel: brokenMembership,
    });

    assert.equal(count, 1);
    assert.equal(redis.store.has(`ctx:${userA}:${tenantA}`), false);
    assert.equal(redis.store.has(`ctx:${otherUser}:${otherTenant}`), true);
  });

  it("invalidateTenantContextCaches preserves Super Admin global cache unrelated to the tenant", async () => {
    const superAdminId = new mongoose.Types.ObjectId().toString();
    const redis = createMockRedis([
      `ctx:${superAdminId}:global`,
      `ctx:${userA}:${tenantA}`,
      `ctx:${userA}:global`,
    ]);
    const MembershipModel = createMockMembershipModel([
      { tenantId: null, userId: superAdminId, isActive: true },
      { tenantId: tenantA, userId: userA, isActive: true },
    ]);

    const count = await invalidateTenantContextCaches(tenantA, {
      redisClient: redis,
      MembershipModel,
    });

    assert.equal(count, 2);
    assert.equal(redis.store.has(`ctx:${superAdminId}:global`), true);
    assert.equal(redis.store.has(`ctx:${userA}:${tenantA}`), false);
    assert.equal(redis.store.has(`ctx:${userA}:global`), false);
  });
});
