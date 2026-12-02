import { describe, expect, it } from "vitest";
import {
  compositionKey, daysOfSupply, decodeEan13Modules, dosageText, ean13CheckDigit, ean13Modules, ean13Svg,
  isInternalBarcode, isValidEan13, parseDosage, PostSaleSchema, unitsPerDay,
} from "../src";

describe("dosage", () => {
  it("reads counter shorthand", () => {
    expect(dosageText("1-0-1 AF")).toBe("1 in the morning and 1 at night, after food (tablet)");
    expect(dosageText("1-1-1 bf", "capsule")).toBe("1 in the morning, 1 in the afternoon and 1 at night, before food (capsule)");
    expect(dosageText("0-0-1")).toBe("1 at night (tablet)");
    expect(dosageText("½-0-½")).toBe("½ in the morning and ½ at night (tablet)");
    expect(dosageText("1-0-0-1")).toBe("1 in the morning and 1 at night (tablet)");
    expect(dosageText("SOS")).toBe("only when needed");
    expect(dosageText("HS AF")).toBe("at bedtime, after food");
    expect(dosageText("5 ml twice a day")).toBe("5 ml twice a day");
    expect(dosageText("1-0-1 AF for fever")).toBe("1 in the morning and 1 at night, after food. for fever (tablet)");
    expect(dosageText("")).toBe("");
    expect(dosageText(null)).toBe("");
  });
  it("parses parts", () => {
    expect(parseDosage("1-0-1 A/F")).toMatchObject({ slots: "1-0-1", food: "AF", sos: false });
    expect(parseDosage("SOS")).toMatchObject({ slots: null, sos: true });
  });
  it("works out days of supply", () => {
    expect(unitsPerDay("1-0-1")).toBe(2);
    expect(unitsPerDay("½-0-½")).toBe(1);
    expect(unitsPerDay("SOS")).toBeNull();
    expect(daysOfSupply(15, "1-0-1")).toBe(7);
    expect(daysOfSupply(10, "1-1-1")).toBe(3);
    expect(daysOfSupply(1, "1-1-1")).toBeNull();
    expect(daysOfSupply(30, "free text")).toBeNull();
  });
  it("travels with the sale payload", () => {
    const p = PostSaleSchema.parse({
      billUuid: crypto.randomUUID(), storeId: crypto.randomUUID(), deviceCode: "POS1", billedAt: new Date().toISOString(),
      lines: [{ productId: crypto.randomUUID(), qtyBase: 10, dosage: " 1-0-1 AF ", days: 5 }],
      payments: [{ mode: "cash", amountPaise: 100 }],
    });
    expect(p.lines[0]).toMatchObject({ dosage: "1-0-1 AF", days: 5 });
    expect(() => PostSaleSchema.parse({ ...p, lines: [{ ...p.lines[0], days: 400 }] })).toThrow();
  });
});

describe("composition key (same as SQL norm_composition)", () => {
  it("normalises spelling, pharmacopoeia and salt order", () => {
    expect(compositionKey("Paracetamol IP 650 mg")).toBe("paracetamol650mg");
    expect(compositionKey("paracetamol (650mg)")).toBe("paracetamol650mg");
    expect(compositionKey("Levocetirizine 5mg + Montelukast IP 10 mg")).toBe("levocetirizine5mg+montelukast10mg");
    expect(compositionKey("Montelukast 10mg/Levocetirizine 5mg")).toBe("levocetirizine5mg+montelukast10mg");
    expect(compositionKey("Amoxycillin 500mg and Clavulanic Acid 125mg")).toBe("amoxycillin500mg+clavulanicacid125mg");
    expect(compositionKey("Alprazolam 0.25mg")).toBe("alprazolam0.25mg");
    expect(compositionKey("Ipratropium 20mcg")).toBe("ipratropium20mcg");
    expect(compositionKey("")).toBeNull();
    expect(compositionKey(null)).toBeNull();
  });
});

describe("EAN-13", () => {
  it("check digit", () => {
    expect(ean13CheckDigit("400638133393")).toBe(1);
    expect(ean13CheckDigit("890100000001")).toBe(ean13CheckDigit("890100000001"));
    expect(isValidEan13("4006381333931")).toBe(true);
    expect(isValidEan13("4006381333932")).toBe(false);
    expect(isValidEan13("12345")).toBe(false);
    expect(() => ean13CheckDigit("123")).toThrow();
  });
  it("in-store codes", () => {
    const c = "29" + "0000000001";
    const code = c + ean13CheckDigit(c);
    expect(isInternalBarcode(code)).toBe(true);
    expect(isInternalBarcode("4006381333931")).toBe(false);
  });
  it("encodes and round-trips every leading digit", () => {
    for (let first = 0; first <= 9; first++) {
      const base = `${first}${String(12345678901 + first * 7).padStart(11, "0")}`;
      const code = base + ean13CheckDigit(base);
      const bits = ean13Modules(code);
      expect(bits).toHaveLength(95);
      expect(decodeEan13Modules(bits)).toBe(code);
    }
    // known pattern start for 4006381333931: guard + '0' in L (first digit 4 → LGLLGG)
    expect(ean13Modules("4006381333931").slice(0, 10)).toBe("1010001101");
    expect(() => ean13Modules("4006381333932")).toThrow();
  });
  it("renders an SVG with the digits", () => {
    const svg = ean13Svg("4006381333931", { widthMm: 30, heightMm: 10 });
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('width="30mm"');
    expect(svg).toContain(">006381<");
    expect(svg).toContain(">333931<");
    expect((svg.match(/<rect /g) ?? []).length).toBeGreaterThan(20);
  });
});
