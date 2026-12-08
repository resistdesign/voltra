import { ItemRelationshipInfoIdentifyingKeys } from "../../common/ItemRelationshipInfoTypes";
import type { ListItemsConfig } from "../../common/SearchTypes";
import {
  TypeInfoORMServiceError,
  TypeInfoORMUpdateOperators,
} from "../../common/TypeInfoORM";
import type { TypeInfoMap } from "../../common/TypeParsing/TypeInfo";
import { TypeOperation } from "../../common/TypeParsing/TypeInfo";
import {
  DENIED_TYPE_OPERATIONS,
  ERROR_MESSAGE_CONSTANTS,
} from "../../common/TypeParsing/Validation";
import { TypeInfoORMService } from "./TypeInfoORMService";
import { InMemoryDataItemDBDriver } from "./drivers/InMemoryDataItemDBDriver";
import { InMemoryItemRelationshipDBDriver } from "./drivers/InMemoryItemRelationshipDBDriver";
import type { DataItemDBDriver } from "./drivers/common/Types";

type Author = {
  id: string;
  name: string;
  score?: number;
};

type Book = {
  id: string;
  title: string;
};

const typeInfoMap: TypeInfoMap = {
  Author: {
    primaryField: "id",
    fields: {
      id: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { primaryField: true },
      },
      name: { type: "string", array: false, readonly: false, optional: false },
      score: { type: "number", array: false, readonly: false, optional: true },
      books: {
        type: "string",
        array: true,
        readonly: false,
        optional: true,
        typeReference: "Book",
      },
    },
  },
  Book: {
    primaryField: "id",
    fields: {
      id: {
        type: "string",
        array: false,
        readonly: false,
        optional: false,
        tags: { primaryField: true },
      },
      title: { type: "string", array: false, readonly: false, optional: false },
    },
  },
};

const buildDrivers = () => {
  let authorCounter = 0;
  let bookCounter = 0;
  const drivers = {
    Author: new InMemoryDataItemDBDriver<Author, "id">({
      tableName: "Authors",
      uniquelyIdentifyingFieldName: "id",
      generateUniqueIdentifier: () => `author-${++authorCounter}`,
    }),
    Book: new InMemoryDataItemDBDriver<Book, "id">({
      tableName: "Books",
      uniquelyIdentifyingFieldName: "id",
      generateUniqueIdentifier: () => `book-${++bookCounter}`,
    }),
  };
  const relationshipDriver = new InMemoryItemRelationshipDBDriver({
    tableName: "Relationships",
    uniquelyIdentifyingFieldName: ItemRelationshipInfoIdentifyingKeys.id,
  });

  return { drivers, relationshipDriver };
};

export const runTypeInfoORMServiceDeleteValidationScenario = async () => {
  const { drivers, relationshipDriver } = buildDrivers();
  const orm = new TypeInfoORMService({
    typeInfoMap,
    getDriver: (typeName) =>
      drivers[typeName as keyof typeof drivers] as DataItemDBDriver<any, any>,
    getRelationshipDriver: () => relationshipDriver,
  });
  const bookId = await orm.create("Book", { title: "Disposable" });
  const deleted = await orm.delete("Book", bookId);

  let missingPrimaryFieldError: string | undefined;
  try {
    await orm.delete("Book", undefined);
  } catch (error: any) {
    missingPrimaryFieldError =
      error?.errorMap?.id?.[0]?.code ?? error?.error?.code;
  }

  let invalidPrimaryFieldTypeError: string | undefined;
  try {
    await orm.delete("Book", 123);
  } catch (error: any) {
    invalidPrimaryFieldTypeError =
      error?.errorMap?.id?.[0]?.code ?? error?.error?.code;
  }

  const deleteDeniedTypeInfoMap: TypeInfoMap = {
    ...typeInfoMap,
    Book: {
      ...typeInfoMap.Book,
      tags: {
        ...typeInfoMap.Book.tags,
        deniedOperations: {
          [TypeOperation.DELETE]: true,
        },
      },
    },
  };
  const deleteDeniedOrm = new TypeInfoORMService({
    typeInfoMap: deleteDeniedTypeInfoMap,
    getDriver: (typeName) =>
      drivers[typeName as keyof typeof drivers] as DataItemDBDriver<any, any>,
    getRelationshipDriver: () => relationshipDriver,
  });
  let deleteDeniedError: string | undefined;
  try {
    await deleteDeniedOrm.delete("Book", "book-denied");
  } catch (error: any) {
    deleteDeniedError = error?.error?.code;
  }

  return {
    bookId,
    deleted,
    missingPrimaryFieldError,
    missingPrimaryFieldErrorExpected:
      ERROR_MESSAGE_CONSTANTS.MISSING_FIELD_VALUE,
    invalidPrimaryFieldTypeError,
    invalidPrimaryFieldTypeErrorExpected: ERROR_MESSAGE_CONSTANTS.NOT_A_STRING,
    deleteDeniedError,
    deleteDeniedErrorExpected: DENIED_TYPE_OPERATIONS.DELETE,
  };
};

export const runTypeInfoORMServiceScenario = async () => {
  let missingDriverError: string | undefined;
  try {
    new TypeInfoORMService({
      typeInfoMap,
      getDriver: undefined as unknown as (typeName: string) => any,
      getRelationshipDriver: () => {
        throw new Error("unused");
      },
    });
  } catch (error: any) {
    missingDriverError = error?.message ?? String(error);
  }

  let missingRelationshipDriverError: string | undefined;
  try {
    new TypeInfoORMService({
      typeInfoMap,
      getDriver: () => {
        throw new Error("unused");
      },
    });
  } catch (error: any) {
    missingRelationshipDriverError = error?.message ?? String(error);
  }

  const { drivers, relationshipDriver } = buildDrivers();
  const orm = new TypeInfoORMService({
    typeInfoMap,
    getDriver: (typeName) =>
      drivers[typeName as keyof typeof drivers] as DataItemDBDriver<any, any>,
    getRelationshipDriver: () => relationshipDriver,
  });

  const bookId1 = await orm.create("Book", { title: "Alpha" });
  const bookId2 = await orm.create("Book", { title: "Beta" });
  const authorId = await orm.create("Author", { name: "Alice" });

  const readAuthorSelected = await orm.read("Author", authorId, ["name"]);
  await orm.update("Author", { id: authorId, name: "Alice Cooper" });
  await orm.update(
    "Author",
    { id: authorId, score: 3 },
    {
      fieldOperators: {
        score: TypeInfoORMUpdateOperators.NUMBER.INCREMENT,
      },
    },
  );
  await orm.update(
    "Author",
    { id: authorId, score: 1 },
    {
      fieldOperators: {
        score: TypeInfoORMUpdateOperators.NUMBER.DECREMENT,
      },
    },
  );
  const updatedAuthor = await orm.read("Author", authorId);
  let invalidUpdateOperatorError: string | undefined;

  try {
    await orm.update(
      "Author",
      { id: authorId, name: "Wrong" },
      {
        fieldOperators: {
          name: TypeInfoORMUpdateOperators.NUMBER.INCREMENT,
        },
      },
    );
  } catch (error: any) {
    invalidUpdateOperatorError = error?.error?.code ?? error?.message;
  }

  const listConfig: ListItemsConfig = {
    itemsPerPage: 10,
    sortFields: [{ field: "title" }],
  };
  const listBooks = await orm.list("Book", listConfig, ["id", "title"]);

  const relationshipItemBase = {
    fromTypeName: "Author",
    fromTypeFieldName: "books",
    fromTypePrimaryFieldValue: authorId,
    toTypePrimaryFieldValue: bookId1,
  };
  const {
    toTypePrimaryFieldValue: _omittedToTypePrimaryFieldValue,
    ...relationshipOriginItem
  } = relationshipItemBase;
  await orm.createRelationship({
    ...relationshipItemBase,
    toTypePrimaryFieldValue: bookId1,
  });
  await orm.createRelationship({
    ...relationshipItemBase,
    toTypePrimaryFieldValue: bookId2,
  });

  const listRelationships = await orm.listRelationships({
    relationshipItemOrigin: relationshipOriginItem,
    itemsPerPage: 10,
  });

  const relatedItems = await orm.listRelatedItems(
    {
      relationshipItemOrigin: relationshipOriginItem,
      itemsPerPage: 10,
    },
    ["title"],
  );

  const deleteRelationshipResult = await orm.deleteRelationship({
    ...relationshipItemBase,
    toTypePrimaryFieldValue: bookId1,
  });
  const relationshipsAfterDelete = await orm.listRelationships({
    relationshipItemOrigin: relationshipOriginItem,
    itemsPerPage: 10,
  });

  return {
    missingDriverError,
    missingRelationshipDriverError,
    missingDriverErrorExpected: TypeInfoORMServiceError.NO_DRIVERS_SUPPLIED,
    missingRelationshipDriverErrorExpected:
      TypeInfoORMServiceError.NO_RELATIONSHIP_DRIVERS_SUPPLIED,
    createdIds: {
      bookId1,
      bookId2,
      authorId,
    },
    readAuthorSelected,
    updatedAuthorName: updatedAuthor.name,
    updatedAuthorScore: updatedAuthor.score,
    invalidUpdateOperatorError,
    invalidUpdateOperatorErrorExpected:
      TypeInfoORMServiceError.INVALID_UPDATE_OPERATOR,
    listBookIds: listBooks.items.map((item) => item.id),
    listBookTitles: listBooks.items.map((item) => item.title),
    relationshipTargets: listRelationships.items.map(
      (item) => item.toTypePrimaryFieldValue,
    ),
    relatedItemTitles: relatedItems.items.map((item) => item.title),
    relatedItemIds: relatedItems.items.map((item) => item.id),
    deleteRelationshipResult,
    relationshipsAfterDelete: relationshipsAfterDelete.items.map(
      (item) => item.toTypePrimaryFieldValue,
    ),
  };
};
