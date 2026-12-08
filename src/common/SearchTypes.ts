/**
 * Search-related types used by list/search APIs.
 */
import {
  ItemRelationshipInfo,
  ItemRelationshipOriginItemInfo,
} from "./ItemRelationshipInfoTypes";

/**
 * The logical operators for a search criteria.
 * */
export enum LogicalOperators {
  /**
   * Require all criteria to match.
   * */
  AND = "AND",
  /**
   * Require any criteria to match.
   * */
  OR = "OR",
}

/**
 * The comparison operators for a field criterion.
 * */
export enum ComparisonOperators {
  /**
   * Field value equals the criterion value.
   * */
  EQUALS = "EQUALS",
  /**
   * Field value does not equal the criterion value.
   * */
  NOT_EQUALS = "NOT_EQUALS",
  /**
   * Field value is greater than the criterion value.
   * */
  GREATER_THAN = "GREATER_THAN",
  /**
   * Field value is greater than or equal to the criterion value.
   * */
  GREATER_THAN_OR_EQUAL = "GREATER_THAN_OR_EQUAL",
  /**
   * Field value is less than the criterion value.
   * */
  LESS_THAN = "LESS_THAN",
  /**
   * Field value is less than or equal to the criterion value.
   * */
  LESS_THAN_OR_EQUAL = "LESS_THAN_OR_EQUAL",
  /**
   * Field value is in the provided options.
   * */
  IN = "IN",
  /**
   * Field value is not in the provided options.
   * */
  NOT_IN = "NOT_IN",
  /**
   * Field value contains the criterion value as a substring.
   * */
  LIKE = "LIKE",
  /**
   * Field value does not contain the criterion value as a substring.
   * */
  NOT_LIKE = "NOT_LIKE",
  /**
   * Field value exists and is not null.
   * */
  EXISTS = "EXISTS",
  /**
   * Field value is missing or null.
   * */
  NOT_EXISTS = "NOT_EXISTS",
  /**
   * Field value is not empty.
   * */
  IS_NOT_EMPTY = "IS_NOT_EMPTY",
  /**
   * Field value is empty.
   * */
  IS_EMPTY = "IS_EMPTY",
  /**
   * Field value is within an inclusive range.
   * */
  BETWEEN = "BETWEEN",
  /**
   * Field value is outside an inclusive range.
   * */
  NOT_BETWEEN = "NOT_BETWEEN",
  /**
   * Field value array contains the criterion value.
   * */
  CONTAINS = "CONTAINS",
  /**
   * Field value array does not contain the criterion value.
   * */
  NOT_CONTAINS = "NOT_CONTAINS",
  /**
   * Field value starts with the criterion value.
   * */
  STARTS_WITH = "STARTS_WITH",
  /**
   * Normalized Unicode equality without case or separator distinctions.
   * */
  CASE_INSENSITIVE_EQUALS = "CASE_INSENSITIVE_EQUALS",
  /**
   * Normalized Unicode substring matching.
   * */
  CASE_INSENSITIVE_CONTAINS = "CASE_INSENSITIVE_CONTAINS",
  /**
   * Exact normalized text matching.
   * */
  TEXT_EXACT = "TEXT_EXACT",
  /**
   * Consecutive normalized token matching.
   * */
  TEXT_PHRASE = "TEXT_PHRASE",
  /**
   * Normalized text-prefix matching.
   * */
  TEXT_PREFIX = "TEXT_PREFIX",
  /**
   * Lossy full-text token matching.
   * */
  TEXT_LOSSY = "TEXT_LOSSY",
  /**
   * Field value ends with the criterion value.
   * */
  ENDS_WITH = "ENDS_WITH",
  /**
   * Field value does not start with the criterion value.
   * */
  DOES_NOT_START_WITH = "DOES_NOT_START_WITH",
  /**
   * Field value does not end with the criterion value.
   * */
  DOES_NOT_END_WITH = "DOES_NOT_END_WITH",
}

/** Comparison operators that require one `value`. */
export type SingleValueComparisonOperator = Exclude<
  ComparisonOperators,
  | MultipleValueComparisonOperator
  | RangeComparisonOperator
  | ValuelessComparisonOperator
>;

/** Comparison operators that require a `valueOptions` array. */
export type MultipleValueComparisonOperator =
  | ComparisonOperators.IN
  | ComparisonOperators.NOT_IN;

/** Comparison operators that require exactly two `valueOptions`. */
export type RangeComparisonOperator =
  | ComparisonOperators.BETWEEN
  | ComparisonOperators.NOT_BETWEEN;

/** Comparison operators that do not accept comparison values. */
export type ValuelessComparisonOperator =
  | ComparisonOperators.EXISTS
  | ComparisonOperators.NOT_EXISTS
  | ComparisonOperators.IS_EMPTY
  | ComparisonOperators.IS_NOT_EMPTY;

type FieldCriterionBase = {
  /**
   * Field name to compare.
   * */
  fieldName: string;
};

/** A standard comparison criterion requiring one value. */
export type SingleValueFieldCriterion = FieldCriterionBase & {
  /**
   * Comparison operator to apply.
   * */
  operator: SingleValueComparisonOperator;
  /** Primary comparison value. */
  value: any;
  valueOptions?: never;
};

/** An `IN` or `NOT_IN` criterion requiring an options array. */
export type MultipleValueFieldCriterion = FieldCriterionBase & {
  operator: MultipleValueComparisonOperator;
  value?: never;
  /** Candidate values to compare against. */
  valueOptions: any[];
};

/** A range criterion requiring exactly two boundary values. */
export type RangeFieldCriterion = FieldCriterionBase & {
  operator: RangeComparisonOperator;
  value?: never;
  /** Inclusive lower and upper range boundaries. */
  valueOptions: [any, any];
};

/** A comparison criterion that accepts no values. */
export type ValuelessFieldCriterion = FieldCriterionBase & {
  operator: ValuelessComparisonOperator;
  value?: never;
  valueOptions?: never;
};

/** A field criterion whose operand shape is determined by its operator. */
export type FieldCriterion =
  | SingleValueFieldCriterion
  | MultipleValueFieldCriterion
  | RangeFieldCriterion
  | ValuelessFieldCriterion;

/** Traverse one exact TypeInfo relationship from the current collection to the opposite endpoint. */
export type RelationshipCriterion = {
  related: {
    /** Full declared originating TypeInfo name. */
    fromTypeName: string;
    /** Declared relationship field path. */
    fieldName: string;
    /** out: current collection is the origin; in: current collection is the target. */
    direction: "out" | "in";
  } & (
    | { item: string | number; criteria?: never }
    | { criteria?: SearchCriteria; item?: never }
  );
};

/** Typed scalar semijoin: the current field belongs to the selected subquery field's set. */
export type MembershipQueryCriterion = {
  inQuery: {
    fieldName: string;
    query: {
      typeName: string;
      /** Explicit scalar projection; never implicit raw-ID joining. */
      select: string;
      criteria?: SearchCriteria;
    };
  };
};

/**
 * Serializable recursive criteria. A field predicate needs no wrapper.
 * Empty Boolean groups are invalid; NOT complements the authorized typed universe.
 * @example
 * { and: [{ fieldName: "active", operator: ComparisonOperators.EQUALS, value: true },
 *         { not: { fieldName: "title", operator: ComparisonOperators.IS_EMPTY } }] }
 */
export type SearchCriteria =
  | FieldCriterion
  | RelationshipCriterion
  | MembershipQueryCriterion
  | { and: SearchCriteria[]; or?: never; not?: never; fieldName?: never }
  | { or: SearchCriteria[]; and?: never; not?: never; fieldName?: never }
  | { not: SearchCriteria; and?: never; or?: never; fieldName?: never };

/**
 * The results from a request to list items.
 * */
export type ListItemsResults<ItemType extends Record<any, any>> = {
  /**
   * Cursor for paging into the next page, when available.
   * */
  cursor?: string;
  /**
   * Items returned by the request.
   * */
  items: ItemType[];
};

/**
 * The information used to sort a list of items by a specified field.
 * */
export type SortField = {
  /**
   * Field name to sort by.
   * */
  field?: string;
  /**
   * Whether to reverse sort order.
   * */
  reverse?: boolean;
};

/**
 * The data used to page a specific set of search results that uses full paging.
 * @see SupportedTags.fullPaging
 * */
export type StandardExpandedPagingCursor = {
  /**
   * Current page number.
   * */
  currentPage?: number;
  /**
   * Total number of pages available.
   * */
  totalPages?: number;
};

/**
 * The information for paging through a list of items.
 * */
export type PagingInfo = {
  /**
   * Items per page to request.
   * */
  itemsPerPage?: number;
  /**
   * Cursor token for paging.
   * */
  cursor?: string;
};

/**
 * The configuration for listing and searching for items.
 * */
export type ListItemsConfig = PagingInfo & {
  /**
   * Structured search criteria.
   * */
  criteria?: SearchCriteria;
  /**
   * Sort fields to apply.
   * */
  sortFields?: SortField[];
};

/**
 * A configuration for listing relationships.
 * */
export type ListRelationshipsConfig = PagingInfo & {
  /**
   * Relationship origin info used to filter related records.
   * */
  relationshipItemOrigin: ItemRelationshipOriginItemInfo;
};

/** Ordinary item query restricted to a known relationship origin. */
export type ListRelatedItemsConfig = ListItemsConfig & {
  relationshipItemOrigin: ItemRelationshipOriginItemInfo;
};

/**
 * The results from a request to list relationships.
 * */
export type ListRelationshipsResults = ListItemsResults<ItemRelationshipInfo>;
