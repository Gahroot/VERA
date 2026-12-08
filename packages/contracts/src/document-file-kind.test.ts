import { describe, expect, it } from "vitest";
import {
  documentFileKind,
  documentPassageFormat,
  documentPassageReadingNote,
} from "./document-file-kind.js";
import { DocumentPassageSchema } from "./query.js";

describe("documentFileKind", () => {
  it("reads specific content types", () => {
    expect(
      documentFileKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ).toBe("spreadsheet");
    expect(documentFileKind("application/pdf; charset=binary")).toBe("pdf");
    expect(documentFileKind("application/msword")).toBe("word");
    expect(documentFileKind("application/vnd.ms-powerpoint")).toBe("presentation");
    expect(documentFileKind("application/vnd.ms-outlook")).toBe("email");
    expect(documentFileKind("text/plain")).toBe("text");
  });

  it("lets a specific content type win over the extension", () => {
    expect(documentFileKind("application/pdf", "Model.xlsx")).toBe("pdf");
  });

  it("defers to the extension for generic or plain-text content types", () => {
    expect(documentFileKind("application/octet-stream", "Budget 2026.XLSM")).toBe("spreadsheet");
    expect(documentFileKind(null, "Loan Agreement.docx")).toBe("word");
    expect(documentFileKind("text/plain", "rent roll.csv")).toBe("spreadsheet");
    expect(documentFileKind("application/zip", "deck.pptx")).toBe("presentation");
  });

  it("is other when nothing names a kind", () => {
    expect(documentFileKind(undefined)).toBe("other");
    expect(documentFileKind("application/octet-stream", "archive.bin")).toBe("other");
    expect(documentFileKind("image/png", "scan.png")).toBe("other");
  });

  it("reads spreadsheets as rows and everything else as prose", () => {
    expect(documentPassageFormat("spreadsheet")).toBe("spreadsheet_rows");
    expect(documentPassageFormat("pdf")).toBe("prose");
  });
});

describe("DocumentPassageSchema file fields", () => {
  const passage = {
    chunk_id: "11111111-1111-4111-8111-111111111111",
    parsed_text_id: "22222222-2222-4222-8222-222222222222",
    source_revision_id: "33333333-3333-4333-8333-333333333333",
    text: "Base Rent\t100\t200",
    text_start: 0,
    text_end: 17,
    quote_sha256: "a".repeat(64),
    score: 1,
  };

  it("accepts a passage without the new fields (old clients)", () => {
    expect(DocumentPassageSchema.safeParse(passage).success).toBe(true);
  });

  it("accepts file kind, format, sheet and folder", () => {
    expect(
      DocumentPassageSchema.safeParse({
        ...passage,
        file_kind: "spreadsheet",
        passage_format: "spreadsheet_rows",
        sheet_name: "Summary",
        folder_path: "Shared Documents/Models",
      }).success,
    ).toBe(true);
  });

  it("rejects unknown kinds and untrimmed sheet names", () => {
    expect(DocumentPassageSchema.safeParse({ ...passage, file_kind: "xlsx" }).success).toBe(false);
    expect(DocumentPassageSchema.safeParse({ ...passage, sheet_name: " S" }).success).toBe(false);
  });
});

describe("documentPassageReadingNote", () => {
  it("labels spreadsheet rows by sheet and refuses loan-document framing", async () => {
    const { documentPassageReadingNote } = await import("./document-file-kind.js");
    const note = documentPassageReadingNote("spreadsheet", "Summary", "Model.xlsx");
    expect(note).toContain('Spreadsheet rows from sheet "Summary" of Model.xlsx');
    expect(note).toContain("not quotable prose");
    expect(note).toContain("never describe them as loan-document");
    expect(documentPassageReadingNote("pdf", undefined, "Note.pdf")).toBe(
      "Prose passage from Note.pdf (pdf); quote it exactly as returned.",
    );
  });

  it("tells a model to cite an unnamed sheet by its position, never an invented name", () => {
    const note = documentPassageReadingNote("spreadsheet", undefined, "Model.xlsx", "Sheet 2 of 5");
    expect(note).toContain('Sheet 2 of 5 (name not stored: cite rows as "Sheet 2 of 5"');
    expect(
      documentPassageReadingNote("spreadsheet", "Summary", "Model.xlsx", "Sheet 2 of 5"),
    ).toContain('sheet "Summary"');
  });
});
