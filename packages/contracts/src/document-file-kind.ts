import { z } from "zod";

/**
 * What kind of file a document is, so a reader (or a model) never treats spreadsheet cells as
 * prose. Derived deterministically from the stored content type, then the file name's extension
 * when the content type is missing or generic.
 */
export const DocumentFileKindSchema = z.enum([
  "spreadsheet",
  "pdf",
  "word",
  "presentation",
  "email",
  "text",
  "other",
]);
export type DocumentFileKind = z.infer<typeof DocumentFileKindSchema>;

/** How a passage's text is to be read: quotable prose, or rows and cells of a sheet. */
export const DocumentPassageFormatSchema = z.enum(["prose", "spreadsheet_rows"]);
export type DocumentPassageFormat = z.infer<typeof DocumentPassageFormatSchema>;

const CONTENT_TYPE_KINDS: ReadonlyArray<readonly [string, DocumentFileKind]> = [
  ["application/pdf", "pdf"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "spreadsheet"],
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.template", "spreadsheet"],
  ["application/vnd.ms-excel", "spreadsheet"],
  ["application/vnd.ms-excel.sheet.macroenabled.12", "spreadsheet"],
  ["application/vnd.ms-excel.sheet.binary.macroenabled.12", "spreadsheet"],
  ["application/vnd.oasis.opendocument.spreadsheet", "spreadsheet"],
  ["text/csv", "spreadsheet"],
  ["application/csv", "spreadsheet"],
  ["text/tab-separated-values", "spreadsheet"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "word"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.template", "word"],
  ["application/msword", "word"],
  ["application/rtf", "word"],
  ["text/rtf", "word"],
  ["application/vnd.oasis.opendocument.text", "word"],
  ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "presentation"],
  ["application/vnd.ms-powerpoint", "presentation"],
  ["application/vnd.oasis.opendocument.presentation", "presentation"],
  ["application/vnd.ms-outlook", "email"],
  ["message/rfc822", "email"],
  ["text/plain", "text"],
  ["text/markdown", "text"],
  ["text/html", "text"],
];

const EXTENSION_KINDS: ReadonlyArray<readonly [string, DocumentFileKind]> = [
  ["pdf", "pdf"],
  ["xlsx", "spreadsheet"],
  ["xlsm", "spreadsheet"],
  ["xlsb", "spreadsheet"],
  ["xls", "spreadsheet"],
  ["xltx", "spreadsheet"],
  ["ods", "spreadsheet"],
  ["csv", "spreadsheet"],
  ["tsv", "spreadsheet"],
  ["docx", "word"],
  ["docm", "word"],
  ["doc", "word"],
  ["dotx", "word"],
  ["rtf", "word"],
  ["odt", "word"],
  ["pptx", "presentation"],
  ["pptm", "presentation"],
  ["ppt", "presentation"],
  ["odp", "presentation"],
  ["msg", "email"],
  ["eml", "email"],
  ["txt", "text"],
  ["md", "text"],
  ["htm", "text"],
  ["html", "text"],
];

/** Content types that say nothing about the file's kind; the extension decides instead. */
const GENERIC_CONTENT_TYPES = new Set(["application/octet-stream", "application/zip", ""]);

const contentTypeKinds = new Map(CONTENT_TYPE_KINDS);
const extensionKinds = new Map(EXTENSION_KINDS);

function kindOfExtension(fileName: string | null | undefined): DocumentFileKind | null {
  if (typeof fileName !== "string") return null;
  const match = /\.([a-z0-9]{1,5})$/iu.exec(fileName.trim());
  return match?.[1] === undefined ? null : (extensionKinds.get(match[1].toLowerCase()) ?? null);
}

/**
 * The file kind of a document from its content type and file name. A specific content type wins;
 * a missing, generic or plain-text one (a CSV is often stored as text/plain) defers to a known
 * extension; anything else is `other`.
 */
export function documentFileKind(
  contentType: string | null | undefined,
  fileName?: string | null,
): DocumentFileKind {
  const type = (typeof contentType === "string" ? contentType : "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  const byExtension = kindOfExtension(fileName);
  const byType = type === undefined ? undefined : contentTypeKinds.get(type);
  if (byType !== undefined && byType !== "text") return byType;
  if (byExtension !== null) return byExtension;
  if (byType !== undefined) return byType;
  if (type === undefined || GENERIC_CONTENT_TYPES.has(type)) return "other";
  if (type.startsWith("text/")) return "text";
  return "other";
}

/** Spreadsheet passages are rows and cells; every other kind reads as prose. */
export function documentPassageFormat(kind: DocumentFileKind): DocumentPassageFormat {
  return kind === "spreadsheet" ? "spreadsheet_rows" : "prose";
}

/**
 * A plain statement of how to read one passage, shown to a model beside the text. A spreadsheet's
 * passage is rows and cells of a named sheet: tabular working data, never quotable prose and never
 * the terms of a signed document. Uses only the kind, sheet and name already readable.
 */
export function documentPassageReadingNote(
  kind: DocumentFileKind,
  sheetName?: string,
  documentName?: string,
  sheetLabel?: string,
): string {
  const named = documentName === undefined ? "this file" : documentName;
  if (kind === "spreadsheet") {
    const sheet =
      sheetName !== undefined
        ? `sheet "${sheetName}"`
        : sheetLabel !== undefined
          ? `${sheetLabel} (name not stored: cite rows as "${sheetLabel}", never invent a sheet name)`
          : "a sheet (name not stored: never invent one)";
    return `Spreadsheet rows from ${sheet} of ${named}: tabular data (header, then row cells), not quotable prose. Figures are working data unless the sheet is a reviewed source; never describe them as loan-document or agreement terms.`.slice(
      0,
      400,
    );
  }
  return `Prose passage from ${named} (${kind}); quote it exactly as returned.`.slice(0, 400);
}
