/** ~250 vendors across categories, some tied to third-party PM firms (incident-cluster seeds use that). */
import type { Rng } from "../lib.ts";
import { MARKETS, VENDOR_WORDS } from "./names.ts";
import type { Vendor, VendorCategory } from "./types.ts";

const CATS: [VendorCategory, number, string[]][] = [
  ["Utilities", 14, ["Electric Cooperative", "Gas & Water", "Power & Light", "Utility Services"]],
  ["R&M", 34, ["Facility Services", "Building Repair", "Maintenance Co.", "Property Services, LLC"]],
  ["HVAC", 20, ["Mechanical, Inc.", "HVAC Co.", "Climate Systems, LLC"]],
  ["Roofing", 10, ["Roofing Co.", "Roofing, LLC"]],
  ["Janitorial", 16, ["Janitorial", "Cleaning Group", "Custodial Services, LLC"]],
  ["Landscaping", 16, ["Landscapes", "Grounds Care", "Outdoor Services"]],
  ["Snow Removal", 8, ["Snow & Ice, LLC", "Plowing Co."]],
  ["Security", 14, ["Patrol Services", "Security Group", "Guard Co."]],
  ["Elevator", 8, ["Elevator Co.", "Lift Services, Inc."]],
  ["Insurance", 8, ["Insurance Brokers, Inc.", "Risk Partners", "Property Insurance Co."]],
  ["Legal", 8, ["Law Group, LLP", "& Associates, PLLC"]],
  ["Professional Services", 12, ["Advisory, LLC", "Appraisal Group", "Environmental Consultants"]],
  ["General Contractor", 20, ["Builders, Inc.", "Construction Co.", "Contracting, LLC"]],
  ["Architect", 6, ["Architects, PLLC", "Design Studio"]],
  ["Paving", 8, ["Paving Co.", "Asphalt Services"]],
  ["Fire & Life Safety", 10, ["Fire Protection, Inc.", "Life Safety Systems"]],
  ["Marketing", 6, ["Marketing Co.", "Promotions"]],
  ["Office Supply", 4, ["Office Supply", "Courier"]],
  ["Tax Authority", 1, ["County Tax Collector (various)"]],
  ["Pest Control", 6, ["Pest Solutions", "Exterminating Co."]],
];

export function buildVendors(r: Rng): Vendor[] {
  const out: Vendor[] = [];
  const used = new Set<string>();
  let n = 1;
  for (const [cat, count, sufs] of CATS) {
    for (let i = 0; i < count; i++) {
      let name = "";
      if (cat === "Tax Authority") name = sufs[0]!;
      else do name = `${r.pick(VENDOR_WORDS)} ${r.pick(sufs)}`; while (used.has(name));
      used.add(name);
      const mk = r.shuffle(MARKETS.map((m) => m.code)).slice(0, r.int(2, 8)).sort();
      const pm = ["R&M", "HVAC", "Janitorial", "Landscaping"].includes(cat) && r.chance(0.25) ? r.pick(["PMF-LKS", "PMF-SRM", "PMF-CCR"]) : null;
      out.push({ id: `V-${String(n++).padStart(4, "0")}`, name, category: cat, tax_id: `${r.int(10, 99)}-${r.int(1000000, 9999999)}`, pm_firm_id: pm, markets: cat === "Tax Authority" || cat === "Insurance" || cat === "Legal" ? MARKETS.map((m) => m.code) : mk });
    }
  }
  return out;
}
