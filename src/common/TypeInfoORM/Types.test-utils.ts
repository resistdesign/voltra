import {
  TypeInfoORMAPIRoutePaths,
  TypeInfoORMServiceError,
  TypeInfoORMUpdateOperators,
} from "./Types";

export const runTypeInfoORMTypesApiRoutesScenario = () =>
  Object.values(TypeInfoORMAPIRoutePaths);

export const runTypeInfoORMTypesUpdateOperatorsScenario = () =>
  TypeInfoORMUpdateOperators;

export const runTypeInfoORMTypesServiceErrorsScenario = () =>
  Object.values(TypeInfoORMServiceError);
