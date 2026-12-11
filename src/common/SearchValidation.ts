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

/**
 * Validate the complete serializable expression and return field leaves in the current type scope.
 * Nested query operands require their own TypeInfo validation.
 * Throws INVALID_SEARCH_CRITERIA for malformed or cyclic expressions.
 * Empty IN/NOT_IN option sets are invalid, as are empty AND/OR groups.
 */
export const validateSearchCriteria = (
  criteria: SearchCriteria,
): FieldCriterion[] => {
  const leaves: FieldCriterion[] = [];
  const fail = (): never => {
    throw new Error("INVALID_SEARCH_CRITERIA");
  };
  const active = new Set<object>();
  type Frame = { input: unknown; local: boolean; exit?: true };
  const pending: Frame[] = [{ input: criteria, local: true }];
  const visit = ({ input, local, exit }: Frame): void => {
    if (!input || typeof input !== "object" || Array.isArray(input)) fail();
    const node = input as Record<string, any>;
    if (exit) {
      active.delete(node);
      return;
    }
    if (active.has(node)) fail();
    active.add(node);
    pending.push({ input: node, local, exit: true });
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
      if (keys.length !== 1) fail();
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
          pending.push({ input: value.criteria, local: false });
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
          pending.push({ input: query.criteria, local: false });
      }
      return;
    }
    if (shape !== "fieldName") {
      if (keys.length !== 1) fail();
      if (shape === "not") {
        pending.push({ input: node.not, local });
        return;
      }
      const children = node[shape];
      if (!Array.isArray(children) || !children.length) fail();
      for (let index = children.length - 1; index >= 0; index--)
        pending.push({ input: children[index], local });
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
    for (const value of values)
      if (
        (value !== null &&
          !["string", "number", "boolean"].includes(typeof value)) ||
        (typeof value === "number" && !Number.isFinite(value))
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
  };
  while (pending.length) visit(pending.pop()!);
  return leaves;
};

/** Validate criteria for a single-collection evaluator/driver; cross-type predicates require the ORM planner. */
export const validateLocalSearchCriteria = (
  criteria: SearchCriteria,
): FieldCriterion[] => {
  const leaves = validateSearchCriteria(criteria);
  const pending = [criteria];
  while (pending.length) {
    const node = pending.pop()!;
    if ("related" in node || "inQuery" in node)
      throw new Error("SEARCH_CRITERIA_REQUIRES_QUERY_ENGINE");
    const children =
      "and" in node ? node.and : "or" in node ? node.or : undefined;
    if (children) for (const child of children) pending.push(child);
    if ("not" in node) pending.push(node.not!);
  }
  return leaves;
};
