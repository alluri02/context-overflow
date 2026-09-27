export function applyReturnCredit(
  requestedQuantity: number,
  returnedQuantity: number,
): number {
  if (returnedQuantity > requestedQuantity) {
    throw new TypeError("[ERR_RETURN_QUANTITY]: returned quantity exceeds request");
  }
  return returnedQuantity;
}

export function boundedCredit(quantity: number, maximum: number): number {
  return Math.min(quantity, maximum);
}
