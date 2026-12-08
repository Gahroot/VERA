import { describe, expect, it } from "vitest";
import { sourceWebUrl } from "./source-web-url.js";

describe("sourceWebUrl", () => {
  it.each([
    ["https://acme.monday.com/boards/1/pulses/2", "https://acme.monday.com/boards/1/pulses/2"],
    [
      "https://contoso.sharepoint.com/sites/Deals/Shared%20Documents/a.pdf",
      "https://contoso.sharepoint.com/sites/Deals/Shared%20Documents/a.pdf",
    ],
    [
      "https://agency.sharepoint.us/sites/x/doc.xlsx",
      "https://agency.sharepoint.us/sites/x/doc.xlsx",
    ],
    ["https://ACME.Monday.com/boards/1", "https://acme.monday.com/boards/1"],
  ])("accepts allowlisted source page %s", (input, expected) => {
    expect(sourceWebUrl(input)).toBe(expected);
  });

  it.each([
    ["javascript scheme", "javascript:alert(1)"],
    ["plain http", "http://acme.monday.com/boards/1"],
    ["userinfo", "https://user:pass@acme.monday.com/boards/1"],
    ["username only", "https://user@acme.monday.com/boards/1"],
    ["lookalike suffix host", "https://monday.com.evil.io/boards/1"],
    ["lookalike prefix host", "https://evilmonday.com/boards/1"],
    ["bare apex", "https://monday.com/boards/1"],
    ["unrelated host", "https://example.com/x"],
    ["explicit port", "https://acme.monday.com:8443/boards/1"],
    ["fragment", "https://acme.monday.com/boards/1#x"],
    ["leading whitespace", " https://acme.monday.com/boards/1"],
    ["control character", "https://acme.monday.com/boards/1\u0000"],
    ["backslash", "https://acme.monday.com\\@evil.io/"],
    ["data url", "data:text/html,hi"],
    ["relative", "/boards/1"],
    ["empty", ""],
    ["oversized", `https://acme.monday.com/${"a".repeat(2_100)}`],
  ])("rejects %s", (_label, input) => {
    expect(sourceWebUrl(input)).toBeNull();
  });

  it.each([null, undefined, 42, {}])("rejects non-string %p", (input) => {
    expect(sourceWebUrl(input)).toBeNull();
  });
});
