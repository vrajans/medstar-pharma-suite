// Sprint 7.1 counter helpers: dosage codes, composition keys for substitutes, EAN-13 barcodes.

// ───────────────────────── dosage ─────────────────────────
// Counter shorthand: "1-0-1" = morning-afternoon-night, optional "AF"/"BF" (after/before food), "SOS", "HS" (bedtime).
// Halves are written "½" or "0.5". Free text is kept as typed.
export const DOSE_PRESETS = ["1-0-1", "1-0-0", "0-0-1", "1-1-1", "0-1-0", "1-1-1-1", "SOS", "HS"] as const;
export const FOOD_PRESETS = ["AF", "BF"] as const;
export const DAYS_PRESETS = [3, 5, 7, 10, 15, 30] as const;

const SLOT_NAMES: Record<number, string[]> = {
  3: ["morning", "afternoon", "night"],
  4: ["morning", "afternoon", "evening", "night"],
};

function qtyWord(v: string): string | null {
  const n = v.replace("½", ".5").replace(/^\.5$/, "0.5");
  if (!/^\d+(\.\d+)?$/.test(n)) return null;
  const x = Number(n);
  if (x === 0) return "";
  if (x === 0.5) return "½";
  if (Number.isInteger(x * 2) && x % 1 !== 0) return `${Math.floor(x)}½`;
  return String(x);
}

export interface DosageParts { slots: string | null; food: "AF" | "BF" | null; sos: boolean; hs: boolean; rest: string }

export function parseDosage(code: string): DosageParts {
  let rest = code.trim().replace(/\s+/g, " ");
  const take = (re: RegExp) => { const m = rest.match(re); if (m) rest = rest.replace(re, " ").trim(); return m; };
  const food = take(/\b(AF|BF|A\/F|B\/F)\b/i);
  const sos = !!take(/\bSOS\b/i);
  const hs = !!take(/\bHS\b/i);
  const slots = take(/(?:^|\s)((?:\d+(?:\.\d+)?|½)(?:-(?:\d+(?:\.\d+)?|½)){2,3})(?=\s|$)/);
  return {
    slots: slots?.[1] ?? null,
    food: food ? ((food[1] ?? "").toUpperCase().startsWith("A") ? "AF" : "BF") : null,
    sos, hs, rest: rest.replace(/\s+/g, " ").trim(),
  };
}

/** "1-0-1 AF" → "1 in the morning and 1 at night, after food". Unknown text is returned as typed. */
export function dosageText(code: string | null | undefined, unit = "tablet"): string {
  if (!code || !code.trim()) return "";
  const p = parseDosage(code);
  const parts: string[] = [];
  if (p.slots) {
    const vals = p.slots.split("-");
    const names = SLOT_NAMES[vals.length] ?? SLOT_NAMES[3]!;
    const said: string[] = [];
    vals.forEach((v, i) => {
      const w = qtyWord(v);
      if (w && names[i]) said.push(`${w} ${names[i] === "night" ? "at night" : `in the ${names[i]}`}`);
    });
    if (said.length) parts.push(said.length === 1 ? said[0]! : `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}`);
  }
  if (p.hs) parts.push("at bedtime");
  if (p.sos) parts.push("only when needed");
  let s = parts.join(", ");
  if (p.food) s += `${s ? ", " : ""}${p.food === "AF" ? "after food" : "before food"}`;
  if (p.rest) s += `${s ? ". " : ""}${p.rest}`;
  if (!s) return code.trim();
  return unit && p.slots ? `${s} (${unit})` : s;
}

/** Units per day for a slot code ("1-0-1" → 2, "½-0-½" → 1); null for SOS or free text. */
export function unitsPerDay(code: string | null | undefined): number | null {
  if (!code) return null;
  const p = parseDosage(code);
  if (!p.slots || p.sos) return null;
  return p.slots.split("-").reduce((a, v) => a + Number(v.replace("½", "0.5")), 0);
}

/** Days a quantity lasts at this dose (rounded down), e.g. 15 tablets at 1-0-1 → 7. */
export function daysOfSupply(qtyBase: number, code: string | null | undefined): number | null {
  const u = unitsPerDay(code);
  if (!u) return null;
  const d = Math.floor(qtyBase / u);
  return d >= 1 && d <= 365 ? d : null;
}

// ───────────────────────── substitutes ─────────────────────────
/** Same key as the SQL norm_composition(): lowercase, drop IP/BP/USP and punctuation, sort the salts. */
export function compositionKey(composition: string | null | undefined): string | null {
  if (!composition) return null;
  const parts = composition
    .split(/\s*[+,&/]\s*|\s+and\s+/)
    .map((part) => part.toLowerCase().replace(/\b(ip|bp|usp|i\.p\.|b\.p\.)(\s|$)/g, " ").replace(/[^a-z0-9.%]/g, ""))
    .filter((x) => x !== "");
  if (!parts.length) return null;
  return parts.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join("+");
}

// ───────────────────────── EAN-13 ─────────────────────────
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) throw new Error("EAN-13 needs 12 digits before the check digit");
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 1 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
}

/** In-store codes use GS1's restricted-circulation prefix 20–29 (we issue 29…). */
export function isInternalBarcode(code: string): boolean {
  return isValidEan13(code) && code.startsWith("29");
}

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** 95-module bit string (1 = bar) for a valid EAN-13. */
export function ean13Modules(code: string): string {
  if (!isValidEan13(code)) throw new Error(`Not a valid EAN-13: ${code}`);
  const par = PARITY[Number(code[0])]!;
  let bits = "101";
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === "L" ? L : G)[Number(code[i])];
  bits += "01010";
  for (let i = 7; i <= 12; i++) bits += R[Number(code[i])];
  return bits + "101";
}

/** Decodes a 95-module string back to the 13 digits (used by tests to prove the encoder round-trips). */
export function decodeEan13Modules(bits: string): string {
  if (bits.length !== 95 || !bits.startsWith("101") || !bits.endsWith("101") || bits.slice(45, 50) !== "01010") throw new Error("Bad EAN-13 frame");
  let par = "", digits = "";
  for (let i = 0; i < 6; i++) {
    const w = bits.slice(3 + i * 7, 10 + i * 7);
    const l = L.indexOf(w), g = G.indexOf(w);
    if (l >= 0) { par += "L"; digits += l; } else if (g >= 0) { par += "G"; digits += g; } else throw new Error("Bad left digit");
  }
  for (let i = 0; i < 6; i++) {
    const r = R.indexOf(bits.slice(50 + i * 7, 57 + i * 7));
    if (r < 0) throw new Error("Bad right digit");
    digits += r;
  }
  const first = PARITY.indexOf(par);
  if (first < 0) throw new Error("Bad parity");
  return first + digits;
}

/** SVG barcode with human-readable digits underneath. Width and bar height in mm (uniform scale, so text is not stretched). */
export function ean13Svg(code: string, opts: { widthMm?: number; heightMm?: number } = {}): string {
  const bits = ean13Modules(code);
  const quiet = 9; // white modules each side; enough for counter scanners on a small shelf label
  const total = 95 + quiet * 2;
  const widthMm = opts.widthMm ?? 30;
  const mod = widthMm / total; // mm per module
  const barH = (opts.heightMm ?? 10) / mod;
  const font = 8; // modules ≈ 7 digits fit in a 42-module half
  const guard = (i: number) => i < 3 || (i >= 45 && i < 50) || i >= 92;
  let rects = "";
  for (let i = 0; i < 95; i++) {
    if (bits[i] !== "1") continue;
    let j = i;
    while (j + 1 < 95 && bits[j + 1] === "1" && guard(j + 1) === guard(i)) j++;
    rects += `<rect x="${quiet + i}" y="0" width="${j - i + 1}" height="${(guard(i) ? barH + font / 2 : barH).toFixed(2)}"/>`;
    i = j;
  }
  const y = (barH + font).toFixed(2);
  const t = (x: number, s: string) => `<text x="${x}" y="${y}" font-size="${font}" text-anchor="middle">${s}</text>`;
  const text = t(quiet - 4, code.charAt(0)) + t(quiet + 24, code.slice(1, 7)) + t(quiet + 71, code.slice(7));
  const h = barH + font + 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm}mm" height="${(h * mod).toFixed(2)}mm" viewBox="0 0 ${total} ${h.toFixed(2)}" font-family="monospace"><g fill="#000">${rects}</g><g fill="#000">${text}</g></svg>`;
}
