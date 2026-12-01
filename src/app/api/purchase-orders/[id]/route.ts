import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";
import { NextRequest, NextResponse } from "next/server";
import { broadcastChange } from "@/lib/realtime";
import { sendPurchaseOrderStatusAlert } from "@/lib/notifications";
import { updatePurchaseOrderSchema } from "@/lib/validations";
import { validatePurchaseOrderItems } from "@/lib/purchase-orders";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { error } = await requireAuth("VIEWER");
  if (error) return error;

  const { id } = await params;

  const order = await prisma.purchaseOrder.findUnique({
    where: { id },
    include: {
      warehouse: { select: { id: true, name: true, address: true } },
      createdBy: { select: { id: true, name: true, email: true } },
      approvedBy: { select: { id: true, name: true } },
      items: {
        include: {
          material: {
            select: { id: true, name: true, partNumber: true, unit: true, quantity: true },
          },
        },
      },
    },
  });

  if (!order) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(order);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireAuth("OPERATOR");
  if (error) return error;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = updatePurchaseOrderSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0].message },
      { status: 400 },
    );
  }

  const body = parsed.data;
  const { id } = await params;
  const existing = await prisma.purchaseOrder.findUnique({ where: { id } });

  if (!existing) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const validTransitions: Record<string, string[]> = {
    DRAFT: ["SUBMITTED", "CANCELLED"],
    SUBMITTED: ["APPROVED", "CANCELLED"],
    APPROVED: ["CANCELLED"],
    RECEIVED: [],
    CANCELLED: [],
  };

  if (body.status && !validTransitions[existing.status]?.includes(body.status)) {
    return NextResponse.json(
      { error: `Cannot transition from ${existing.status} to ${body.status}` },
      { status: 400 },
    );
  }

  if (body.status === "APPROVED" && user!.role !== "ADMIN") {
    return NextResponse.json({ error: "Only admins can approve orders" }, { status: 403 });
  }

  const isEditingDetails = 
    body.supplier !== undefined ||
    body.warehouseId !== undefined ||
    body.deliveryLocation !== undefined ||
    body.notes !== undefined ||
    body.expectedDate !== undefined ||
    body.items !== undefined;

    if (isEditingDetails && existing.status !== "DRAFT") {
      return NextResponse.json(
        { error: "Only DRAFT orders can be edited" },
        { status: 400 },
      );
    }

    if (body.warehouseId) {
      const warehouse = await prisma.warehouse.findUnique({
        where: { id: body.warehouseId },
        select: { id: true },
      });
      if (!warehouse) {
        return NextResponse.json({ error: "Warehouse not found" }, { status: 400 });
      }
    }

    if (body.items) {
      const itemError = await validatePurchaseOrderItems(body.items);
      if (itemError) {
        return NextResponse.json({ error: itemError }, { status: 400 });
      }
    }

    const updateData = {
      ...(body.status ? { status: body.status } : {}),
      ...(body.supplier !== undefined ? { supplier: body.supplier} : {}),
      ...(body.warehouseId !== undefined ? { warehouseId: body.warehouseId } : {}),
      ...(body.deliveryLocation !== undefined
        ? { deliveryLocation: body.deliveryLocation || null }
        : {}),
      ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
      ...(body.expectedDate !== undefined
        ? {
          expectedDate: body.expectedDate
            ? new Date(`${body.expectedDate}T00:00:00.000Z`)
            : null,
        }
      : {}),
      ...(body.status === "APPROVED" ? { approvedById: user!.id } : {}),
      ...(body.items
        ? {
            totalItems: body.items.reduce(
              (sum, item) => sum + item.quantity,
              0,
            ),
          }
        : {}),
    };

    try {
      const updated = await prisma.$transaction(async(tx) => {
        if (body.items) {
          await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: id } });
          await tx.purchaseOrderItem.createMany({
            data: body.items.map((item) => 
              item.kind === "catalog"
                ? {
                  purchaseOrderId: id,
                  materialId: item.materialId,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice ?? null,
                  }
                : {
                  purchaseOrderId: id,
                  materialId: null,
                  newMaterialName: item.newMaterialName,
                  newMaterialPartNumber: item.newMaterialPartNumber,
                  newMaterialUnit: item.newMaterialUnit,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice ?? null,
                },
            ),
          });
        }

        return tx.purchaseOrder.update({
          where: { id },
          data: updateData,
          include: {
            warehouse: { select: { id: true, name: true, address: true } },
            createdBy: { select: { id: true, name: true, email: true } },
            approvedBy: { select: { id: true, name: true } },
            items: {
              include: {
                material: {
                  select: { id: true, name: true, partNumber: true, unit: true },
                },
              },
            },
          },
        });
      });

      await logAudit({
        action: body.status ? `PO_${body.status}` : "UPDATE_PO",
        entity: "PURCHASE_ORDER",
        entityId: id,
        userId: user!.id,
        details: JSON.stringify({
          orderNumber: updated.orderNumber,
          ...(body.status ? { from: existing.status, to: body.status } : {}),
        }),
      });

      if (body.status && body.status !== existing.status) {
        await sendPurchaseOrderStatusAlert({
          orderId: updated.id,
          orderNumber: updated.orderNumber,
          supplier: updated.supplier,
          previousStatus: existing.status,
          newStatus: updated.status,
          actorName: user!.name,
        });
      }

      await broadcastChange("purchase-orders");
      return NextResponse.json(updated);
    } catch {
      return NextResponse.json({ error: "Failed to update purchase order" }, { status: 500 });
    }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { user, error } = await requireAuth("ADMIN");
  if (error) return error;

  const { id } = await params;

  const existing = await prisma.purchaseOrder.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (existing.status === "RECEIVED") {
    return NextResponse.json(
      { error: "Cannot delete a received order"},
      { status: 400 }
    );
  }

  await prisma.purchaseOrder.delete({ where: { id } });

  logAudit({
    action: "DELETE_PO",
    entity: "PURCHSE_ORDER",
    entityId: id,
    details: JSON.stringify({ orderNumber: existing.orderNumber, supplier: existing.supplier }),
    userId: user!.id,
  });

  await broadcastChange("purchase-orders");

  return NextResponse.json({ success: true });
}