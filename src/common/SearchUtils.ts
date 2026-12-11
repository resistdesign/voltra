/**
 * Filtering and sorting utilities for search criteria.
 */
import {
  TypeInfo,
  TypeInfoDataItem,
  TypeInfoMap,
} from "./TypeParsing/TypeInfo";
import {
  ComparisonOperators,
  FieldCriterion,
  SearchCriteria,
  SortField,
} from "./SearchTypes";
import {
  validateLocalSearchCriteria,
  validateSearchFields,
} from "./SearchValidation";
import { normalizeIndexText } from "./TextNormalization";

/**
 * Basic comparison operators for filtering data.
 * */
export const COMPARATORS: Record<
  ComparisonOperators,
  (
    /**
     * Criterion value to compare against.
     * */
    criterionValue: any,
    /**
     * Criterion options for operators like IN/BETWEEN.
     * */
    criterionValueOptions: any[] | undefined,
    /**
     * Field value from the item.
     * */
    fieldValue: any,
  ) => boolean
> = {
  [ComparisonOperators.EQUALS]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue === criterionValue,
  [ComparisonOperators.NOT_EQUALS]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue !== criterionValue,
  [ComparisonOperators.GREATER_THAN]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue > criterionValue,
  [ComparisonOperators.GREATER_THAN_OR_EQUAL]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue >= criterionValue,
  [ComparisonOperators.LESS_THAN]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue < criterionValue,
  [ComparisonOperators.LESS_THAN_OR_EQUAL]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue <= criterionValue,
  [ComparisonOperators.IN]: (
    _criterionValue: any,
    criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    Array.isArray(criterionValueOptions) &&
    criterionValueOptions.includes(fieldValue),
  [ComparisonOperators.NOT_IN]: (
    _criterionValue: any,
    criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    !Array.isArray(criterionValueOptions) ||
    !criterionValueOptions.includes(fieldValue),
  [ComparisonOperators.LIKE]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    normalizeIndexText(fieldValue).includes(normalizeIndexText(criterionValue)),
  [ComparisonOperators.NOT_LIKE]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    !normalizeIndexText(fieldValue).includes(
      normalizeIndexText(criterionValue),
    ),
  [ComparisonOperators.EXISTS]: (
    _criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue !== undefined && fieldValue !== null,
  [ComparisonOperators.NOT_EXISTS]: (
    _criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue === undefined || fieldValue === null,
  [ComparisonOperators.IS_NOT_EMPTY]: (
    _criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue !== undefined && fieldValue !== null && fieldValue !== "",
  [ComparisonOperators.IS_EMPTY]: (
    _criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => fieldValue === undefined || fieldValue === null || fieldValue === "",
  [ComparisonOperators.BETWEEN]: (
    _criterionValue: any,
    criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    Array.isArray(criterionValueOptions) &&
    fieldValue >= criterionValueOptions[0] &&
    fieldValue <= criterionValueOptions[1],
  [ComparisonOperators.NOT_BETWEEN]: (
    _criterionValue: any,
    criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    !Array.isArray(criterionValueOptions) ||
    fieldValue < criterionValueOptions[0] ||
    fieldValue > criterionValueOptions[1],
  [ComparisonOperators.CONTAINS]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => Array.isArray(fieldValue) && fieldValue.includes(criterionValue),
  [ComparisonOperators.NOT_CONTAINS]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => !Array.isArray(fieldValue) || !fieldValue.includes(criterionValue),
  [ComparisonOperators.STARTS_WITH]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    normalizeIndexText(fieldValue).startsWith(
      normalizeIndexText(criterionValue),
    ),
  [ComparisonOperators.CASE_INSENSITIVE_EQUALS]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => normalizeIndexText(fieldValue) === normalizeIndexText(criterionValue),
  [ComparisonOperators.CASE_INSENSITIVE_CONTAINS]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    normalizeIndexText(fieldValue).includes(normalizeIndexText(criterionValue)),
  [ComparisonOperators.TEXT_EXACT]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => normalizeIndexText(fieldValue) === normalizeIndexText(criterionValue),
  [ComparisonOperators.TEXT_PHRASE]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    normalizeIndexText(fieldValue).includes(normalizeIndexText(criterionValue)),
  [ComparisonOperators.TEXT_PREFIX]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) =>
    normalizeIndexText(fieldValue).startsWith(
      normalizeIndexText(criterionValue),
    ),
  [ComparisonOperators.TEXT_LOSSY]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => {
    const value = normalizeIndexText(fieldValue);
    return normalizeIndexText(criterionValue)
      .split(/\s+/)
      .filter(Boolean)
      .every((token) => value.includes(token));
  },
  [ComparisonOperators.ENDS_WITH]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => `${fieldValue}`.endsWith(`${criterionValue}`),
  [ComparisonOperators.DOES_NOT_START_WITH]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => !`${fieldValue}`.startsWith(`${criterionValue}`),
  [ComparisonOperators.DOES_NOT_END_WITH]: (
    criterionValue: any,
    _criterionValueOptions: any[] | undefined,
    fieldValue: any,
  ) => !`${fieldValue}`.endsWith(`${criterionValue}`),
};

/**
 * Compare a field criterion to a field value.
 *
 * @param fieldCriterion - Criterion to compare.
 * @param fieldValue - Field value to test.
 * @returns Whether the criterion matches the field value.
 * */
export const compare = (
  fieldCriterion: FieldCriterion,
  fieldValue: any,
): boolean => {
  validateLocalSearchCriteria(fieldCriterion);
  const {
    operator,
    value: criterionValue,
    valueOptions: criterionValueOptions,
  } = fieldCriterion;
  const comparator = operator ? COMPARATORS[operator] : undefined;
  const rangeOperators = [
    ComparisonOperators.GREATER_THAN,
    ComparisonOperators.GREATER_THAN_OR_EQUAL,
    ComparisonOperators.LESS_THAN,
    ComparisonOperators.LESS_THAN_OR_EQUAL,
    ComparisonOperators.BETWEEN,
    ComparisonOperators.NOT_BETWEEN,
  ];
  if (
    rangeOperators.includes(operator) &&
    typeof fieldValue !== typeof (criterionValueOptions?.[0] ?? criterionValue)
  ) {
    return operator === ComparisonOperators.NOT_BETWEEN;
  }

  if (comparator) {
    return comparator(criterionValue, criterionValueOptions, fieldValue);
  } else {
    throw new Error("INVALID_SEARCH_OPERATOR");
  }
};

/**
 * Compare a field criterion to an array of field values.
 *
 * @param fieldCriterion - Criterion to compare.
 * @param fieldValue - Array field value to test.
 * @returns Whether the criterion matches the field value array.
 * */
export const compareArray = (
  fieldCriterion: FieldCriterion,
  fieldValue: any[] | undefined,
) => {
  validateLocalSearchCriteria(fieldCriterion);
  const { operator } = fieldCriterion;
  if (
    [ComparisonOperators.EXISTS, ComparisonOperators.NOT_EXISTS].includes(
      operator,
    )
  )
    return compare(fieldCriterion, fieldValue);
  if (operator === ComparisonOperators.IS_EMPTY) return !fieldValue?.length;
  if (operator === ComparisonOperators.IS_NOT_EMPTY)
    return !!fieldValue?.length;
  if (
    operator === ComparisonOperators.CONTAINS ||
    operator === ComparisonOperators.NOT_CONTAINS
  )
    return compare(fieldCriterion, fieldValue);
  if (!Array.isArray(fieldValue)) return compare(fieldCriterion, fieldValue);
  const positive = (
    {
      [ComparisonOperators.NOT_EQUALS]: ComparisonOperators.EQUALS,
      [ComparisonOperators.NOT_IN]: ComparisonOperators.IN,
      [ComparisonOperators.NOT_LIKE]: ComparisonOperators.LIKE,
      [ComparisonOperators.NOT_BETWEEN]: ComparisonOperators.BETWEEN,
      [ComparisonOperators.DOES_NOT_START_WITH]:
        ComparisonOperators.STARTS_WITH,
      [ComparisonOperators.DOES_NOT_END_WITH]: ComparisonOperators.ENDS_WITH,
    } as Record<string, ComparisonOperators>
  )[operator];
  if (positive)
    return !fieldValue.some((value) =>
      compare(
        { ...fieldCriterion, operator: positive } as FieldCriterion,
        value,
      ),
    );
  return fieldValue.some((value) => compare(fieldCriterion, value));
};

/**
 * Canonical semantic authority for one item and one public search criteria.
 */
export const doesTypeInfoDataItemMatchSearchCriteria = (
  searchCriteria: SearchCriteria,
  item: TypeInfoDataItem,
  typeInfoName?: string,
  typeInfoMap?: TypeInfoMap,
): boolean => {
  if (typeof item !== "object" || item === null) {
    return false;
  }
  const leaves = validateLocalSearchCriteria(searchCriteria);
  if (typeInfoMap && typeInfoName) {
    const result = validateSearchFields(
      typeInfoName,
      typeInfoMap,
      leaves,
      true,
    );
    if (
      !result.valid ||
      typeInfoMap[typeInfoName]?.tags?.deniedOperations?.READ
    )
      throw new Error("INVALID_SEARCH_FIELD");
  }
  const fields = typeInfoMap?.[typeInfoName ?? ""]?.fields;
  for (const leaf of leaves) {
    if (
      fields &&
      (!fields[leaf.fieldName] || fields[leaf.fieldName].typeReference)
    ) {
      throw new Error("INVALID_SEARCH_FIELD");
    }
  }
  const matchesLeaf = (
    node: Exclude<
      SearchCriteria,
      { and: unknown } | { or: unknown } | { not: unknown }
    >,
  ): boolean => {
    if ("related" in node || "inQuery" in node)
      throw new Error("SEARCH_CRITERIA_REQUIRES_QUERY_ENGINE");
    const field = fields?.[node.fieldName];
    const value = item[node.fieldName];
    return field?.array || Array.isArray(value)
      ? compareArray(node, value as any[] | undefined)
      : compare(node, value);
  };
  // Each frame short-circuits its own group and unwinds without recursion.
  type Group = {
    children: SearchCriteria[];
    stopOn?: boolean;
    negate?: true;
    next: number;
  };
  const stack: Group[] = [];
  let node = searchCriteria;
  while (true) {
    if ("and" in node || "or" in node || "not" in node) {
      const group: Group =
        "and" in node
          ? { children: node.and!, stopOn: false, next: 1 }
          : "or" in node
            ? { children: node.or!, stopOn: true, next: 1 }
            : { children: [node.not!], negate: true, next: 1 };
      stack.push(group);
      node = group.children[0];
      continue;
    }
    let result = matchesLeaf(node);
    while (stack.length) {
      const group = stack[stack.length - 1];
      if (group.next < group.children.length && result !== group.stopOn) {
        node = group.children[group.next++];
        break;
      }
      stack.pop();
      if (group.negate) result = !result;
    }
    if (!stack.length) return result;
  }
};

/**
 * Get the filtered data items based on the search criteria.
 *
 * @param searchCriteria - Criteria to apply.
 * @param items - Items to filter.
 * @param typeInfoName - Optional type name for field metadata.
 * @param typeInfoMap - Optional type info map for field metadata.
 * @returns Filtered items that match the criteria.
 * */
export const getFilterTypeInfoDataItemsBySearchCriteria = (
  searchCriteria: SearchCriteria,
  items: TypeInfoDataItem[],
  typeInfoName?: string,
  typeInfoMap?: TypeInfoMap,
) => {
  validateLocalSearchCriteria(searchCriteria);
  if (typeInfoMap && typeInfoName) {
    const result = validateSearchFields(
      typeInfoName,
      typeInfoMap,
      validateLocalSearchCriteria(searchCriteria),
      true,
    );
    if (
      !result.valid ||
      typeInfoMap[typeInfoName]?.tags?.deniedOperations?.READ
    )
      throw new Error("INVALID_SEARCH_FIELD");
  }
  return items.filter((item) =>
    doesTypeInfoDataItemMatchSearchCriteria(
      searchCriteria,
      item,
      typeInfoName,
      typeInfoMap,
    ),
  );
};

/**
 * Get the sorted data items based on the given sort fields.
 *
 * @param sortFields - Sort field configuration.
 * @param items - Items to sort.
 * @returns Sorted items array.
 * */
export const getSortedItems = (
  sortFields: SortField[] = [],
  items: TypeInfoDataItem[] = [],
): TypeInfoDataItem[] => {
  let newItems = [...items];

  if (sortFields.length > 0) {
    for (const sortF of sortFields) {
      const { field, reverse } = sortF;

      newItems = newItems.sort((a, b) => {
        const aValue: any = a[field as keyof TypeInfoDataItem];
        const bValue: any = b[field as keyof TypeInfoDataItem];

        if (aValue < bValue) {
          return reverse ? 1 : -1;
        } else if (aValue > bValue) {
          return reverse ? -1 : 1;
        } else {
          return 0;
        }
      });
    }
  }

  return newItems;
};
