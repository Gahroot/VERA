import { z } from "zod";

export const DOCUMENT_PARSER_PROTOCOL = "vera.document-parser.v1" as const;
export const DOCUMENT_PARSER_MAX_SOURCE_BYTES = 100 * 1024 * 1024;
// Native results are capped at 192 MiB inside the sandbox; the envelope adds JSON string escaping.
export const DOCUMENT_PARSER_MAX_RESPONSE_BYTES = 256 * 1024 * 1024;
/**
 * Pages per document. Phase I environmental site assessments run to 1,335 pages; only their
 * scanned pages (12-60 per report) are rendered and recognised.
 */
export const DOCUMENT_PARSER_MAX_PAGES = 2_000;
/**
 * Pages one `render_pdf_pages` request may name. Each page keeps the single-page renderer's 60 s
 * CPU budget, and the sandbox grants a process 600 CPU seconds, so ten is the hard ceiling.
 */
export const DOCUMENT_PARSER_MAX_RENDER_PAGES = 8;
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const identity = {
  protocol: z.literal(DOCUMENT_PARSER_PROTOCOL),
  request_id: z.uuid(),
  source_revision_id: z.string().min(1).max(256),
  source_sha256: digest,
  processor_build: digest,
};
const source = {
  ...identity,
  content_base64: z
    .string()
    .max(4 * Math.ceil(DOCUMENT_PARSER_MAX_SOURCE_BYTES / 3))
    .regex(/^[A-Za-z0-9+/]*={0,2}$/u)
    .refine((value) => value.length % 4 === 0, "Invalid base64 length"),
};
// Images, and the images pasted into image-only Office files, are rendered like PDF pages:
// bounded to the OCR raster limits.
const renderMedia = z.enum([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroEnabled.12",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
const nativeMedia = z.enum([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel.sheet.macroEnabled.12",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  "text/plain",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-outlook",
  "application/zip",
  "image/jpeg",
  "image/png",
  "application/x-ms-shortcut",
  "application/vnd.sqlite3",
]);
export const DocumentParserRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({ ...source, operation: z.literal("native_parse"), media_type: nativeMedia }),
  z.strictObject({
    ...source,
    operation: z.literal("render_pdf"),
    media_type: renderMedia,
    page_number: z.number().int().min(1).max(DOCUMENT_PARSER_MAX_PAGES),
  }),
  /**
   * Stages one source on the receiving replica for later `render_pdf_pages` requests, so a job
   * uploads and hash-checks its source once instead of once per page.
   */
  z.strictObject({ ...source, operation: z.literal("put_source"), media_type: renderMedia }),
  /** Renders pages of a source staged by `put_source`; it carries no content. */
  z.strictObject({
    ...identity,
    operation: z.literal("render_pdf_pages"),
    media_type: renderMedia,
    page_numbers: z
      .array(z.number().int().min(1).max(DOCUMENT_PARSER_MAX_PAGES))
      .min(1)
      .max(DOCUMENT_PARSER_MAX_RENDER_PAGES)
      .refine(
        (pages) => pages.every((page, index) => index === 0 || page > (pages[index - 1] ?? 0)),
        "Pages must be strictly increasing",
      ),
  }),
  z.strictObject({
    ...source,
    operation: z.literal("ocr"),
    media_type: z.enum(["image/png", "image/jpeg", "image/tiff"]),
    page_number: z.number().int().min(1).max(DOCUMENT_PARSER_MAX_PAGES),
    width_pixels: z.number().int().min(1).max(8192),
    height_pixels: z.number().int().min(1).max(8192),
    languages: z
      .array(z.string().regex(/^[a-z]{2,3}$/u))
      .min(1)
      .max(8),
  }),
]);
export type DocumentParserRequest = z.infer<typeof DocumentParserRequestSchema>;
/** Every operation except `render_pdf_pages` carries its source bytes. */
export type DocumentParserContentRequest = Exclude<
  DocumentParserRequest,
  { operation: "render_pdf_pages" }
>;
export type DocumentParserRenderPagesRequest = Extract<
  DocumentParserRequest,
  { operation: "render_pdf_pages" }
>;

/** Operation-specific result JSON is validated against the existing parser models by both peers. */
export const DocumentParserResponseSchema = z.strictObject({
  protocol: z.literal(DOCUMENT_PARSER_PROTOCOL),
  request_id: z.uuid(),
  operation: z.enum(["native_parse", "render_pdf", "ocr", "put_source", "render_pdf_pages"]),
  source_revision_id: z.string().min(1).max(256),
  source_sha256: digest,
  request_sha256: digest,
  processor_build: digest,
  result_json: z.string().max(DOCUMENT_PARSER_MAX_RESPONSE_BYTES),
});
export type DocumentParserResponse = z.infer<typeof DocumentParserResponseSchema>;
