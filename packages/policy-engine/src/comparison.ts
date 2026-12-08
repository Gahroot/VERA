import type { AuthorityPolicy, TypedValue } from "@vera/contracts";
import { compareTypedValues as compareDomainTypedValues } from "@vera/domain";

export function compareTypedValues(
  left: TypedValue,
  right: TypedValue,
  comparison: AuthorityPolicy["comparison"],
): boolean {
  return compareDomainTypedValues(left, right, comparison);
}
