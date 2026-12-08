export type NullBehavior = "ignore" | "propagate" | "zero" | "error";
export type EmptyBehavior = "null" | "zero" | "error";

export class NullValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NullValueError";
  }
}
