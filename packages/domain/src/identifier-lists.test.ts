import { describe, expect, it } from "vitest";
import {
  compareCollateralCodes,
  splitIdentifierList,
  unquoteStoredText,
} from "./identifier-lists.js";

describe("splitIdentifierList", () => {
  it.each([
    ["608tri, 6080b", ["608tri", "6080b"]],
    ["a;b/c&d|e", ["a", "b", "c", "d", "e"]],
    ["a, A , a", ["a"]],
    ["code-1, N/A", ["code-1"]],
    ["N/A", []],
    ["", []],
  ])("splits %j", (cell, expected) => {
    expect(splitIdentifierList(cell)).toEqual(expected);
  });
});

describe("unquoteStoredText", () => {
  it.each([
    ['"ag68th"', "ag68th"],
    [' "ag68th" ', "ag68th"],
    ["ag68th", "ag68th"],
    ['"', '"'],
    ['"a" "b"', '"a" "b"'],
    ["", ""],
  ])("reads %j as %j", (stored, expected) => {
    expect(unquoteStoredText(stored)).toBe(expected);
  });
});

describe("compareCollateralCodes", () => {
  it.each([
    {
      name: "equal sets in any order",
      stated: "agnorthb, agdalwor",
      linked: ["agdalwor", "agnorthb"],
      statedNotLinked: [],
      linkedNotStated: [],
    },
    {
      name: "a stated code with no linked property",
      stated: "agdalwor, agextra",
      linked: ["agdalwor"],
      statedNotLinked: ["agextra"],
      linkedNotStated: [],
    },
    {
      name: "a linked property the statement omits",
      stated: "agdalwor",
      linked: ["agdalwor", "agnorthb"],
      statedNotLinked: [],
      linkedNotStated: ["agnorthb"],
    },
    {
      name: "an empty statement",
      stated: "",
      linked: ["agdalwor"],
      statedNotLinked: [],
      linkedNotStated: ["agdalwor"],
    },
    {
      name: "placeholder text on both sides",
      stated: "N/A",
      linked: ["none", "agdalwor"],
      statedNotLinked: [],
      linkedNotStated: ["agdalwor"],
    },
    {
      name: "duplicates, case, dashes and stored JSON quotes",
      stated: "AG-Dalwor, agdalwor, agnorthb",
      linked: ['"agdalwor"', "AGNORTHB", "agnorthb"],
      statedNotLinked: [],
      linkedNotStated: [],
    },
    {
      name: "a linked property listing two codes",
      stated: "b2, a1",
      linked: ["a1/b2", "c3"],
      statedNotLinked: [],
      linkedNotStated: ["c3"],
    },
  ])("$name", ({ stated, linked, statedNotLinked, linkedNotStated }) => {
    expect(compareCollateralCodes(stated, linked)).toEqual({ statedNotLinked, linkedNotStated });
  });

  it("sorts each side so the result does not depend on source order", () => {
    expect(compareCollateralCodes("zz, mm, aa", []).statedNotLinked).toEqual(["aa", "mm", "zz"]);
  });
});
