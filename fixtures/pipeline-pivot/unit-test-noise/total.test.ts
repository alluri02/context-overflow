import { strict as assert } from "node:assert";
import { total } from "./total";

assert.equal(total([1, 2, 3]), 6);
assert.equal(total([4]), 4);
