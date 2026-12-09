/**
 * Validation rules for search criteria against TypeInfo definitions.
 */
import {
  ComparisonOperators,
  FieldCriterion,
  SearchCriteria,
} from "./SearchTypes";
import {
  CustomTypeInfoFieldValidatorMap,
  getErrorDescriptor,
  getNoErrorDescriptor,
  RelationshipValidationType,
  TypeInfoValidationResults,
  validateTypeInfoFieldValue,
} from "./TypeParsing/Validation";
import { TypeInfoMap, TypeOperation } from "./TypeParsing/TypeInfo";
import { getPathString } from "./Routing";

/**
 * Search validation errors.
 * */
export const SEARCH_VALIDATION_ERRORS = {
  INVALID_TYPE_INFO: "INVALID_TYPE_INFO",
  RELATIONAL_FIELDS_NOT_ALLOWED: "RELATIONAL_FIELDS_NOT_ALLOWED",
  INVALID_FIELD: "INVALID_FIELD",
  INVALID_VALUE_OPTION: "INVALID_VALUE_OPTION",
  INVALID_OPERATOR: "INVALID_OPERATOR",
};

const OPERATORS_WITHOUT_VALUES = new Set<ComparisonOperators>([
  ComparisonOperators.EXISTS,
  ComparisonOperators.NOT_EXISTS,
  ComparisonOperators.IS_EMPTY,
  ComparisonOperators.IS_NOT_EMPTY,
]);

/**
 * Validate search fields against type info fields.
 *
 * @param typeInfoName - Type name to validate against.
 * @param typeInfoMap - Type info map containing field definitions.
 * @param searchFields - Field criteria to validate.
 * @param disallowRelationalFields - Whether to forbid relational fields.
 * @param customValidators - Custom field validators by type name.
 * @returns Validation results with errors and error map.
 * */
export const validateSearchFields = (
  typeInfoName: string,
  typeInfoMap: TypeInfoMap,
  searchFields: FieldCriterion[] = [],
  disallowRelationalFields?: boolean,
  customValidators?: CustomTypeInfoFieldValidatorMap,
) => {
  const typeInfo = typeInfoMap[typeInfoName];
  const results: TypeInfoValidationResults = {
    typeName: typeInfoName,
    valid: true,
    error: getNoErrorDescriptor(),
    errorMap: {},
  };

  if (typeInfo) {
    const { fields = {} } = typeInfo;

    for (const f of searchFields) {
      const { fieldName, operator, value, valueOptions } = f;

      if (!operator || !Object.values(ComparisonOperators).includes(operator)) {
        results.valid = false;
        results.errorMap[fieldName] = [
          getErrorDescriptor(SEARCH_VALIDATION_ERRORS.INVALID_OPERATOR),
        ];
      } else {
        try {
          validateSearchCriteria(f);
        } catch {
          results.valid = false;
          results.errorMap[fieldName] = [
            getErrorDescriptor(SEARCH_VALIDATION_ERRORS.INVALID_VALUE_OPTION),
          ];
          continue;
        }
        const tIF = Object.hasOwn(fields, fieldName)
          ? fields[fieldName]
          : undefined;

        if (tIF) {
          const { typeReference, tags = {} } = tIF;
          const { deniedOperations: { READ: denyRead = false } = {} } = tags;

          if (denyRead) {
            results.valid = false;
            results.errorMap[fieldName] = [
              getErrorDescriptor(SEARCH_VALIDATION_ERRORS.INVALID_FIELD),
            ];
          } else if (disallowRelationalFields && typeReference) {
            results.valid = false;
            results.errorMap[fieldName] = [
              getErrorDescriptor(
                SEARCH_VALIDATION_ERRORS.RELATIONAL_FIELDS_NOT_ALLOWED,
              ),
            ];
          } else {
            if (operator && OPERATORS_WITHOUT_VALUES.has(operator)) {
              continue;
            }

            const targetValueOptions = Array.isArray(valueOptions)
              ? valueOptions
              : [value];

            for (const tVO of targetValueOptions) {
              const {
                valid: valueIsValid,
                error: valueError,
                errorMap: valueErrorMap,
              } = validateTypeInfoFieldValue(
                tVO,
                tIF,
                typeInfoMap,
                true,
                true,
                customValidators,
                TypeOperation.READ,
                disallowRelationalFields
                  ? RelationshipValidationType.STRICT_EXCLUDE
                  : RelationshipValidationType.INCLUDE,
                true,
              );

              if (!valueIsValid) {
                results.valid = false;
                // Scalar validators report their reason directly, without a nested map.
                // Preserve it so RPC consumers can distinguish validation from transport errors.
                if (valueError.code !== "NONE") {
                  results.error = valueError;
                  results.errorMap[fieldName] = [valueError];
                }

                for (const fE in valueErrorMap) {
                  results.errorMap[getPathString([fieldName, fE])] =
                    valueErrorMap[fE];
                }
              }
            }
          }
        } else {
          results.valid = false;
          results.errorMap[fieldName] = [
            getErrorDescriptor(SEARCH_VALIDATION_ERRORS.INVALID_FIELD),
          ];
        }
      }
    }
  } else {
    results.valid = false;
    results.error = getErrorDescriptor(
      SEARCH_VALIDATION_ERRORS.INVALID_TYPE_INFO,
    );
  }

  return results;
};

/** Shared limits applied before evaluation, compilation, or storage access. */
export const SEARCH_CRITERIA_LIMITS = {
  maxDepth: 16,
  maxLeaves: 64,
  maxOrBranches: 32,
};

/**
 * Validate the complete serializable expression and return field leaves in the current type scope.
 * Nested query operands share structural limits but require their own TypeInfo validation.
 * Throws INVALID_SEARCH_CRITERIA for malformed shapes/operands and limits.
 * Empty IN/NOT_IN option sets are invalid, as are empty AND/OR groups.
 */
export const validateSearchCriteria = (
  criteria: SearchCriteria,
  limits: Partial<typeof SEARCH_CRITERIA_LIMITS> = {},
): FieldCriterion[] => {
  const budget = { ...SEARCH_CRITERIA_LIMITS, ...limits };
  const leaves: FieldCriterion[] = [];
  let branches = 0;
  let leafCount = 0;
  const fail = (): never => {
    throw new Error("INVALID_SEARCH_CRITERIA");
  };
  const visit = (input: unknown, depth: number, local = true): void => {
    if (
      depth > budget.maxDepth ||
      !input ||
      typeof input !== "object" ||
      Array.isArray(input)
    )
      fail();
    const node = input as Record<string, any>;
    const keys = Object.keys(node);
    const shapes = [
      "and",
      "or",
      "not",
      "fieldName",
      "related",
      "inQuery",
    ].filter((key) => key in node);
    if (shapes.length !== 1) fail();
    const shape = shapes[0];
    if (shape === "related" || shape === "inQuery") {
      if (keys.length !== 1 || ++leafCount > budget.maxLeaves) fail();
      const value = node[shape];
      if (!value || typeof value !== "object" || Array.isArray(value)) fail();
      const nonempty = (v: unknown) => typeof v === "string" && !!v;
      if (shape === "related") {
        if (
          Object.keys(value).some(
            (k) =>
              ![
                "fromTypeName",
                "fieldName",
                "direction",
                "item",
                "criteria",
              ].includes(k),
          ) ||
          !nonempty(value.fromTypeName) ||
          !nonempty(value.fieldName) ||
          !["out", "in"].includes(value.direction) ||
          (value.item !== undefined && value.criteria !== undefined)
        )
          fail();
        if (
          value.item !== undefined &&
          !(
            typeof value.item === "string" ||
            (typeof value.item === "number" && Number.isFinite(value.item))
          )
        )
          fail();
        if (value.criteria !== undefined)
          visit(value.criteria, depth + 1, false);
      } else {
        const query = value.query;
        if (
          Object.keys(value).some((k) => !["fieldName", "query"].includes(k)) ||
          !nonempty(value.fieldName) ||
          !query ||
          typeof query !== "object" ||
          Array.isArray(query) ||
          Object.keys(query).some(
            (k) => !["typeName", "select", "criteria"].includes(k),
          ) ||
          !nonempty(query.typeName) ||
          !nonempty(query.select)
        )
          fail();
        if (query.criteria !== undefined)
          visit(query.criteria, depth + 1, false);
      }
      return;
    }
    if (shape !== "fieldName") {
      if (keys.length !== 1) fail();
      if (shape === "not") {
        visit(node.not, depth + 1, local);
        return;
      }
      const children = node[shape];
      if (!Array.isArray(children) || !children.length) fail();
      if (shape === "or") branches += children.length;
      if (branches > budget.maxOrBranches || children.length > budget.maxLeaves)
        fail();
      children.forEach((child: unknown) => visit(child, depth + 1, local));
      return;
    }
    if (
      typeof node.fieldName !== "string" ||
      !node.fieldName ||
      !Object.values(ComparisonOperators).includes(node.operator)
    )
      fail();
    if (
      keys.some(
        (key) =>
          !["fieldName", "operator", "value", "valueOptions"].includes(key),
      )
    )
      fail();
    const options =
      node.operator === ComparisonOperators.IN ||
      node.operator === ComparisonOperators.NOT_IN;
    const range =
      node.operator === ComparisonOperators.BETWEEN ||
      node.operator === ComparisonOperators.NOT_BETWEEN;
    const valueless = OPERATORS_WITHOUT_VALUES.has(node.operator);
    if (
      valueless
        ? "value" in node || "valueOptions" in node
        : options || range
          ? "value" in node ||
            !Array.isArray(node.valueOptions) ||
            !node.valueOptions.length ||
            (range && node.valueOptions.length !== 2)
          : !("value" in node) || "valueOptions" in node
    )
      fail();
    const values = valueless
      ? []
      : options || range
        ? node.valueOptions
        : [node.value];
    if (
      values.some(
        (v: unknown) =>
          (v !== null && !["string", "number", "boolean"].includes(typeof v)) ||
          (typeof v === "number" && !Number.isFinite(v)),
      )
    )
      fail();
    const textOperators = [
      ComparisonOperators.LIKE,
      ComparisonOperators.NOT_LIKE,
      ComparisonOperators.STARTS_WITH,
      ComparisonOperators.ENDS_WITH,
      ComparisonOperators.DOES_NOT_START_WITH,
      ComparisonOperators.DOES_NOT_END_WITH,
      ComparisonOperators.CASE_INSENSITIVE_EQUALS,
      ComparisonOperators.CASE_INSENSITIVE_CONTAINS,
      ComparisonOperators.TEXT_EXACT,
      ComparisonOperators.TEXT_PHRASE,
      ComparisonOperators.TEXT_PREFIX,
      ComparisonOperators.TEXT_LOSSY,
    ];
    if (textOperators.includes(node.operator) && typeof node.value !== "string")
      fail();
    if (
      range &&
      (values.some(
        (value: unknown) =>
          typeof value !== "string" && typeof value !== "number",
      ) ||
        typeof values[0] !== typeof values[1] ||
        values[0] > values[1])
    )
      fail();
    if (
      [
        ComparisonOperators.GREATER_THAN,
        ComparisonOperators.GREATER_THAN_OR_EQUAL,
        ComparisonOperators.LESS_THAN,
        ComparisonOperators.LESS_THAN_OR_EQUAL,
      ].includes(node.operator) &&
      typeof node.value !== "string" &&
      typeof node.value !== "number"
    )
      fail();
    if (local) leaves.push(node as FieldCriterion);
    if (++leafCount > budget.maxLeaves) fail();
  };
  visit(criteria, 1);
  return leaves;
};

/** Validate criteria for a single-collection evaluator/driver; cross-type predicates require the ORM planner. */
export const validateLocalSearchCriteria = (
  criteria: SearchCriteria,
  limits: Partial<typeof SEARCH_CRITERIA_LIMITS> = {},
): FieldCriterion[] => {
  const leaves = validateSearchCriteria(criteria, limits);
  const visit = (node: SearchCriteria): void => {
    if ("related" in node || "inQuery" in node)
      throw new Error("SEARCH_CRITERIA_REQUIRES_QUERY_ENGINE");
    if ("and" in node) node.and!.forEach(visit);
    else if ("or" in node) node.or!.forEach(visit);
    else if ("not" in node) visit(node.not!);
  };
  visit(criteria);
  return leaves;
};
