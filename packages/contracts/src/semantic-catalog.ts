import { z } from "zod";
import {
  DecimalStringSchema,
  InstantSchema,
  LocalDateSchema,
  NonEmptyKeySchema,
  SecurityLabelsSchema,
  VersionSchema,
} from "./common.js";
import { FactValueTypeSchema } from "./fact.js";

const CatalogLabelSchema = z.string().trim().min(1).max(160);
const CatalogDescriptionSchema = z.string().trim().min(1).max(2_000);
const PositiveDecimalStringSchema = z
  .string()
  .regex(/^(?:0\.(?:0*?[1-9]\d*)|[1-9]\d*(?:\.\d+)?)$/u, "expected a positive decimal");

function reportDuplicateKeys<T>(
  values: readonly T[],
  keyOf: (value: T) => string,
  path: string,
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const [index, value] of values.entries()) {
    const key = keyOf(value);
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        message: `${path} keys must be unique`,
        path: [path, index],
      });
    }
    seen.add(key);
  }
}

function reportDuplicateReferences(
  references: readonly { key: string; version: string }[],
  path: (string | number)[],
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const [index, reference] of references.entries()) {
    const identity = `${reference.key}\u0000${reference.version}`;
    if (seen.has(identity)) {
      context.addIssue({
        code: "custom",
        message: "references must be unique",
        path: [...path, index],
      });
    }
    seen.add(identity);
  }
}

/** Every catalog edge pins both the stable key and the exact semantic version. */
export const CatalogReferenceSchema = z
  .object({
    key: NonEmptyKeySchema,
    version: VersionSchema,
  })
  .strict();

/** Lifecycle metadata shared by every independently reusable catalog definition. */
export const CatalogLifecycleSchema = z
  .object({
    status: z.enum(["draft", "active", "deprecated", "retired"]),
    effective_from: LocalDateSchema,
    effective_to: LocalDateSchema.nullable(),
    supersedes_version: VersionSchema.nullable(),
    change_note: z.string().trim().min(1).max(1_000),
  })
  .strict()
  .superRefine((lifecycle, context) => {
    if (lifecycle.effective_to !== null && lifecycle.effective_to < lifecycle.effective_from) {
      context.addIssue({
        code: "custom",
        message: "effective_to must not precede effective_from",
        path: ["effective_to"],
      });
    }
  });

const VersionedDefinitionShape = {
  version: VersionSchema,
  lifecycle: CatalogLifecycleSchema,
};

/** A bounded, locale-aware vocabulary that can be reused by fields and analytical definitions. */
export const SynonymSetDefinitionSchema = z
  .object({
    synonym_set_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    label: CatalogLabelSchema,
    description: CatalogDescriptionSchema,
    terms: z
      .array(
        z
          .object({
            term: z.string().trim().min(1).max(160),
            locale: z
              .string()
              .regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u, "expected a BCP 47 language tag"),
          })
          .strict(),
      )
      .min(1)
      .max(128),
  })
  .strict()
  .superRefine((definition, context) => {
    const seen = new Set<string>();
    definition.terms.forEach((term, index) => {
      const identity = `${term.locale}\u0000${term.term.toLocaleLowerCase(term.locale)}`;
      if (seen.has(identity)) {
        context.addIssue({
          code: "custom",
          message: "synonym terms must be unique per locale",
          path: ["terms", index],
        });
      }
      seen.add(identity);
    });
  });

/** A reusable unit with explicit, non-executable linear conversion metadata. */
export const UnitDefinitionSchema = z
  .object({
    unit_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    label: CatalogLabelSchema,
    symbol: z.string().trim().min(1).max(32),
    quantity_kind: NonEmptyKeySchema,
    conversion: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("base") }).strict(),
      z
        .object({
          kind: z.literal("linear"),
          base_unit_ref: CatalogReferenceSchema,
          multiplier: PositiveDecimalStringSchema,
          offset: DecimalStringSchema,
        })
        .strict(),
    ]),
  })
  .strict();

export const FormulaInputSchema = z
  .object({
    alias: NonEmptyKeySchema,
    definition_kind: z.enum(["field", "dimension", "measure"]),
    definition_ref: CatalogReferenceSchema,
  })
  .strict();

/** Stored formula metadata is declarative provenance, never an executable callback. */
export const FormulaDefinitionSchema = z
  .object({
    formula_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    label: CatalogLabelSchema,
    description: CatalogDescriptionSchema,
    output_kind: z.enum(["dimension", "measure", "metric"]),
    output_value_type: FactValueTypeSchema,
    language: z.enum(["arithmetic", "dax", "excel", "sql"]),
    expression: z.string().trim().min(1).max(16_000),
    deterministic: z.boolean(),
    null_behavior: z.enum(["propagate", "coalesce_zero", "exclude", "error"]),
    inputs: z.array(FormulaInputSchema).min(1).max(64),
  })
  .strict()
  .superRefine((formula, context) => {
    const aliases = formula.inputs.map((input) => input.alias);
    if (new Set(aliases).size !== aliases.length) {
      context.addIssue({
        code: "custom",
        message: "formula input aliases must be unique",
        path: ["inputs"],
      });
    }

    const allowedInputKinds =
      formula.output_kind === "dimension"
        ? new Set(["field"])
        : formula.output_kind === "measure"
          ? new Set(["field", "dimension"])
          : new Set(["measure", "dimension"]);
    formula.inputs.forEach((input, index) => {
      if (!allowedInputKinds.has(input.definition_kind)) {
        context.addIssue({
          code: "custom",
          message: `${formula.output_kind} formulas cannot reference ${input.definition_kind} definitions`,
          path: ["inputs", index, "definition_kind"],
        });
      }
    });
  });

/** A reusable authority binding either delegates to a policy or inherits all input authority. */
export const AuthorityDefinitionSchema = z
  .object({
    authority_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    label: CatalogLabelSchema,
    description: CatalogDescriptionSchema,
    resolution: z.discriminatedUnion("mode", [
      z
        .object({
          mode: z.literal("policy"),
          policy_key: NonEmptyKeySchema,
          policy_version: VersionSchema,
        })
        .strict(),
      z
        .object({
          mode: z.literal("inherited"),
          input_requirement: z.enum(["all_inputs", "selected_inputs"]),
        })
        .strict(),
    ]),
  })
  .strict();

/** The timestamp basis, age limit, and fail behavior form one reusable freshness contract. */
export const FreshnessDefinitionSchema = z
  .object({
    freshness_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    label: CatalogLabelSchema,
    basis: z.enum(["observed_at", "recorded_at", "source_complete_through"]),
    max_age_seconds: z.number().int().positive(),
    stale_behavior: z.enum(["warn", "unavailable"]),
  })
  .strict();

/** Evidence and human-review requirements are versioned independently from business definitions. */
export const EvidenceRequirementDefinitionSchema = z
  .object({
    evidence_requirement_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    label: CatalogLabelSchema,
    required: z.boolean(),
    minimum_fragments: z.number().int().min(0).max(64),
    allowed_locator_kinds: z
      .array(z.enum(["text_offset", "csv_cell", "json_pointer"]))
      .max(3)
      .refine((values) => new Set(values).size === values.length, {
        message: "allowed locator kinds must be unique",
      }),
    require_lineage: z.boolean(),
    review_rule: z.enum(["none", "verified", "approved"]),
  })
  .strict()
  .superRefine((requirement, context) => {
    if (requirement.required && requirement.minimum_fragments < 1) {
      context.addIssue({
        code: "custom",
        message: "required evidence must require at least one fragment",
        path: ["minimum_fragments"],
      });
    }
    if (!requirement.required && requirement.minimum_fragments !== 0) {
      context.addIssue({
        code: "custom",
        message: "optional evidence must use zero minimum fragments",
        path: ["minimum_fragments"],
      });
    }
  });

/** Stable team or role keys keep ownership explicit without embedding personal contact data. */
export const OwnershipDefinitionSchema = z
  .object({
    ownership_key: NonEmptyKeySchema,
    ...VersionedDefinitionShape,
    label: CatalogLabelSchema,
    business_owner_keys: z.array(NonEmptyKeySchema).min(1).max(16),
    data_steward_keys: z.array(NonEmptyKeySchema).min(1).max(16),
    technical_owner_keys: z.array(NonEmptyKeySchema).max(16),
    security_labels: SecurityLabelsSchema,
  })
  .strict()
  .superRefine((ownership, context) => {
    for (const key of [
      "business_owner_keys",
      "data_steward_keys",
      "technical_owner_keys",
    ] as const) {
      const values = ownership[key];
      if (new Set(values).size !== values.length) {
        context.addIssue({ code: "custom", message: `${key} must be unique`, path: [key] });
      }
    }
  });

export const GovernanceBindingsSchema = z
  .object({
    ownership_ref: CatalogReferenceSchema,
    authority_ref: CatalogReferenceSchema,
    freshness_ref: CatalogReferenceSchema,
    evidence_requirement_ref: CatalogReferenceSchema,
  })
  .strict();

const SemanticDefinitionShape = {
  ...VersionedDefinitionShape,
  label: CatalogLabelSchema,
  description: CatalogDescriptionSchema,
  synonym_refs: z.array(CatalogReferenceSchema).max(16),
  governance: GovernanceBindingsSchema,
  security_labels: SecurityLabelsSchema,
};

/** A governed source-backed semantic model and its declared coverage scopes. */
export const DatasetDefinitionSchema = z
  .object({
    dataset_key: NonEmptyKeySchema,
    ...SemanticDefinitionShape,
    source_key: NonEmptyKeySchema,
    source_scope_keys: z
      .array(NonEmptyKeySchema)
      .min(1)
      .max(1_000)
      .refine((values) => new Set(values).size === values.length, {
        message: "source scope keys must be unique",
      }),
  })
  .strict();

/** A governed business entity exposed by exactly one dataset version. */
export const SemanticEntityDefinitionSchema = z
  .object({
    entity_key: NonEmptyKeySchema,
    ...SemanticDefinitionShape,
    entity_type: NonEmptyKeySchema,
    dataset_ref: CatalogReferenceSchema,
  })
  .strict();

/** How an executable semantic field is resolved without exposing a storage column. */
export const SemanticFieldSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fact") }).strict(),
  z
    .object({
      kind: z.literal("fact_resolution"),
      fact_ref: CatalogReferenceSchema,
      projection: z.enum(["selected_source", "selection_rationale"]),
    })
    .strict(),
  z.object({ kind: z.literal("entity_id") }).strict(),
  z.object({ kind: z.literal("display_name") }).strict(),
  z.object({ kind: z.literal("external_identifier"), identifier_key: NonEmptyKeySchema }).strict(),
  /**
   * A context dimension of the fact a predicate resolves to, such as the postal state a Yardi
   * property row was recorded under. The value is read from the assertion the authority policy
   * selected, so it inherits that fact's resolution, authorization, coverage, and citations rather
   * than being parsed back out of a display name.
   */
  z
    .object({
      kind: z.literal("fact_dimension"),
      fact_ref: CatalogReferenceSchema,
      dimension_key: NonEmptyKeySchema,
    })
    .strict(),
]);
export type SemanticFieldSource = z.infer<typeof SemanticFieldSourceSchema>;

/** A canonical typed leaf that can be reused by facts, dimensions, and measures. */
export const FieldDefinitionSchema = z
  .object({
    field_key: NonEmptyKeySchema,
    ...SemanticDefinitionShape,
    entity_type: NonEmptyKeySchema,
    entity_ref: CatalogReferenceSchema,
    value_type: FactValueTypeSchema,
    nullable: z.boolean(),
    unit_ref: CatalogReferenceSchema.nullable(),
    /** Omitted fields retain the original fact-predicate behavior. */
    source: SemanticFieldSourceSchema.optional(),
    /**
     * `term_end`: the date value is when its record stops being in force (a lease expiration).
     * Reads default to records still in force at `valid_at` (the date on or after the `valid_at`
     * day); ended records are returned only when a caller asks for them. Requires a date value.
     */
    temporal_role: z.literal("term_end").optional(),
  })
  .strict()
  .superRefine((field, context) => {
    if (field.temporal_role === "term_end" && field.value_type !== "date") {
      context.addIssue({
        code: "custom",
        message: "a term_end field must hold a date",
        path: ["temporal_role"],
      });
    }
  });

export const DimensionDefinitionSchema = z
  .object({
    dimension_key: NonEmptyKeySchema,
    ...SemanticDefinitionShape,
    dataset_ref: CatalogReferenceSchema,
    role: z.enum(["categorical", "temporal", "entity", "scenario"]),
    source: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("field"), field_ref: CatalogReferenceSchema }).strict(),
      z.object({ kind: z.literal("formula"), formula_ref: CatalogReferenceSchema }).strict(),
    ]),
    cardinality: z.enum(["low", "high", "unbounded"]),
  })
  .strict();

/**
 * Row restriction owned by a measure definition: only rows whose filter field equals (or is one
 * of) the governed values contribute to the aggregate. Values compare as text.
 */
export const MeasureFilterSchema = z
  .object({
    field_ref: CatalogReferenceSchema,
    operator: z.enum(["equals", "in"]),
    values: z.array(z.string().min(1)).min(1).max(32),
  })
  .strict();

export const MeasureDefinitionSchema = z
  .object({
    measure_key: NonEmptyKeySchema,
    ...SemanticDefinitionShape,
    dataset_ref: CatalogReferenceSchema,
    value_type: z.enum(["decimal", "integer"]),
    unit_ref: CatalogReferenceSchema,
    source: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("aggregate"),
          field_ref: CatalogReferenceSchema,
          aggregation: z.enum([
            "sum",
            "average",
            "median",
            "minimum",
            "maximum",
            "count",
            "count_distinct",
            "weighted_average",
          ]),
          /** Required exactly when aggregation is `weighted_average`; weights must be non-negative. */
          weight_field_ref: CatalogReferenceSchema.optional(),
          filter: MeasureFilterSchema.optional(),
        })
        .strict(),
      z.object({ kind: z.literal("formula"), formula_ref: CatalogReferenceSchema }).strict(),
    ]),
    dimension_refs: z.array(CatalogReferenceSchema).max(32),
  })
  .strict()
  .superRefine((measure, context) => {
    reportDuplicateReferences(measure.dimension_refs, ["dimension_refs"], context);
    if (measure.source.kind === "aggregate") {
      const weighted = measure.source.aggregation === "weighted_average";
      if (weighted !== (measure.source.weight_field_ref !== undefined)) {
        context.addIssue({
          code: "custom",
          message: weighted
            ? "weighted_average aggregations require a weight_field_ref"
            : "weight_field_ref is only valid for weighted_average aggregations",
          path: ["source", "weight_field_ref"],
        });
      }
      if (weighted && measure.value_type !== "decimal") {
        context.addIssue({
          code: "custom",
          message: "weighted_average aggregations must return decimal values",
          path: ["value_type"],
        });
      }
      if (
        measure.source.filter?.operator === "equals" &&
        measure.source.filter.values.length !== 1
      ) {
        context.addIssue({
          code: "custom",
          message: "equals filters require exactly one value",
          path: ["source", "filter", "values"],
        });
      }
    }
    if (
      measure.source.kind === "aggregate" &&
      ["count", "count_distinct"].includes(measure.source.aggregation) &&
      measure.value_type !== "integer"
    ) {
      context.addIssue({
        code: "custom",
        message: "count aggregations must return integer values",
        path: ["value_type"],
      });
    }
  });

export const MetricDefinitionSchema = z
  .object({
    metric_key: NonEmptyKeySchema,
    ...SemanticDefinitionShape,
    dataset_ref: CatalogReferenceSchema,
    value_type: z.enum(["decimal", "integer", "boolean"]),
    unit_ref: CatalogReferenceSchema.nullable(),
    source: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("measure"), measure_ref: CatalogReferenceSchema }).strict(),
      z.object({ kind: z.literal("formula"), formula_ref: CatalogReferenceSchema }).strict(),
    ]),
    dimension_refs: z.array(CatalogReferenceSchema).max(32),
  })
  .strict()
  .superRefine((metric, context) => {
    reportDuplicateReferences(metric.dimension_refs, ["dimension_refs"], context);
  });

/** A version-pinned relationship whose endpoint and join fields are catalog definitions. */
export const SemanticRelationshipDefinitionSchema = z
  .object({
    relationship_key: NonEmptyKeySchema,
    ...SemanticDefinitionShape,
    dataset_ref: CatalogReferenceSchema,
    from_entity_ref: CatalogReferenceSchema,
    to_entity_ref: CatalogReferenceSchema,
    relationship_kind: z.enum(["contains", "references", "associates", "inherits"]),
    cardinality: z.enum(["one_to_one", "one_to_many", "many_to_one", "many_to_many"]),
    field_mappings: z
      .array(
        z
          .object({
            from_field_ref: CatalogReferenceSchema,
            to_field_ref: CatalogReferenceSchema,
          })
          .strict(),
      )
      .max(32),
  })
  .strict()
  .superRefine((relationship, context) => {
    const references = relationship.field_mappings.flatMap((mapping) => [
      mapping.from_field_ref,
      mapping.to_field_ref,
    ]);
    reportDuplicateReferences(references, ["field_mappings"], context);
  });

/** Version 1 of the reusable, fully pinned semantic catalog. */
export const SemanticCatalogV1Schema = z
  .object({
    schema_version: z.literal("1.0"),
    catalog_key: NonEmptyKeySchema,
    catalog_version: VersionSchema,
    published_at: InstantSchema,
    status: z.enum(["draft", "active", "superseded"]),
    security_labels: SecurityLabelsSchema,
    ownerships: z.array(OwnershipDefinitionSchema).min(1).max(1_000),
    authorities: z.array(AuthorityDefinitionSchema).min(1).max(1_000),
    freshness_definitions: z.array(FreshnessDefinitionSchema).min(1).max(1_000),
    evidence_requirements: z.array(EvidenceRequirementDefinitionSchema).min(1).max(1_000),
    synonym_sets: z.array(SynonymSetDefinitionSchema).max(5_000),
    units: z.array(UnitDefinitionSchema).max(1_000),
    formulas: z.array(FormulaDefinitionSchema).max(10_000),
    datasets: z.array(DatasetDefinitionSchema).min(1).max(10_000),
    entities: z.array(SemanticEntityDefinitionSchema).min(1).max(10_000),
    fields: z.array(FieldDefinitionSchema).min(1).max(10_000),
    dimensions: z.array(DimensionDefinitionSchema).max(10_000),
    measures: z.array(MeasureDefinitionSchema).max(10_000),
    metrics: z.array(MetricDefinitionSchema).max(10_000),
    relationships: z.array(SemanticRelationshipDefinitionSchema).max(10_000),
  })
  .strict()
  .superRefine((catalog, context) => {
    const collections = {
      ownerships: new Map(catalog.ownerships.map((item) => [item.ownership_key, item])),
      authorities: new Map(catalog.authorities.map((item) => [item.authority_key, item])),
      freshness_definitions: new Map(
        catalog.freshness_definitions.map((item) => [item.freshness_key, item]),
      ),
      evidence_requirements: new Map(
        catalog.evidence_requirements.map((item) => [item.evidence_requirement_key, item]),
      ),
      synonym_sets: new Map(catalog.synonym_sets.map((item) => [item.synonym_set_key, item])),
      units: new Map(catalog.units.map((item) => [item.unit_key, item])),
      formulas: new Map(catalog.formulas.map((item) => [item.formula_key, item])),
      datasets: new Map(catalog.datasets.map((item) => [item.dataset_key, item])),
      entities: new Map(catalog.entities.map((item) => [item.entity_key, item])),
      fields: new Map(catalog.fields.map((item) => [item.field_key, item])),
      dimensions: new Map(catalog.dimensions.map((item) => [item.dimension_key, item])),
      measures: new Map(catalog.measures.map((item) => [item.measure_key, item])),
      metrics: new Map(catalog.metrics.map((item) => [item.metric_key, item])),
      relationships: new Map(catalog.relationships.map((item) => [item.relationship_key, item])),
    };

    reportDuplicateKeys(catalog.ownerships, (item) => item.ownership_key, "ownerships", context);
    reportDuplicateKeys(catalog.authorities, (item) => item.authority_key, "authorities", context);
    reportDuplicateKeys(
      catalog.freshness_definitions,
      (item) => item.freshness_key,
      "freshness_definitions",
      context,
    );
    reportDuplicateKeys(
      catalog.evidence_requirements,
      (item) => item.evidence_requirement_key,
      "evidence_requirements",
      context,
    );
    reportDuplicateKeys(
      catalog.synonym_sets,
      (item) => item.synonym_set_key,
      "synonym_sets",
      context,
    );
    reportDuplicateKeys(catalog.units, (item) => item.unit_key, "units", context);
    reportDuplicateKeys(catalog.formulas, (item) => item.formula_key, "formulas", context);
    reportDuplicateKeys(catalog.datasets, (item) => item.dataset_key, "datasets", context);
    reportDuplicateKeys(catalog.entities, (item) => item.entity_key, "entities", context);
    reportDuplicateKeys(catalog.fields, (item) => item.field_key, "fields", context);
    reportDuplicateKeys(catalog.dimensions, (item) => item.dimension_key, "dimensions", context);
    reportDuplicateKeys(catalog.measures, (item) => item.measure_key, "measures", context);
    reportDuplicateKeys(catalog.metrics, (item) => item.metric_key, "metrics", context);
    reportDuplicateKeys(
      catalog.relationships,
      (item) => item.relationship_key,
      "relationships",
      context,
    );

    const requireReference = (
      collection: Map<string, { version: string }>,
      reference: { key: string; version: string },
      path: (string | number)[],
      label: string,
    ): void => {
      const target = collection.get(reference.key);
      if (target === undefined) {
        context.addIssue({
          code: "custom",
          message: `${label} must reference a catalog definition`,
          path,
        });
      } else if (target.version !== reference.version) {
        context.addIssue({
          code: "custom",
          message: `${label} must pin the catalog definition version`,
          path,
        });
      }
    };

    const validateLifecycle = (
      item: { version: string; lifecycle: { supersedes_version: string | null } },
      path: (string | number)[],
    ): void => {
      if (item.lifecycle.supersedes_version === item.version) {
        context.addIssue({
          code: "custom",
          message: "a definition cannot supersede its own version",
          path: [...path, "lifecycle", "supersedes_version"],
        });
      }
    };

    const validateGovernedDefinition = (
      item: {
        version: string;
        lifecycle: { supersedes_version: string | null };
        synonym_refs: { key: string; version: string }[];
        governance: z.infer<typeof GovernanceBindingsSchema>;
      },
      path: (string | number)[],
    ): void => {
      validateLifecycle(item, path);
      reportDuplicateReferences(item.synonym_refs, [...path, "synonym_refs"], context);
      item.synonym_refs.forEach((reference, index) => {
        requireReference(
          collections.synonym_sets,
          reference,
          [...path, "synonym_refs", index],
          "synonym reference",
        );
      });
      requireReference(
        collections.ownerships,
        item.governance.ownership_ref,
        [...path, "governance", "ownership_ref"],
        "ownership reference",
      );
      requireReference(
        collections.authorities,
        item.governance.authority_ref,
        [...path, "governance", "authority_ref"],
        "authority reference",
      );
      requireReference(
        collections.freshness_definitions,
        item.governance.freshness_ref,
        [...path, "governance", "freshness_ref"],
        "freshness reference",
      );
      requireReference(
        collections.evidence_requirements,
        item.governance.evidence_requirement_ref,
        [...path, "governance", "evidence_requirement_ref"],
        "evidence requirement reference",
      );
    };

    for (const [collectionName, values] of Object.entries({
      ownerships: catalog.ownerships,
      authorities: catalog.authorities,
      freshness_definitions: catalog.freshness_definitions,
      evidence_requirements: catalog.evidence_requirements,
      synonym_sets: catalog.synonym_sets,
      units: catalog.units,
      formulas: catalog.formulas,
    })) {
      values.forEach((item, index) => {
        validateLifecycle(item, [collectionName, index]);
      });
    }

    catalog.units.forEach((unit, index) => {
      if (unit.conversion.kind === "linear") {
        requireReference(
          collections.units,
          unit.conversion.base_unit_ref,
          ["units", index, "conversion", "base_unit_ref"],
          "base unit reference",
        );
        const base = collections.units.get(unit.conversion.base_unit_ref.key);
        if (base !== undefined && base.quantity_kind !== unit.quantity_kind) {
          context.addIssue({
            code: "custom",
            message: "converted units must share the base unit quantity kind",
            path: ["units", index, "quantity_kind"],
          });
        }
        if (unit.conversion.base_unit_ref.key === unit.unit_key) {
          context.addIssue({
            code: "custom",
            message: "a linear unit cannot convert to itself",
            path: ["units", index, "conversion", "base_unit_ref"],
          });
        }
      }
    });

    catalog.formulas.forEach((formula, formulaIndex) => {
      formula.inputs.forEach((input, inputIndex) => {
        const collection = collections[`${input.definition_kind}s`];
        requireReference(
          collection,
          input.definition_ref,
          ["formulas", formulaIndex, "inputs", inputIndex, "definition_ref"],
          `${input.definition_kind} input`,
        );
      });
    });

    catalog.datasets.forEach((dataset, index) => {
      validateGovernedDefinition(dataset, ["datasets", index]);
    });

    catalog.entities.forEach((entity, index) => {
      validateGovernedDefinition(entity, ["entities", index]);
      requireReference(
        collections.datasets,
        entity.dataset_ref,
        ["entities", index, "dataset_ref"],
        "entity dataset",
      );
    });

    catalog.fields.forEach((field, index) => {
      validateGovernedDefinition(field, ["fields", index]);
      requireReference(
        collections.entities,
        field.entity_ref,
        ["fields", index, "entity_ref"],
        "field entity",
      );
      const entity = collections.entities.get(field.entity_ref.key);
      if (entity !== undefined && entity.entity_type !== field.entity_type) {
        context.addIssue({
          code: "custom",
          message: "field entity type must match its referenced entity",
          path: ["fields", index, "entity_type"],
        });
      }
      if (field.unit_ref !== null) {
        requireReference(
          collections.units,
          field.unit_ref,
          ["fields", index, "unit_ref"],
          "unit reference",
        );
      }
      if (field.source?.kind === "fact_resolution") {
        // `fact_ref.version` is the fact-definition version the fact reader requires, not the
        // catalog field's version: a field can be republished without changing the fact it reads.
        const fact = collections.fields.get(field.source.fact_ref.key);
        if (fact === undefined) {
          context.addIssue({
            code: "custom",
            message: "resolution fact must reference a catalog definition",
            path: ["fields", index, "source", "fact_ref"],
          });
        } else if (fact.entity_type !== field.entity_type) {
          context.addIssue({
            code: "custom",
            message: "resolution metadata must reference a fact on the same entity type",
            path: ["fields", index, "source", "fact_ref"],
          });
        }
        if (field.value_type !== "text") {
          context.addIssue({
            code: "custom",
            message: "resolution metadata fields must have text values",
            path: ["fields", index, "value_type"],
          });
        }
      }
    });

    catalog.dimensions.forEach((dimension, index) => {
      validateGovernedDefinition(dimension, ["dimensions", index]);
      requireReference(
        collections.datasets,
        dimension.dataset_ref,
        ["dimensions", index, "dataset_ref"],
        "dimension dataset",
      );
      if (dimension.source.kind === "field") {
        requireReference(
          collections.fields,
          dimension.source.field_ref,
          ["dimensions", index, "source", "field_ref"],
          "dimension field",
        );
      } else {
        requireReference(
          collections.formulas,
          dimension.source.formula_ref,
          ["dimensions", index, "source", "formula_ref"],
          "dimension formula",
        );
        const formula = collections.formulas.get(dimension.source.formula_ref.key);
        if (formula !== undefined && formula.output_kind !== "dimension") {
          context.addIssue({
            code: "custom",
            message: "dimension formulas must declare dimension output",
            path: ["dimensions", index, "source", "formula_ref"],
          });
        }
      }
    });

    catalog.measures.forEach((measure, index) => {
      validateGovernedDefinition(measure, ["measures", index]);
      requireReference(
        collections.datasets,
        measure.dataset_ref,
        ["measures", index, "dataset_ref"],
        "measure dataset",
      );
      requireReference(
        collections.units,
        measure.unit_ref,
        ["measures", index, "unit_ref"],
        "unit reference",
      );
      measure.dimension_refs.forEach((reference, referenceIndex) => {
        requireReference(
          collections.dimensions,
          reference,
          ["measures", index, "dimension_refs", referenceIndex],
          "measure dimension",
        );
      });
      if (measure.source.kind === "aggregate") {
        requireReference(
          collections.fields,
          measure.source.field_ref,
          ["measures", index, "source", "field_ref"],
          "measure field",
        );
        const field = collections.fields.get(measure.source.field_ref.key);
        if (
          field !== undefined &&
          !["count", "count_distinct"].includes(measure.source.aggregation) &&
          !["decimal", "integer"].includes(field.value_type)
        ) {
          context.addIssue({
            code: "custom",
            message: "non-count aggregations require a numeric field",
            path: ["measures", index, "source", "field_ref"],
          });
        }
        const weightRef = measure.source.weight_field_ref;
        if (weightRef !== undefined) {
          requireReference(
            collections.fields,
            weightRef,
            ["measures", index, "source", "weight_field_ref"],
            "measure weight field",
          );
          const weightField = collections.fields.get(weightRef.key);
          if (
            weightField !== undefined &&
            !["decimal", "integer"].includes(weightField.value_type)
          ) {
            context.addIssue({
              code: "custom",
              message: "measure weight fields must be numeric",
              path: ["measures", index, "source", "weight_field_ref"],
            });
          }
          if (
            weightField !== undefined &&
            field !== undefined &&
            weightField.entity_type !== field.entity_type
          ) {
            context.addIssue({
              code: "custom",
              message: "measure weight fields must belong to the measured entity type",
              path: ["measures", index, "source", "weight_field_ref"],
            });
          }
        }
        const filter = measure.source.filter;
        if (filter !== undefined) {
          requireReference(
            collections.fields,
            filter.field_ref,
            ["measures", index, "source", "filter", "field_ref"],
            "measure filter field",
          );
          const filterField = collections.fields.get(filter.field_ref.key);
          if (filterField !== undefined && filterField.value_type !== "text") {
            context.addIssue({
              code: "custom",
              message: "measure filter fields must be text",
              path: ["measures", index, "source", "filter", "field_ref"],
            });
          }
          if (
            filterField !== undefined &&
            field !== undefined &&
            filterField.entity_type !== field.entity_type
          ) {
            context.addIssue({
              code: "custom",
              message: "measure filter fields must belong to the measured entity type",
              path: ["measures", index, "source", "filter", "field_ref"],
            });
          }
        }
      } else {
        requireReference(
          collections.formulas,
          measure.source.formula_ref,
          ["measures", index, "source", "formula_ref"],
          "measure formula",
        );
        const formula = collections.formulas.get(measure.source.formula_ref.key);
        if (
          formula !== undefined &&
          (formula.output_kind !== "measure" || formula.output_value_type !== measure.value_type)
        ) {
          context.addIssue({
            code: "custom",
            message: "measure formula output must match the measure",
            path: ["measures", index, "source", "formula_ref"],
          });
        }
      }
    });

    catalog.metrics.forEach((metric, index) => {
      validateGovernedDefinition(metric, ["metrics", index]);
      requireReference(
        collections.datasets,
        metric.dataset_ref,
        ["metrics", index, "dataset_ref"],
        "metric dataset",
      );
      if (metric.unit_ref !== null) {
        requireReference(
          collections.units,
          metric.unit_ref,
          ["metrics", index, "unit_ref"],
          "unit reference",
        );
      }
      metric.dimension_refs.forEach((reference, referenceIndex) => {
        requireReference(
          collections.dimensions,
          reference,
          ["metrics", index, "dimension_refs", referenceIndex],
          "metric dimension",
        );
      });
      if (metric.source.kind === "measure") {
        requireReference(
          collections.measures,
          metric.source.measure_ref,
          ["metrics", index, "source", "measure_ref"],
          "metric measure",
        );
        const measure = collections.measures.get(metric.source.measure_ref.key);
        if (measure !== undefined && measure.value_type !== metric.value_type) {
          context.addIssue({
            code: "custom",
            message: "direct metric and measure value types must match",
            path: ["metrics", index, "value_type"],
          });
        }
      } else {
        requireReference(
          collections.formulas,
          metric.source.formula_ref,
          ["metrics", index, "source", "formula_ref"],
          "metric formula",
        );
        const formula = collections.formulas.get(metric.source.formula_ref.key);
        if (
          formula !== undefined &&
          (formula.output_kind !== "metric" || formula.output_value_type !== metric.value_type)
        ) {
          context.addIssue({
            code: "custom",
            message: "metric formula output must match the metric",
            path: ["metrics", index, "source", "formula_ref"],
          });
        }
      }
    });

    catalog.relationships.forEach((relationship, index) => {
      validateGovernedDefinition(relationship, ["relationships", index]);
      requireReference(
        collections.datasets,
        relationship.dataset_ref,
        ["relationships", index, "dataset_ref"],
        "relationship dataset",
      );
      requireReference(
        collections.entities,
        relationship.from_entity_ref,
        ["relationships", index, "from_entity_ref"],
        "relationship source entity",
      );
      requireReference(
        collections.entities,
        relationship.to_entity_ref,
        ["relationships", index, "to_entity_ref"],
        "relationship target entity",
      );
      relationship.field_mappings.forEach((mapping, mappingIndex) => {
        requireReference(
          collections.fields,
          mapping.from_field_ref,
          ["relationships", index, "field_mappings", mappingIndex, "from_field_ref"],
          "relationship source field",
        );
        requireReference(
          collections.fields,
          mapping.to_field_ref,
          ["relationships", index, "field_mappings", mappingIndex, "to_field_ref"],
          "relationship target field",
        );
      });
    });
  });

/** Current catalog contract. Future schema versions must be introduced explicitly. */
export const SemanticCatalogSchema = SemanticCatalogV1Schema;

export type CatalogLifecycle = z.infer<typeof CatalogLifecycleSchema>;
export type CatalogReference = z.infer<typeof CatalogReferenceSchema>;
export type SynonymSetDefinition = z.infer<typeof SynonymSetDefinitionSchema>;
export type UnitDefinition = z.infer<typeof UnitDefinitionSchema>;
export type FormulaInput = z.infer<typeof FormulaInputSchema>;
export type FormulaDefinition = z.infer<typeof FormulaDefinitionSchema>;
export type AuthorityDefinition = z.infer<typeof AuthorityDefinitionSchema>;
export type FreshnessDefinition = z.infer<typeof FreshnessDefinitionSchema>;
export type EvidenceRequirementDefinition = z.infer<typeof EvidenceRequirementDefinitionSchema>;
export type OwnershipDefinition = z.infer<typeof OwnershipDefinitionSchema>;
export type GovernanceBindings = z.infer<typeof GovernanceBindingsSchema>;
export type DatasetDefinition = z.infer<typeof DatasetDefinitionSchema>;
export type SemanticEntityDefinition = z.infer<typeof SemanticEntityDefinitionSchema>;
export type FieldDefinition = z.infer<typeof FieldDefinitionSchema>;
export type DimensionDefinition = z.infer<typeof DimensionDefinitionSchema>;
export type MeasureDefinition = z.infer<typeof MeasureDefinitionSchema>;
export type MetricDefinition = z.infer<typeof MetricDefinitionSchema>;
export type SemanticRelationshipDefinition = z.infer<typeof SemanticRelationshipDefinitionSchema>;
export type SemanticCatalogV1 = z.infer<typeof SemanticCatalogV1Schema>;
export type SemanticCatalog = z.infer<typeof SemanticCatalogSchema>;
