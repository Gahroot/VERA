import type { AccessoryDef } from "../kernel/types";
import { calculator, glasses, headset, magnifier } from "./classic";
import { EXTRAS } from "./extras";
import { HATS } from "./hats";
import { PROPS } from "./props";

/** Every accessory, in lab order. */
export const ACCESSORIES: AccessoryDef[] = [glasses, magnifier, calculator, headset, ...HATS, ...PROPS, ...EXTRAS];
export const ACCESSORY_BY_ID = new Map(ACCESSORIES.map((d) => [d.id, d]));
