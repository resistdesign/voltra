type PersistableItem = {
  /**
   * @label ID
   * @primaryField
   * @hidden
   */
  readonly id?: string;
};

/**
 * @persisted
 * */
export type Car = PersistableItem & {
  /**
   * @label Make
   * @indexed.text
   * @indexed.exact @indexed.range
   */
  make: string;
  /**
   * @label Model
   * @indexed.text
   * @indexed.exact @indexed.range
   */
  model: string;
  /**
   * @label Year
   * @constraints.min 1900
   * @constraints.max 2022
   * @constraints.step 1
   * @indexed.exact @indexed.range
   */
  year: number;
};

/**
 * @persisted
 * */
export type Person = PersistableItem & {
  /**
   * @label First Name
   * @indexed.text
   * @indexed.exact @indexed.range
   */
  firstName: string;
  /**
   * @label Last Name
   * @indexed.text
   * @indexed.exact @indexed.range
   */
  lastName: string;
  /**
   * @label Age
   * @format number
   * @constraints.defaultValue "18.0"
   * @constraints.step 0.5
   * @constraints.min 18.0
   * @constraints.max 150.0
   * @constraints.pattern \d+
   * @indexed.exact @indexed.range
   * @indexed.decimal
   */
  age: number;
  /**
   * @label Phone Number (+### (###) ###-####)
   * @format tel
   * @constraints.pattern ^\+\d+(-\d+)? \(\d{3}\) \d{3}-\d{4}$
   */
  phoneNumber: string;
  /**
   * @label Email
   * @format email
   */
  email: string;
  /**
   * @label Car
   */
  car: Car;
  /**
   * @label Likes Cheese
   * @constraints.defaultValue
   */
  readonly likesCheese: boolean;
  /**
   * @label Dietary Restrictions
   * @indexed.exact @indexed.range
   */
  dietaryRestrictions:
    | "Vegan"
    | "Vegetarian"
    | "Pescatarian"
    | "Keto"
    | "Paleo"
    | "None";
};

type MCPDemoPagingInput = {
  /**
   * @constraints.min 1
   * @constraints.max 20
   * @constraints.defaultValue 5
   */
  itemsPerPage?: number;
  cursor?: string;
};

export type MCPDemoPerson = Pick<
  Person,
  | "id"
  | "firstName"
  | "lastName"
  | "age"
  | "dietaryRestrictions"
  | "likesCheese"
>;

export type MCPDemoListPeopleInput = MCPDemoPagingInput;

export type MCPDemoListPeopleOutput = {
  items: MCPDemoPerson[];
  cursor?: string;
};

export type MCPDemoGetPersonInput = {
  id: string;
};

export type MCPDemoCar = Pick<Car, "id" | "make" | "model" | "year">;

export type MCPDemoSearchCarsInput = MCPDemoPagingInput & {
  query: string;
  field?: "make" | "model";
};

export type MCPDemoSearchCarsOutput = {
  items: MCPDemoCar[];
  cursor?: string;
};

/** Shared synthetic community-domain identity; caller-supplied IDs support repeatable imports. */
type CommunityItem = {
  /** @primaryField */
  id: string;
  /** @indexed.exact */
  run: string;
};

/** @persisted */
export type CommunityMember = CommunityItem & {
  /** @indexed.exact @indexed.text */
  displayName: string;
  /** @indexed.exact */
  active: boolean;
  manager?: CommunityMember;
  mentor?: CommunityMember;
  friends?: CommunityMember[];
  /** @deniedOperations.CREATE @deniedOperations.READ @deniedOperations.UPDATE @deniedOperations.DELETE */
  sealedFriends?: CommunityMember[];
  /** @deniedOperations.READ */
  privateNote?: string;
  /** @deniedOperations.UPDATE */
  immutableLabel?: string;
};

/** @persisted */
export type Community = CommunityItem & {
  /** @indexed.exact @indexed.text */
  name: string;
  members?: CommunityMember[];
  posts?: CommunityPost[];
};

/** @persisted */
export type CommunityPost = CommunityItem & {
  /** @indexed.exact @indexed.text */
  title: string;
  /** @indexed.exact @indexed.range */
  publishedAt: number;
  /** @indexed.exact @constraints.defaultValue 0 @constraints.min 0 */
  score?: number;
  /** @indexed.exact */
  active: boolean;
  /** @indexed.exact */
  catalogCode?: string;
  /** @indexed.membership @validation.emptyArrayIsValid */
  tags?: string[];
  subtitle?: string;
  format?: "note" | "article";
  suggestedLabel?: "featured" | string;
  author?: CommunityMember;
  editor?: CommunityMember;
  comments?: CommunityComment[];
};

/** @persisted */
export type CommunityComment = CommunityItem & {
  /** @indexed.text */
  body: string;
  /** @indexed.exact @indexed.range */
  publishedAt: number;
  author?: CommunityMember;
  post?: CommunityPost;
};

/** @persisted */
export type CommunityCatalog = CommunityItem & {
  /** @indexed.exact */
  code: string;
  /** @indexed.exact */
  active: boolean;
  /** @indexed.exact */
  ordinal?: number;
};

/** Numeric identity and deliberately no user indexes. @persisted */
export type CommunityReceipt = {
  /** @primaryField */
  id: number;
  run: string;
  value: number;
  post?: CommunityPost;
};

/** Static operation restrictions; never populated by public test traffic. @persisted @deniedOperations.CREATE @deniedOperations.READ @deniedOperations.UPDATE @deniedOperations.DELETE */
export type CommunityRestricted = {
  /** @primaryField */
  id: string;
  value: string;
};
