import { describe, expect, it } from "vitest";
import { DOCUMENT_PARSER_MAX_PAGES } from "./document-parser.js";
import {
  ExternalIndexReferenceSchema,
  ParsedTextArtifactSchema,
  StableGeometryAnchorSchema,
  TextChunkSchema,
} from "./parsed-text.js";

const CREATED_AT = "2026-08-03T12:00:00.000Z";
const PARSED_TEXT_ID = "40000000-0000-4000-8000-000000000001";
const ANCHOR_ID = "40000000-0000-4000-8000-000000000002";
const CHUNK_ID = "40000000-0000-4000-8000-000000000003";

const anchor = {
  geometry_anchor_id: ANCHOR_ID,
  parsed_text_id: PARSED_TEXT_ID,
  anchor_key: "page:1:block:1",
  page_number: 1,
  text_start: 0,
  text_end: 11,
  coordinate_space: "normalized" as const,
  polygon: [
    { x: 0.1, y: 0.1 },
    { x: 0.5, y: 0.1 },
    { x: 0.5, y: 0.2 },
    { x: 0.1, y: 0.2 },
  ],
  geometry_sha256: "b".repeat(64),
  created_at: CREATED_AT,
  security_labels: ["property.alpha"],
};

describe("parsed text contracts", () => {
  it("bounds provenance at the parser's page limit, which a 1,335-page assessment fits", () => {
    const provenance = ParsedTextArtifactSchema.shape.processing_provenance;
    const processor = { key: "pdfjs", version: "6.2.108" };
    const pages = (count: number) =>
      Array.from({ length: count }, (_unused, index) => ({
        page_number: index + 1,
        origin: "embedded",
        ocr: null,
        text_start: index,
        text_end: index,
        locators: [],
      }));
    const value = (count: number) => ({
      source_content_sha256: "b".repeat(64),
      parser: processor,
      renderer: null,
      pages: pages(count),
    });
    expect(DOCUMENT_PARSER_MAX_PAGES).toBe(2_000);
    expect(provenance.safeParse(value(1_335)).success).toBe(true);
    expect(provenance.safeParse(value(DOCUMENT_PARSER_MAX_PAGES + 1)).success).toBe(false);
  });

  it("validates bounded OCR provenance rather than accepting arbitrary metadata", () => {
    const provenance = ParsedTextArtifactSchema.shape.processing_provenance;
    const processor = { key: "test.ocr", version: "1.0.0" };
    const ocr = {
      provider: processor,
      software: [processor],
      models: [{ ...processor, artifactSha256: "a".repeat(64) }],
      language: "en",
      mean_confidence: 0.9,
      warning_codes: [],
    };
    const value = {
      source_content_sha256: "b".repeat(64),
      parser: processor,
      renderer: processor,
      pages: [{ page_number: 1, origin: "ocr", ocr, text_start: 0, text_end: 0, locators: [] }],
    };
    expect(provenance.safeParse(value).success).toBe(true);
    for (const invalid of [
      { ...value, source_content_sha256: "wrong" },
      { ...value, pages: [{ ...value.pages[0], ocr: { ...ocr, mean_confidence: 2 } }] },
      {
        ...value,
        pages: [
          {
            ...value.pages[0],
            ocr: { ...ocr, models: [{ ...processor, artifactSha256: "wrong" }] },
          },
        ],
      },
      {
        ...value,
        pages: Array.from({ length: DOCUMENT_PARSER_MAX_PAGES + 1 }, () => value.pages[0]),
      },
    ])
      expect(provenance.safeParse(invalid).success).toBe(false);
  });
  it("accepts parsed text, geometry, chunks, and external index references", () => {
    expect(
      ParsedTextArtifactSchema.parse({
        parsed_text_id: PARSED_TEXT_ID,
        source_revision_id: "40000000-0000-4000-8000-000000000004",
        parser_key: "fixture.pdf-parser",
        parser_version: "2.1.0",
        text: "Hello world",
        text_sha256: "a".repeat(64),
        parsed_at: CREATED_AT,
        security_labels: ["property.alpha"],
      }),
    ).toMatchObject({ parser_version: "2.1.0", text_sha256: "a".repeat(64) });
    expect(StableGeometryAnchorSchema.parse(anchor)).toEqual(anchor);
    expect(
      TextChunkSchema.parse({
        chunk_id: CHUNK_ID,
        parsed_text_id: PARSED_TEXT_ID,
        chunk_key: "chunk:0",
        ordinal: 0,
        text_start: 0,
        text_end: 11,
        text: "Hello world",
        chunk_sha256: "c".repeat(64),
        chunker_key: "fixture.semantic-chunker",
        chunker_version: "1.0.0",
        geometry_anchor_ids: [ANCHOR_ID],
        created_at: CREATED_AT,
        security_labels: ["property.alpha"],
      }),
    ).toMatchObject({ geometry_anchor_ids: [ANCHOR_ID] });
    expect(
      ExternalIndexReferenceSchema.parse({
        external_index_reference_id: "40000000-0000-4000-8000-000000000005",
        chunk_id: CHUNK_ID,
        index_provider: "fixture.search",
        index_name: "lease-documents",
        index_namespace: "property-alpha",
        external_document_id: "document-1001",
        external_chunk_id: "document-1001:0",
        indexed_content_sha256: "c".repeat(64),
        indexer_version: "3.0.0",
        indexed_at: CREATED_AT,
        security_labels: ["property.alpha"],
      }),
    ).toMatchObject({ external_chunk_id: "document-1001:0" });
  });

  it("rejects unstable geometry and invalid chunk spans", () => {
    expect(
      StableGeometryAnchorSchema.safeParse({
        ...anchor,
        polygon: [
          { x: 0, y: 0 },
          { x: 1.1, y: 0 },
          { x: 0, y: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(
      TextChunkSchema.safeParse({
        chunk_id: CHUNK_ID,
        parsed_text_id: PARSED_TEXT_ID,
        chunk_key: "chunk:0",
        ordinal: 0,
        text_start: 11,
        text_end: 11,
        text: "Hello world",
        chunk_sha256: "c".repeat(64),
        chunker_key: "fixture.semantic-chunker",
        chunker_version: "1.0.0",
        geometry_anchor_ids: [ANCHOR_ID, ANCHOR_ID],
        created_at: CREATED_AT,
        security_labels: [],
      }).success,
    ).toBe(false);
  });
});
