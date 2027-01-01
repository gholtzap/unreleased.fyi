/** Any value a JSON file can hold. Data from files and other sites starts here, and a check gives it a real type. */
export type Json = string | number | boolean | null | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };
export type Check<T extends Json | undefined> = (value: Json | undefined) => value is T;

export const parseJson = (text: string): Json => JSON.parse(text);

export const isString: Check<string> = (value) => typeof value === "string";
export const isNumber: Check<number> = (value) => typeof value === "number";
export const isBoolean: Check<boolean> = (value) => typeof value === "boolean";
export const isNull: Check<null> = (value) => value === null;
export const isObject: Check<JsonObject> = (value): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

export const optional = <T extends Json>(check: Check<T>): Check<T | undefined> =>
  (value): value is T | undefined => value === undefined || check(value);
export const listOf = <T extends Json>(check: Check<T>): Check<T[]> =>
  (value): value is T[] => Array.isArray(value) && value.every((item) => check(item));
export const recordOf = <T extends Json>(check: Check<T>): Check<Record<string, T>> =>
  (value): value is Record<string, T> => isObject(value) && Object.values(value).every((item) => check(item));
export const literal = <T extends string>(...allowed: T[]): Check<T> =>
  (value): value is T => allowed.some((one) => one === value);
export const either = <A extends Json, B extends Json>(a: Check<A>, b: Check<B>): Check<A | B> =>
  (value): value is A | B => a(value) || b(value);

/** Checks every field of T. The compiler rejects a missing field or a check of the wrong type. Other fields are allowed. */
export const shape = <T extends JsonObject>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> =>
  (value): value is T => {
    if (!isObject(value)) return false;
    for (const key in fields) if (!fields[key](value[key])) return false;
    return true;
  };

/** The entries of an object, or none when the value is something else. */
export const entriesOf = (value: Json | undefined): [string, Json][] => (isObject(value) ? Object.entries(value) : []);
