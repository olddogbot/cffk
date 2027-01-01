import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { normalizeOrderEmail } from "@/lib/local-orders";
import { closePendingOrder } from "@/server/order/service";

/**
 * Buyer-initiated cancellation of an unpaid order.
 *
 * Ownership mirrors order querying: a signed-in buyer may cancel their own
 * account order, and a guest may cancel with the order number plus the
 * checkout email. Anything else is reported as not found so order existence
 * is not leaked. Only PENDING/UNPAID orders can be cancelled; the actual
 * close (including stock and coupon release) reuses closePendingOrder,
 * whose conditional update also guards against a payment landing mid-cancel.
 */
export async function cancelBuyerOrder(
  database: D1Database,
  input: { orderNo: string; ownerUserId: string | null; email?: string },
): Promise<{ orderNo: string; status: "CLOSED" }> {
  const orderNo = input.orderNo.trim();
  if (!orderNo) appError("ORDER_NOT_FOUND");

  const db = createDrizzleDb(database);
  const [record] = await db.select({
    id: order.id,
    ownerUserId: order.ownerUserId,
    contactType: order.contactType,
    contactEmailNormalized: order.contactEmailNormalized,
    status: order.status,
    paymentStatus: order.paymentStatus,
  }).from(order).where(eq(order.orderNo, orderNo)).limit(1);
  if (!record) appError("ORDER_NOT_FOUND");

  const normalizedEmail = normalizeOrderEmail(input.email ?? "");
  const isAccountOwner = Boolean(input.ownerUserId) && record.ownerUserId === input.ownerUserId;
  const isGuestOwner = record.ownerUserId === null
    && record.contactType === "EMAIL"
    && Boolean(normalizedEmail)
    && record.contactEmailNormalized === normalizedEmail;
  if (!isAccountOwner && !isGuestOwner) appError("ORDER_NOT_FOUND");

  if (record.status !== "PENDING" || record.paymentStatus !== "UNPAID") {
    appError("ORDER_CANNOT_CLOSE");
  }

  const result = await closePendingOrder(database, record.id, {
    eventType: "BUYER_CANCEL",
    message: "买家主动取消订单，库存与优惠券已释放",
  });
  if (!result.closed) appError("ORDER_CANNOT_CLOSE");

  return { orderNo, status: "CLOSED" };
}
