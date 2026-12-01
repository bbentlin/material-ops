"use client";

import { useEffect, useState, useTransition } from "react";
import DraggableModal from "./DraggableModal";

const inputClass =
  "w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900 placeholder-gray-400 focus:border-transparent focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:placeholder-gray-500";

type MaterialOption = {
  id: string;
  name: string;
  partNumber: string;
  unit: string;
};

type WarehouseOption = { id: string; name: string; address: string | null };

type LineItem = {
  kind: "catalog" | "new";
  materialId: string;
  newMaterialName: string;
  newMaterialPartNumber: string;
  newMaterialUnit: string;
  quantity: number;
  unitPrice: number | null;
};

const emptyLine = (): LineItem => ({
  kind: "catalog",
  materialId: "",
  newMaterialName: "",
  newMaterialPartNumber: "",
  newMaterialUnit: "pieces",
  quantity: 1,
  unitPrice: null,
});

type ExistingOrder = {
  id: string;
  orderNumber: string;
  supplier: string;
  notes?: string | null;
  expectedDate?: string | null;
  warehouseId?: string | null;
  deliveryLocation?: string | null;
  items: {
    materialId: string | null;
    newMaterialName: string | null;
    newMaterialPartNumber: string | null;
    newMaterialUnit: string | null;
    quantity: number;
    unitPrice: number | null;
  }[];
};

export default function PurchaseOrderModal({
  order,
  onCloseAction,
  onSuccessAction,
}: {
  order?: ExistingOrder | null;
  onCloseAction: () => void;
  onSuccessAction: () => void;
}) {
  const isEdit = !!order;
  const [supplier, setSupplier] = useState(order?.supplier || "");
  const [notes, setNotes] = useState(order?.notes || "");
  const [expectedDate, setExpectedDate] = useState(
    order?.expectedDate ? new Date(order.expectedDate).toISOString().slice(0, 10) : ""
  );
  const [items, setItems] = useState<LineItem[]>(
    order?.items?.map((item) =>
      item.materialId
        ? {
          ...emptyLine(),
          kind: "catalog",
          materialId: item.materialId,
          quantity: item.quantity,
          unitPrice: item.unitPrice ?? null,
        }
      : {
        ...emptyLine(),
        kind: "new",
        newMaterialName: item.newMaterialName ?? "",
        newMaterialPartNumber: item.newMaterialPartNumber ?? "",
        newMaterialUnit: item.newMaterialUnit ?? "pieces",
        quantity: item.quantity,
        unitPrice: item.unitPrice ?? null,
      },
    ) ?? [emptyLine()],
  );
  const [materials, setMaterials] = useState<MaterialOption[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [warehouseId, setWarehouseId] = useState(order?.warehouseId ?? "");
  const [deliveryLocation, setDeliveryLocation] = useState(order?.deliveryLocation ?? "");
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    fetch("/api/materials?all=true")
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        const list = Array.isArray(data) ? data : data.materials || [];
        setMaterials(
          list.map((m: MaterialOption) => ({
            id: m.id,
            name: m.name,
            partNumber: m.partNumber,
            unit: m.unit,
          }))
        );
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch("/api/warehouses")
      .then((response) => (response.ok ? response.json() : []))
      .then(setWarehouses)
      .catch(() => {});
  }, []);

  function addItem() {
    setItems((prev) => [...prev, emptyLine()]);
  }

  function removeItem(idx: number) {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  }

  function updateItem(
    idx: number,
    field: keyof LineItem,
    value: string | number | null
  ) {
    setItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, [field]: value } : item))
    );
  }

  function handleSubmit() {
    startTransition(async () => {
      setError("");

      if (!supplier.trim()) {
        setError("Supplier is required");
        return;
      }

      if (!warehouseId) {
        setError("Select a warehouse");
        return;
      }

      if (items.length === 0) {
        setError("Add at least one line item");
        return;
      }

      for (const item of items) {
        if (item.quantity < 1) {
          setError("Every line needs quantity of at least 1");
          return;
        }

        if (item.kind === "catalog" && !item.materialId) {
          setError("Select a catalog material or choose New Material");
          return;
        }

        if (item.kind === "new") {
          if (!item.newMaterialName.trim()) {
            setError("New material name is required");
            return;
          }
          if (!item.newMaterialPartNumber.trim()) {
            setError("New material part number is required");
            return;
          }
          if (!item.newMaterialUnit.trim()) {
            setError("New material unit is required");
            return;
          }
        }
      }

      const payload = {
        supplier: supplier.trim(),
        warehouseId,
        deliveryLocation: deliveryLocation.trim() || null,
        notes: notes.trim() || null,
        expectedDate: expectedDate || null,
        items: items.map((item) =>
          item.kind === "catalog"
            ? {
              kind: "catalog" as const,
              materialId: item.materialId,
              quantity: item.quantity,
              ...(item.unitPrice != null ? { unitPrice: item.unitPrice } : {}),
              }
            : {
            kind: "new" as const,
            newMaterialName: item.newMaterialName.trim(),
            newMaterialPartNumber: item.newMaterialPartNumber.trim(),
            newMaterialUnit: item.newMaterialUnit.trim(),
            quantity: item.quantity,
            ...(item.unitPrice != null ? { unitPrice: item.unitPrice } : {}),
            },
        ),
      };

      const url = isEdit
        ? `/api/purchase-orders/${order!.id}`
        : "/api/purchase-orders";

      const res = await fetch(url, {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        onSuccessAction();
      } else {
        const data = await res.json();
        setError(data.error || "Failed to save purchase order");
      }
    });
  }

  const totalQty = items.reduce((s, i) => s + (i.quantity || 0), 0);
  const totalCost = items.reduce(
    (s, i) => s + (i.quantity || 0) * (i.unitPrice || 0),
    0
  );

  return (
    <DraggableModal onCloseAction={onCloseAction} labelledBy="purchase-order-title">
      <form action={handleSubmit} className="flex flex-col gap-4 p-4 sm:p-6">
        <h2 id="purchase-order-title" className="mb-1 text-lg font-bold text-gray-900 dark:text-gray-100">
          {isEdit ? `Edit ${order!.orderNumber}` : "📋 New Purchase Order"}
        </h2>

        <div className="flex flex-col gap-1">
          <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
            Supplier <span className="text-red-500">*</span>
          </label>
          <input
            placeholder="e.g. Acme Industrial Supply"
            className={inputClass}
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            required
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Expected Delivery
            </label>
            <input
              type="date"
              className={inputClass}
              value={expectedDate}
              onChange={(e) => setExpectedDate(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Notes
            </label>
            <input
              placeholder="Optional notes"
              className={inputClass}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>

        <label className="flex flex-col gap-1 text-sm">
          Warehouse
          <select
            className={inputClass}
            value={warehouseId}
            onChange={(event) => setWarehouseId(event.target.value)}
            required
          >
            <option value="">Select warehouse...</option>
            {warehouses.map((warehouse) => (
              <option key={warehouse.id} value={warehouse.id}>
                {warehouse.name}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          Delivery location
          <input
            className={inputClass}
            value={deliveryLocation}
            onChange={(event) => setDeliveryLocation(event.target.value)}
            maxLength={500}
            placeholder="Dock, room, or receiving area"
          />
        </label>

        {/* Line Items */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Line Items <span className="text-red-500">*</span>
            </label>
            <button
              type="button"
              onClick={addItem}
              className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              + Add Item
            </button>
          </div>

          <div className="flex flex-col gap-3 sm:max-h-60 sm:overflow-y-auto">
            {items.map((item, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-700 dark:bg-gray-800"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <select
                    className={inputClass}
                    value={item.kind}
                    onChange={(event) => {
                      const kind = event.target.value as "catalog" | "new";
                      setItems((previous) =>
                        previous.map((line, lineIndex) =>
                          lineIndex === idx
                            ? { ...emptyLine(), kind, quantity: line.quantity, unitPrice: line.unitPrice }
                            : line,
                        ),
                      );
                    }}
                  >
                    <option value="catalog">Existing Material</option>
                    <option value="new">New Material</option>
                  </select>

                  {item.kind === "catalog" ? (
                    <select
                      className={inputClass}
                      value={item.materialId}
                      onChange={(event) => updateItem(idx, "materialId", event.target.value)}
                      required
                    >
                      <option value="">Select material...</option>
                      {materials.map((material) => (
                        <option key={material.id} value={material.id}>
                          {material.partNumber} - {material.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className={inputClass}
                      value={item.newMaterialName}
                      onChange={(event) => updateItem(idx, "newMaterialName", event.target.value)}
                      placeholder="New material name"
                      required
                    />
                  )}
                </div>

                {item.kind === "new" && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      className={inputClass}
                      value={item.newMaterialPartNumber}
                      onChange={(event) =>
                        updateItem(idx, "newMaterialPartNumber", event.target.value)
                      }
                      placeholder="Part number"
                      required
                    />
                    <input
                      className={inputClass}
                      value={item.newMaterialUnit}
                      onChange={(event) =>
                        updateItem(idx, "newMaterialUnit", event.target.value)
                      }
                      placeholder="Unit"
                      required
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={1}
                    className={inputClass}
                    value={item.quantity}
                    onChange={(event) =>
                      updateItem(idx, "quantity", Math.max(1, Number(event.target.value)))
                    }
                    required
                  />
                  <input
                    type="number"
                    min={0}
                    step={0.01}
                    className={inputClass}
                    value={item.unitPrice ?? ""}
                    onChange={(event) =>
                      updateItem(
                        idx,
                        "unitPrice",
                        event.target.value ? Number(event.target.value) : null,
                      )
                    }
                    placeholder="Unit price"
                  />
                </div>

                {items.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    className="self-end text-lg leading-none text-red-500"
                    title="Remove item"
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Totals row */}
          <div className="flex flex-col gap-1 px-1 text-xs text-gray-500 dark:text-gray-400 sm:flex-row sm:justify-between">
            <span>
              {items.length} line item{items.length !== 1 ? "s" : ""} · {totalQty}{" "}
              total units
            </span>
            {totalCost > 0 && <span>Est. ${totalCost.toFixed(2)}</span>}
          </div>
        </div>

        {error && (
          <div className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-700 dark:border-red-900/40 dark:bg-red-900/20 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex gap-2 pt-2">
          <button
            type="button"
            onClick={onCloseAction}
            className="flex-1 rounded border border-gray-300 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isPending}
            className="flex-1 rounded bg-blue-600 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {isPending ? "Saving..." : isEdit ? "Update Order" : "Create Order"}
          </button>
        </div>
      </form>
    </DraggableModal>
  );
}