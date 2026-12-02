"use client";
import { dosageText, ean13Svg, formatDateIN, formatINR, isValidEan13 } from "@medstar/core";
import { escapeHtml as esc, printHtml, type PrintLayout } from "./print";

export interface DosageLabel { patient?: string; product: string; dosage: string; days?: number; baseUnitLabel?: string; storeName: string; storePhone?: string; billNo?: string; date: Date }

/** Dosage stickers for medicine strips/bottles (50×25 mm): patient, medicine, dose in words, days, shop. */
export function dosageLabelsHtml(labels: DosageLabel[]): string {
  return labels.map((l) => {
    const words = dosageText(l.dosage, (l.baseUnitLabel ?? "").toLowerCase() || "tablet");
    return `<div class="lab">
      <div class="row"><span class="b">${esc(l.patient || "")}</span><span>${esc(formatDateIN(new Date(l.date.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10)))}</span></div>
      <div class="b big">${esc(l.product)}</div>
      <div><span class="b">${esc(l.dosage)}</span>${words && words !== l.dosage ? ` · ${esc(words)}` : ""}${l.days ? ` · ${l.days} day${l.days > 1 ? "s" : ""}` : ""}</div>
      <div class="row"><span>${esc(l.storeName)}${l.storePhone ? ` · ${esc(l.storePhone)}` : ""}</span><span>${esc(l.billNo ?? "")}</span></div>
    </div>`;
  }).join("");
}

export function printDosageLabels(labels: DosageLabel[]) {
  if (labels.length) printHtml("Dosage labels", dosageLabelsHtml(labels), "label-50x25");
}

export interface ShelfLabel { storeName: string; product: string; barcode: string | null; batchNo?: string; expiry?: string; packMrpPaise?: number; packLabel?: string; rack?: string | null }

/** Shelf / strip price labels with an EAN-13 barcode. */
export function shelfLabelsHtml(labels: ShelfLabel[], size: "50x25" | "38x25"): string {
  const w = size === "50x25" ? 46 : 34;
  return labels.map((l) => `<div class="lab">
      <div class="row"><span>${esc(l.storeName)}</span>${l.rack ? `<span>Rack ${esc(l.rack)}</span>` : ""}</div>
      <div class="b big">${esc(l.product)}</div>
      <div class="row">${l.batchNo ? `<span>B:${esc(l.batchNo)}${l.expiry ? ` E:${esc(l.expiry.slice(5, 7))}/${esc(l.expiry.slice(2, 4))}` : ""}</span>` : "<span></span>"}
        ${l.packMrpPaise ? `<span class="b">MRP ${esc(formatINR(l.packMrpPaise))}${l.packLabel ? `/${esc(l.packLabel)}` : ""}</span>` : ""}</div>
      ${l.barcode && isValidEan13(l.barcode) ? ean13Svg(l.barcode, { widthMm: w, heightMm: size === "50x25" ? 8 : 7 }) : l.barcode ? `<div class="c">${esc(l.barcode)}</div>` : ""}
    </div>`).join("");
}

export function printShelfLabels(labels: ShelfLabel[], size: "50x25" | "38x25") {
  if (labels.length) printHtml("Shelf labels", shelfLabelsHtml(labels, size), `label-${size}` as PrintLayout);
}
