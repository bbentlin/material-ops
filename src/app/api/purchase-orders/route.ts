import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";
import { NextRequest, NextResponse } from "next/server";
import { createPurchaseOrderSchema } from "@/lib/validations";
import { broadcastChange } from "@/lib/realtime";
import { validatePurchaseOrderItems } from "@/lib/purchase-orders";

export async function GET(req: NextRequest) {
  const { error } = await requireAuth("VIEWER");
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "15", 10)));
  const search = searchParams.get("search") || "";
  const status = searchParams.get("status") || "";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const where: any = {};

  if (search) {
    where.OR = [
      { orderNumber: { contains: search, mode: "insensitive" } },
      { supplier: {contains: search, mode: "insensitive" } },
      { notes: { contains: search, mode: "insensitive" } },
    ];
  }

  if (status) {
    where.status = status;
  }

  const [orders, total] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where,
      include: {
        createdBy: { select: { id: true, name: true, email: true } },
        approvedBy: { select: { id: true, name: true } },
        items: {
          include: {
            material: { select: { id: true, name: true, partNumber: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.purchaseOrder.count({ where }),
  ]);

  return NextResponse.json({ orders, total, page, limit });
}

export async function POST(req: NextRequest) {
  const { user, error } = await requireAuth("OPERATOR");
  if (error) return error;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createPurchaseOrderSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0].message },
      { status: 400 },
    );
  }

  const { supplier, warehouseId, deliveryLocation, notes, expectedDate, items } =
    parsed.data;

  const warehouse = await prisma.warehouse.findUnique({
    where: { id: warehouseId },
    select: { id: true },
  });
  if (!warehouse) {
    return NextResponse.json({ error: "Warehouse not found" }, { status: 400 });
  }

  const itemError = await validatePurchaseOrderItems(items);
  if (itemError) {
    return NextResponse.json({ error: itemError }, { status: 400 });
  }

  const datePrefix = `PO-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
  const countToday = await prisma.purchaseOrder.count({
    where: { orderNumber: { startsWith: datePrefix } },
  });
  const orderNumber = `${datePrefix}-${String(countToday + 1).padStart(3, "0")}`;

  try {
    const order = await prisma.purchaseOrder.create({
      data: {
        orderNumber,
        supplier,
        warehouseId,
        deliveryLocation: deliveryLocation || null,
        notes: notes || null,
        expectedDate: expectedDate ? new Date(`${expectedDate}T00:00:00.000Z`) : null,
        totalItems: items.reduce((sum, item) => sum + item.quantity, 0),
        createdById: user!.id,
        items: {
          create: items.map((item) =>
            item.kind === "catalog"
              ? {
                  materialId: item.materialId,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice ?? null,
                }
              : {
                  materialId: null,
                  newMaterialName: item.newMaterialName,
                  newMaterialPartNumber: item.newMaterialPartNumber,
                  newMaterialUnit: item.newMaterialUnit,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice ?? null,
                },
          ),
        },
      },
      include: {
        warehouse: { select: { id: true, name: true, address: true } },
        createdBy: { select: { id: true, name: true, email: true } },
        approvedBy: { select: { id: true, name: true } },
        items: {
          include: {
            material: {
              select: {
                id: true,
                name: true,
                partNumber: true,
                unit: true,
              },
            },
          },
        },
      },
    });

    await logAudit({
      action: "CREATE_PO",
      entity: "PURCHASE_ORDER",
      entityId: order.id,
      userId: user!.id,
      details: JSON.stringify({
        orderNumber,
        supplier,
        itemCount: items.length,
        totalItems: order.totalItems,
      }),
    });

    await broadcastChange("purchase-orders");
    return NextResponse.json(order, { status: 201 });
  } catch (cause) {
    const isUniqueConflict =
      typeof cause === "object" &&
      cause !== null &&
      "code" in cause &&
      cause.code === "P2002";

    return NextResponse.json(
      { error: isUniqueConflict ? "Order number conflict; please retry" : "Failed to create purchase order" },
      { status: isUniqueConflict ? 409 : 500 },
    );
  }
}