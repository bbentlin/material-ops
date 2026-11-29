import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/permissions";
import { broadcastChange } from "@/lib/realtime";
import { NextResponse } from "next/server";
import { sendPurchaseOrderStatusAlert } from "@/lib/notifications";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireAuth("OPERATOR");
  if (error) return error;

  const { id } = await params;

  const result = await prisma.$transaction(async (tx) => {
    const order = await tx.purchaseOrder.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!order) return { kind: "missing" as const };
    if (order.status !== "APPROVED") return { kind: "not-approved" as const };
    if (order.items.length === 0) return { kind: "empty" as const };

    const claimed = await tx.purchaseOrder.updateMany({
      where: { id, status: "APPROVED" },
      data: { status: "RECEIVED", receivedAt: new Date() },
    });

    if (claimed.count !== 1) return { kind: "not-approved" as const };

    for (const item of order.items) {
      let materialId = item.materialId;

      if (item.newMaterialName && item.newMaterialPartNumber && item.newMaterialUnit) {
        const material = await tx.material.create({
          data: {
            name: item.newMaterialName,
            partNumber: item.newMaterialPartNumber,
            unit: item.newMaterialUnit,
            quantity: 0,
          },
          select: { id: true },
        });
        materialId = material.id;
      } else if (materialId) {
        const material = await tx.material.findFirst({
          where: { id: materialId, deletedAt: null },
          select: { id: true },
        });
        if (!material) throw new Error("A catalog material is missing or archived");
      } else {
        throw new Error("A PO item is missing its material details");
      }

      await tx.movement.create({
        data: {
          type: "INBOUND",
          quantity: item.quantity,
          note: `Received from PO ${order.orderNumber}`,
          materialId,
          userId: user!.id,
        },
      });

      await tx.material.update({
        where: { id: materialId },
        data: { quantity: { increment: item.quantity} },
      });

      await tx.purchaseOrderItem.update({
        where: { id: item.id },
        data: { materialId, receivedQty: item.quantity },
      });
    }

    const updated = await tx.purchaseOrder.findUniqueOrThrow({
      where: { id },
      include: {
        warehouse: { select: { id: true, name: true, address: true } },
        items: {
          include: {
            material: { select: { id: true, name: true, partNumber: true, unit: true } },
          },
        },
        createdBy: { select: { id: true, name: true } },
        approvedBy: { select: { id: true, name: true } },
      },
    });

    return { kind: "received" as const, order, updated };
  });

  if (result.kind === "missing") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (result.kind === "empty") {
    return NextResponse.json({ error: "Cannot receive an order with no items" }, { status: 400 });
  }
  if (result.kind !== "received") {
    return NextResponse.json(
      { error: "Only APPROVED orders can be received" },
      { status: 409 },
    );
  }

  await sendPurchaseOrderStatusAlert({
    orderId: result.updated.id,
    orderNumber: result.updated.orderNumber,
    supplier: result.updated.supplier,
    previousStatus: "APPROVED",
    newStatus: "RECEIVED",
    actorName: user!.name,
  });

  await broadcastChange("purchase-orders");
  await broadcastChange("materials");
  await broadcastChange("movements");

  return NextResponse.json(result.updated);
}