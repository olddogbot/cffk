import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, test } from "bun:test";
import { cancelBuyerOrder } from "../../server/order/cancel";
import { captureRejectionCode } from "../helpers/assertions.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

type OrderSeed = {
  orderNo: string;
  ownerUserId?: string | null;
  email?: string | null;
  status?: string;
  paymentStatus?: string;
};

function seedOrder(sqlite: ReturnType<typeof createTestDatabase>["sqlite"], seed: OrderSeed) {
  const now = Date.now();
  sqlite.query(
    "INSERT INTO `order` (orderNo, ownerUserId, productNameSnapshot, unitPrice, quantity, amount, contactType, contactValue, contactEmailNormalized, paymentProvider, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (?, ?, 'Test product', 100, 1, 100, 'EMAIL', ?, ?, 'HASHPAY', 'CARD_AUTO', ?, ?, 'NOT_DELIVERED', ?, ?)",
  ).run(
    seed.orderNo,
    seed.ownerUserId ?? null,
    seed.email ?? null,
    seed.email ?? null,
    seed.status ?? "PENDING",
    seed.paymentStatus ?? "UNPAID",
    now,
    now,
  );
}

function orderStatus(sqlite: ReturnType<typeof createTestDatabase>["sqlite"], orderNo: string) {
  return (sqlite.query("SELECT status FROM `order` WHERE orderNo = ?").get(orderNo) as { status: string }).status;
}

describe("buyer order cancellation", () => {
  test("guest cancels a pending order with order number and checkout email", async () => {
    const { database, sqlite, close } = createTestDatabase();
    try {
      seedOrder(sqlite, { orderNo: "ORD-GUEST-1", email: "buyer@example.com" });
      const result = await cancelBuyerOrder(database, {
        orderNo: "ORD-GUEST-1",
        ownerUserId: null,
        email: " Buyer@Example.com ",
      });
      assert.deepEqual(result, { orderNo: "ORD-GUEST-1", status: "CLOSED" });
      assert.equal(orderStatus(sqlite, "ORD-GUEST-1"), "CLOSED");
    } finally {
      close();
    }
  });

  test("account owner cancels their own pending order without email", async () => {
    const { database, sqlite, close } = createTestDatabase();
    try {
      sqlite.query("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('user-1', 'Buyer', 'owner@example.com', 1, ?, ?)").run(Date.now(), Date.now());
      seedOrder(sqlite, { orderNo: "ORD-ACCOUNT-1", ownerUserId: "user-1", email: "owner@example.com" });
      const result = await cancelBuyerOrder(database, {
        orderNo: "ORD-ACCOUNT-1",
        ownerUserId: "user-1",
      });
      assert.equal(result.status, "CLOSED");
      assert.equal(orderStatus(sqlite, "ORD-ACCOUNT-1"), "CLOSED");
    } finally {
      close();
    }
  });

  test("rejects wrong email, other account, and missing orders as not found", async () => {
    const { database, sqlite, close } = createTestDatabase();
    try {
      seedOrder(sqlite, { orderNo: "ORD-GUEST-2", email: "buyer@example.com" });
      assert.equal(
        await captureRejectionCode(() => cancelBuyerOrder(database, {
          orderNo: "ORD-GUEST-2",
          ownerUserId: null,
          email: "other@example.com",
        })),
        "ORDER_NOT_FOUND",
      );
      assert.equal(
        await captureRejectionCode(() => cancelBuyerOrder(database, {
          orderNo: "ORD-MISSING",
          ownerUserId: null,
          email: "buyer@example.com",
        })),
        "ORDER_NOT_FOUND",
      );
      assert.equal(orderStatus(sqlite, "ORD-GUEST-2"), "PENDING");
    } finally {
      close();
    }
  });

  test("rejects paid and already closed orders", async () => {
    const { database, sqlite, close } = createTestDatabase();
    try {
      seedOrder(sqlite, { orderNo: "ORD-PAID-1", email: "buyer@example.com", status: "PAID", paymentStatus: "PAID" });
      seedOrder(sqlite, { orderNo: "ORD-CLOSED-1", email: "buyer@example.com", status: "CLOSED" });
      for (const orderNo of ["ORD-PAID-1", "ORD-CLOSED-1"]) {
        assert.equal(
          await captureRejectionCode(() => cancelBuyerOrder(database, {
            orderNo,
            ownerUserId: null,
            email: "buyer@example.com",
          })),
          "ORDER_CANNOT_CLOSE",
        );
      }
      assert.equal(orderStatus(sqlite, "ORD-PAID-1"), "PAID");
    } finally {
      close();
    }
  });
});
